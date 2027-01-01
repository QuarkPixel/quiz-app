/**
 * mili-tts 固定版本资产清单（v0.3.x 双语底座 + 音色适配器架构）。
 *
 * 清单写死在应用里，不再下载上游 `files.json`：wasm / glue / 底座 / 适配器必须
 * 版本严格配套，上游一旦发版（文件名带内容哈希、旧文件下线）就会让「远程清单 +
 * 本地旧代码」错配。升级时整体替换本文件与 `public/tts/mili/` 下的 wasm / glue。
 *
 * 来源（零成本、国内可达）：
 * - wasm / glue（仅存在于上游 GitHub Pages 的 CI 构建产物）：随站点由 Vercel 同源托管，
 *   上游 GitHub Pages 作兜底；
 * - gguf（yomi / 底座 / 音色适配器，与 GitHub Pages 逐字节一致）：优先 hf-mirror.com，
 *   其次 huggingface.co，最后 GitHub Pages。
 */

import type { TtsChineseVoice } from "@/types";

export const MILI_CACHE_PREFIX = "mili-zh/";

const PAGES_BASE = "https://kevinzhow.github.io/mili-tts/bin/";
const HF_REPO = "kevinzhow/mili-tts";

export interface MiliAsset {
  /** 缓存键（同时是版本标识：内容变化则文件名变化）。 */
  name: string;
  size: number;
  /** 下载候选源，按优先级排列。 */
  urls: string[];
}

export interface MiliAssetPlan {
  wasm: MiliAsset;
  glue: MiliAsset;
  yomi: MiliAsset;
  trunk: MiliAsset;
  voice: MiliAsset;
}

function hfUrls(filePath: string): string[] {
  return [
    `https://hf-mirror.com/${HF_REPO}/resolve/main/${filePath}`,
    `https://huggingface.co/${HF_REPO}/resolve/main/${filePath}`,
  ];
}

/** 同源托管路径（基于 Vite `base`，Worker 内同样可用）。 */
function sameOriginUrl(name: string): string {
  const base = import.meta.env.BASE_URL ?? "/";
  return new URL(`${base}tts/mili/${name}`, globalThis.location.href).href;
}

/** wasm / glue：同源托管优先，上游 GitHub Pages 兜底（需在运行期构造，依赖 `location`）。 */
function hostedAsset(name: string, size: number): MiliAsset {
  return { name, size, urls: [sameOriginUrl(name), `${PAGES_BASE}${name}`] };
}

const GLUE = { name: "simd-ac2aa44211.js", size: 27286 };
const WASM_SIMD = { name: "simd-3eee8820b7.wasm", size: 4728439 };
const WASM_RELAXED = { name: "relaxed-54d00dc93f.wasm", size: 4731606 };

const YOMI: MiliAsset = {
  name: "yomi-fe32d8f5f5.gguf",
  size: 1969088,
  urls: [
    ...hfUrls("mili-yomi-zh/mili-yomi-zh-q4_1.gguf"),
    `${PAGES_BASE}yomi-fe32d8f5f5.gguf`,
  ],
};

const TRUNK: MiliAsset = {
  name: "trunk-7d906c8c84.gguf",
  size: 5067648,
  urls: [
    ...hfUrls("mili-tts-zh-en/mili-tts-zh-en-v0.3.0-trunk-pn1p0-q8_0.gguf"),
    `${PAGES_BASE}trunk-7d906c8c84.gguf`,
  ],
};

function voiceAsset(voice: TtsChineseVoice, hash: string): MiliAsset {
  const name = `${voice}-${hash}.film.gguf`;
  return {
    name,
    size: 128992,
    urls: [
      ...hfUrls(
        `mili-tts-zh-en/mili-tts-zh-en-v0.3.0-${voice}-pn1p0-q8_0.film.gguf`,
      ),
      `${PAGES_BASE}${name}`,
    ],
  };
}

const VOICES: Record<TtsChineseVoice, MiliAsset> = {
  suqing: voiceAsset("suqing", "0bda8bbb64"),
  linxi: voiceAsset("linxi", "7165b0314f"),
  luchuan: voiceAsset("luchuan", "6e58988e78"),
};

/** 浏览器是否支持 WebAssembly Relaxed SIMD（与 mili-tts 官方一致）。 */
export function supportsRelaxedSimd(): boolean {
  return (
    typeof WebAssembly !== "undefined" &&
    WebAssembly.validate(
      new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15,
        1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11,
      ]),
    )
  );
}

/** 一次完整加载某个音色所需的全部文件。 */
export function planMiliAssets(voiceId: TtsChineseVoice): MiliAssetPlan {
  const wasm = supportsRelaxedSimd() ? WASM_RELAXED : WASM_SIMD;
  return {
    wasm: hostedAsset(wasm.name, wasm.size),
    glue: hostedAsset(GLUE.name, GLUE.size),
    yomi: YOMI,
    trunk: TRUNK,
    voice: VOICES[voiceId],
  };
}

/** 某音色完整加载所需的全部缓存键（仅依赖文件名，不涉及运行环境）。 */
export function miliCacheKeys(voiceId: TtsChineseVoice): string[] {
  const wasm = supportsRelaxedSimd() ? WASM_RELAXED : WASM_SIMD;
  return [
    wasm.name,
    GLUE.name,
    YOMI.name,
    TRUNK.name,
    VOICES[voiceId].name,
  ].map((n) => `${MILI_CACHE_PREFIX}${n}`);
}

/** 全部音色适配器的缓存键（清理旧版本文件时保留）。 */
export function miliAllVoiceCacheKeys(): string[] {
  return Object.values(VOICES).map((a) => `${MILI_CACHE_PREFIX}${a.name}`);
}
