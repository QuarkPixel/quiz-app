// @vitest-environment node
/**
 * FSRS-5 纯数学核心单元测试（`src/features/memory/fsrs.ts`）。
 * 覆盖 DSR 公式不变量、边界钳位、Hard/Easy 系数、防 Ease Hell 均值回归与模拟推演。
 */

import { describe, expect, it } from "vitest";
import {
  FSRS_DEFAULT_RETENTION,
  FSRS_INITIAL_STABILITY,
  FSRS_MAX_DIFFICULTY,
  FSRS_MIN_DIFFICULTY,
  FSRS_MIN_STABILITY,
  fsrsInitialDifficulty,
  fsrsInitialDifficultyWithLapses,
  fsrsIntervalDays,
  fsrsNextDifficulty,
  fsrsNextForgetStability,
  fsrsNextRecallStability,
  fsrsRetrievability,
  roundFsrsNumber,
  simulateFsrsGoodSteps,
} from "@/features/memory/fsrs";

describe("FSRS-5 初始难度与遗忘惩罚", () => {
  it("D0(G) 随评分升高而递减，且始终落在 [1, 10]", () => {
    const d1 = fsrsInitialDifficulty(1);
    const d2 = fsrsInitialDifficulty(2);
    const d3 = fsrsInitialDifficulty(3);
    const d4 = fsrsInitialDifficulty(4);

    expect(d1).toBeGreaterThan(d2);
    expect(d2).toBeGreaterThan(d3);
    expect(d3).toBeGreaterThan(d4);
    for (const d of [d1, d2, d3, d4]) {
      expect(d).toBeGreaterThanOrEqual(FSRS_MIN_DIFFICULTY);
      expect(d).toBeLessThanOrEqual(FSRS_MAX_DIFFICULTY);
    }
  });

  it("fsrsInitialDifficultyWithLapses 对非法/负数/超大 lapses 正确钳位", () => {
    const base = fsrsInitialDifficulty(3);
    expect(fsrsInitialDifficultyWithLapses(0)).toBe(base);
    expect(fsrsInitialDifficultyWithLapses(-5)).toBe(base);
    expect(fsrsInitialDifficultyWithLapses(Number.NaN)).toBe(base);
    expect(fsrsInitialDifficultyWithLapses(Number.POSITIVE_INFINITY)).toBe(
      base,
    );

    expect(fsrsInitialDifficultyWithLapses(2)).toBe(
      roundFsrsNumber(base + 0.8),
    );
    expect(fsrsInitialDifficultyWithLapses(2.9)).toBe(
      roundFsrsNumber(base + 0.8),
    );
    expect(fsrsInitialDifficultyWithLapses(100)).toBe(FSRS_MAX_DIFFICULTY);
  });
});

describe("FSRS-5 幂律遗忘曲线与间隔反解", () => {
  it("t=0 时 R=1，t=S 时 R 精确等于 0.90，负数与过小 stability 被钳位", () => {
    expect(fsrsRetrievability(0, 10)).toBe(1);
    expect(fsrsRetrievability(-3, 10)).toBe(1);
    expect(fsrsRetrievability(10, 10)).toBeCloseTo(0.9, 6);
    expect(fsrsRetrievability(1, 0.01)).toBeCloseTo(
      fsrsRetrievability(1, FSRS_MIN_STABILITY),
      6,
    );
    // 随时间单调递减
    expect(fsrsRetrievability(5, 10)).toBeGreaterThan(
      fsrsRetrievability(20, 10),
    );
  });

  it("fsrsIntervalDays：90% 留存率时约等于 round(S)，并受留存率边界与 maxIntervalDays 约束", () => {
    expect(fsrsIntervalDays(10, FSRS_DEFAULT_RETENTION, 365)).toBe(10);
    expect(fsrsIntervalDays(0.1, FSRS_DEFAULT_RETENTION, 365)).toBe(1);
    expect(fsrsIntervalDays(500, FSRS_DEFAULT_RETENTION, 180)).toBe(180);

    // 留存率越高间隔越短；越界留存率会被钳位到 [0.80, 0.95]
    const lowR = fsrsIntervalDays(20, 0.8, 365);
    const highR = fsrsIntervalDays(20, 0.95, 365);
    expect(lowR).toBeGreaterThan(highR);
    expect(fsrsIntervalDays(20, 0.1, 365)).toBe(lowR);
    expect(fsrsIntervalDays(20, 0.999, 365)).toBe(highR);
  });
});

describe("FSRS-5 难度更新与稳定性转移", () => {
  it("难度更新：Again/Hard 上调难度，Easy 下调难度，Good 温和向 D0(4) 均值回归（防 Ease Hell）", () => {
    const d = 6;
    expect(fsrsNextDifficulty(d, 1)).toBeGreaterThan(d);
    expect(fsrsNextDifficulty(d, 2)).toBeGreaterThan(d);
    expect(fsrsNextDifficulty(d, 3)).toBeLessThanOrEqual(d);
    expect(fsrsNextDifficulty(d, 4)).toBeLessThan(d);

    // 极端高难度（10）连续答对 Good，仍会缓慢回归下降，不会永久锁死
    let curr = FSRS_MAX_DIFFICULTY;
    for (let i = 0; i < 20; i++) {
      curr = fsrsNextDifficulty(curr, 3);
    }
    expect(curr).toBeLessThan(FSRS_MAX_DIFFICULTY);
    expect(curr).toBeGreaterThanOrEqual(FSRS_MIN_DIFFICULTY);
  });

  it("回忆成功稳定性：非递减，且 Easy > Good > Hard", () => {
    const s = 10;
    const d = 5;
    const r = 0.85;
    const sHard = fsrsNextRecallStability(d, s, r, 2);
    const sGood = fsrsNextRecallStability(d, s, r, 3);
    const sEasy = fsrsNextRecallStability(d, s, r, 4);

    expect(sHard).toBeGreaterThanOrEqual(s);
    expect(sGood).toBeGreaterThan(sHard);
    expect(sEasy).toBeGreaterThan(sGood);

    // R=1（立刻复习）时增长项为 0，保持不低于原稳定性
    expect(fsrsNextRecallStability(d, s, 1, 3)).toBe(s);
  });

  it("遗忘后稳定性：保留部分底子且钳位在 [1, s]", () => {
    const sForget = fsrsNextForgetStability(5, 30, 0.5);
    expect(sForget).toBeGreaterThanOrEqual(1);
    expect(sForget).toBeLessThanOrEqual(30);

    // 高稳定性卡片遗忘后保留的底子多于低稳定性卡片
    expect(fsrsNextForgetStability(5, 60, 0.5)).toBeGreaterThan(
      fsrsNextForgetStability(5, 5, 0.5),
    );
    // 极小稳定性不会产出 NaN 或超过原值
    expect(fsrsNextForgetStability(10, 1, 0.9)).toBe(1);
  });
});

describe("simulateFsrsGoodSteps 模拟推演", () => {
  it("步数钳位在 [1, 12]，首步固定 1 天，totalDays 等于各步之和", () => {
    expect(simulateFsrsGoodSteps(0, 0.9, 365).intervals).toEqual([1]);
    expect(simulateFsrsGoodSteps(99, 0.9, 365).intervals).toHaveLength(12);

    const sim = simulateFsrsGoodSteps(5, 0.9, 365);
    expect(sim.intervals[0]).toBe(FSRS_INITIAL_STABILITY);
    expect(sim.intervals).toHaveLength(5);
    expect(sim.totalDays).toBe(sim.intervals.reduce((a, b) => a + b, 0));
    expect(sim.finalStability).toBeGreaterThan(sim.intervals.at(-1)!);
    // 间隔单调不减
    for (let i = 1; i < sim.intervals.length; i++) {
      expect(sim.intervals[i]).toBeGreaterThanOrEqual(sim.intervals[i - 1]);
    }
  });
});
