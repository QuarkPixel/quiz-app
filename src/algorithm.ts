/**
 * 学习算法模块
 */

import type { Question, RuntimeState, ActivePoolItem, Stats } from "./types";
import { createActivePoolItem, filterQuestions } from "./store";
import { debugOn } from "./lib/debug";
import { nextRev } from "./lib/rev";

export interface WeightedPoolItem {
  id: string;
  weight: number;
  roundsSinceSelected: number;
}

function selectionWeight(
  roundsSinceSelected: number,
  poolSize: number,
): number {
  const cooldownRounds = poolSize * 0.6;
  const cappedRounds = Math.min(roundsSinceSelected, poolSize);
  const t = Math.max(
    0,
    Math.min(1, (cappedRounds - cooldownRounds) / (poolSize - cooldownRounds)),
  );
  return t * t;
}

function buildWeightedPool(
  activePool: ActivePoolItem[],
  currentRound: number,
  currentQuestionId?: string,
  sortForDebug = false,
): WeightedPoolItem[] {
  const poolSize = activePool.length;
  const result: WeightedPoolItem[] = [];

  for (let i = 0; i < poolSize; i += 1) {
    const item = activePool[i];
    if (item.id === currentQuestionId) continue;
    const roundsSinceSelected = currentRound - item.lastSelectedRound;
    result.push({
      id: item.id,
      roundsSinceSelected,
      weight: selectionWeight(roundsSinceSelected, poolSize),
    });
  }

  if (sortForDebug) {
    result.sort((a, b) => a.weight - b.weight);
  }

  return result;
}

function logWeightDistribution(
  weights: WeightedPoolItem[],
  currentRound: number,
): void {
  if (!debugOn()) return;

  console.groupCollapsed(
    "%cWeight Distribution %c(Round: %s)",
    "font-weight: bold;",
    "font-weight: normal; color: gray;",
    currentRound,
  );

  weights.forEach((q) => {
    const val = q.weight;
    const LENGTH = 20;
    const solidCount = Math.round(LENGTH * val);

    console.log(
      "%c%s %c%s%c%s %c| %c%s",
      "font-family: monospace; font-weight: bold; color: gray;",
      val.toFixed(3),
      "font-family: monospace; font-weight: bold;",
      "=".repeat(solidCount),
      "font-family: monospace; color: gray;",
      "·".repeat(LENGTH - solidCount),
      "font-family: monospace; color: gray;",
      "font-family: monospace;",
      q.id,
    );
  });

  console.groupEnd();
}

function selectOldestId(weights: WeightedPoolItem[]): string {
  return weights.reduce((best, item) =>
    item.roundsSinceSelected > best.roundsSinceSelected ? item : best,
  ).id;
}

export function selectWeightedId(
  weights: WeightedPoolItem[],
  random: () => number = Math.random,
): string | null {
  if (weights.length === 0) return null;

  const totalWeight = weights.reduce((sum, w) => sum + w.weight, 0);
  if (totalWeight <= 0) return selectOldestId(weights);

  let cursor = random() * totalWeight;
  for (const w of weights) {
    if (cursor < w.weight) return w.id;
    cursor -= w.weight;
  }

  return weights[weights.length - 1].id;
}

function takePendingIdsForPool(
  pendingIds: string[],
  count: number,
  isSequential: boolean,
): string[] {
  if (count <= 0) return [];

  if (isSequential) {
    return pendingIds.splice(0, count);
  }

  const selectedIds: string[] = [];
  const target = Math.min(count, pendingIds.length);
  for (let i = 0; i < target; i += 1) {
    const pickIndex = Math.floor(Math.random() * pendingIds.length);
    const lastIndex = pendingIds.length - 1;
    selectedIds.push(pendingIds[pickIndex]);
    if (pickIndex !== lastIndex) {
      pendingIds[pickIndex] = pendingIds[lastIndex];
    }
    pendingIds.pop();
  }

  return selectedIds;
}

/**
 * 获取统计信息
 */
export function getStats(questions: Question[], state: RuntimeState): Stats {
  const isAll = state.filterType === "all";
  const filtered = isAll
    ? questions
    : filterQuestions(questions, state.filterType);
  const questionIds = new Set<string>();
  for (let i = 0; i < questions.length; i += 1) {
    questionIds.add(questions[i].id);
  }
  const filteredIds = isAll ? questionIds : new Set<string>();
  if (!isAll) {
    for (let i = 0; i < filtered.length; i += 1) {
      filteredIds.add(filtered[i].id);
    }
  }

  let learning = 0;
  let carriedLearning = 0;
  for (let i = 0; i < state.activePool.length; i += 1) {
    const id = state.activePool[i].id;
    if (!questionIds.has(id)) continue;
    learning += 1;
    if (!isAll && !filteredIds.has(id)) {
      carriedLearning += 1;
    }
  }

  // 只统计当前筛选范围内的
  let mastered = 0;
  for (let i = 0; i < state.masteredIds.length; i += 1) {
    if (filteredIds.has(state.masteredIds[i])) {
      mastered += 1;
    }
  }
  const pending = state.pendingIds.length;
  const total = filtered.length + carriedLearning;

  return { mastered, learning, pending, total };
}

/**
 * 填充活动题目池
 */
export function fillActivePool(state: RuntimeState): RuntimeState {
  const newActivePool = [...state.activePool];
  const newPendingIds = [...state.pendingIds];

  const targetSize = state.settings.activePoolSize;
  // selectionMode 只决定新题从 pendingIds 进入活动池的顺序。
  // 进入活动池后，selectNextFromPool 始终使用同一套加权抽题逻辑。
  const isSequential = state.settings.selectionMode === "sequential";
  const selectedIds = takePendingIdsForPool(
    newPendingIds,
    targetSize - newActivePool.length,
    isSequential,
  );

  for (const selectedId of selectedIds) {
    newActivePool.push(createActivePoolItem(selectedId, state.currentRound));
  }

  return {
    ...state,
    activePool: newActivePool,
    pendingIds: newPendingIds,
  };
}

/**
 * 从活动池中选择下一道题目
 */
export function selectNextFromPool(
  questions: Question[],
  state: RuntimeState,
  currentQuestionId?: string,
): Question | null {
  if (state.activePool.length === 0) return null;

  const isDebug = debugOn();
  const weights = buildWeightedPool(
    state.activePool,
    state.currentRound,
    currentQuestionId,
    isDebug,
  );

  if (isDebug) {
    logWeightDistribution(weights, state.currentRound);
  }

  const selectedId = selectWeightedId(weights) ?? state.activePool[0].id;
  for (let i = 0; i < questions.length; i += 1) {
    if (questions[i].id === selectedId) return questions[i];
  }
  return null;
}

/**
 * 处理答题结果（不补池）
 *
 * 注意：这是内部步骤。绝大多数调用方应该用 `applyAnswer`，它把
 * processAnswer + fillActivePool 合并成原子的状态变迁，避免「调完
 * processAnswer 忘了调 fillActivePool 导致池少题」的隐性 bug。
 *
 * 仍然 export 是因为单元测试需要单独验证答题逻辑，以及非答题场景下
 * 复用「只更新轮次/streak」的语义（目前没有调用方需要这么做）。
 */
export function processAnswer(
  state: RuntimeState,
  questionId: string,
  isCorrect: boolean,
): RuntimeState {
  const newState: RuntimeState = {
    ...state,
    currentRound: state.currentRound + 1,
    activePool: [...state.activePool],
    masteredIds: [...state.masteredIds],
    masteredMistakes: { ...(state.masteredMistakes ?? {}) },
    pendingIds: [...state.pendingIds],
  };

  const itemIndex = newState.activePool.findIndex(
    (item) => item.id === questionId,
  );
  if (itemIndex === -1) return newState;

  const item = { ...newState.activePool[itemIndex] };
  item.hasBeenShown = true;
  item.lastSelectedRound = newState.currentRound;
  item.rev = nextRev(item.rev ?? 0);

  if (isCorrect) {
    item.consecutiveCorrect++;

    const requiredStreak = item.hasEverMistaken
      ? state.settings.correctStreakAfterMistake
      : state.settings.correctStreakToMaster;

    if (item.consecutiveCorrect >= requiredStreak) {
      // 掌握了：从活动池移除，加入已掌握
      newState.activePool.splice(itemIndex, 1);
      newState.masteredIds.push(questionId);
      newState.masteredMistakes[questionId] = item.hasEverMistaken;
    } else {
      newState.activePool[itemIndex] = item;
    }
  } else {
    // 答错：标记并清零
    item.hasEverMistaken = true;
    item.consecutiveCorrect = 0;
    newState.activePool[itemIndex] = item;
  }

  return newState;
}

/**
 * 答题状态变迁的原子化入口：处理答题结果并补足活动池。
 *
 * 调用方应统一用此函数而非 processAnswer + fillActivePool 两步调用，
 * 后者容易遗漏第二步导致池里少题。
 */
export function applyAnswer(
  state: RuntimeState,
  questionId: string,
  isCorrect: boolean,
): RuntimeState {
  return fillActivePool(processAnswer(state, questionId, isCorrect));
}

/**
 * 获取题目需要达到的正确次数
 */
export function getRequiredStreak(
  item: ActivePoolItem,
  state: Pick<RuntimeState, "settings">,
): number {
  return item.hasEverMistaken
    ? state.settings.correctStreakAfterMistake
    : state.settings.correctStreakToMaster;
}

/**
 * 随机打乱数组
 */
export function shuffle<T>(array: T[]): T[] {
  const result = [...array];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
