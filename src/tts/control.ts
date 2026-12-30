/**
 * 朗读触发控件（`ToneSurface` / `TtsSpeakButton`）共用的状态派生与触发逻辑。
 *
 * 将「是否匹配当前请求」「阶段判定」「文案口径」与 `toggleSpeak` 报错回调收口到
 * 单一纯投影函数，避免多个组件各自维护平行条件与不一致的提示语。
 */

import { appTts } from "./app.svelte";
import type { TtsLanguage, TtsRuntimeStatus } from "./types";

export interface TtsControlPayload {
  text: string;
  language: TtsLanguage;
  requestId: string;
}

export type TtsControlPhase = "idle" | "loading" | "synthesizing" | "playing";

export interface TtsControlState {
  canPlay: boolean;
  phase: TtsControlPhase;
  isLoading: boolean;
  isSynthesizing: boolean;
  isPlaying: boolean;
  isBusy: boolean;
  /** 正在播放且引擎预估了总时长时返回毫秒数，否则为 `undefined` */
  durationMs: number | undefined;
  /** 统一状态文案；不可播或无有效请求时返回 `undefined` */
  label: string | undefined;
}

const IDLE_DISABLED_STATE: TtsControlState = {
  canPlay: false,
  phase: "idle",
  isLoading: false,
  isSynthesizing: false,
  isPlaying: false,
  isBusy: false,
  durationMs: undefined,
  label: undefined,
};

/**
 * 将全局 `TtsRuntimeStatus` 投影为单个朗读控件的交互态。
 */
export function deriveTtsControlState(
  status: TtsRuntimeStatus,
  requestId: string | null,
  canPlay: boolean,
): TtsControlState {
  if (!canPlay || !requestId) {
    return IDLE_DISABLED_STATE;
  }

  switch (status.kind) {
    case "loading":
      if (status.requestId === requestId) {
        return {
          canPlay: true,
          phase: "loading",
          isLoading: true,
          isSynthesizing: false,
          isPlaying: false,
          isBusy: true,
          durationMs: undefined,
          label: `${status.label} ${Math.round(status.progress * 100)}%`,
        };
      }
      break;
    case "synthesizing":
      if (status.requestId === requestId) {
        return {
          canPlay: true,
          phase: "synthesizing",
          isLoading: false,
          isSynthesizing: true,
          isPlaying: false,
          isBusy: true,
          durationMs: undefined,
          label: "正在生成音频",
        };
      }
      break;
    case "playing":
      if (status.requestId === requestId) {
        return {
          canPlay: true,
          phase: "playing",
          isLoading: false,
          isSynthesizing: false,
          isPlaying: true,
          isBusy: false,
          durationMs: status.durationMs,
          label: "停止朗读",
        };
      }
      break;
    case "idle":
    case "error":
      break;
  }

  return {
    canPlay: true,
    phase: "idle",
    isLoading: false,
    isSynthesizing: false,
    isPlaying: false,
    isBusy: false,
    durationMs: undefined,
    label: "点击朗读",
  };
}

/**
 * 切换朗读状态，并将引擎报错统一转发给调用方的错误回调。
 */
export function toggleTtsWithErrorHandler(
  payload: TtsControlPayload,
  onError: (message: string) => void,
): Promise<boolean> {
  return appTts.toggleSpeak(payload.text, payload.language, payload.requestId, {
    onError,
  });
}
