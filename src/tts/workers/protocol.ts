import type { TtsChineseVoice, TtsEnglishModel } from "@/types";

export type TtsWorkerLoadConfig =
  | { engine: "mili-zh"; voice: TtsChineseVoice }
  | { engine: "voca-en"; model: TtsEnglishModel };

export type TtsWorkerInboundMessage =
  | { type: "load"; config: TtsWorkerLoadConfig }
  | {
      type: "synthesize";
      id: number;
      text: string;
      speed: number;
      voice?: number;
    };

export type TtsWorkerOutboundMessage =
  | { type: "progress"; progress: number; label: string }
  | { type: "ready" }
  | { type: "result"; id: number; audio: Float32Array; sampleRate: number }
  | { type: "error"; id: number | null; message: string };
