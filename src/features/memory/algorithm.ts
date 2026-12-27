/**
 * 记忆模式（memory）的纯算法层（基于 FSRS-5）。
 *
 * 生词的生命周期：
 *
 *   未学习 ──「学习新的题目」──▶ 学习中 ──连续 N 次「知道」──▶ 复习中 ──稳定性达到毕业线──▶ 已掌握
 *                                  ▲                              │
 *                                  └──── 复习时「忘记 / 模糊」，按 FSRS 调整稳定性与难度 ────┘
 *
 * 关键约定：
 *   - 刚学完出池的卡赋予初始稳定性 S0 = 1 天（次日首夜验货），随后由 FSRS-5 的
 *     DSR（难度 / 稳定性 / 可提取性）与幂律遗忘曲线计算下次复习间隔。
 *   - 复习「忘记」不回到「学习中」，也不会把长期积累的稳定性一刀切清零，
 *     而是按 FSRS 遗忘后稳定性公式保留部分底层记忆（下限 1 天）。
 *   - 复习「模糊」调高卡片难度并施加 Hard 折减，本轮目标同样提到连对 N 次。
 *   - 老数据兼容：缺少 `stability` / `difficulty` / `lastReview` 的旧进度条，
 *     按旧版 `2^(level-1)` 与 `lapses` 无损推导，原有 `nextDue` 保持不变。
 */

import type {
  MemoryBankSettings,
  MemoryProgress,
  MemoryProgressMap,
} from "@/types";
import { addDayKeys, dayAnchor, dayKeyOf, dueAnchor } from "./day";
import {
  FSRS_DEFAULT_RETENTION,
  FSRS_INITIAL_STABILITY,
  FSRS_MAX_DIFFICULTY,
  FSRS_MIN_DIFFICULTY,
  FSRS_RETENTION_BOUNDS,
  fsrsInitialDifficultyWithLapses,
  fsrsIntervalDays,
  fsrsNextDifficulty,
  fsrsNextForgetStability,
  fsrsNextRecallStability,
  fsrsRetrievability,
  simulateFsrsGoodSteps,
} from "./fsrs";

/** 默认掌握阈值次数：标准卡一路答对 4 次后达到毕业稳定性（默认 90% 留存率下约 1→4→14→43 天）。 */
export const MEMORY_DEFAULT_GRADUATE_REVIEWS = 4;

/** 掌握阈值次数的允许范围（2–7 次）。 */
export const MEMORY_GRADUATE_REVIEWS_BOUNDS = { min: 2, max: 7 } as const;

/** 默认目标记忆留存率（90%）。 */
export const MEMORY_DEFAULT_RETENTION = FSRS_DEFAULT_RETENTION;

/** 允许的目标留存率边界（80%–95%）。 */
export const MEMORY_RETENTION_BOUNDS = FSRS_RETENTION_BOUNDS;

/** 一轮学习默认要掌握几题。 */
export const MEMORY_DEFAULT_ROUND_TARGET = 5;

/** 一轮掌握题数的边界。 */
export const MEMORY_ROUND_TARGET_BOUNDS = { min: 1, max: 50 } as const;

/** 单次间隔天数安全上界（100 年）：支持终生学习场景，仅防异常值或日期溢出。 */
export const MEMORY_MAX_INTERVAL_DAYS = 36500;

/**
 * 学习出池窗口的偏离权重：
 * - 「模糊」权重高于「一路知道」，保证全局平滑时优先把「知道」的卡让往后一天，
 *   避免出现「知道占第 1 天、模糊被挤到第 2 天」的倒挂。
 */
export const LEARNING_FUZZY_DEVIATION_WEIGHT = 2;
export const LEARNING_CLEAN_DEVIATION_WEIGHT = 0.5;

/** 全局平滑重排时，常规复习卡的相对偏离权重（足够平滑波峰，又避免长距离乱跳）。 */
export const GLOBAL_REBALANCE_DEVIATION_WEIGHT = 2;

interface ScheduleCardEntry {
  id: string;
  origOffset: number;
  newOffset: number;
  minDay: number;
  maxDay: number;
  weight: number;
  baseInterval: number;
}

/**
 * 计算单张 `reviewing` 卡在全局平滑中的允许窗口 `[minDay, maxDay]` 与偏离权重。
 *
 * 窗口完全由卡片固有属性（`level` / `lapses` / `fuzzy` / 基准间隔 `baseInterval`）
 * 决定，与「今天是哪一天」无关（时间平移不变性）：
 * - 整个窗口都已落在今天之前（`rawMax < 0`）：返回 `null`，视为真正逾期并固定在 `origOffset`；
 * - 窗口跨越今天（`rawMin < 0 <= rawMax`）：左端截断到 `0`（不往过去排），仍可在 `[0, rawMax]` 内平滑；
 * - 常规卡按 `reviewLoadWindow(baseInterval)` 展开左右半径，且绝不早于 `lastReview + 1`。
 */
function globalCardWindow(
  item: MemoryProgress,
  origOffset: number,
  baseInterval: number,
  minAfterLastReview: number,
): { minDay: number; maxDay: number; weight: number } | null {
  let rawMin: number;
  let rawMax: number;
  let weight: number;

  if (item.level <= 1) {
    if (item.lapses > 0) {
      rawMin = origOffset;
      rawMax = origOffset;
      weight = 100;
    } else if (item.fuzzy === true) {
      rawMin = origOffset;
      rawMax = origOffset + 1;
      weight = LEARNING_FUZZY_DEVIATION_WEIGHT;
    } else if (baseInterval === 1) {
      rawMin = origOffset;
      rawMax = origOffset + 2;
      weight = LEARNING_CLEAN_DEVIATION_WEIGHT;
    } else {
      const [wMin, wMax] = reviewLoadWindow(baseInterval);
      const earlyBound = origOffset - (baseInterval - wMin);
      rawMin =
        origOffset > 0 ? Math.max(minAfterLastReview, earlyBound) : earlyBound;
      rawMax = origOffset + (wMax - baseInterval);
      weight = GLOBAL_REBALANCE_DEVIATION_WEIGHT;
    }
  } else {
    const [wMin, wMax] = reviewLoadWindow(baseInterval);
    const earlyBound = origOffset - (baseInterval - wMin);
    rawMin =
      origOffset > 0 ? Math.max(minAfterLastReview, earlyBound) : earlyBound;
    rawMax = origOffset + (wMax - baseInterval);
    weight = GLOBAL_REBALANCE_DEVIATION_WEIGHT;
  }

  // 整个允许窗口都已过去：真正逾期，不再参与平滑
  if (rawMax < 0) return null;

  const minDay = Math.max(0, rawMin);
  const maxDay = Math.max(minDay, rawMax);
  return { minDay, maxDay, weight };
}

/** 迭代削峰填谷：在 `[minAllowedDay, +∞)` 上最小化「负载平方和 + 相对偏离代价」。 */
function rebalanceCards(
  cards: ScheduleCardEntry[],
  counts: Map<number, number>,
  minAllowedDay: number,
): void {
  const maxIterations = Math.min(2000, cards.length * 4);
  for (let iter = 0; iter < maxIterations; iter += 1) {
    let bestCard: ScheduleCardEntry | null = null;
    let bestTo = -1;
    let bestGain = 0.05;

    for (const card of cards) {
      const low = Math.max(minAllowedDay, card.minDay);
      if (low >= card.maxDay) continue;
      const curLoad = counts.get(card.newOffset) ?? 0;
      const denom = Math.max(1, card.baseInterval);
      const curDev =
        (card.weight * Math.abs(card.newOffset - card.origOffset)) / denom;
      const curLate = card.newOffset > card.origOffset ? 0.01 : 0;

      for (let d = low; d <= card.maxDay; d += 1) {
        if (d === card.newOffset) continue;
        const targetLoad = counts.get(d) ?? 0;
        if (targetLoad + 1 >= curLoad) continue;
        const newDev = (card.weight * Math.abs(d - card.origOffset)) / denom;
        const loadGain =
          curLoad * curLoad +
          targetLoad * targetLoad -
          ((curLoad - 1) * (curLoad - 1) + (targetLoad + 1) * (targetLoad + 1));
        // 轻微提前偏置：收益相近时优先选更早一天保护留存率
        const lateDelta = (d > card.origOffset ? 0.01 : 0) - curLate;
        const gain = loadGain - (newDev - curDev) * 2 - lateDelta;
        if (gain > bestGain) {
          bestGain = gain;
          bestCard = card;
          bestTo = d;
        }
      }
    }

    if (!bestCard) break;
    counts.set(bestCard.newOffset, (counts.get(bestCard.newOffset) ?? 1) - 1);
    bestCard.newOffset = bestTo;
    counts.set(bestTo, (counts.get(bestTo) ?? 0) + 1);
  }
}

/**
 * 全局确定性负载均衡排班（纯投影函数，不修改任何存档字段）。
 *
 * 采用「时间平移不变窗口 + 两阶段平滑」：
 * 1. **阶段一（今日前已有卡 `lastReview < today` + 今日已占槽位 `todayOccupiedSlots`）**：
 *    - 整个窗口都已过去的卡视为真正逾期，固定在 `origOffset < 0`；
 *    - 其余卡按固有窗口在 `[0, +∞)` 上削峰填谷，确定并**锁定今日待复习集合**；
 *    - `todayOccupiedSlots` 计入今日已完成 + 今日待补连对（已改写 `nextDue` 到明天）的卡，
 *      确保今日内作答、降级或学新卡都不会把明天/后天的卡拽回今天。
 * 2. **阶段二（未来日 `d >= 1` 全局均衡）**：
 *    - 冻结阶段一落在 `d <= 0` 的所有卡片；
 *    - 纳入今日新学/今日刚复习的卡（`lastReview >= today && origOffset >= 1`），
 *      与阶段一落在 `d >= 1` 的卡一起在 `d >= 1` 上全局平滑，产出明日及以后的预报。
 *
 * 任意两台拥有相同 `progress` 与今日会话的设备都会算出 **100% 相同** 的排班表，零云同步代价。
 */
export function scheduleReviewOffsets(
  progress: MemoryProgressMap | undefined,
  now: number,
  todayOccupiedSlots = 0,
): Map<string, number> {
  const result = new Map<string, number>();
  if (!progress) return result;
  const today = studyDay(now);

  const preTodayCards: ScheduleCardEntry[] = [];
  const todayTouchedCards: ScheduleCardEntry[] = [];
  const counts = new Map<number, number>();
  if (todayOccupiedSlots > 0) {
    counts.set(0, todayOccupiedSlots);
  }
  const ids = Object.keys(progress).sort();

  for (const id of ids) {
    const item = progress[id];
    if (
      !item ||
      item.state !== "reviewing" ||
      !Number.isFinite(item.nextDue) ||
      item.nextDue <= 0
    ) {
      continue;
    }
    const origOffset = diffDays(today, item.nextDue);
    const hasExplicitLastReview =
      typeof item.lastReview === "number" &&
      Number.isFinite(item.lastReview) &&
      item.lastReview > 0;
    const lastReviewDay = hasExplicitLastReview
      ? startOfDay(item.lastReview!)
      : Math.min(today, effectiveLastReview(item, now));
    const baseInterval = Math.max(
      1,
      origOffset,
      diffDays(lastReviewDay, item.nextDue),
    );
    const minAfterLastReview = diffDays(today, lastReviewDay) + 1;

    const win = globalCardWindow(
      item,
      origOffset,
      baseInterval,
      minAfterLastReview,
    );
    if (!win) {
      result.set(id, origOffset);
      counts.set(0, (counts.get(0) ?? 0) + 1);
      continue;
    }

    const initialOffset = Math.min(win.maxDay, Math.max(win.minDay, origOffset));
    const entry: ScheduleCardEntry = {
      id,
      origOffset,
      newOffset: initialOffset,
      minDay: win.minDay,
      maxDay: win.maxDay,
      weight: win.weight,
      baseInterval,
    };

    // 今日新学或今日已复习/降级并推到未来的卡，留到阶段二再参与 d >= 1 平滑，不干扰今日集合
    if (hasExplicitLastReview && lastReviewDay >= today && origOffset >= 1) {
      entry.minDay = Math.max(1, entry.minDay);
      entry.newOffset = Math.max(1, entry.newOffset);
      todayTouchedCards.push(entry);
    } else {
      preTodayCards.push(entry);
      counts.set(entry.newOffset, (counts.get(entry.newOffset) ?? 0) + 1);
    }
  }

  // 阶段一：仅用今日前已有卡 + 今日已占槽位，确定并锁定今日（d = 0）集合
  rebalanceCards(preTodayCards, counts, 0);

  // 阶段二：锁定今日集合，把今日新学/刚复习卡并入未来（d >= 1）全局平滑
  if (todayTouchedCards.length > 0) {
    const futureCards: ScheduleCardEntry[] = [];
    for (const card of preTodayCards) {
      if (card.newOffset >= 1) {
        futureCards.push(card);
      }
    }
    for (const card of todayTouchedCards) {
      futureCards.push(card);
      counts.set(card.newOffset, (counts.get(card.newOffset) ?? 0) + 1);
    }
    rebalanceCards(futureCards, counts, 1);
  }

  for (const card of preTodayCards) {
    result.set(card.id, card.newOffset);
  }
  for (const card of todayTouchedCards) {
    result.set(card.id, card.newOffset);
  }
  return result;
}

/** 计算给定理想间隔 `baseDays` 允许负载均衡挪动的闭区间 `[minDay, maxDay]`。 */
export function reviewLoadWindow(baseDays: number): [number, number] {
  const clampedBase = Math.min(
    MEMORY_MAX_INTERVAL_DAYS,
    Math.max(1, Math.round(baseDays)),
  );
  if (clampedBase <= 2) return [clampedBase, clampedBase];
  let radius: number;
  if (clampedBase <= 6) {
    radius = 1;
  } else if (clampedBase <= 14) {
    radius = 2;
  } else {
    radius = Math.min(5, Math.max(2, Math.round(clampedBase * 0.1)));
  }
  return [
    Math.max(1, clampedBase - radius),
    Math.min(MEMORY_MAX_INTERVAL_DAYS, clampedBase + radius),
  ];
}

export type MemoryState = "new" | "learning" | "reviewing" | "mastered";

// ── 旧版数据无损迁移工具 ──────────────────────────────────────────────────────

/**
 * 旧版 `2^(level-1)` 间隔公式（仅用于老数据无 `stability` 字段时的无损推导）。
 */
export function legacyIntervalDays(level: number): number {
  const safeLevel = Number.isFinite(level) ? Math.max(1, Math.floor(level)) : 1;
  const exponent = Math.min(safeLevel - 1, 30);
  return Math.min(MEMORY_MAX_INTERVAL_DAYS, 2 ** exponent);
}

/**
 * 将旧版设置 `graduateLevel`（3..10，默认 7）映射到等价的掌握阈值次数（2..7，默认 4）。
 */
export function legacyGraduateLevelToReviews(level: number): number {
  const safe = Number.isFinite(level) ? Math.round(level) : 7;
  return Math.min(
    MEMORY_GRADUATE_REVIEWS_BOUNDS.max,
    Math.max(MEMORY_GRADUATE_REVIEWS_BOUNDS.min, safe - 3),
  );
}

function computeGraduateDays(finalStability: number): number {
  return Math.min(
    MEMORY_MAX_INTERVAL_DAYS,
    Math.max(1, Math.floor(finalStability * 0.95)),
  );
}

/**
 * 由「掌握阈值次数 + 目标留存率」推导实际毕业所需的记忆稳定性阈值（天）。
 *
 * 取标准卡完成 `graduateReviews` 次「知道」后最终稳定性的 95%（向下取整，安全上界 `MEMORY_MAX_INTERVAL_DAYS`）：
 * - 普通卡一路答对恰好在第 `graduateReviews` 次毕业；
 * - 遇到「模糊 / 忘记」的难卡则自然多复习几次，直到真正达到同一稳定期门槛。
 */
export function graduateDaysForSettings(
  graduateReviews: number,
  desiredRetention = MEMORY_DEFAULT_RETENTION,
): number {
  return previewMemoryPlan(graduateReviews, desiredRetention).graduateDays;
}

export interface MemoryPlanPreview {
  intervals: number[];
  totalDays: number;
  graduateDays: number;
}

/** 预览当前设置下，标准卡一路答对的复习节奏、累计天数与毕业稳定期（单一真相来源）。 */
export function previewMemoryPlan(
  graduateReviews: number,
  desiredRetention = MEMORY_DEFAULT_RETENTION,
): MemoryPlanPreview {
  const { intervals, totalDays, finalStability } = simulateFsrsGoodSteps(
    graduateReviews,
    desiredRetention,
    MEMORY_MAX_INTERVAL_DAYS,
  );
  return {
    intervals,
    totalDays,
    graduateDays: computeGraduateDays(finalStability),
  };
}

/** 读取一条进度的有效稳定性 S（天）；老数据自动由 `level` 无损推导。 */
export function effectiveStability(progress: MemoryProgress): number {
  if (
    typeof progress.stability === "number" &&
    Number.isFinite(progress.stability) &&
    progress.stability > 0
  ) {
    return progress.stability;
  }
  return legacyIntervalDays(progress.level);
}

/** 读取一条进度的有效难度 D（1–10）；老数据自动由 `lapses` 无损推导。 */
export function effectiveDifficulty(progress: MemoryProgress): number {
  if (
    typeof progress.difficulty === "number" &&
    Number.isFinite(progress.difficulty) &&
    progress.difficulty >= FSRS_MIN_DIFFICULTY &&
    progress.difficulty <= FSRS_MAX_DIFFICULTY
  ) {
    return progress.difficulty;
  }
  return fsrsInitialDifficultyWithLapses(progress.lapses);
}

/** 读取一条进度的最近复习日锚点；老数据由 `nextDue - stability` 反推。 */
export function effectiveLastReview(
  progress: MemoryProgress,
  fallbackNow: number,
): number {
  if (
    typeof progress.lastReview === "number" &&
    Number.isFinite(progress.lastReview) &&
    progress.lastReview > 0
  ) {
    return startOfDay(progress.lastReview);
  }
  if (progress.nextDue > 0) {
    return addDays(
      progress.nextDue,
      -Math.max(1, Math.round(effectiveStability(progress))),
    );
  }
  return studyDay(fallbackNow);
}


// ── 日期工具（全部以「本地日」为单位，避免时区/夏令时把差一天算错） ──────────────

/** 把毫秒时间戳截断到本地当天 0 点。 */
export function startOfDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * 「今天」是哪一天的锚点：返回值仍是当天 0 点的毫秒时间戳，
 * 只是「算哪一天」按凌晨 5 点切换。
 *   凌晨 3 点 → 前一天的 0 点；早上 6 点 → 当天的 0 点。
 */
export function studyDay(timestamp: number): number {
  return dayAnchor(dayKeyOf(timestamp));
}

/** 在某个时间戳上加 `days` 天（按本地日历天推进）。 */
export function addDays(timestamp: number, days: number): number {
  const date = new Date(timestamp);
  date.setDate(date.getDate() + days);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** 两个时间戳之间相差的整天数（按本地日历天算）。 */
export function diffDays(from: number, to: number): number {
  return Math.round(
    (startOfDay(to) - startOfDay(from)) / (24 * 60 * 60 * 1000),
  );
}

/**
 * 仅按单卡原始锚点 `nextDue` 判断是否到期（不含全局负载均衡）。
 * 业务与 UI 到期判断请统一走 `createMemorySchedule(progress, now)`。
 */
export function isDueOnDay(progress: MemoryProgress, today: number): boolean {
  if (
    progress.state !== "reviewing" ||
    !Number.isFinite(progress.nextDue) ||
    progress.nextDue <= 0
  ) {
    return false;
  }
  return startOfDay(progress.nextDue) <= today;
}

/**
 * 仅按单卡原始锚点 `nextDue` 判断是否到期（不含全局负载均衡）。
 * 业务与 UI 到期判断请统一走 `createMemorySchedule(progress, now)`。
 */
export function isDue(progress: MemoryProgress, now: number): boolean {
  return isDueOnDay(progress, studyDay(now));
}

/**
 * 仅按单卡原始锚点 `nextDue` 计算逾期天数（不含全局负载均衡）。
 * 业务与 UI 到期判断请统一走 `createMemorySchedule(progress, now)`。
 */
export function overdueDays(progress: MemoryProgress, now: number): number {
  if (!isDue(progress, now)) return 0;
  return Math.max(0, diffDays(progress.nextDue, studyDay(now)));
}

/** 归类一条进度属于哪个状态。 */
export function stateOf(progress: MemoryProgress): MemoryState {
  if (progress.state === "mastered") return "mastered";
  if (progress.state === "reviewing") return "reviewing";
  return "learning";
}

/**
 * 创建一条「刚学出来的」进度：锚点统一为第 1 天（首夜巩固，`S0 = 1`）。
 *
 * 未来每一天的均衡排班由读取侧纯函数 `scheduleReviewOffsets` 全局实时计算，
 * 因此写入时不再依赖其他卡片的当前排期；若学习阶段点过「模糊」（且无忘记），
 * 会保留 `fuzzy: true` 到首次复习完成前，供全局排班区分优先级。
 */
export function createReviewProgress(
  now: number,
  lapses = 0,
  options?: { fuzzy?: boolean },
): MemoryProgress {
  const todayKey = dayKeyOf(now);
  const keepFuzzy = lapses === 0 && options?.fuzzy === true;
  return {
    state: "reviewing",
    level: 1,
    streak: 0,
    nextDue: dueAnchor(addDayKeys(todayKey, 1)),
    lapses,
    ...(keepFuzzy ? { fuzzy: true } : {}),
    stability: FSRS_INITIAL_STABILITY,
    difficulty: fsrsInitialDifficultyWithLapses(lapses),
    lastReview: dueAnchor(todayKey),
  };
}

/** 创建一条「学习中」的进度。 */
export function createLearningProgress(
  streak = 0,
  lapses = 0,
  fuzzy = false,
): MemoryProgress {
  return {
    state: "learning",
    level: 0,
    streak,
    nextDue: 0,
    lapses,
    ...(fuzzy ? { fuzzy: true } : {}),
  };
}

function reviewContextOf(progress: MemoryProgress, now: number) {
  const todayKey = dayKeyOf(now);
  const today = dayAnchor(todayKey);
  const s = effectiveStability(progress);
  const d = effectiveDifficulty(progress);
  const last = effectiveLastReview(progress, now);
  const elapsed = Math.max(1, diffDays(last, today));
  const r = fsrsRetrievability(elapsed, s);
  return { todayKey, today, s, d, r };
}

/**
 * 复习中答对（「知道」→ FSRS Good=3）：按实际经过天数与幂律遗忘曲线推进稳定性；
 * 稳定性达到 `graduateDays` 后进入已掌握终态。
 */
export function advanceReview(
  progress: MemoryProgress,
  graduateDays: number,
  now: number,
  desiredRetention = MEMORY_DEFAULT_RETENTION,
): MemoryProgress {
  const { todayKey, s, d, r } = reviewContextOf(progress, now);

  const nextD = fsrsNextDifficulty(d, 3);
  const nextS = fsrsNextRecallStability(nextD, s, r, 3);
  const safeTarget = Math.max(1, graduateDays);

  if (nextS >= safeTarget) {
    return {
      state: "mastered",
      level: 0,
      streak: 0,
      nextDue: 0,
      lapses: progress.lapses,
      ...(progress.rev === undefined ? {} : { rev: progress.rev }),
    };
  }

  const { fuzzy: _clearedFuzzy, ...rest } = progress;
  const interval = fsrsIntervalDays(
    nextS,
    desiredRetention,
    MEMORY_MAX_INTERVAL_DAYS,
  );
  return {
    ...rest,
    state: "reviewing",
    level: Math.max(1, progress.level) + 1,
    streak: 0,
    nextDue: dueAnchor(addDayKeys(todayKey, interval)),
    stability: nextS,
    difficulty: nextD,
    lastReview: dueAnchor(todayKey),
  };
}

/**
 * 复习失败（「忘记 / 记错了」→ FSRS Again=1）：
 * 调高难度，并按 FSRS 遗忘后稳定性公式保留部分底层记忆（不再一刀切打回 1 天，
 * 最低仍为 1 天），继续留在复习中。
 */
export function resetReview(
  progress: MemoryProgress,
  now: number,
  lapsesDelta = 1,
  desiredRetention = MEMORY_DEFAULT_RETENTION,
): MemoryProgress {
  const { todayKey, s, d, r } = reviewContextOf(progress, now);

  const nextD = fsrsNextDifficulty(d, 1);
  const nextS = fsrsNextForgetStability(nextD, s, r);
  const interval = fsrsIntervalDays(
    nextS,
    desiredRetention,
    MEMORY_MAX_INTERVAL_DAYS,
  );
  const { fuzzy: _clearedFuzzy, ...rest } = progress;

  return {
    ...rest,
    state: "reviewing",
    level: 1,
    streak: 0,
    nextDue: dueAnchor(addDayKeys(todayKey, interval)),
    lapses: progress.lapses + lapsesDelta,
    stability: nextS,
    difficulty: nextD,
    lastReview: dueAnchor(todayKey),
  };
}

/**
 * 复习中「模糊」（→ FSRS Hard=2）：
 * 调高难度并按 Hard 折减计算新稳定性，安排较短的巩固间隔；
 * 绝不直接毕业（仅干净答对「知道」可毕业）。
 */
export function fuzzyReview(
  progress: MemoryProgress,
  now: number,
  desiredRetention = MEMORY_DEFAULT_RETENTION,
): MemoryProgress {
  const { todayKey, s, d, r } = reviewContextOf(progress, now);

  const nextD = fsrsNextDifficulty(d, 2);
  const nextS = fsrsNextRecallStability(nextD, s, r, 2);
  const interval = fsrsIntervalDays(
    nextS,
    desiredRetention,
    MEMORY_MAX_INTERVAL_DAYS,
  );
  const { fuzzy: _clearedFuzzy, ...rest } = progress;
  const nextLevel = Math.max(1, progress.level);
  // 首轮（level <= 1）复习点「模糊」时保留 fuzzy 标记，避免下次排班误判为「一路知道」而往后推迟 2 天
  const keepFuzzy = nextLevel <= 1 && progress.lapses === 0;

  return {
    ...rest,
    state: "reviewing",
    level: nextLevel,
    ...(keepFuzzy ? { fuzzy: true } : {}),
    nextDue: dueAnchor(addDayKeys(todayKey, interval)),
    stability: nextS,
    difficulty: nextD,
    lastReview: dueAnchor(todayKey),
  };
}

/**
 * 复习进度（0–1）：越接近掌握稳定性阈值越接近 1。
 * 稳定性大致呈指数增长，因此采用对数刻度 `ln(S) / ln(graduateDays)`，
 * 让每次成功复习在热力图与进度条上的推进视觉均匀。
 */
export function reviewProgress(
  progress: MemoryProgress,
  graduateDays: number,
): number {
  if (progress.state === "mastered") return 1;
  if (progress.state !== "reviewing") return 0;
  const target = Math.max(2, graduateDays);
  const s = Math.max(1, effectiveStability(progress));
  return Math.min(1, Math.max(0, Math.log(s) / Math.log(target)));
}

export interface MemoryReviewIntervalPreviews {
  forget: string;
  fuzzy: string;
  know: string;
}

export function formatPreviewInterval(
  next: MemoryProgress,
  today: number,
): string {
  if (next.state === "mastered") return "毕业";
  const days = Math.max(1, diffDays(today, next.nextDue));
  return `${days} 天`;
}

/**
 * 预览复习模式下三档自评（「忘记 / 模糊 / 知道」）各自产生的下次间隔文案。
 * 直接复用 `resetReview` / `fuzzyReview` / `advanceReview`，保证与实际调度结果单一真相来源。
 */
export function previewReviewIntervals(
  progress: MemoryProgress,
  settings: Pick<MemoryBankSettings, "graduateReviews" | "targetRetention">,
  now: number,
): MemoryReviewIntervalPreviews {
  const today = studyDay(now);
  const retention = settings.targetRetention;
  const graduateDays = graduateDaysForSettings(
    settings.graduateReviews,
    retention,
  );
  return {
    forget: formatPreviewInterval(
      resetReview(progress, now, 1, retention),
      today,
    ),
    fuzzy: formatPreviewInterval(
      fuzzyReview(progress, now, retention),
      today,
    ),
    know: formatPreviewInterval(
      advanceReview(progress, graduateDays, now, retention),
      today,
    ),
  };
}
