import type { Question, RuntimeState } from "@/types";
import { fillActivePool } from "@/algorithm";
import { rebuildRuntimeState } from "@/features/quiz";

export interface MasterQuestionsResult {
  state: RuntimeState;
  newlyMastered: string[];
  newlyPooled: Question[];
}

export interface UnmasterQuestionsResult {
  state: RuntimeState;
  changed: boolean;
}

/**
 * 对比一次状态变迁前后的活动池，返回新进入活动池的题目列表。
 * 关闭 `notifyNewQuestionInPool` 时直接返回空数组。
 */
export function diffNewlyPooledQuestions(
  previousPoolIds: ReadonlySet<string>,
  nextPool: RuntimeState["activePool"],
  questions: readonly Question[],
  notifyEnabled: boolean,
): Question[] {
  if (!notifyEnabled) return [];
  const questionsById = new Map(questions.map((q) => [q.id, q]));
  return nextPool
    .filter((item) => !previousPoolIds.has(item.id))
    .map((item) => questionsById.get(item.id))
    .filter((q): q is Question => q !== undefined);
}

/**
 * 批量（或单题）将题目移入已掌握并补齐活动池。
 * 统一 `markAsMastered` / `markPreviewQuestionAsMastered` / `masterQuestions` 的状态转移逻辑。
 */
export function applyMasterQuestions(
  state: RuntimeState,
  questions: readonly Question[],
  ids: readonly string[],
): MasterQuestionsResult {
  const validIds = new Set(questions.map((q) => q.id));
  const uniqueTargets = [...new Set(ids)].filter((id) => validIds.has(id));
  if (uniqueTargets.length === 0) {
    return { state, newlyMastered: [], newlyPooled: [] };
  }

  const masteredSet = new Set(state.masteredIds);
  const newlyMastered = uniqueTargets.filter((id) => !masteredSet.has(id));
  if (newlyMastered.length === 0) {
    return { state, newlyMastered: [], newlyPooled: [] };
  }

  const targetSet = new Set(newlyMastered);
  const previousPoolIds = new Set(state.activePool.map((item) => item.id));
  const activeById = new Map(state.activePool.map((item) => [item.id, item]));
  const masteredMistakes = { ...state.masteredMistakes };

  for (const id of newlyMastered) {
    masteredMistakes[id] =
      activeById.get(id)?.hasEverMistaken ??
      state.masteredMistakes[id] ??
      false;
  }

  const nextState = fillActivePool({
    ...state,
    activePool: state.activePool.filter((item) => !targetSet.has(item.id)),
    masteredIds: [...state.masteredIds, ...newlyMastered],
    masteredMistakes,
    pendingIds: state.pendingIds.filter((id) => !targetSet.has(id)),
  });

  const newlyPooled = diffNewlyPooledQuestions(
    previousPoolIds,
    nextState.activePool,
    questions,
    state.settings.notifyNewQuestionInPool,
  );

  return { state: nextState, newlyMastered, newlyPooled };
}

/**
 * 批量（或单题）取消已掌握状态，清理错题标记与池内进度并重建活动池。
 */
export function applyUnmasterQuestions(
  state: RuntimeState,
  questions: Question[],
  ids: readonly string[],
): UnmasterQuestionsResult {
  const validIds = new Set(questions.map((q) => q.id));
  const targetSet = new Set(ids.filter((id) => validIds.has(id)));
  if (targetSet.size === 0) {
    return { state, changed: false };
  }

  const hadMastered = state.masteredIds.some((id) => targetSet.has(id));
  const hadMistakes = [...targetSet].some((id) =>
    Object.prototype.hasOwnProperty.call(state.masteredMistakes, id),
  );
  const hadActive = state.activePool.some((item) => targetSet.has(item.id));
  if (!hadMastered && !hadMistakes && !hadActive) {
    return { state, changed: false };
  }

  const masteredMistakes = { ...state.masteredMistakes };
  for (const id of targetSet) {
    delete masteredMistakes[id];
  }

  const cleared: RuntimeState = {
    ...state,
    masteredIds: state.masteredIds.filter((id) => !targetSet.has(id)),
    masteredMistakes,
    activePool: state.activePool.filter((item) => !targetSet.has(item.id)),
    pendingIds: state.pendingIds.filter((id) => !targetSet.has(id)),
  };

  const nextState = fillActivePool(
    rebuildRuntimeState(questions, cleared, state.filterType),
  );

  return { state: nextState, changed: true };
}
