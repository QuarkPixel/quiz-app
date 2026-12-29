/**
 * 记忆模式会话测试共享辅助：`makeSession`、`answer`、`answerKind` 与固定时钟常量。
 */

import { flushSync } from "svelte";
import { MemorySession } from "@/features/memory/MemorySession.svelte";
import { createReviewProgress, studyDay } from "@/features/memory/algorithm";
import { MEMORY_ANSWER_CODE } from "@/quiz/types/memory/logic";
import {
  GlobalSettingsStore,
  globalSettingsStore,
} from "@/features/globalSettings.svelte";
import {
  FIXED_NOW,
  makeMemoryBank,
  makeMemoryQuestion,
  makeStoredState,
} from "./fixtures";
import { createDefaultTtsSettings } from "@/tts/settings";
import type { MemoryBank } from "@/source/types";
import type { MemoryQuestion, StoredState } from "@/types";

export const BASE_TIME = FIXED_NOW;

export function mq(id: string): MemoryQuestion {
  return makeMemoryQuestion(id);
}

/** 造一张在 `now` 当天到期的复习卡。 */
export function dueCard(now = BASE_TIME) {
  return {
    ...createReviewProgress(now),
    nextDue: studyDay(now),
  };
}

export function makeBank(ids: string[], id = "memory_test_hash"): MemoryBank {
  return makeMemoryBank(ids, id);
}

export function emptyState(): StoredState {
  return makeStoredState({
    settings: {
      activePoolSize: 25,
      correctStreakToMaster: 3,
      correctStreakAfterMistake: 4,
      selectionMode: "random",
      notifyNewQuestionInPool: false,
      autoSubmitOnSelection: false,
      autoNextOnCorrect: false,
      retryBlankOnWrong: false,
      tts: createDefaultTtsSettings(),
    },
    ui: { progressFocused: false, showPool: false },
  });
}

/** 新建一个 session；now 固定成给定时间。 */
export function makeSession(
  ids: string[],
  options: {
    now?: number;
    hash?: string;
    now2?: () => number;
    toast?: (title: string, description?: string, variant?: string) => void;
    store?: GlobalSettingsStore;
  } = {},
): MemorySession {
  const fixedNow = options.now ?? BASE_TIME;
  return new MemorySession(
    makeBank(ids, options.hash),
    {
      flash: () => {},
      toast: options.toast ?? (() => {}),
    },
    options.store ?? globalSettingsStore,
    { now: options.now2 ?? (() => fixedNow) },
  );
}

/** 走一道卡：自评（1=知道 / 0=忘记）+ 提交 + 下一题。 */
export function answer(session: MemorySession, knows: boolean): void {
  answerKind(session, knows ? "know" : "forget");
}

/** 走一道卡：三选自评（知道 / 模糊 / 忘记）+ 提交 + 下一题。 */
export function answerKind(
  session: MemorySession,
  kind: "know" | "fuzzy" | "forget",
): void {
  session.selectedAnswers = [MEMORY_ANSWER_CODE[kind]];
  session.submit();
  flushSync();
  session.advanceQuestionFlow();
  flushSync();
}
