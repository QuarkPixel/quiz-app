import type {
  BankTtsSettings,
  GlobalTtsSettings,
  TtsChineseVoice,
  TtsEnglishModel,
  TtsLanguage,
  TtsProvider,
  TtsSettings,
} from "@/types";

export type {
  BankTtsSettings,
  GlobalTtsSettings,
  TtsChineseVoice,
  TtsEnglishModel,
  TtsLanguage,
  TtsProvider,
  TtsSettings,
};

/**
 * 端侧离线语音合成引擎实例键：
 * - `zh:suqing` / `zh:linxi` / `zh:luchuan`：mili-tts 中文音色
 * - `en:micro`：oddadmix/micro-voca-english 英文轻量模型（12.4 MB ONNX）
 * - `en:tiny`：oddadmix/tiny-voca-english 英文完整模型（21.4 MB ONNX）
 */
export type TtsEngineKey =
  "zh:suqing" | "zh:linxi" | "zh:luchuan" | "en:micro" | "en:tiny";

/** 运行时播放目标（包含端侧引擎与系统内置语音）。 */
export type TtsRuntimeTarget = TtsEngineKey | "system";

export interface TtsSynthesizeRequest {
  text: string;
  speed: number;
  /** 可选音色索引（英文 voca 系列支持 0–7，默认 2 = nf2 News F） */
  voice?: number;
}

export interface TtsSynthesizeResult {
  audio: Float32Array;
  sampleRate: number;
}

export type TtsProgressCallback = (progress: number, label: string) => void;

/**
 * 统一语音合成引擎接口。
 */
export interface TtsEngine {
  readonly key: TtsEngineKey;
  preload(onProgress?: TtsProgressCallback): Promise<void>;
  synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult>;
  dispose(): void;
}

/**
 * TTS 运行时显式状态机（判别联合）。
 */
export type TtsRuntimeStatus =
  | { kind: "idle" }
  | {
      kind: "loading";
      engine: TtsEngineKey;
      progress: number;
      label: string;
      requestId: string | null;
    }
  | {
      kind: "synthesizing";
      engine: TtsEngineKey;
      requestId: string;
    }
  | {
      kind: "playing";
      engine: TtsRuntimeTarget;
      requestId: string;
      /** 音频总时长（毫秒）；系统语音无法预知时长时省略 */
      durationMs?: number;
    }
  | {
      kind: "error";
      engine: TtsRuntimeTarget;
      message: string;
      requestId: string | null;
    };
