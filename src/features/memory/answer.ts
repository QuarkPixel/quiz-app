/**
 * 记忆模式自评（知道 / 模糊 / 忘记）的纯状态转移函数。
 *
 * 从 `MemorySession.svelte.ts` 拆出：不碰 `$state`、不写存储，只把一次自评
 * 映射成新的 `{ state, flow }`，便于独立推理与单测。
 */

import type { MemorySessionsState, RuntimeState } from "@/types";
import type { MemoryAnswerKind } from "@/quiz/types/memory/logic";
import {
  createLearningProgress,
  createReviewProgress,
  fuzzyReview,
  resetReview,
} from "./algorithm";
import {
  addFailed,
  addTouched,
  reviewOf,
  setReviewStreak,
  setReviewTarget,
  type MemoryFlow,
} from "./flow";
import { withProgress } from "./sessionStore";

export interface ApplyMemoryAnswerParams {
  run: "learning" | "reviewing";
  questionId: string;
  kind: MemoryAnswerKind;
  baseState: RuntimeState;
  flow: MemoryFlow;
  streakToLearn: number;
  requiredStreak: number;
  now: number;
  desiredRetention?: number;
  savedSessions: MemorySessionsState | undefined;
}

export interface ApplyMemoryAnswerResult {
  state: RuntimeState;
  flow: MemoryFlow;
}

/**
 * 把一次自评应用到 `RuntimeState` 与 `MemoryFlow`：
 * - 学习流：知道连对 +1（达门槛转复习中）；模糊连对不变；忘记连对清零且 `lapses + 1`。
 * - 复习流：知道累加本轮连对；模糊阶梯退一级且保留轮内连对；忘记阶梯归零且连对清零。
 */
export function applyMemoryAnswerTransition(
  params: ApplyMemoryAnswerParams,
): ApplyMemoryAnswerResult {
  const {
    run,
    questionId,
    kind,
    baseState,
    streakToLearn,
    requiredStreak,
    now,
    desiredRetention,
    savedSessions,
  } = params;
  let flow = params.flow;

  const current = baseState.memory?.progress[questionId];
  const knows = kind === "know";
  const fuzzy = kind === "fuzzy";

  // 保持 activePool 兼容投影与 progress 同步：知道 +1、模糊不变、忘记清零
  const activePool = baseState.activePool.map((item) =>
    item.id === questionId
      ? {
          ...item,
          consecutiveCorrect: knows
            ? item.consecutiveCorrect + 1
            : fuzzy
              ? item.consecutiveCorrect
              : 0,
          hasBeenShown: true,
        }
      : item,
  );

  if (run === "reviewing") {
    const item = current ?? createReviewProgress(now);

    if (kind === "fuzzy" || kind === "forget") {
      flow = setReviewTarget(flow, questionId, streakToLearn);
      flow = addFailed(flow, questionId);
      flow = addTouched(flow, questionId);
      // 模糊保持已有轮内连对不变；只有忘记才把连对清零
      if (kind === "forget") {
        flow = setReviewStreak(flow, questionId, 0);
      }
      const next =
        kind === "fuzzy"
          ? fuzzyReview(item, now, desiredRetention)
          : resetReview(item, now, 1, desiredRetention);
      return {
        flow,
        state: {
          ...baseState,
          activePool,
          memory: withProgress(
            baseState,
            questionId,
            {
              ...next,
              // 复习轮的连对在 `sessions.review.streaks`，不写进长期进度
              streak: 0,
            },
            savedSessions,
          ),
          currentRound: baseState.currentRound + 1,
        },
      };
    }

    const prevStreak = reviewOf(flow)?.streaks[questionId] ?? 0;
    flow = setReviewStreak(flow, questionId, prevStreak + 1);
    flow = addTouched(flow, questionId);
    return {
      flow,
      state: {
        ...baseState,
        activePool,
        currentRound: baseState.currentRound + 1,
      },
    };
  }

  // 学习流：知道 +1、模糊保持不变（学不会但也不退）、忘记清零
  const streak = knows
    ? (current?.streak ?? 0) + 1
    : fuzzy
      ? (current?.streak ?? 0)
      : 0;
  // `lapses` 是「累计答错次数」，只有「忘记」算；模糊不算答错、毕业时也不清零
  const lapses = (current?.lapses ?? 0) + (kind === "forget" ? 1 : 0);

  if (knows && streak >= requiredStreak) {
    return {
      flow,
      state: {
        ...baseState,
        activePool: activePool.filter((item) => item.id !== questionId),
        masteredIds: baseState.masteredIds,
        memory: withProgress(
          baseState,
          questionId,
          createReviewProgress(now, lapses),
          savedSessions,
        ),
        currentRound: baseState.currentRound + 1,
      },
    };
  }

  return {
    flow,
    state: {
      ...baseState,
      activePool,
      memory: withProgress(
        baseState,
        questionId,
        createLearningProgress(streak, lapses),
        savedSessions,
      ),
      currentRound: baseState.currentRound + 1,
    },
  };
}
