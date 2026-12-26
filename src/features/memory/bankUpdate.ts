import type {
  MemoryQuestion,
  MemoryRoundState,
  MemorySessionsState,
  RuntimeState,
} from "@/types";
import { buildRuntimeState } from "@/store";
import {
  cardIdOf,
  patchReview,
  queueOf,
  replaceQueue,
  reviewOf,
  type MemoryFlow,
} from "./flow";
import { memoryRoundRemaining } from "./round";
import { filterReviewFields, normalizeSessions } from "./session";
import { appendUniqueIds, reconcileMemoryRound } from "./roundActions";
import { buildSessions, memorySectionOf } from "./sessionStore";
import type { MemoryActiveRunKind } from "./masteryActions";

export type MemoryBankUpdateAction =
  | "save"
  | "select-next"
  | "finish-session"
  | "complete-round";

export interface MemoryBankUpdateResult {
  appState: RuntimeState;
  savedSessions: MemorySessionsState | undefined;
  round: MemoryRoundState | null;
  flow: MemoryFlow;
  action: MemoryBankUpdateAction;
  /** 学习轮原地更新时需要重新同步 `activePool` 与学习轮 */
  needsPoolSync: boolean;
}

/**
 * 记忆题库原地更新（增删改卡 / 云同步拉取）后的纯状态收敛。
 * 同时在 `idle` 态下按 `validIds` 剪枝已删卡片，防止 `savedSessions` 与 `round` 残留失效 ID。
 */
export function reconcileMemoryBankUpdate(params: {
  questions: MemoryQuestion[];
  appState: RuntimeState;
  flow: MemoryFlow;
  run: MemoryActiveRunKind;
}): MemoryBankUpdateResult {
  const { questions, run } = params;
  const validIds = new Set(questions.map((q) => q.id));

  let appState = buildRuntimeState(questions, params.appState);
  const prunedSessions = normalizeSessions(appState.memory?.sessions, validIds);
  if (appState.memory) {
    appState = {
      ...appState,
      memory: memorySectionOf(appState.memory, {}, prunedSessions),
    };
  }

  let savedSessions = prunedSessions;
  let round: MemoryRoundState | null = savedSessions?.learning?.round ?? null;
  let flow = params.flow;
  let roundCompleted = false;
  let completedSnapshot: MemoryRoundState | null = null;

  if (round && appState.memory) {
    const previousRound = round;
    const pendingSettleId =
      run === "learning" && flow.card?.kind === "answered"
        ? flow.card.id
        : savedSessions?.learning?.answered
          ? savedSessions.learning.currentId
          : null;
    const reconciled = reconcileMemoryRound({
      round: previousRound,
      questions,
      progress: appState.memory.progress,
      roundTarget: appState.memory.settings.roundTarget,
      lockRoundPool: appState.memory.settings.lockRoundPool,
      selectionMode: appState.settings.selectionMode,
      pendingSettleId,
    });
    round = reconciled.round;
    roundCompleted = reconciled.completed;
    if (roundCompleted) {
      const done = previousRound.masteredIds.length;
      completedSnapshot = {
        ...previousRound,
        goal: Math.max(1, done),
      };
    }
    if (round) {
      const remaining = memoryRoundRemaining(round);
      const remainingSet = new Set(remaining);
      if (savedSessions?.learning) {
        const nextLearning = {
          ...savedSessions.learning,
          round,
          queue: appendUniqueIds(
            savedSessions.learning.queue.filter((id) => remainingSet.has(id)),
            remaining,
          ),
        };
        savedSessions = buildSessions(nextLearning, savedSessions.review);
      }
      if (run === "learning") {
        flow = replaceQueue(
          flow,
          appendUniqueIds(
            queueOf(flow).filter((id) => remainingSet.has(id)),
            remaining,
          ),
        );
      }
    } else if (savedSessions?.learning) {
      savedSessions = buildSessions(undefined, savedSessions.review);
    }
    appState = {
      ...appState,
      memory: memorySectionOf(appState.memory, {}, savedSessions),
    };
  }

  if (run === "learning") {
    if (roundCompleted && completedSnapshot) {
      return {
        appState,
        savedSessions,
        round: completedSnapshot,
        flow,
        action: "complete-round",
        needsPoolSync: false,
      };
    }
    if (!round) {
      return {
        appState,
        savedSessions,
        round: null,
        flow,
        action: "finish-session",
        needsPoolSync: false,
      };
    }
    const currentId = cardIdOf(flow);
    const needsSelectNext =
      currentId === null ||
      !validIds.has(currentId) ||
      !queueOf(flow).includes(currentId);
    return {
      appState,
      savedSessions,
      round,
      flow,
      action: needsSelectNext ? "select-next" : "save",
      needsPoolSync: true,
    };
  }

  if (run === "reviewing") {
    const review = reviewOf(flow);
    if (review) {
      const nextQueue = queueOf(flow).filter((id) => validIds.has(id));
      const filtered = filterReviewFields(
        {
          targets: review.target,
          failed: review.failed,
          streaks: review.streaks,
          penalties: review.penalties,
        },
        (id) => validIds.has(id),
      );
      flow = patchReview(flow, {
        target: filtered.targets,
        reviewed: review.reviewed.filter((id) => validIds.has(id)),
        touched: review.touched.filter((id) => validIds.has(id)),
        failed: filtered.failed,
        streaks: filtered.streaks,
        penalties: filtered.penalties,
      });
      flow = replaceQueue(flow, nextQueue);
      const currentId = cardIdOf(flow);
      if (currentId === null || !validIds.has(currentId)) {
        return {
          appState,
          savedSessions,
          round,
          flow,
          action: nextQueue.length === 0 ? "finish-session" : "select-next",
          needsPoolSync: false,
        };
      }
    }
  }

  return {
    appState,
    savedSessions,
    round,
    flow,
    action: "save",
    needsPoolSync: false,
  };
}
