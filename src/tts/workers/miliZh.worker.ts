/**
 * 中文 TTS Worker（mili-tts：Rust/WASM + GGUF，支持苏晴 / 林溪 / 陆川音色）。
 *
 * 模型与 WASM 运行时均从外部静态源按需下载并持久化到浏览器 Cache API，
 * 首次加载约 10.5 MB（WASM 3.4 MB + yomi 2.0 MB + 音色 Q8_0 5.1 MB），
 * 之后离线秒开，不占用站点服务器带宽。
 */

import type { TtsChineseVoice } from "@/types";
import {
  buildHfUrls,
  downloadCachedBytes,
  downloadCachedJson,
  downloadCachedText,
} from "../cache";
import { LOCAL_ZH_VOICES } from "../calibration";
import type {
  TtsWorkerInboundMessage,
  TtsWorkerOutboundMessage,
} from "./protocol";

const MILI_PAGES_BASE = "https://kevinzhow.github.io/mili-tts/";

interface MiliFileEntry {
  name: string;
  size: number;
}

interface MiliFilesManifest {
  yomi: MiliFileEntry;
  voices: Array<{
    voice: string;
    who: number;
    file: MiliFileEntry;
  }>;
  simd: { wasm: MiliFileEntry; glue: string };
  relaxed: { wasm: MiliFileEntry; glue: string };
}

interface MiliSpeechOutput {
  audio(): Float32Array;
  durations(): Float32Array;
  free(): void;
}

interface MiliInstance {
  load_yomi(bytes: Uint8Array): void;
  load_voice(): number;
  sample_rate(): number;
  read(text: string): string;
  speak(
    symbols: string[],
    tones: Uint8Array,
    place: number,
    who: number,
    speed: number,
    pitch: number,
    seed: number,
  ): MiliSpeechOutput;
}

interface MiliWasmModule {
  default(input: { module_or_path: Uint8Array }): Promise<unknown>;
  Mili: new () => MiliInstance;
  reserve(length: number): number;
  wasm_memory(): WebAssembly.Memory;
}

interface MiliSentence {
  symbols: string[];
  tones: number[];
}

// 检测浏览器是否支持 WebAssembly Relaxed SIMD（与 mili-tts 官方一致）
const SUPPORTS_RELAXED_SIMD =
  typeof WebAssembly !== "undefined" &&
  WebAssembly.validate(
    new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15,
      1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11,
    ]),
  );

let mili: MiliInstance | null = null;
let voicePlace = 0;
let voiceWho = 0;
let sampleRate = 24000;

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

function zhVoiceLabel(voiceId: TtsChineseVoice): string {
  return LOCAL_ZH_VOICES.find((v) => v.id === voiceId)?.label ?? voiceId;
}

async function loadMiliZh(voiceId: TtsChineseVoice): Promise<void> {
  if (mili) {
    reply({ type: "ready" });
    return;
  }

  reply({ type: "progress", progress: 0.02, label: "获取中文模型清单" });
  const manifest = await downloadCachedJson<MiliFilesManifest>(
    "mili-zh/files.json",
    [`${MILI_PAGES_BASE}files.json`],
  );

  const variant = SUPPORTS_RELAXED_SIMD ? manifest.relaxed : manifest.simd;
  const chosenVoice =
    manifest.voices.find((v) => v.voice === voiceId) ?? manifest.voices[0];
  if (!chosenVoice) {
    throw new Error("未在 mili-tts 清单中找到可用音色");
  }

  const totalBytes =
    variant.wasm.size + manifest.yomi.size + chosenVoice.file.size;
  const loadedBytes = [0, 0, 0];
  const report = (label: string): void => {
    const sum = loadedBytes[0] + loadedBytes[1] + loadedBytes[2];
    const progress = totalBytes > 0 ? Math.min(0.95, sum / totalBytes) : 0.5;
    reply({ type: "progress", progress, label });
  };

  const [wasmBytes, glueText, yomiBytes, voiceBytes] = await Promise.all([
    downloadCachedBytes(
      `mili-zh/${variant.wasm.name}`,
      [`${MILI_PAGES_BASE}${variant.wasm.name}`],
      {
        expectedSize: variant.wasm.size,
        contentType: "application/wasm",
        onProgress: (loaded) => {
          loadedBytes[0] = loaded;
          report("下载中文语音引擎");
        },
      },
    ),
    downloadCachedText(
      `mili-zh/${variant.glue}`,
      [`${MILI_PAGES_BASE}${variant.glue}`],
      { contentType: "text/javascript; charset=utf-8" },
    ),
    downloadCachedBytes(
      `mili-zh/${manifest.yomi.name}`,
      [
        `${MILI_PAGES_BASE}${manifest.yomi.name}`,
        ...buildHfUrls(
          "kevinzhow/mili-tts",
          "mili-yomi-zh/mili-yomi-zh-q4_1.gguf",
        ),
      ],
      {
        expectedSize: manifest.yomi.size,
        onProgress: (loaded) => {
          loadedBytes[1] = loaded;
          report("下载中文多音字模型");
        },
      },
    ),
    downloadCachedBytes(
      `mili-zh/${chosenVoice.file.name}`,
      [
        `${MILI_PAGES_BASE}${chosenVoice.file.name}`,
        ...buildHfUrls(
          "kevinzhow/mili-tts",
          `mili-tts-zh/mili-tts-zh-${chosenVoice.voice}-q8_0.gguf`,
        ),
      ],
      {
        expectedSize: chosenVoice.file.size,
        onProgress: (loaded) => {
          loadedBytes[2] = loaded;
          report(`下载${zhVoiceLabel(voiceId)}音色模型`);
        },
      },
    ),
  ]);

  reply({ type: "progress", progress: 0.97, label: "初始化中文语音引擎" });
  const glueUrl = URL.createObjectURL(
    new Blob([glueText], { type: "text/javascript" }),
  );
  let mod: MiliWasmModule;
  try {
    mod = (await import(/* @vite-ignore */ glueUrl)) as MiliWasmModule;
  } finally {
    URL.revokeObjectURL(glueUrl);
  }

  await mod.default({ module_or_path: wasmBytes });
  const instance = new mod.Mili();
  instance.load_yomi(yomiBytes);

  const offset = mod.reserve(voiceBytes.length);
  new Uint8Array(mod.wasm_memory().buffer, offset, voiceBytes.length).set(
    voiceBytes,
  );
  const place = instance.load_voice();
  // 预热一次，减少首句合成延迟
  instance
    .speak(
      ["<bos>", "a", "<eos>"],
      new Uint8Array([0, 1, 0]),
      place,
      0,
      1,
      0,
      0,
    )
    .free();

  mili = instance;
  voicePlace = place;
  voiceWho = chosenVoice.who;
  sampleRate = instance.sample_rate();

  reply({ type: "progress", progress: 1, label: "中文语音已就绪" });
  reply({ type: "ready" });
}

function synthesizeMiliZh(id: number, text: string, speed: number): void {
  if (!mili) {
    throw new Error("中文语音引擎尚未加载");
  }
  const sentences = JSON.parse(mili.read(text)) as MiliSentence[];
  if (!Array.isArray(sentences) || sentences.length === 0) {
    throw new Error("当前文本中没有可朗读的中文内容");
  }

  const chunks: Float32Array[] = [];
  const pauseSamples = Math.round(sampleRate * 0.12);

  for (let i = 0; i < sentences.length; i++) {
    const { symbols, tones } = sentences[i];
    const speech = mili.speak(
      symbols,
      Uint8Array.from(tones),
      voicePlace,
      voiceWho,
      speed,
      0,
      0,
    );
    const audio = speech.audio();
    speech.free();
    if (audio.length > 0) {
      chunks.push(audio);
      if (i < sentences.length - 1) {
        chunks.push(new Float32Array(pauseSamples));
      }
    }
  }

  if (chunks.length === 0) {
    throw new Error("当前文本未能生成中文语音");
  }

  const totalLength = chunks.reduce((sum, c) => sum + c.length, 0);
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  limitPeak(merged);

  reply({ type: "result", id, audio: merged, sampleRate }, [merged.buffer]);
}

globalThis.onmessage = (event: MessageEvent<TtsWorkerInboundMessage>) => {
  const data = event.data;
  if (data.type === "load") {
    const voiceId: TtsChineseVoice =
      data.config.engine === "mili-zh" ? data.config.voice : "suqing";
    loadMiliZh(voiceId).catch((err: unknown) => {
      reply({
        type: "error",
        id: null,
        message: err instanceof Error ? err.message : String(err),
      });
    });
    return;
  }

  if (data.type === "synthesize") {
    try {
      synthesizeMiliZh(data.id, data.text, data.speed);
    } catch (err: unknown) {
      reply({
        type: "error",
        id: data.id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
