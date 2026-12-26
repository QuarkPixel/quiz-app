import type {
  MemoryProgressMap,
  MemoryQuestion,
  MemoryRoundState,
  RuntimeState,
} from "@/types";
import { shuffle } from "@/features/quiz";
import { appendQueue, type MemoryFlow } from "./flow";
import {
  addMemoryRoundCards,
  memoryRoundDone,
  memoryRoundRemaining,
  normalizeMemoryRound,
  pruneMemoryRound,
} from "./round";

export interface ReconcileMemoryRoundResult {
  /** 对齐后的学习轮；无法继续或已达标时为 `null`。 */
  round: MemoryRoundState | null;
  /** 本次为对齐目标而新补入 `cardIds` 的卡片 ID。 */
  addedIds: string[];
  /** 是否因已掌握数达到对齐后的目标而直接完成本轮。 */
  completed: boolean;
}

/**
 * 将进行中的学习轮与当前题库、`progress` 及 `roundTarget` 设置对齐：
 *
 * 1. 先按有效题库与可学状态剪枝（已掌握的卡只要仍在题库里就保留）；
 * 2. 将 `goal` 对齐到 `min(roundTarget, 已掌握 + 题库当前可学数)`，
 *    避免题库扩容、更新或修改 `roundTarget` 后旧轮次长期卡在过期的小分母（如 `0 / 1`）；
 * 3. 若对齐后 `已掌握 >= desiredGoal`，标记 `completed: true` 交由调用方收尾；
 * 4. 否则若池内剩余未学卡不足，按 `selectionMode` 从题库补齐新卡。
 */
export function reconcileMemoryRound(params: {
  round: MemoryRoundState | null;
  questions: readonly { id: string }[];
  progress: Readonly<MemoryProgressMap>;
  roundTarget: number;
  lockRoundPool: boolean;
  selectionMode: "random" | "sequential";
  /** 当前停在答案页、待点「下一题」结算的卡片 ID（学习流 `answered === true`）。 */
  pendingSettleId?: string | null;
}): ReconcileMemoryRoundResult {
  const {
    round,
    questions,
    progress,
    roundTarget,
    lockRoundPool,
    selectionMode,
    pendingSettleId,
  } = params;
  if (!round) return { round: null, addedIds: [], completed: false };

  const validIds = new Set(questions.map((q) => q.id));
  const isLearnable = (id: string): boolean => {
    if (!validIds.has(id)) return false;
    const item = progress[id];
    return item === undefined || item.state === "learning";
  };
  const hasPendingSettle =
    pendingSettleId != null && validIds.has(pendingSettleId);
  const keepInRound = (id: string): boolean =>
    isLearnable(id) || (hasPendingSettle && id === pendingSettleId);

  const normalized = normalizeMemoryRound(round, validIds);
  const pruned = normalized ? pruneMemoryRound(normalized, keepInRound) : null;
  if (!pruned) return { round: null, addedIds: [], completed: false };

  const done = memoryRoundDone(pruned);
  const learnableQuestions = questions.filter((q) => isLearnable(q.id));
  // 已转入 reviewing 但尚未点「下一题」结算的当前卡仍属于本轮待结算名额
  const pendingSettleCount =
    hasPendingSettle &&
    pruned.cardIds.includes(pendingSettleId) &&
    !pruned.masteredIds.includes(pendingSettleId) &&
    !isLearnable(pendingSettleId)
      ? 1
      : 0;
  const availableLearnable = learnableQuestions.length + pendingSettleCount;
  const maxAchievable = done + availableLearnable;
  if (maxAchievable === 0) {
    return { round: null, addedIds: [], completed: false };
  }

  const wanted = Number.isFinite(roundTarget)
    ? Math.max(1, Math.floor(roundTarget))
    : pruned.goal;
  const desiredGoal = Math.min(wanted, maxAchievable);

  if (done >= desiredGoal) {
    return { round: null, addedIds: [], completed: true };
  }

  const remaining = memoryRoundRemaining(pruned);
  const targetRemaining = lockRoundPool
    ? Math.min(desiredGoal - done, availableLearnable)
    : Math.min(desiredGoal, availableLearnable);

  let nextCardIds = pruned.cardIds;
  let addedIds: string[] = [];

  if (remaining.length < targetRemaining) {
    const exclude = new Set(pruned.cardIds);
    const candidates = learnableQuestions.filter((q) => !exclude.has(q.id));
    const ordered =
      selectionMode === "sequential" ? candidates : shuffle(candidates);
    addedIds = ordered
      .slice(0, targetRemaining - remaining.length)
      .map((q) => q.id);
    if (addedIds.length > 0) {
      nextCardIds = [...pruned.cardIds, ...addedIds];
    }
  }

  const nextGoal = Math.min(desiredGoal, nextCardIds.length);
  if (nextGoal === pruned.goal && addedIds.length === 0) {
    return { round: pruned, addedIds: [], completed: false };
  }

  return {
    round: {
      goal: nextGoal,
      cardIds: nextCardIds,
      masteredIds: pruned.masteredIds,
      answers: pruned.answers,
    },
    addedIds,
    completed: false,
  };
}

/** 将新补入的卡片追加到落盘队列末尾（去重，保序）。 */
export function appendUniqueIds(
  queue: readonly string[],
  addedIds: readonly string[],
): string[] {
  if (addedIds.length === 0) return [...queue];
  const seen = new Set(queue);
  const next = [...queue];
  for (const id of addedIds) {
    if (!seen.has(id)) {
      seen.add(id);
      next.push(id);
    }
  }
  return next;
}

/**
 * 筛选还能进学习轮池子的候选卡，按题库 `selectionMode` 排序。
 */
export function pickMemoryPoolCandidates(
  questions: readonly MemoryQuestion[],
  exclude: ReadonlySet<string>,
  isLearnable: (id: string) => boolean,
  selectionMode: "random" | "sequential",
): MemoryQuestion[] {
  const candidates = questions.filter(
    (q) => !exclude.has(q.id) && isLearnable(q.id),
  );
  return selectionMode === "sequential" ? candidates : shuffle(candidates);
}

/**
 * 把 `activePool` 按当前学习轮重建：`activePool = round.cardIds - round.masteredIds`。
 * 保留池子里已有的 `consecutiveCorrect` / `hasBeenShown`；新进入的卡按 `progress.streak` 起头。
 */
export function syncMemoryPoolToRound(
  appState: RuntimeState,
  currentRound: MemoryRoundState | null,
  progress: Readonly<MemoryProgressMap>,
  isLearnable: (id: string) => boolean,
  pendingSettleId?: string | null,
): { round: MemoryRoundState | null; appState: RuntimeState } {
  const keep =
    pendingSettleId != null
      ? (id: string) => isLearnable(id) || id === pendingSettleId
      : isLearnable;
  const round = currentRound ? pruneMemoryRound(currentRound, keep) : null;

  if (!round) {
    return {
      round: null,
      appState:
        appState.activePool.length > 0
          ? { ...appState, activePool: [] }
          : appState,
    };
  }

  const existing = new Map(appState.activePool.map((item) => [item.id, item]));
  const activePool = memoryRoundRemaining(round).map((id) => {
    const previous = existing.get(id);
    if (previous) return previous;
    return {
      id,
      consecutiveCorrect: progress[id]?.streak ?? 0,
      hasEverMistaken: false,
      hasBeenShown: false,
      lastSelectedRound: 0,
    };
  });

  return {
    round,
    appState: { ...appState, activePool },
  };
}

/**
 * 在「每掌握一题就补一题」（`lockRoundPool === false`）模式下往学习轮与队列补卡。
 */
export function refillMemoryRound(params: {
  round: MemoryRoundState | null;
  flow: MemoryFlow;
  lockRoundPool: boolean;
  pickCandidates: (exclude: ReadonlySet<string>) => MemoryQuestion[];
}): { round: MemoryRoundState | null; flow: MemoryFlow } {
  const { round, flow, lockRoundPool, pickCandidates } = params;
  if (!round || lockRoundPool) return { round, flow };

  const room = round.goal - memoryRoundRemaining(round).length;
  if (room <= 0) return { round, flow };

  const picked = pickCandidates(new Set(round.cardIds)).slice(0, room);
  if (picked.length === 0) return { round, flow };

  const pickedIds = picked.map((q) => q.id);
  return {
    round: addMemoryRoundCards(round, pickedIds),
    flow: appendQueue(flow, shuffle(pickedIds)),
  };
}
