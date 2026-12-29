/**
 * 系统内置语音回落引擎（浏览器原生 Web Speech API）。
 *
 * 零模型下载、自动支持中英文，支持枚举当前设备已安装的系统音色并优先选用常见女声。
 */

import type { TtsLanguage } from "@/types";

/** 常见跨平台清晰女声名称关键词（按优先级排序，仅在未手动指定时作为优选启发）。 */
const PREFERRED_FEMALE_HINTS: Record<TtsLanguage, readonly string[]> = {
  zh: [
    "tingting",
    "ting-ting",
    "xiaoxiao",
    "xiaoyi",
    "meijia",
    "sinji",
    "lili",
  ],
  en: [
    "samantha",
    "aria",
    "jenny",
    "ava",
    "allison",
    "karen",
    "zira",
    "victoria",
    "emma",
    "google us english",
  ],
};

export function isSystemTtsSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

function matchesLanguage(
  voice: SpeechSynthesisVoice,
  language: TtsLanguage,
): boolean {
  const lang = voice.lang.toLowerCase().replace(/_/g, "-");
  return language === "zh" ? lang.startsWith("zh") : lang.startsWith("en");
}

function languagePriority(
  voice: SpeechSynthesisVoice,
  language: TtsLanguage,
): number {
  const lang = voice.lang.toLowerCase().replace(/_/g, "-");
  if (language === "zh") {
    if (lang === "zh-cn" || lang === "zh-hans" || lang === "zh-hans-cn")
      return 0;
    if (lang.startsWith("zh-cn")) return 1;
    return 2;
  }
  if (lang === "en-us") return 0;
  if (lang === "en-gb") return 1;
  return 2;
}

/** 列出当前设备可用于指定语言的系统音色（本地优选、主变体优先）。 */
export function listSystemVoices(
  language: TtsLanguage,
): SpeechSynthesisVoice[] {
  if (!isSystemTtsSupported()) return [];
  const all = window.speechSynthesis.getVoices();
  return all
    .filter((v) => matchesLanguage(v, language))
    .sort((a, b) => {
      const langDiff =
        languagePriority(a, language) - languagePriority(b, language);
      if (langDiff !== 0) return langDiff;
      if (a.localService !== b.localService) return a.localService ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

/** 解析最终生效的系统音色：优先匹配手动指定的 `voiceURI`，否则优先清晰女声与默认语种。 */
export function resolveSystemVoice(
  language: TtsLanguage,
  preferredVoiceUri?: string,
): SpeechSynthesisVoice | null {
  const candidates = listSystemVoices(language);
  if (candidates.length === 0) return null;

  if (preferredVoiceUri) {
    const exact = candidates.find(
      (v) => v.voiceURI === preferredVoiceUri || v.name === preferredVoiceUri,
    );
    if (exact) return exact;
  }

  const hints = PREFERRED_FEMALE_HINTS[language];
  for (const hint of hints) {
    const hit = candidates.find((v) => v.name.toLowerCase().includes(hint));
    if (hit) return hit;
  }

  return candidates[0] ?? null;
}

/** 精简系统音色展示名（去除冗长的语言括号后缀，便于紧凑卡片展示）。 */
export function formatSystemVoiceName(voice: SpeechSynthesisVoice): string {
  return (
    voice.name
      .replace(/\s*\([^)]*\)\s*/g, " ")
      .replace(/\s*-\s*(English|Chinese|Mandarin).*$/i, "")
      .replace(/^Microsoft\s+/i, "")
      .replace(/\s+Online\s*\(Natural\)?/i, "")
      .replace(/\s{2,}/g, " ")
      .trim() || voice.name
  );
}

export function stopSystemTts(): void {
  if (!isSystemTtsSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
}

export function speakWithSystemTts(
  text: string,
  language: TtsLanguage,
  speed: number,
  volume: number,
  preferredVoiceUri?: string,
): Promise<void> {
  if (!isSystemTtsSupported()) {
    return Promise.reject(new Error("当前浏览器不支持系统内置语音"));
  }

  stopSystemTts();

  return new Promise<void>((resolve, reject) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language === "zh" ? "zh-CN" : "en-US";
    utterance.rate = Math.min(2, Math.max(0.5, speed));
    utterance.volume = Math.min(1, Math.max(0, volume));

    const matched = resolveSystemVoice(language, preferredVoiceUri);
    if (matched) utterance.voice = matched;

    utterance.onend = () => resolve();
    utterance.onerror = (event) => {
      if (event.error === "canceled" || event.error === "interrupted") {
        resolve();
        return;
      }
      reject(new Error(`系统语音播放失败：${event.error || "未知错误"}`));
    };

    window.speechSynthesis.speak(utterance);
  });
}
