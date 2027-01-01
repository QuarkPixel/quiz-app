/**
 * 中文 TTS Worker（mili-tts：Rust/WASM + GGUF，支持苏晴 / 林溪 / 陆川音色）。
 *
 * 模型与 WASM 运行时均从外部静态源按需下载并持久化到浏览器 Cache API，
 * 首次加载约 11.9 MB（WASM 4.7 MB + yomi 2.0 MB + 双语底座 5.1 MB + 音色适配器 0.13 MB），
 * 之后离线秒开，不占用站点服务器带宽。
 */

import type { TtsChineseVoice } from "@/types";
import {
  MILI_CACHE_PREFIX,
  miliAllVoiceCacheKeys,
  miliCacheKeys,
  planMiliAssets,
} from "../miliManifest";
import {
  downloadCachedBytes,
  downloadCachedText,
  pruneCachedKeys,
} from "../cache";
import { LOCAL_ZH_VOICES } from "../calibration";
import type {
  TtsWorkerInboundMessage,
  TtsWorkerOutboundMessage,
} from "./protocol";

interface MiliSpeechOutput {
  audio(): Float32Array;
  durations(): Float32Array;
  free(): void;
}

interface MiliInstance {
  load_yomi(bytes: Uint8Array): void;
  /** 从 `reserve` 分配的缓冲区加载冻结双语底座。 */
  load_trunk(): void;
  /** 从 `reserve` 分配的缓冲区加载音色适配器并返回句柄。 */
  load_adapter(): number;
  sample_rate(): number;
  read(text: string): string;
  speak(
    symbols: string[],
    tones: Uint8Array,
    adapter: number,
    speed: number,
    pitchShift: number,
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
  default_speed?: number;
}

let mili: MiliInstance | null = null;
let adapterHandle = 0;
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

/** 把字节拷入 wasm 线性内存的保留缓冲区（随后由 load_* 读取）。 */
function copyIntoWasm(mod: MiliWasmModule, bytes: Uint8Array): void {
  const at = mod.reserve(bytes.length);
  new Uint8Array(mod.wasm_memory().buffer, at, bytes.length).set(bytes);
}

async function loadMiliZh(voiceId: TtsChineseVoice): Promise<void> {
  if (mili) {
    reply({ type: "ready" });
    return;
  }

  reply({ type: "progress", progress: 0.02, label: "准备下载中文语音模型" });
  const plan = planMiliAssets(voiceId);
  const key = (name: string): string => `${MILI_CACHE_PREFIX}${name}`;

  const totalBytes =
    plan.wasm.size + plan.yomi.size + plan.trunk.size + plan.voice.size;
  const loadedBytes = [0, 0, 0, 0];
  const report = (label: string): void => {
    const sum = loadedBytes.reduce((a, b) => a + b, 0);
    const progress = totalBytes > 0 ? Math.min(0.95, sum / totalBytes) : 0.5;
    reply({ type: "progress", progress, label });
  };

  const [wasmBytes, glueText, yomiBytes, trunkBytes, voiceBytes] =
    await Promise.all([
      downloadCachedBytes(key(plan.wasm.name), plan.wasm.urls, {
        expectedSize: plan.wasm.size,
        contentType: "application/wasm",
        onProgress: (loaded) => {
          loadedBytes[0] = loaded;
          report("下载中文语音引擎");
        },
      }),
      downloadCachedText(key(plan.glue.name), plan.glue.urls, {
        contentType: "text/javascript; charset=utf-8",
      }),
      downloadCachedBytes(key(plan.yomi.name), plan.yomi.urls, {
        expectedSize: plan.yomi.size,
        onProgress: (loaded) => {
          loadedBytes[1] = loaded;
          report("下载中文多音字模型");
        },
      }),
      downloadCachedBytes(key(plan.trunk.name), plan.trunk.urls, {
        expectedSize: plan.trunk.size,
        onProgress: (loaded) => {
          loadedBytes[2] = loaded;
          report("下载中英双语底座");
        },
      }),
      downloadCachedBytes(key(plan.voice.name), plan.voice.urls, {
        expectedSize: plan.voice.size,
        onProgress: (loaded) => {
          loadedBytes[3] = loaded;
          report(`下载${zhVoiceLabel(voiceId)}音色适配器`);
        },
      }),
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
  copyIntoWasm(mod, trunkBytes);
  instance.load_trunk();
  copyIntoWasm(mod, voiceBytes);
  const handle = instance.load_adapter();
  // 预热一次，减少首句合成延迟
  instance
    .speak(
      ["<bos>", "a", "<eos>"],
      new Uint8Array([0, 1, 0]),
      handle,
      0.98,
      0,
      0,
    )
    .free();

  mili = instance;
  adapterHandle = handle;
  sampleRate = instance.sample_rate();

  // 清理上游已下线的旧版本文件，避免缓存无限堆积（保留其他音色适配器）
  const keep = new Set([...miliCacheKeys(voiceId), ...miliAllVoiceCacheKeys()]);
  void pruneCachedKeys(MILI_CACHE_PREFIX, keep);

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
    const { symbols, tones, default_speed: defaultSpeed = 1 } = sentences[i];
    const speech = mili.speak(
      symbols,
      Uint8Array.from(tones),
      adapterHandle,
      Math.min(4, Math.max(0.25, speed * defaultSpeed)),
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
