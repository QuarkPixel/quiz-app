import { isRecord } from "@/lib/utils";
import type {
  BankTtsSettings,
  ExamQuestion,
  GlobalTtsSettings,
  Question,
  TtsChineseVoice,
  TtsEnglishModel,
  TtsLanguage,
  TtsProvider,
} from "@/types";
import { DEFAULT_ENGLISH_VOICE_INDEX } from "./calibration";
import { expandSpeechText } from "./textExpand";
import type { TtsEngineKey } from "./types";

export const TTS_SPEED_BOUNDS = {
  min: 0.6,
  max: 1.6,
  step: 0.1,
  default: 1.0,
} as const;

export const TTS_VOLUME_BOUNDS = {
  min: 0,
  max: 1,
  step: 0.05,
  default: 1.0,
} as const;

function clampFloat(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  precision = 2,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(max, Math.max(min, value));
  const factor = 10 ** precision;
  return Math.round(clamped * factor) / factor;
}

/** 创建默认全局朗读设置（默认端侧模型、中文苏晴、英文 micro + nf2、1.0× 语速、100% 音量）。 */
export function createDefaultGlobalTtsSettings(): GlobalTtsSettings {
  return {
    provider: "local",
    chineseVoice: "suqing",
    englishModel: "micro",
    englishVoice: DEFAULT_ENGLISH_VOICE_INDEX,
    systemVoiceZh: "",
    systemVoiceEn: "",
    speed: TTS_SPEED_BOUNDS.default,
    volume: TTS_VOLUME_BOUNDS.default,
  };
}

/** 将任意输入净化为合法的 `GlobalTtsSettings`。 */
export function sanitizeGlobalTtsSettings(
  value: unknown,
  fallback: GlobalTtsSettings = createDefaultGlobalTtsSettings(),
): GlobalTtsSettings {
  const raw = isRecord(value) ? value : {};
  const provider: TtsProvider =
    raw.provider === "local" || raw.provider === "system"
      ? raw.provider
      : fallback.provider;
  const chineseVoice: TtsChineseVoice =
    raw.chineseVoice === "suqing" ||
    raw.chineseVoice === "linxi" ||
    raw.chineseVoice === "luchuan"
      ? raw.chineseVoice
      : fallback.chineseVoice;
  const englishModel: TtsEnglishModel =
    raw.englishModel === "micro" || raw.englishModel === "tiny"
      ? raw.englishModel
      : fallback.englishModel;
  const englishVoice =
    typeof raw.englishVoice === "number" &&
    Number.isInteger(raw.englishVoice) &&
    raw.englishVoice >= 0 &&
    raw.englishVoice <= 7
      ? raw.englishVoice
      : fallback.englishVoice;

  return {
    provider,
    chineseVoice,
    englishModel,
    englishVoice,
    systemVoiceZh:
      typeof raw.systemVoiceZh === "string"
        ? raw.systemVoiceZh
        : fallback.systemVoiceZh,
    systemVoiceEn:
      typeof raw.systemVoiceEn === "string"
        ? raw.systemVoiceEn
        : fallback.systemVoiceEn,
    speed: clampFloat(
      raw.speed,
      fallback.speed,
      TTS_SPEED_BOUNDS.min,
      TTS_SPEED_BOUNDS.max,
      2,
    ),
    volume: clampFloat(
      raw.volume,
      fallback.volume,
      TTS_VOLUME_BOUNDS.min,
      TTS_VOLUME_BOUNDS.max,
      2,
    ),
  };
}

/** 创建默认按题库朗读设置（默认关闭，不产生任何网络请求）。 */
export function createDefaultBankTtsSettings(): BankTtsSettings {
  return {
    enabled: false,
    language: "zh",
    autoRead: true,
  };
}

/** 将任意输入净化为合法的 `BankTtsSettings`。 */
export function sanitizeBankTtsSettings(
  value: unknown,
  fallback: BankTtsSettings = createDefaultBankTtsSettings(),
): BankTtsSettings {
  const raw = isRecord(value) ? value : {};
  const language: TtsLanguage =
    raw.language === "zh" || raw.language === "en"
      ? raw.language
      : fallback.language;

  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : fallback.enabled,
    language,
    autoRead:
      typeof raw.autoRead === "boolean" ? raw.autoRead : fallback.autoRead,
  };
}

/** 按题库设置默认值别名（与 `bankSettings.ts` 保持兼容）。 */
export const createDefaultTtsSettings = createDefaultBankTtsSettings;
export const sanitizeTtsSettings = sanitizeBankTtsSettings;

/** 根据语言与全局模型/音色偏好解析端侧引擎键。 */
export function resolveTtsEngineKey(
  language: TtsLanguage,
  options: Pick<GlobalTtsSettings, "chineseVoice" | "englishModel">,
): TtsEngineKey {
  if (language === "zh") {
    return `zh:${options.chineseVoice}`;
  }
  return options.englishModel === "tiny" ? "en:tiny" : "en:micro";
}

/**
 * 清理文本中的常见 Markdown 语法符号，保留纯朗读文本。
 */
export function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\r?\n+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** 面向具体语言的文本预处理（Markdown 清理 + 符号与英文词典缩写展开）。 */
export function normalizeSpeechText(
  rawText: string,
  language: TtsLanguage,
): string {
  const plain = stripMarkdownForSpeech(rawText);
  if (!plain) return "";
  return expandSpeechText(plain, language);
}

/**
 * 提取题目的「正确答案朗读文本」（同时覆盖记忆模式与刷题模式全部五种题型）。
 */
export function extractAnswerSpeechText(
  question: Question | ExamQuestion,
  language: TtsLanguage,
): string {
  switch (question.type) {
    case "memory":
      return normalizeSpeechText(
        typeof question.answer === "string" ? question.answer : "",
        language,
      );
    case "blank": {
      const items = Array.isArray(question.answer)
        ? (question.answer as string[])
        : typeof question.answer === "string"
          ? [question.answer]
          : [];
      const sep = language === "en" ? ", " : "，";
      return normalizeSpeechText(
        items
          .map((item) => String(item).trim())
          .filter(Boolean)
          .join(sep),
        language,
      );
    }
    case "single":
    case "multiple": {
      const indices = Array.isArray(question.answer)
        ? (question.answer as number[])
        : [];
      const options = question.options ?? [];
      const sep = language === "en" ? "; " : "；";
      const parts = indices
        .map((idx) => options[idx]?.text?.trim() ?? "")
        .filter(Boolean);
      return normalizeSpeechText(parts.join(sep), language);
    }
    case "judgment":
      // 判断题不参与朗读（不显示朗读按钮、不自动朗读）
      return "";
    case "subjective":
      // 主观题不参与自动朗读
      return "";
  }
}

/** 试听示例文本。 */
export function getTtsSampleText(language: TtsLanguage): string {
  return language === "en"
    ? "Practice makes perfect. Reading aloud is ready on your device."
    : "你好，本地语音朗读已准备就绪。";
}
