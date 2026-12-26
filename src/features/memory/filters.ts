/**
 * 记忆模式总览的筛选与排序逻辑（纯函数）。
 *
 * - 筛选：`learning` 覆盖完整四态（未学习 / 学习中 / 复习中 / 已掌握），多选，空集 = 全部；
 *   搜索由 `searchTerm` 单独承载（匹配编号、题干、答案）。
 * - 排序：`id`（按题号自然序，默认）、`nextDue`（按下次复习时间）、`mastery`（按掌握程度），
 *   均支持升序 / 降序。
 */

import type { MemoryProgress } from "@/types";
import { effectiveStability } from "./algorithm";
import type { MemorySchedule } from "./schedule";
import {
  memoryLearningStatusOf,
  type MemoryLearningStatus,
} from "./status";

export type { MemoryLearningStatus };

export type MemorySortKey = "id" | "nextDue" | "mastery";
export type SortDirection = "asc" | "desc";

export interface MemoryFilterState {
  learning: Set<MemoryLearningStatus>;
}

export interface MemorySortState {
  key: MemorySortKey;
  direction: SortDirection;
}

export function createMemoryFilterState(): MemoryFilterState {
  return { learning: new Set() };
}

export function createMemorySortState(): MemorySortState {
  return { key: "id", direction: "asc" };
}

/** 一道卡片的状态归类（完整四态）。 */
export function learningStatusOf(
  item: MemoryProgress | undefined,
  inActiveRound = false,
): MemoryLearningStatus {
  return memoryLearningStatusOf(item, inActiveRound);
}

/** 判断一道卡片是否落在筛选范围内。 */
export function matchesMemoryFilter(options: {
  filter: MemoryFilterState;
  searchTerm: string;
  item: MemoryProgress | undefined;
  inActiveRound?: boolean;
  id: string;
  question: string;
  answer: string;
}): boolean {
  const {
    filter,
    searchTerm,
    item,
    inActiveRound = false,
    id,
    question,
    answer,
  } = options;

  if (filter.learning.size > 0) {
    const status = learningStatusOf(item, inActiveRound);
    if (!filter.learning.has(status)) return false;
  }

  const term = searchTerm.trim().toLowerCase();
  if (!term) return true;
  return (
    id.toLowerCase().includes(term) ||
    question.toLowerCase().includes(term) ||
    answer.toLowerCase().includes(term)
  );
}

/** 题号自然序比较（如 m2 排在 m10 前面）。 */
export function compareQuestionId(a: string, b: string): number {
  const cmp = a.localeCompare(b, undefined, {
    numeric: true,
    sensitivity: "base",
  });
  if (cmp !== 0) return cmp;
  return a < b ? -1 : a > b ? 1 : 0;
}

const MASTERY_STAGE_RANK: Record<MemoryLearningStatus, number> = {
  unlearned: 0,
  learning: 1,
  reviewing: 2,
  mastered: 3,
};

function compareMastery(
  a: SortableMemoryRow,
  b: SortableMemoryRow,
): number {
  const statusA = learningStatusOf(a.item, a.inActiveRound);
  const statusB = learningStatusOf(b.item, b.inActiveRound);
  const stageA = MASTERY_STAGE_RANK[statusA];
  const stageB = MASTERY_STAGE_RANK[statusB];
  if (stageA !== stageB) return stageA - stageB;

  if (statusA === "learning" && statusB === "learning") {
    const streakA = a.item?.state === "learning" ? a.item.streak : 0;
    const streakB = b.item?.state === "learning" ? b.item.streak : 0;
    return streakA - streakB;
  }
  if (a.item?.state === "reviewing" && b.item?.state === "reviewing") {
    const stabDiff = effectiveStability(a.item) - effectiveStability(b.item);
    if (stabDiff !== 0) return stabDiff;
    return a.item.nextDue - b.item.nextDue;
  }
  return 0;
}

export interface SortableMemoryRow {
  question: { id: string };
  item: MemoryProgress | undefined;
  inActiveRound?: boolean;
}

/** 按指定排序规则对卡片行排序（不修改原数组）。传入 `schedule` 时到期排序与统一排班口径一致。 */
export function sortMemoryRows<T extends SortableMemoryRow>(
  rows: readonly T[],
  sort: MemorySortState,
  schedule?: Pick<MemorySchedule, "offsetOf">,
): T[] {
  const dir = sort.direction === "asc" ? 1 : -1;

  return [...rows].sort((a, b) => {
    switch (sort.key) {
      case "id":
        return dir * compareQuestionId(a.question.id, b.question.id);

      case "nextDue": {
        const aReviewing = a.item?.state === "reviewing";
        const bReviewing = b.item?.state === "reviewing";
        // 非复习中卡片始终排在末尾，不随升降序跑到最前面
        if (aReviewing !== bReviewing) return aReviewing ? -1 : 1;
        if (aReviewing && bReviewing) {
          const aDue = schedule?.offsetOf(a.question.id) ?? a.item!.nextDue;
          const bDue = schedule?.offsetOf(b.question.id) ?? b.item!.nextDue;
          const diff = (aDue - bDue) * dir;
          if (diff !== 0) return diff;
        }
        return compareQuestionId(a.question.id, b.question.id);
      }

      case "mastery": {
        const diff = compareMastery(a, b) * dir;
        if (diff !== 0) return diff;
        return compareQuestionId(a.question.id, b.question.id);
      }
    }
  });
}

/**
 * 总览当前是否收窄了卡片范围（搜索和结构化筛选算同一级别）。
 * 与刷题模式的 `hasReviewScope` 同一口径：只敲了空格的搜索词不算收窄。
 */
export function hasMemoryScope(
  state: MemoryFilterState,
  searchTerm: string,
): boolean {
  return state.learning.size > 0 || searchTerm.trim() !== "";
}

/** 导出题库名里的标签与顺序都跟着筛选栏的选项排，读起来与界面一致 */
const LEARNING_LABELS: [MemoryLearningStatus, string][] = [
  ["mastered", "已掌握"],
  ["reviewing", "复习中"],
  ["learning", "学习中"],
  ["unlearned", "未学习"],
];

/**
 * 生成导出题库名里的筛选描述后缀，如「已掌握+复习中」。
 * 无筛选时返回空串，调用方据此不加后缀（名字就是原题库名）。
 */
export function describeMemoryScope(
  state: MemoryFilterState,
  searchTerm: string,
): string {
  const parts: string[] = [];
  for (const [key, label] of LEARNING_LABELS) {
    if (state.learning.has(key)) parts.push(label);
  }

  const query = searchTerm.trim().replace(/\s+/g, " ");
  if (query) parts.push(`搜索：${query}`);

  return parts.join("+");
}
