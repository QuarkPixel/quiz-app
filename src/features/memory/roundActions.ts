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
  memoryRoundRemaining,
  pruneMemoryRound,
} from "./round";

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
): { round: MemoryRoundState | null; appState: RuntimeState } {
  const round = currentRound
    ? pruneMemoryRound(currentRound, isLearnable)
    : null;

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
