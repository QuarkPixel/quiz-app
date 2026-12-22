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
import { dayAnchor, dayKeyOf } from "./day";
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

/** 单次间隔天数上限：封顶在一年，避免出现离谱日期。 */
export const MEMORY_MAX_INTERVAL_DAYS = 365;

/**
 * 负载均衡混合打分的相对偏离权重。
 *
 * `cost(d) = load(d) + LOAD_BALANCE_DEVIATION_WEIGHT * |d - baseDays| / baseDays + lateBias`
 *
 * 物理含义：间隔 4 天挪 1 天（相对偏离 25%）代价约 2 题，小差距不乱挪；
 * 间隔 14 天挪 2 天（相对偏离 14%）代价约 1.14 题，大波峰能果断填平谷底。
 */
export const LOAD_BALANCE_DEVIATION_WEIGHT = 8;

/** 学习出池窗口内的相对偏离权重：窗口仅 1–2 天宽（均属合理起步日），权重放轻以便自然错开。 */
export const LEARNING_LOAD_BALANCE_DEVIATION_WEIGHT = 1;

/** 学习阶段曾点过「模糊」（无忘记）出池时的初始稳定性（天）。 */
export const LEARNING_FUZZY_INITIAL_STABILITY = 1.5;

/** 学习阶段全程「知道」直接学会出池时的初始稳定性（天）。 */
export const LEARNING_CLEAN_INITIAL_STABILITY = 2;

/** 未来各相对天数偏移（offset >= 1）对应的待复习卡片数量。 */
export type ReviewLoadMap = ReadonlyMap<number, number>;

/** 统计未来各相对天数偏移（offset >= 1）当前已排期的 `reviewing` 卡片数（按凌晨 5 点换日）。 */
export function buildReviewLoadMap(
  progress: MemoryProgressMap | undefined,
  now: number,
  excludeId?: string,
): Map<number, number> {
  const counts = new Map<number, number>();
  if (!progress) return counts;
  const anchor = studyDay(now);
  for (const [id, item] of Object.entries(progress)) {
    if (id === excludeId) continue;
    if (item.state !== "reviewing" || item.nextDue <= 0) continue;
    const offset = diffDays(anchor, item.nextDue);
    if (offset < 1) continue;
    counts.set(offset, (counts.get(offset) ?? 0) + 1);
  }
  return counts;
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

/**
 * 在允许窗口内用混合打分挑选最合适的复习间隔（天）。
 *
 * - 没有 `loadMap` 时直接返回原间隔（保留纯数学调用的向后兼容性）；
 * - 得分 = `-(当天已有题数 + 偏离权重 × |d - baseDays| / baseDays)`，选得分最高者；
 * - 极微小的晚到偏置保证得分几乎相同时优先选更早的一天以保护留存率。
 */
export function pickBalancedInterval(
  baseDays: number,
  loadMap?: ReviewLoadMap,
  windowOverride?: readonly [number, number],
  deviationWeight = LOAD_BALANCE_DEVIATION_WEIGHT,
): number {
  const clampedBase = Math.min(
    MEMORY_MAX_INTERVAL_DAYS,
    Math.max(1, Math.round(baseDays)),
  );
  if (!loadMap) return clampedBase;

  const [rawMin, rawMax] = windowOverride ?? reviewLoadWindow(clampedBase);
  const minDay = Math.max(1, Math.round(rawMin));
  const maxDay = Math.min(MEMORY_MAX_INTERVAL_DAYS, Math.max(minDay, Math.round(rawMax)));
  if (minDay === maxDay) return minDay;

  let bestDay = clampedBase;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let day = minDay; day <= maxDay; day += 1) {
    const load = loadMap.get(day) ?? 0;
    const relativeDeviation = Math.abs(day - clampedBase) / clampedBase;
    const lateBias = day > clampedBase ? 0.001 : 0;
    const cost = load + deviationWeight * relativeDeviation + lateBias;
    if (cost < bestCost) {
      bestCost = cost;
      bestDay = day;
    }
  }
  return bestDay;
}

/** 学习阶段出池时的分档计划：忘记 `[1,1]` / 模糊 `[1,2]` / 一路知道 `[2,3]`。 */
export function learningGraduationPlan(
  lapses: number,
  fuzzy: boolean,
): {
  baseDays: number;
  window: readonly [number, number];
  initialStability: number;
} {
  if (lapses > 0) {
    return {
      baseDays: 1,
      window: [1, 1],
      initialStability: FSRS_INITIAL_STABILITY,
    };
  }
  if (fuzzy) {
    return {
      baseDays: 2,
      window: [1, 2],
      initialStability: LEARNING_FUZZY_INITIAL_STABILITY,
    };
  }
  return {
    baseDays: 2,
    window: [2, 3],
    initialStability: LEARNING_CLEAN_INITIAL_STABILITY,
  };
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
 * 取标准卡完成 `graduateReviews` 次「知道」后最终稳定性的 95%（向下取整，封顶 365 天）：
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

/** 已知当日锚点 `today`（由 `studyDay(now)` 算出）时的到期判定，避免循环内重复计算。 */
export function isDueOnDay(progress: MemoryProgress, today: number): boolean {
  if (progress.state !== "reviewing") return false;
  return startOfDay(progress.nextDue) <= today;
}

/** 该条目是否到期（nextDue 那个学习日已经到了）。 */
export function isDue(progress: MemoryProgress, now: number): boolean {
  return isDueOnDay(progress, studyDay(now));
}

/** 已逾期多少天（未到期返回 0）。 */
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
 * 创建一条「刚学出来的」进度：按学习阶段表现（忘记 / 模糊 / 一路知道）分档，
 * 并在允许窗口内结合未来题量做混合打分负载均衡。
 */
export function createReviewProgress(
  now: number,
  lapses = 0,
  options?: { fuzzy?: boolean; loadMap?: ReviewLoadMap },
): MemoryProgress {
  const today = studyDay(now);
  const fuzzy = options?.fuzzy === true;
  const plan = learningGraduationPlan(lapses, fuzzy);
  const interval = pickBalancedInterval(
    plan.baseDays,
    options?.loadMap,
    plan.window,
    LEARNING_LOAD_BALANCE_DEVIATION_WEIGHT,
  );
  return {
    state: "reviewing",
    level: 1,
    streak: 0,
    nextDue: addDays(today, interval),
    lapses,
    stability: plan.initialStability,
    difficulty: fsrsInitialDifficultyWithLapses(lapses),
    lastReview: today,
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
  const today = studyDay(now);
  const s = effectiveStability(progress);
  const d = effectiveDifficulty(progress);
  const last = effectiveLastReview(progress, now);
  const elapsed = Math.max(1, diffDays(last, today));
  const r = fsrsRetrievability(elapsed, s);
  return { today, s, d, r };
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
  loadMap?: ReviewLoadMap,
): MemoryProgress {
  const { today, s, d, r } = reviewContextOf(progress, now);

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

  const baseInterval = fsrsIntervalDays(
    nextS,
    desiredRetention,
    MEMORY_MAX_INTERVAL_DAYS,
  );
  const interval = pickBalancedInterval(baseInterval, loadMap);
  return {
    ...progress,
    state: "reviewing",
    level: Math.max(1, progress.level) + 1,
    streak: 0,
    nextDue: addDays(today, interval),
    stability: nextS,
    difficulty: nextD,
    lastReview: today,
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
  loadMap?: ReviewLoadMap,
): MemoryProgress {
  const { today, s, d, r } = reviewContextOf(progress, now);

  const nextD = fsrsNextDifficulty(d, 1);
  const nextS = fsrsNextForgetStability(nextD, s, r);
  const baseInterval = fsrsIntervalDays(
    nextS,
    desiredRetention,
    MEMORY_MAX_INTERVAL_DAYS,
  );
  const interval = pickBalancedInterval(baseInterval, loadMap);

  return {
    ...progress,
    state: "reviewing",
    level: 1,
    streak: 0,
    nextDue: addDays(today, interval),
    lapses: progress.lapses + lapsesDelta,
    stability: nextS,
    difficulty: nextD,
    lastReview: today,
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
  loadMap?: ReviewLoadMap,
): MemoryProgress {
  const { today, s, d, r } = reviewContextOf(progress, now);

  const nextD = fsrsNextDifficulty(d, 2);
  const nextS = fsrsNextRecallStability(nextD, s, r, 2);
  const baseInterval = fsrsIntervalDays(
    nextS,
    desiredRetention,
    MEMORY_MAX_INTERVAL_DAYS,
  );
  const interval = pickBalancedInterval(baseInterval, loadMap);

  return {
    ...progress,
    state: "reviewing",
    level: Math.max(1, progress.level),
    nextDue: addDays(today, interval),
    stability: nextS,
    difficulty: nextD,
    lastReview: today,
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
  loadMap?: ReviewLoadMap,
): MemoryReviewIntervalPreviews {
  const today = studyDay(now);
  const retention = settings.targetRetention;
  const graduateDays = graduateDaysForSettings(
    settings.graduateReviews,
    retention,
  );
  return {
    forget: formatPreviewInterval(
      resetReview(progress, now, 1, retention, loadMap),
      today,
    ),
    fuzzy: formatPreviewInterval(
      fuzzyReview(progress, now, retention, loadMap),
      today,
    ),
    know: formatPreviewInterval(
      advanceReview(progress, graduateDays, now, retention, loadMap),
      today,
    ),
  };
}
