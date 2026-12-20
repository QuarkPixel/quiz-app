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

import type { MemoryBankSettings, MemoryProgress } from "@/types";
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

/** 创建一条「刚学出来的」进度：进入复习中，首夜验货安排在明天（S0 = 1 天）。 */
export function createReviewProgress(
  now: number,
  lapses = 0,
): MemoryProgress {
  const today = studyDay(now);
  return {
    state: "reviewing",
    level: 1,
    streak: 0,
    nextDue: addDays(today, 1),
    lapses,
    stability: FSRS_INITIAL_STABILITY,
    difficulty: fsrsInitialDifficultyWithLapses(lapses),
    lastReview: today,
  };
}

/** 创建一条「学习中」的进度。 */
export function createLearningProgress(
  streak = 0,
  lapses = 0,
): MemoryProgress {
  return {
    state: "learning",
    level: 0,
    streak,
    nextDue: 0,
    lapses,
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

  const interval = fsrsIntervalDays(
    nextS,
    desiredRetention,
    MEMORY_MAX_INTERVAL_DAYS,
  );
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
): MemoryProgress {
  const { today, s, d, r } = reviewContextOf(progress, now);

  const nextD = fsrsNextDifficulty(d, 1);
  const nextS = fsrsNextForgetStability(nextD, s, r);
  const interval = fsrsIntervalDays(
    nextS,
    desiredRetention,
    MEMORY_MAX_INTERVAL_DAYS,
  );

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
): MemoryProgress {
  const { today, s, d, r } = reviewContextOf(progress, now);

  const nextD = fsrsNextDifficulty(d, 2);
  const nextS = fsrsNextRecallStability(nextD, s, r, 2);
  const interval = fsrsIntervalDays(
    nextS,
    desiredRetention,
    MEMORY_MAX_INTERVAL_DAYS,
  );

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
