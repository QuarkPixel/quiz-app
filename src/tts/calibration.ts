import type { TtsChineseVoice, TtsEnglishModel } from "@/types";
import type { TtsEngineKey } from "./types";

/** 英文默认音色索引：`2` = `nf2`（News 女声）。 */
export const DEFAULT_ENGLISH_VOICE_INDEX = 2;

/** 全部端侧引擎键清单（单一真相来源）。 */
export const TTS_ENGINE_KEYS: readonly TtsEngineKey[] = [
  "zh:suqing",
  "zh:linxi",
  "zh:luchuan",
  "en:micro",
  "en:tiny",
];

export interface LocalEnModelSpec {
  id: TtsEnglishModel;
  shortLabel: string;
  label: string;
  totalSizeLabel: string;
}

/** 英文端侧模型规格展示元数据（含词典总下载体积，UI 与 Worker 进度文案同源）。 */
export const LOCAL_EN_MODELS: Record<TtsEnglishModel, LocalEnModelSpec> = {
  micro: {
    id: "micro",
    shortLabel: "精简",
    label: "精简版",
    totalSizeLabel: "16 MB",
  },
  tiny: {
    id: "tiny",
    shortLabel: "完整",
    label: "完整版",
    totalSizeLabel: "25 MB",
  },
};

export interface LocalZhVoiceOption {
  id: TtsChineseVoice;
  label: string;
  gender: "女声" | "男声";
}

export const LOCAL_ZH_VOICES: readonly LocalZhVoiceOption[] = [
  { id: "suqing", label: "苏晴", gender: "女声" },
  { id: "linxi", label: "林溪", gender: "女声" },
  { id: "luchuan", label: "陆川", gender: "男声" },
];

export interface LocalEnVoiceOption {
  index: number;
  code: string;
  style: string;
  gender: "女" | "男";
}

export const LOCAL_EN_VOICES: readonly LocalEnVoiceOption[] = [
  { index: 2, code: "nf2", style: "News", gender: "女" },
  { index: 0, code: "a000", style: "Assistant", gender: "女" },
  { index: 4, code: "sf1", style: "Story", gender: "女" },
  { index: 6, code: "pf4", style: "Promo", gender: "女" },
  { index: 1, code: "am6", style: "Assistant", gender: "男" },
  { index: 3, code: "nm2", style: "News", gender: "男" },
  { index: 5, code: "sm3", style: "Story", gender: "男" },
  { index: 7, code: "pm2", style: "Promo", gender: "男" },
];

/**
 * 各端侧语音引擎的基准映射参数（单一真相来源）。
 *
 * 用户在界面上看到的语速（默认 1.0×）与音量（默认 100%）在底层按引擎实测特性校准：
 * - 中文 `mili-tts`（苏晴 / 林溪 / 陆川）：1.00× 语速、1.00× 增益（活动语音 RMS -15.19 dBFS）；
 * - 英文 `micro-voca-english`（`nf2`）：0.90× 语速、2.51× 增益（+8.00 dB，原始 RMS -23.19 dBFS）；
 * - 英文 `tiny-voca-english`（`nf2`）：0.90× 语速、2.32× 增益（+7.32 dB，原始 RMS -22.51 dBFS）。
 */
export interface TtsEngineCalibration {
  /** 实际传给模型的速度 = UI 语速 × speedScale */
  speedScale: number;
  /** 实际播放增益 = UI 音量 × gainScale */
  gainScale: number;
}

export const DEFAULT_TTS_CALIBRATION: Record<
  TtsEngineKey,
  TtsEngineCalibration
> = {
  "zh:suqing": { speedScale: 1.0, gainScale: 1.0 },
  "zh:linxi": { speedScale: 1.0, gainScale: 1.0 },
  "zh:luchuan": { speedScale: 1.0, gainScale: 1.0 },
  "en:micro": { speedScale: 0.9, gainScale: 2.51 },
  "en:tiny": { speedScale: 0.9, gainScale: 2.32 },
};

/** 将 UI 语速按引擎基准倍率映射为模型实际语速，并限制在安全区间内。 */
export function mapEffectiveSpeed(
  uiSpeed: number,
  calibration: TtsEngineCalibration,
): number {
  const raw = uiSpeed * calibration.speedScale;
  return Math.round(Math.min(2.2, Math.max(0.4, raw)) * 100) / 100;
}

/** 将 UI 音量（0–1）按引擎增益倍率映射为 Web Audio 实际增益。 */
export function mapEffectiveGain(
  uiVolume: number,
  calibration: TtsEngineCalibration,
): number {
  const raw = Math.max(0, uiVolume) * calibration.gainScale;
  return Math.round(Math.min(3.0, Math.max(0, raw)) * 100) / 100;
}
