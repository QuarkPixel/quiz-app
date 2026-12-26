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
  setReviewPenalty,
  setReviewStreak,
  setReviewTarget,
  type MemoryFlow,
} from "./flow";
import { withProgress } from "./sessionStore";

/** 同一复习轮内降级严重度：`fuzzy` < `forget`。 */
const PENALTY_SEVERITY: Record<"fuzzy" | "forget", number> = {
  fuzzy: 1,
  forget: 2,
};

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
      const reviewBefore = reviewOf(flow);
      const existingPenalty = reviewBefore?.penalties?.[questionId];
      const alreadyFailedBefore =
        reviewBefore?.failed.includes(questionId) ?? false;
      const prevTarget = reviewBefore?.target[questionId] ?? 1;
      const prevStreak = reviewBefore?.streaks[questionId] ?? 0;

      // 模糊保留已有轮内连对：若中途调低了连对门槛，目标绝不低于「已有连对 + 1」或原目标，
      // 防止点「模糊」反而直接达标过关。
      const nextTarget =
        kind === "fuzzy"
          ? Math.max(prevTarget, streakToLearn, prevStreak + 1)
          : streakToLearn;
      flow = setReviewTarget(flow, questionId, nextTarget);
      flow = addFailed(flow, questionId);
      flow = addTouched(flow, questionId);
      // 模糊保持已有轮内连对不变；只有忘记才把连对清零
      if (kind === "forget") {
        flow = setReviewStreak(flow, questionId, 0);
      }

      // 同一复习轮内，每张卡的长期进度只按「最严重的一次自评」从入轮基准结算一次：
      // - 首次降级：记录入轮基准 `item` 并结算；
      // - 严重度升级（如 模糊 → 忘记）：改按入轮基准 `existingPenalty.base` 重算，替换而非叠加；
      // - 同级或更轻（如 忘记 → 忘记 / 模糊），或跨刷新恢复的已降级卡：不动长期进度，只做轮内重学。
      const shouldSettle =
        existingPenalty !== undefined
          ? PENALTY_SEVERITY[kind] > PENALTY_SEVERITY[existingPenalty.kind]
          : !alreadyFailedBefore;

      if (!shouldSettle) {
        return {
          flow,
          state: {
            ...baseState,
            activePool,
            currentRound: baseState.currentRound + 1,
          },
        };
      }

      const penaltyBase = existingPenalty?.base ?? item;
      flow = setReviewPenalty(flow, questionId, { kind, base: penaltyBase });
      const next =
        kind === "fuzzy"
          ? fuzzyReview(penaltyBase, now, desiredRetention)
          : resetReview(penaltyBase, now, 1, desiredRetention);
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
  // `lapses` 是「累计答错次数」，只有「忘记」算；模糊记录在 `fuzzy` 字段上，出池时用于分档
  const lapses = (current?.lapses ?? 0) + (kind === "forget" ? 1 : 0);
  const hadFuzzy = current?.fuzzy === true || fuzzy;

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
          createReviewProgress(now, lapses, { fuzzy: hadFuzzy }),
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
        createLearningProgress(streak, lapses, hadFuzzy),
        savedSessions,
      ),
      currentRound: baseState.currentRound + 1,
    },
  };
}
