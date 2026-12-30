/**
 * 语音朗读子系统唯一对外出口。
 *
 * 严禁在此文件导出 `./engines/workerEngine` 或任何 Worker 文件，
 * 以确保端侧语音引擎保持纯按需懒加载、不进入首屏主包。
 */

export { appTts, type TtsSpeakOptions } from "./app.svelte";
export {
  deriveTtsControlState,
  toggleTtsWithErrorHandler,
  type TtsControlPayload,
  type TtsControlPhase,
  type TtsControlState,
} from "./control";
export {
  DEFAULT_ENGLISH_VOICE_INDEX,
  DEFAULT_TTS_CALIBRATION,
  LOCAL_EN_MODELS,
  LOCAL_EN_VOICES,
  LOCAL_ZH_VOICES,
  TTS_ENGINE_KEYS,
  mapEffectiveGain,
  mapEffectiveSpeed,
  type LocalEnModelSpec,
  type LocalEnVoiceOption,
  type LocalZhVoiceOption,
  type TtsEngineCalibration,
} from "./calibration";
export {
  formatSystemVoiceName,
  isSystemTtsSupported,
  listSystemVoices,
  resolveSystemVoice,
} from "./engines/systemTts";
export {
  TTS_SPEED_BOUNDS,
  TTS_VOLUME_BOUNDS,
  createDefaultBankTtsSettings,
  createDefaultGlobalTtsSettings,
  createDefaultTtsSettings,
  extractAnswerSpeechText,
  getTtsSampleText,
  normalizeSpeechText,
  resolveTtsEngineKey,
  sanitizeBankTtsSettings,
  sanitizeGlobalTtsSettings,
  sanitizeTtsSettings,
  stripMarkdownForSpeech,
} from "./settings";
export {
  SPEECH_ABBREVIATION_RULES,
  expandEnglishSpeechAbbreviations,
} from "./textExpand";
export type {
  BankTtsSettings,
  GlobalTtsSettings,
  TtsEngine,
  TtsEngineKey,
  TtsEnglishModel,
  TtsLanguage,
  TtsProgressCallback,
  TtsProvider,
  TtsRuntimeStatus,
  TtsRuntimeTarget,
  TtsSettings,
  TtsSynthesizeRequest,
  TtsSynthesizeResult,
} from "./types";
