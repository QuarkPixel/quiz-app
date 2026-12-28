/**
 * FSRS-5（Free Spaced Repetition Scheduler v5）纯数学核心。
 *
 * 模型基于 DSR 三要素（Difficulty 难度 / Stability 稳定性 / Retrievability 可提取性）
 * 与幂律遗忘曲线（Wixted & Ebbesen 1991；Ye 2024）：
 *
 *   R(t, S) = (1 + (19/81) * t / S)^(-0.5)
 *
 * 其中 S（天）的物理含义是：可提取性 R 从 100% 降至 90% 所需的天数。
 * 默认 19 个权重来自大规模真实人类复习日志拟合，零外部依赖。
 */

/** FSRS 评分：1=忘记(Again)、2=模糊(Hard)、3=知道(Good)、4=简单(Easy)。 */
export type FsrsRating = 1 | 2 | 3 | 4;

/** FSRS-5 公开默认权重（w0..w18）。 */
export const FSRS_DEFAULT_WEIGHTS = [
  0.40255, // w0: Initial stability (Again)
  1.18385, // w1: Initial stability (Hard)
  3.173, // w2: Initial stability (Good)
  15.69105, // w3: Initial stability (Easy)
  7.1949, // w4: Initial difficulty baseline
  0.5345, // w5: Initial difficulty slope
  1.4604, // w6: Difficulty delta factor
  0.0046, // w7: Difficulty mean reversion weight
  1.54575, // w8: Recall stability growth base (e^w8)
  0.1192, // w9: Recall stability decay exponent
  1.01925, // w10: Recall retrievability boost factor
  1.9395, // w11: Post-lapse stability base
  0.11, // w12: Post-lapse difficulty exponent
  0.29605, // w13: Post-lapse prior stability exponent
  2.2698, // w14: Post-lapse retrievability factor
  0.2315, // w15: Hard penalty multiplier
  2.9898, // w16: Easy bonus multiplier
  0.51655, // w17: Same-day review weight A
  0.6621, // w18: Same-day review weight B
] as const;

const DECAY = -0.5;
const FACTOR = 19 / 81;
const EXP_W8 = Math.exp(FSRS_DEFAULT_WEIGHTS[8]);

export const FSRS_MIN_DIFFICULTY = 1;
export const FSRS_MAX_DIFFICULTY = 10;
export const FSRS_MIN_STABILITY = 0.5;

/** 默认目标记忆留存率（90%）。 */
export const FSRS_DEFAULT_RETENTION = 0.9;

/** 允许的目标留存率边界（80%–95%）。 */
export const FSRS_RETENTION_BOUNDS = { min: 0.8, max: 0.95 } as const;

/**
 * 刚从短时学习轮（连续答对 N 次）毕业时的初始稳定性（天）。
 *
 * 刻意设为 1 天而非全局均值 w2 (3.17)：短时学习轮仅在数分钟内检验了工作记忆，
 * 尚未经历首个 24 小时睡眠巩固周期（Murre & Dros 2015）。次日首次验货后，
 * 由 FSRS 根据实际回忆表现迅速拉开间隔（默认 90% 留存率下为 1 → 4 → 14 → 43 天）。
 */
export const FSRS_INITIAL_STABILITY = 1;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 保留两位小数：消除浮点尾差，保证同步哈希与合并收敛。 */
export function roundFsrsNumber(value: number): number {
  return Math.round(value * 100) / 100;
}

/** FSRS-5 初始难度 D0(G)，收敛在 [1, 10]。 */
export function fsrsInitialDifficulty(rating: FsrsRating = 3): number {
  const w = FSRS_DEFAULT_WEIGHTS;
  const raw = w[4] - Math.exp(w[5] * (rating - 1)) + 1;
  return roundFsrsNumber(clamp(raw, FSRS_MIN_DIFFICULTY, FSRS_MAX_DIFFICULTY));
}

const INITIAL_DIFFICULTY_EASY = fsrsInitialDifficulty(4);

/** 学习阶段累计答错 `lapses` 次后进入复习时的初始难度（温和上调，不锁死）。 */
export function fsrsInitialDifficultyWithLapses(lapses: number): number {
  const safeLapses = Number.isFinite(lapses)
    ? Math.max(0, Math.floor(lapses))
    : 0;
  const base = fsrsInitialDifficulty(3);
  return roundFsrsNumber(
    clamp(base + safeLapses * 0.4, FSRS_MIN_DIFFICULTY, FSRS_MAX_DIFFICULTY),
  );
}

/** 幂律遗忘曲线：经过 `elapsedDays` 天后的预计可提取性 R ∈ (0, 1]。 */
export function fsrsRetrievability(
  elapsedDays: number,
  stability: number,
): number {
  const s = Math.max(FSRS_MIN_STABILITY, stability);
  const t = Math.max(0, elapsedDays);
  return Math.pow(1 + (FACTOR * t) / s, DECAY);
}

/**
 * 由稳定性 `stability` 与目标留存率 `desiredRetention` 反解下次复习间隔（整天）。
 *
 * 当 `desiredRetention = 0.90` 时，`((0.9^(-2) - 1) / (19/81)) === 1`，
 * 下次间隔正好等于 `round(stability)`。
 */
export function fsrsIntervalDays(
  stability: number,
  desiredRetention: number,
  maxIntervalDays: number,
): number {
  const s = Math.max(FSRS_MIN_STABILITY, stability);
  const r = clamp(
    desiredRetention,
    FSRS_RETENTION_BOUNDS.min,
    FSRS_RETENTION_BOUNDS.max,
  );
  const raw = (s / FACTOR) * (Math.pow(r, 1 / DECAY) - 1);
  return clamp(Math.round(raw), 1, maxIntervalDays);
}

/** FSRS-5 难度更新（含向 D0(4) 的均值回归，避免 SM-2 的 Ease Hell）。 */
export function fsrsNextDifficulty(
  difficulty: number,
  rating: FsrsRating,
): number {
  const w = FSRS_DEFAULT_WEIGHTS;
  const d = clamp(difficulty, FSRS_MIN_DIFFICULTY, FSRS_MAX_DIFFICULTY);
  const delta = -w[6] * (rating - 3);
  const damped = d + (delta * (10 - d)) / 9;
  const meanReverted = w[7] * INITIAL_DIFFICULTY_EASY + (1 - w[7]) * damped;
  return roundFsrsNumber(
    clamp(meanReverted, FSRS_MIN_DIFFICULTY, FSRS_MAX_DIFFICULTY),
  );
}

/** FSRS-5 回忆成功（模糊=2 / 知道=3 / 简单=4）后的新稳定性 S'r。 */
export function fsrsNextRecallStability(
  difficulty: number,
  stability: number,
  retrievability: number,
  rating: 2 | 3 | 4,
): number {
  const w = FSRS_DEFAULT_WEIGHTS;
  const d = clamp(difficulty, FSRS_MIN_DIFFICULTY, FSRS_MAX_DIFFICULTY);
  const s = Math.max(FSRS_MIN_STABILITY, stability);
  const r = clamp(retrievability, 0.01, 1);

  const hardPenalty = rating === 2 ? w[15] : 1;
  const easyBonus = rating === 4 ? w[16] : 1;
  const growth =
    EXP_W8 *
      (11 - d) *
      Math.pow(s, -w[9]) *
      (Math.exp(w[10] * (1 - r)) - 1) *
      hardPenalty *
      easyBonus +
    1;

  return roundFsrsNumber(Math.max(s, s * growth));
}

/**
 * FSRS-5 遗忘（Again=1）后的新稳定性 S'f。
 *
 * 按原稳定性的幂次保留部分底子（符合 Ebbinghaus 节省法与 Bjork 存储强度），
 * 不再一刀切清零到第 1 天；同时不超过原稳定性，下限 1 天。
 */
export function fsrsNextForgetStability(
  difficulty: number,
  stability: number,
  retrievability: number,
): number {
  const w = FSRS_DEFAULT_WEIGHTS;
  const d = clamp(difficulty, FSRS_MIN_DIFFICULTY, FSRS_MAX_DIFFICULTY);
  const s = Math.max(FSRS_MIN_STABILITY, stability);
  const r = clamp(retrievability, 0.01, 1);

  const postLapse =
    w[11] *
    Math.pow(d, -w[12]) *
    (Math.pow(s + 1, w[13]) - 1) *
    Math.exp(w[14] * (1 - r));

  return roundFsrsNumber(clamp(Math.min(s, postLapse), 1, s));
}

export interface FsrsScheduleSimulation {
  /** 每次复习的安排间隔（天），长度等于复习次数。 */
  intervals: number[];
  /** 累计复习跨度（天），即 `intervals` 之和。 */
  totalDays: number;
  /** 完成最后一次复习后的记忆稳定性 S（天）。 */
  finalStability: number;
}

/**
 * 模拟一张普通新卡在「一路点知道」连续完成 `reviews` 次复习时的间隔序列与最终稳定性。
 *
 * 第 1 次固定为 1 天（首夜验货，与 `createReviewProgress` 同一口径），
 * 后续每次按 FSRS-5 遗忘曲线与目标留存率推进。
 */
export function simulateFsrsGoodSteps(
  reviews: number,
  desiredRetention: number,
  maxIntervalDays: number,
): FsrsScheduleSimulation {
  const count = Math.max(1, Math.min(12, Math.floor(reviews)));
  let s = FSRS_INITIAL_STABILITY;
  let d = fsrsInitialDifficulty(3);
  const intervals: number[] = [];

  for (let step = 0; step < count; step++) {
    const interval =
      step === 0 ? 1 : fsrsIntervalDays(s, desiredRetention, maxIntervalDays);
    intervals.push(interval);

    const r = fsrsRetrievability(interval, s);
    d = fsrsNextDifficulty(d, 3);
    s = fsrsNextRecallStability(d, s, r, 3);
  }

  const totalDays = intervals.reduce((sum, days) => sum + days, 0);
  return { intervals, totalDays, finalStability: s };
}
