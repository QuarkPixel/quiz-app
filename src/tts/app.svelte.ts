/**
 * 应用级 TTS 懒加载门面与状态机（`appTts`）。
 *
 * - 全局参数（语音引擎、英文模型规格、语速、音量）统一从 `globalSettingsStore.value.tts` 读取；
 * - 题库级只传 `language`（中文 / 英文）；
 * - 严禁在此文件静态导入 `./engines/workerEngine` 或 Worker：保持首屏主包零开销；
 * - 支持端侧离线模型（Cache API 持久缓存 + 内存 LRU 音频缓存）与系统内置语音（Web Speech API）双引擎。
 */

import { globalSettingsStore } from "@/features/globalSettings.svelte";
import type {
  BankTtsSettings,
  ExamQuestion,
  GlobalTtsSettings,
  Question,
  TtsLanguage,
} from "@/types";
import { deleteCachedTtsEngine, hasCachedTtsEngine } from "./cache";
import {
  DEFAULT_TTS_CALIBRATION,
  TTS_ENGINE_KEYS,
  mapEffectiveGain,
  mapEffectiveSpeed,
} from "./calibration";
import {
  isSystemTtsSupported,
  speakWithSystemTts,
  stopSystemTts,
} from "./engines/systemTts";
import { TtsAudioPlayer } from "./player";
import {
  extractAnswerSpeechText,
  normalizeSpeechText,
  resolveTtsEngineKey,
} from "./settings";
import type {
  TtsEngine,
  TtsEngineKey,
  TtsRuntimeStatus,
  TtsSynthesizeResult,
} from "./types";

const MAX_AUDIO_CACHE_ENTRIES = 100;

interface CachedAudio {
  audio: Float32Array;
  sampleRate: number;
}

export interface TtsSpeakOptions {
  /** 可选覆盖全局设置（主要用于测试或试听指定配置）。 */
  globalTts?: GlobalTtsSettings;
  /** 可选错误回调（如弹出全局 Toast）。 */
  onError?: (message: string) => void;
}

class AppTtsController {
  status = $state<TtsRuntimeStatus>({ kind: "idle" });
  /** 各端侧引擎是否已在本地 Cache API 中完成缓存（打开全局设置时自动刷新）。 */
  cachedEngines = $state<Record<TtsEngineKey, boolean>>({
    "zh:suqing": false,
    "zh:linxi": false,
    "zh:luchuan": false,
    "en:micro": false,
    "en:tiny": false,
  });
  /** 是否已完成至少一次本地 Cache API 状态检测。 */
  cacheStatusLoaded = $state(false);

  private engines = new Map<TtsEngineKey, TtsEngine>();
  private readyEngines = new Set<TtsEngineKey>();
  private audioCache = new Map<string, CachedAudio>();
  private player = new TtsAudioPlayer();
  private activeToken = 0;
  private activeEngineKey: TtsEngineKey = "zh:suqing";
  private cacheInitStarted = false;

  constructor() {
    // 浏览器环境启动时异步探测一次 Cache API，确保答题页首次进入就能准确判断按钮可见性
    if (typeof window !== "undefined") {
      this.ensureCacheStatus();
    }
  }

  ensureCacheStatus(): void {
    if (this.cacheInitStarted) return;
    this.cacheInitStarted = true;
    void this.refreshCacheStatus();
  }

  private async getOrCreateEngine(key: TtsEngineKey): Promise<TtsEngine> {
    const existing = this.engines.get(key);
    if (existing) return existing;
    const { createTtsEngine } = await import("./engines/workerEngine");
    const again = this.engines.get(key);
    if (again) return again;
    const created = createTtsEngine(key);
    this.engines.set(key, created);
    return created;
  }

  /**
   * 引擎加载失败后的统一恢复：丢弃 Worker 实例与就绪标记；
   * `purgeCache` 时一并清除可能已损坏的本地缓存，使界面回到「可重新下载」状态。
   */
  private async recoverFromLoadFailure(
    key: TtsEngineKey,
    purgeCache: boolean,
  ): Promise<void> {
    this.engines.get(key)?.dispose();
    this.engines.delete(key);
    this.readyEngines.delete(key);
    if (purgeCache) {
      await deleteCachedTtsEngine(key);
      this.cachedEngines[key] = false;
    }
  }

  private getCachedAudio(cacheKey: string): CachedAudio | null {
    const hit = this.audioCache.get(cacheKey);
    if (!hit) return null;
    this.audioCache.delete(cacheKey);
    this.audioCache.set(cacheKey, hit);
    return hit;
  }

  private setCachedAudio(cacheKey: string, value: CachedAudio): void {
    if (this.audioCache.has(cacheKey)) {
      this.audioCache.delete(cacheKey);
    } else if (this.audioCache.size >= MAX_AUDIO_CACHE_ENTRIES) {
      const oldestKey = this.audioCache.keys().next().value;
      if (oldestKey !== undefined) this.audioCache.delete(oldestKey);
    }
    this.audioCache.set(cacheKey, value);
  }

  /** 检查浏览器 Cache API，刷新各端侧模型的本地缓存状态。 */
  async refreshCacheStatus(): Promise<void> {
    const results = await Promise.all(
      TTS_ENGINE_KEYS.map(async (key) => [
        key,
        this.readyEngines.has(key) || (await hasCachedTtsEngine(key)),
      ]),
    );
    this.cachedEngines = Object.fromEntries(results) as Record<
      TtsEngineKey,
      boolean
    >;
    this.cacheStatusLoaded = true;
  }

  /** 判断指定语言与模型/音色偏好对应的端侧模型是否已下载（内存就绪或本地已缓存）。 */
  isModelDownloaded(
    language: TtsLanguage,
    modelPrefs: Pick<GlobalTtsSettings, "chineseVoice" | "englishModel">,
  ): boolean {
    const key = resolveTtsEngineKey(language, modelPrefs);
    return this.readyEngines.has(key) || this.cachedEngines[key];
  }

  /** 判断指定语言在当前全局引擎配置下是否具备直接播放条件（用于控制播放按钮显隐与自动朗读）。 */
  canPlay(language: TtsLanguage): boolean {
    const globalTts = globalSettingsStore.value.tts;
    if (globalTts.provider === "system") return isSystemTtsSupported();
    return this.isModelDownloaded(language, globalTts);
  }

  /** 判断当前题库设置 + 全局引擎配置下是否具备直接朗读条件。 */
  isBankPlayable(bankTts: BankTtsSettings | null | undefined): boolean {
    return Boolean(bankTts?.enabled && this.canPlay(bankTts.language));
  }

  /**
   * 所有朗读按钮与自动朗读共用的唯一题目级显隐与文本判定入口。
   * 仅当题库开启朗读、对应引擎可播且题目存在可朗读答案文本时返回 `{ text, language }`，否则返回 `null`。
   */
  resolveSpeakable(
    question: Question | ExamQuestion | null | undefined,
    bankTts: BankTtsSettings | null | undefined,
  ): { text: string; language: TtsLanguage } | null {
    if (!question || !bankTts || !this.isBankPlayable(bankTts)) return null;
    const text = extractAnswerSpeechText(question, bankTts.language);
    return text ? { text, language: bankTts.language } : null;
  }

  /**
   * 任意单段文本的朗读判定入口（总览点击选项 / 答案文本朗读共用同一可播条件）。
   */
  resolveTextSpeakable(
    rawText: string,
    bankTts: BankTtsSettings | null | undefined,
  ): { text: string; language: TtsLanguage } | null {
    if (!bankTts || !this.isBankPlayable(bankTts)) return null;
    const text = normalizeSpeechText(rawText, bankTts.language);
    return text ? { text, language: bankTts.language } : null;
  }

  /** 实时更新当前播放音量（端侧模型自动叠加当前引擎的实测响度补偿）。 */
  setVolume(volume: number, engineKey?: TtsEngineKey): void {
    const key = engineKey ?? this.activeEngineKey;
    this.player.setVolume(
      mapEffectiveGain(volume, DEFAULT_TTS_CALIBRATION[key]),
    );
  }

  /** 立即停止当前朗读并取消尚未完成的合成回放。 */
  stop(): void {
    this.activeToken += 1;
    this.player.stop();
    stopSystemTts();
    if (this.status.kind !== "idle") {
      this.status = { kind: "idle" };
    }
  }

  /** 显式下载并初始化指定端侧模型（不播放声音）。 */
  async downloadModel(
    language: TtsLanguage,
    modelPrefs: Pick<GlobalTtsSettings, "chineseVoice" | "englishModel">,
    options?: Pick<TtsSpeakOptions, "onError">,
  ): Promise<boolean> {
    const key = resolveTtsEngineKey(language, modelPrefs);
    if (this.readyEngines.has(key)) {
      this.cachedEngines[key] = true;
      return true;
    }

    const token = ++this.activeToken;
    this.player.stop();
    stopSystemTts();
    this.status = {
      kind: "loading",
      engine: key,
      progress: 0,
      label: "准备下载语音模型",
      requestId: null,
    };

    try {
      const engine = await this.getOrCreateEngine(key);
      await engine.preload((progress, label) => {
        if (this.activeToken !== token) return;
        this.status = {
          kind: "loading",
          engine: key,
          progress,
          label,
          requestId: null,
        };
      });
      this.readyEngines.add(key);
      this.cachedEngines[key] = true;
      if (this.activeToken === token) {
        this.status = { kind: "idle" };
      }
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // 下载中途失败可能留下不完整资产：重置实例，缓存是否完整交给 `hasCachedTtsEngine` 判定
      await this.recoverFromLoadFailure(key, false);
      this.cachedEngines[key] = await hasCachedTtsEngine(key);
      if (this.activeToken === token) {
        this.status = {
          kind: "error",
          engine: key,
          message,
          requestId: null,
        };
      }
      options?.onError?.(message);
      return false;
    }
  }

  /**
   * 朗读指定文本。自动读取全局设置中的引擎类型、英文模型规格、语速与音量。
   */
  async speak(
    rawText: string,
    language: TtsLanguage,
    requestId: string,
    options?: TtsSpeakOptions,
  ): Promise<boolean> {
    const text = normalizeSpeechText(rawText, language);
    if (!text) return false;

    const globalTts = options?.globalTts ?? globalSettingsStore.value.tts;
    const token = ++this.activeToken;
    this.player.stop();
    stopSystemTts();

    // ── 分支 A：系统内置语音（Web Speech API，无需下载模型） ──
    if (globalTts.provider === "system") {
      try {
        this.status = { kind: "playing", engine: "system", requestId };
        const preferredVoiceUri =
          language === "zh" ? globalTts.systemVoiceZh : globalTts.systemVoiceEn;
        await speakWithSystemTts(
          text,
          language,
          globalTts.speed,
          globalTts.volume,
          preferredVoiceUri,
        );
        if (this.activeToken === token) {
          this.status = { kind: "idle" };
        }
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (this.activeToken === token) {
          this.status = {
            kind: "error",
            engine: "system",
            message,
            requestId,
          };
        }
        options?.onError?.(message);
        return false;
      }
    }

    // ── 分支 B：本地端侧 AI 模型（mili-tts / voca-english） ──
    const key = resolveTtsEngineKey(language, globalTts);
    this.activeEngineKey = key;
    const cal = DEFAULT_TTS_CALIBRATION[key];
    const effectiveSpeed = mapEffectiveSpeed(globalTts.speed, cal);
    const effectiveGain = mapEffectiveGain(globalTts.volume, cal);
    const voice = language === "en" ? globalTts.englishVoice : 0;
    const cacheKey = `${key}|v${voice}|${effectiveSpeed.toFixed(2)}|${text}`;

    try {
      let result: TtsSynthesizeResult | null = this.getCachedAudio(cacheKey);

      if (!result) {
        if (!this.readyEngines.has(key)) {
          // 播放路径严禁静默触发网络下载：未在本地缓存时直接提示并中止
          const cachedOnDisk =
            this.cachedEngines[key] || (await hasCachedTtsEngine(key));
          if (this.activeToken !== token) return false;
          if (!cachedOnDisk) {
            this.cachedEngines[key] = false;
            this.status = { kind: "idle" };
            return false;
          }
          this.cachedEngines[key] = true;

          const engine = await this.getOrCreateEngine(key);
          this.status = {
            kind: "loading",
            engine: key,
            progress: 0,
            label: "从本地缓存加载模型",
            requestId,
          };
          await engine.preload((progress, label) => {
            if (this.activeToken !== token) return;
            this.status = {
              kind: "loading",
              engine: key,
              progress,
              label,
              requestId,
            };
          });
          this.readyEngines.add(key);
        }

        if (this.activeToken !== token) return false;

        const engine = await this.getOrCreateEngine(key);
        this.status = {
          kind: "synthesizing",
          engine: key,
          requestId,
        };
        result = await engine.synthesize({
          text,
          speed: effectiveSpeed,
          voice,
        });
        this.setCachedAudio(cacheKey, result);
      }

      if (this.activeToken !== token) return false;

      const durationMs =
        result.sampleRate > 0
          ? Math.max(
              200,
              Math.round((result.audio.length / result.sampleRate) * 1000),
            )
          : undefined;

      this.status = {
        kind: "playing",
        engine: key,
        requestId,
        durationMs,
      };
      await this.player.play(result.audio, result.sampleRate, effectiveGain);

      if (this.activeToken === token) {
        this.status = { kind: "idle" };
      }
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // 已判定「缓存存在」却仍初始化失败 = 缓存损坏：清除后界面恢复下载入口
      if (!this.readyEngines.has(key)) {
        await this.recoverFromLoadFailure(key, true);
      }
      if (this.activeToken === token) {
        this.status = {
          kind: "error",
          engine: key,
          message,
          requestId,
        };
      }
      options?.onError?.(message);
      return false;
    }
  }

  /** 点播按钮便捷方法：同一请求正在播/加载时点击则停止，否则开始朗读。 */
  async toggleSpeak(
    rawText: string,
    language: TtsLanguage,
    requestId: string,
    options?: TtsSpeakOptions,
  ): Promise<boolean> {
    if (
      (this.status.kind === "playing" ||
        this.status.kind === "synthesizing" ||
        this.status.kind === "loading") &&
      this.status.requestId === requestId
    ) {
      this.stop();
      return false;
    }
    return await this.speak(rawText, language, requestId, options);
  }

  /** 释放所有已加载引擎与音频上下文（主要用于测试清理）。 */
  dispose(): void {
    this.stop();
    for (const engine of this.engines.values()) {
      engine.dispose();
    }
    this.engines.clear();
    this.readyEngines.clear();
    this.audioCache.clear();
    this.player.dispose();
  }
}

export const appTts = new AppTtsController();
