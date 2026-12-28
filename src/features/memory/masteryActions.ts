import type {
  MemoryBankSettings,
  MemoryProgressMap,
  MemoryQuestion,
  MemoryRoundState,
  MemorySessionsState,
  MemoryStoredState,
  RuntimeState,
} from "@/types";
import { nextRev } from "@/lib/rev";
import {
  advanceReview,
  createReviewProgress,
  graduateDaysForSettings,
} from "./algorithm";
import {
  addReviewed,
  addTouched,
  appendQueue,
  clearReviewStreak,
  clearReviewTarget,
  dropFromQueue,
  queueOf,
  removeFailed,
  removeReviewed,
  removeTouched,
  runKindOf,
  type MemoryFlow,
} from "./flow";
import { markMemoryRoundMastered, memoryRoundRemaining } from "./round";
import { removeCardFromReviewSession } from "./session";
import {
  memorySectionOf,
  withProgress,
  withSyncedMasteredIds,
} from "./sessionStore";

export type MemoryActiveRunKind = "idle" | "learning" | "reviewing";

/**
 * 从已落盘的复习会话里剔掉一张卡（总览标熟 / 重学时同步清理复习待办）。
 */
export function removeCardFromSavedReview(
  savedSessions: MemorySessionsState | undefined,
  id: string,
): MemorySessionsState | undefined {
  const review = savedSessions?.review;
  if (!review) return savedSessions;
  return {
    ...savedSessions,
    review: removeCardFromReviewSession(review, id, nextRev(review.rev)),
  };
}

/**
 * 把指定集合里「学到一半」（`state: "learning"`）的卡退回「未学习」。
 */
export function resetMemoryLearningCards(
  base: RuntimeState,
  ids: ReadonlySet<string>,
  savedSessions: MemorySessionsState | undefined,
): MemoryStoredState {
  const current = base.memory?.progress ?? {};
  const progress: MemoryProgressMap = {};
  let changed = false;
  for (const [id, item] of Object.entries(current)) {
    if (item.state === "learning" && ids.has(id)) {
      changed = true;
      continue;
    }
    progress[id] = item;
  }
  if (!changed)
    return base.memory ?? memorySectionOf(base.memory, {}, savedSessions);
  return memorySectionOf(base.memory, { progress }, savedSessions);
}

/**
 * 推进单张复习卡的 FSRS 稳定性；达到毕业阈值后转为 `mastered`。
 */
export function advanceMemoryCardMastery(
  base: RuntimeState,
  id: string,
  now: number,
  memorySettings: MemoryBankSettings,
  savedSessions: MemorySessionsState | undefined,
): RuntimeState {
  const current = base.memory?.progress[id];
  const item = current ?? createReviewProgress(now);
  const graduateDays = graduateDaysForSettings(
    memorySettings.graduateReviews,
    memorySettings.targetRetention,
  );
  const next = advanceReview(
    item,
    graduateDays,
    now,
    memorySettings.targetRetention,
  );
  return {
    ...base,
    memory: withProgress(base, id, next, savedSessions),
    masteredIds:
      next.state === "mastered"
        ? [...new Set([...base.masteredIds, id])]
        : base.masteredIds,
  };
}

export interface MemoryMasterQuestionsInput {
  appState: RuntimeState;
  flow: MemoryFlow;
  round: MemoryRoundState | null;
  savedSessions: MemorySessionsState | undefined;
  questionsById: ReadonlyMap<string, MemoryQuestion>;
  run: MemoryActiveRunKind;
  currentQuestionId: string | null;
  ids: readonly string[];
}

export interface MemoryMasterQuestionsResult {
  appState: RuntimeState;
  flow: MemoryFlow;
  round: MemoryRoundState | null;
  savedSessions: MemorySessionsState | undefined;
  changed: boolean;
  wasCurrent: boolean;
}

/**
 * 批量（或单张）将卡片标为已掌握，一次性收敛进度、`masteredIds`、学习轮与复习会话。
 */
export function applyMemoryMasterQuestions(
  input: MemoryMasterQuestionsInput,
): MemoryMasterQuestionsResult {
  const { appState, questionsById, run, currentQuestionId, ids } = input;
  const progressMap = appState.memory?.progress ?? {};
  const validIds = [...new Set(ids)].filter((id) => questionsById.has(id));
  const targets = validIds.filter(
    (id) => progressMap[id]?.state !== "mastered",
  );
  if (targets.length === 0) {
    return {
      appState,
      flow: input.flow,
      round: input.round,
      savedSessions: input.savedSessions,
      changed: false,
      wasCurrent: false,
    };
  }

  const targetSet = new Set(targets);
  const wasCurrent =
    currentQuestionId !== null && targetSet.has(currentQuestionId);

  let flow = input.flow;
  let round = input.round;
  let savedSessions = input.savedSessions;
  let nextMemory = appState.memory;

  for (const id of targets) {
    const current = nextMemory?.progress[id];
    if (round) {
      round = markMemoryRoundMastered(round, id);
    }
    nextMemory = withProgress(
      { ...appState, memory: nextMemory },
      id,
      {
        state: "mastered",
        level: 0,
        streak: 0,
        nextDue: 0,
        lapses: current?.lapses ?? 0,
      },
      savedSessions,
    );

    const inRunQueue = queueOf(flow).includes(id);
    flow = dropFromQueue(flow, id);
    flow = removeFailed(flow, id);
    flow = clearReviewTarget(flow, id);
    flow = clearReviewStreak(flow, id);
    savedSessions = removeCardFromSavedReview(savedSessions, id);
    if (run === "reviewing" && inRunQueue) {
      flow = addReviewed(flow, id);
      flow = addTouched(flow, id);
    }
  }

  const nextState = withSyncedMasteredIds({
    ...appState,
    activePool: appState.activePool.filter((item) => !targetSet.has(item.id)),
    memory: nextMemory,
  });

  return {
    appState: nextState,
    flow,
    round,
    savedSessions,
    changed: true,
    wasCurrent,
  };
}

export interface MemoryUnmasterQuestionsInput {
  appState: RuntimeState;
  flow: MemoryFlow;
  round: MemoryRoundState | null;
  savedSessions: MemorySessionsState | undefined;
  questionsById: ReadonlyMap<string, MemoryQuestion>;
  currentQuestionId: string | null;
  ids: readonly string[];
}

export interface MemoryUnmasterQuestionsResult {
  appState: RuntimeState;
  flow: MemoryFlow;
  round: MemoryRoundState | null;
  savedSessions: MemorySessionsState | undefined;
  changed: boolean;
  wasCurrent: boolean;
}

/**
 * 批量将卡片重置回「未学习」，同步清理 `progress`、`masteredIds`、学习轮与复习会话残留。
 */
export function applyMemoryUnmasterQuestions(
  input: MemoryUnmasterQuestionsInput,
): MemoryUnmasterQuestionsResult {
  const { appState, questionsById, currentQuestionId, ids } = input;
  const validIds = [...new Set(ids)].filter((id) => questionsById.has(id));
  if (validIds.length === 0) {
    return {
      appState,
      flow: input.flow,
      round: input.round,
      savedSessions: input.savedSessions,
      changed: false,
      wasCurrent: false,
    };
  }

  const currentProgress = appState.memory?.progress ?? {};
  const targetSet = new Set(validIds);
  const hadAnyChange =
    validIds.some((id) =>
      Object.prototype.hasOwnProperty.call(currentProgress, id),
    ) || appState.masteredIds.some((id) => targetSet.has(id));
  if (!hadAnyChange) {
    return {
      appState,
      flow: input.flow,
      round: input.round,
      savedSessions: input.savedSessions,
      changed: false,
      wasCurrent: false,
    };
  }

  const nextProgress: MemoryProgressMap = {};
  for (const [id, item] of Object.entries(currentProgress)) {
    if (!targetSet.has(id)) {
      nextProgress[id] = item;
    }
  }

  let round = input.round;
  if (round) {
    const nextMasteredIds = round.masteredIds.filter(
      (id) => !targetSet.has(id),
    );
    if (nextMasteredIds.length !== round.masteredIds.length) {
      round = {
        ...round,
        masteredIds: nextMasteredIds,
      };
    }
  }

  const wasCurrent =
    currentQuestionId !== null && targetSet.has(currentQuestionId);

  let flow = input.flow;
  let savedSessions = input.savedSessions;
  const learningRemainingSet =
    runKindOf(flow) === "learning" && round
      ? new Set(memoryRoundRemaining(round))
      : null;
  for (const id of validIds) {
    if (learningRemainingSet?.has(id)) {
      if (!queueOf(flow).includes(id)) {
        flow = appendQueue(flow, [id]);
      }
    } else {
      flow = dropFromQueue(flow, id);
    }
    flow = removeFailed(flow, id);
    flow = removeReviewed(flow, id);
    flow = removeTouched(flow, id);
    flow = clearReviewTarget(flow, id);
    flow = clearReviewStreak(flow, id);
    savedSessions = removeCardFromSavedReview(savedSessions, id);
  }

  const nextState = withSyncedMasteredIds({
    ...appState,
    activePool: appState.activePool.filter((item) => !targetSet.has(item.id)),
    memory: memorySectionOf(
      appState.memory,
      { progress: nextProgress },
      savedSessions,
    ),
  });

  return {
    appState: nextState,
    flow,
    round,
    savedSessions,
    changed: true,
    wasCurrent,
  };
}
