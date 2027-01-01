import {
  applyAnswer,
  fillActivePool,
  getRequiredStreak,
  getStats,
  selectNextFromPool,
  shuffle,
} from "@/algorithm";
import {
  computeLearningSegments,
  type LearningSegment,
} from "./learningProgress";
import {
  buildRuntimeState,
  filterQuestions,
  getActivePoolItem,
  loadStoredState,
  resetStoredState,
  saveState,
  shouldRequeueActivePoolItem,
} from "@/store";
import type {
  Question,
  QuestionType,
  RuntimeState,
  StoredState,
} from "@/types";
import { normalizeFilterType } from "./filters";
import { sanitizeBankSettings } from "@/bankSettings";

export type FilterChangeActivePoolPolicy = "keep-shown" | "clear-active-pool";

export {
  applyAnswer,
  computeLearningSegments,
  fillActivePool,
  getActivePoolItem,
  getRequiredStreak,
  getStats,
  saveState,
  selectNextFromPool,
  shuffle,
};
export type { LearningSegment };

export function hasShownActivePoolOutsideFilter(
  questions: Question[],
  state: RuntimeState,
  filterType: QuestionType | "all",
): boolean {
  if (filterType === "all") return false;

  const filteredIds = new Set(
    filterQuestions(questions, filterType).map((question) => question.id),
  );

  return state.activePool.some(
    (item) => !shouldRequeueActivePoolItem(item) && !filteredIds.has(item.id),
  );
}

export function loadRuntimeState(
  questions: Question[],
  hash: string,
): RuntimeState {
  const storedState = loadStoredState(hash);
  storedState.filterType = normalizeFilterType(
    storedState.filterType,
    questions,
  );
  storedState.settings = sanitizeBankSettings(storedState.settings);
  return buildRuntimeState(questions, storedState);
}

/** 将 RuntimeState 投影为完整的 StoredState，带编译期字段完整性护栏。 */
export function toStoredStateLike(runtimeState: RuntimeState): StoredState {
  return {
    masteredIds: runtimeState.masteredIds,
    masteredMistakes: runtimeState.masteredMistakes,
    activePool: runtimeState.activePool,
    currentRound: runtimeState.currentRound,
    filterType: runtimeState.filterType,
    settings: runtimeState.settings,
    ui: runtimeState.ui,
    // 屏上会话、重置墓碑、记忆与考试状态都要原样保留：
    // 漏掉 `quizSession` 会让改设置后刷新变成换题；
    // 漏掉 `resetRev` 会让重置在下次同步时被旧进度复活；
    // 漏掉 `memory` / `exam` 会丢失对应模式进度。
    quizSession: runtimeState.quizSession,
    resetRev: runtimeState.resetRev,
    memory: runtimeState.memory,
    exam: runtimeState.exam,
  } satisfies Record<keyof StoredState, unknown>;
}

export function rebuildRuntimeState(
  questions: Question[],
  state: RuntimeState,
  filterType: QuestionType | "all",
): RuntimeState {
  return buildRuntimeState(questions, {
    ...toStoredStateLike(state),
    filterType: normalizeFilterType(filterType, questions),
  });
}

export function rebuildRuntimeStateForFilterChange(
  questions: Question[],
  state: RuntimeState,
  filterType: QuestionType | "all",
  activePoolPolicy: FilterChangeActivePoolPolicy,
): RuntimeState {
  const activePool =
    activePoolPolicy === "clear-active-pool"
      ? []
      : state.activePool.filter((item) => !shouldRequeueActivePoolItem(item));

  return buildRuntimeState(questions, {
    ...toStoredStateLike(state),
    activePool,
    filterType,
  });
}

export function createResetRuntimeState(
  questions: Question[],
  hash: string,
): RuntimeState {
  const resetState = resetStoredState(hash);
  resetState.filterType = normalizeFilterType(resetState.filterType, questions);
  resetState.settings = sanitizeBankSettings(resetState.settings);
  return buildRuntimeState(questions, resetState);
}
