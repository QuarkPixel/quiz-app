/**
 * 英文 TTS Worker（oddadmix/micro-voca-english 或 tiny-voca-english，默认音色：nf2 News 女声）。
 *
 * - 使用纯 TypeScript 音素前端（`EnglishPhonemizer`）直接消费 `phonemizer/lexicon.tsv`，
 *   无需加载 Pyodide（省去约 20 MB Python/NumPy 运行时）。
 * - ONNX 模型与词典均从 Hugging Face 官方源 + 国内镜像（hf-mirror.com）交错拉取，
 *   并通过浏览器 Cache API 永久缓存。
 * - ONNX Runtime Web 通过 CDN 懒加载，单线程 WASM 推理（不依赖 COOP/COEP）。
 */

import type { TtsEnglishModel } from "@/types";
import {
  buildHfUrls,
  downloadCachedBytes,
  downloadCachedJson,
  downloadCachedText,
} from "../cache";
import { DEFAULT_ENGLISH_VOICE_INDEX, LOCAL_EN_MODELS } from "../calibration";
import { EnglishPhonemizer } from "../phonemizer/enPhonemizer";
import type {
  TtsWorkerInboundMessage,
  TtsWorkerOutboundMessage,
} from "./protocol";

const ORT_VERSION = "1.20.1";
const ORT_CDN_BASES = [
  `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`,
  `https://unpkg.com/onnxruntime-web@${ORT_VERSION}/dist/`,
] as const;

const MODEL_SPECS: Record<
  TtsEnglishModel,
  { repo: string; expectedModelSize: number; label: string }
> = {
  micro: {
    repo: "oddadmix/micro-voca-english",
    expectedModelSize: 12_393_754,
    label: `英文${LOCAL_EN_MODELS.micro.label}（${LOCAL_EN_MODELS.micro.totalSizeLabel}）`,
  },
  tiny: {
    repo: "oddadmix/tiny-voca-english",
    expectedModelSize: 21_395_588,
    label: `英文${LOCAL_EN_MODELS.tiny.label}（${LOCAL_EN_MODELS.tiny.totalSizeLabel}）`,
  },
};

const LEXICON_EXPECTED_SIZE = 3_454_357;

interface VocaModelJson {
  sample_rate: number;
  voices: string[];
  symbols: string[];
  max_tokens?: number;
}

interface OrtTensor {
  data: Float32Array;
}

interface OrtSession {
  run(
    feeds: Record<string, unknown>,
  ): Promise<{ audio: OrtTensor; durations?: OrtTensor }>;
}

interface OrtModule {
  env: {
    wasm: {
      wasmPaths?: string;
      numThreads?: number;
    };
  };
  Tensor: new (
    type: string,
    data: BigInt64Array | Float32Array,
    dims: number[],
  ) => unknown;
  InferenceSession: {
    create(
      buffer: Uint8Array,
      options: { executionProviders: string[] },
    ): Promise<OrtSession>;
  };
}

let ort: OrtModule | null = null;
let session: OrtSession | null = null;
let phonemizer: EnglishPhonemizer | null = null;
let sampleRate = 24000;
let maxTokens = 512;

function reply(msg: TtsWorkerOutboundMessage, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    (
      globalThis as unknown as {
        postMessage(m: unknown, t: Transferable[]): void;
      }
    ).postMessage(msg, transfer);
    return;
  }
  (globalThis as unknown as { postMessage(m: unknown): void }).postMessage(msg);
}

function limitPeak(samples: Float32Array): void {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i]);
    if (abs > peak) peak = abs;
  }
  if (peak > 0.99) {
    const scale = 0.99 / peak;
    for (let i = 0; i < samples.length; i++) {
      samples[i] *= scale;
    }
  }
}

async function loadOrtRuntime(): Promise<OrtModule> {
  if (ort) return ort;
  const errors: string[] = [];

  for (const base of ORT_CDN_BASES) {
    try {
      const mod = (await import(
        /* @vite-ignore */ `${base}ort.wasm.min.mjs`
      )) as OrtModule & { default?: OrtModule };
      const resolved = mod.InferenceSession ? mod : mod.default;
      if (!resolved?.InferenceSession) {
        throw new Error("未导出 InferenceSession");
      }
      resolved.env.wasm.wasmPaths = base;
      resolved.env.wasm.numThreads = 1;
      ort = resolved;
      return resolved;
    } catch (err) {
      errors.push(
        `${base}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  throw new Error(`无法加载 ONNX Runtime Web：${errors.join("；")}`);
}

async function loadVocaEn(modelKind: TtsEnglishModel): Promise<void> {
  if (session && phonemizer) {
    reply({ type: "ready" });
    return;
  }

  const spec = MODEL_SPECS[modelKind];
  const totalBytes = spec.expectedModelSize + LEXICON_EXPECTED_SIZE;
  const loadedBytes = [0, 0];
  const report = (label: string): void => {
    const sum = loadedBytes[0] + loadedBytes[1];
    const progress = totalBytes > 0 ? Math.min(0.92, sum / totalBytes) : 0.5;
    reply({ type: "progress", progress, label });
  };

  reply({ type: "progress", progress: 0.02, label: `准备加载${spec.label}` });

  const [ortMod, modelJson, lexiconTsv, modelBytes] = await Promise.all([
    loadOrtRuntime(),
    downloadCachedJson<VocaModelJson>(
      `voca-en/${modelKind}/model.json`,
      buildHfUrls(spec.repo, "onnx/model.json"),
    ),
    // 词典在 micro 与 tiny 间完全相同，共用同一缓存键避免重复下载
    downloadCachedText(
      "voca-en/shared/lexicon.tsv",
      buildHfUrls("oddadmix/tiny-voca-english", "phonemizer/lexicon.tsv"),
      {
        expectedSize: LEXICON_EXPECTED_SIZE,
        onProgress: (loaded) => {
          loadedBytes[0] = loaded;
          report("下载英文发音词典");
        },
      },
    ),
    downloadCachedBytes(
      `voca-en/${modelKind}/model.onnx`,
      buildHfUrls(spec.repo, "onnx/model.onnx"),
      {
        expectedSize: spec.expectedModelSize,
        onProgress: (loaded) => {
          loadedBytes[1] = loaded;
          report(`下载${spec.label}`);
        },
      },
    ),
  ]);

  reply({ type: "progress", progress: 0.96, label: "初始化英文语音引擎" });
  sampleRate = modelJson.sample_rate || 24000;
  maxTokens = modelJson.max_tokens || 512;
  phonemizer = new EnglishPhonemizer(modelJson.symbols, lexiconTsv);
  session = await ortMod.InferenceSession.create(modelBytes, {
    executionProviders: ["wasm"],
  });

  reply({ type: "progress", progress: 1, label: "英文语音已就绪" });
  reply({ type: "ready" });
}

async function synthesizeVocaEn(
  id: number,
  text: string,
  speed: number,
  voiceIndex = DEFAULT_ENGLISH_VOICE_INDEX,
): Promise<void> {
  if (!ort || !session || !phonemizer) {
    throw new Error("英文语音引擎尚未加载");
  }

  const chunks = phonemizer.phonemizeText(text, maxTokens);
  if (chunks.length === 0) {
    throw new Error("当前文本中没有可朗读的英文内容");
  }

  const audioParts: Float32Array[] = [];
  const pauseSamples = Math.round(sampleRate * 0.12);
  const clampedVoice = Math.min(7, Math.max(0, Math.trunc(voiceIndex)));
  const voiceTensor = new ort.Tensor(
    "int64",
    BigInt64Array.from([BigInt(clampedVoice)]),
    [1],
  );
  const speedTensor = new ort.Tensor(
    "float32",
    Float32Array.from([speed]),
    [1],
  );
  const pitchShiftTensor = new ort.Tensor(
    "float32",
    Float32Array.from([0]),
    [1],
  );
  const pitchRangeTensor = new ort.Tensor(
    "float32",
    Float32Array.from([1]),
    [1],
  );

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const count = chunk.ids.length;
    const tokensTensor = new ort.Tensor(
      "int64",
      BigInt64Array.from(chunk.ids.map(BigInt)),
      [1, count],
    );
    const stressTensor = new ort.Tensor(
      "int64",
      BigInt64Array.from(chunk.stress.map(BigInt)),
      [1, count],
    );

    const output = await session.run({
      tokens: tokensTensor,
      stress: stressTensor,
      voice: voiceTensor,
      speed: speedTensor,
      pitch_shift: pitchShiftTensor,
      pitch_range: pitchRangeTensor,
    });

    const raw = output.audio.data;
    if (raw.length > 0) {
      audioParts.push(new Float32Array(raw));
      if (i < chunks.length - 1) {
        audioParts.push(new Float32Array(pauseSamples));
      }
    }
  }

  if (audioParts.length === 0) {
    throw new Error("当前文本未能生成英文语音");
  }

  const totalLength = audioParts.reduce((sum, p) => sum + p.length, 0);
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const part of audioParts) {
    merged.set(part, offset);
    offset += part.length;
  }
  limitPeak(merged);

  reply({ type: "result", id, audio: merged, sampleRate }, [merged.buffer]);
}

globalThis.onmessage = (event: MessageEvent<TtsWorkerInboundMessage>) => {
  const data = event.data;
  if (data.type === "load") {
    const modelKind: TtsEnglishModel =
      data.config.engine === "voca-en" ? data.config.model : "micro";
    loadVocaEn(modelKind).catch((err: unknown) => {
      reply({
        type: "error",
        id: null,
        message: err instanceof Error ? err.message : String(err),
      });
    });
    return;
  }

  if (data.type === "synthesize") {
    synthesizeVocaEn(data.id, data.text, data.speed, data.voice).catch(
      (err: unknown) => {
        reply({
          type: "error",
          id: data.id,
          message: err instanceof Error ? err.message : String(err),
        });
      },
    );
  }
};
