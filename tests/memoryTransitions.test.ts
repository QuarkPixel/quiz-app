// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { flushSync } from "svelte";

import {
  addDays,
  advanceReview,
  createReviewProgress,
  diffDays,
  effectiveDifficulty,
  effectiveStability,
  graduateDaysForSettings,
  isDue,
  legacyGraduateLevelToReviews,
  legacyIntervalDays,
  overdueDays,
  previewMemoryPlan,
  resetReview,
  reviewProgress,
  startOfDay,
  stateOf,
  studyDay,
} from "@/features/memory/algorithm";
import {
  createDefaultMemorySettings,
  sanitizeMemorySettings,
} from "@/features/memory/settings";
import { normalizeMemoryProgress } from "@/features/memory/normalize";

import { saveState } from "@/store";

import type { MemoryProgressMap } from "@/types";
import {
  BASE_TIME,
  emptyState,
  makeSession,
} from "./helpers/memorySessionHelper";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

describe("记忆模式：FSRS 间隔曲线与老数据迁移", () => {
  it("首夜 1 天验货后，默认 90% 留存率 4 次复习按 FSRS-5 拉开间隔", () => {
    const plan = previewMemoryPlan(4, 0.9);
    // 第 1 次固定 1 天，随后约 4 → 14 → 43 天
    expect(plan.intervals).toHaveLength(4);
    expect(plan.intervals[0]).toBe(1);
    expect(plan.intervals[1]).toBeGreaterThanOrEqual(3);
    expect(plan.intervals[1]).toBeLessThanOrEqual(5);
    expect(plan.totalDays).toBe(plan.intervals.reduce((a, b) => a + b, 0));
    // 更高留存率间隔更密、总天数更短；更低留存率间隔更疏、总天数更长
    const strict = previewMemoryPlan(4, 0.95);
    const relaxed = previewMemoryPlan(4, 0.85);
    expect(strict.intervals).toHaveLength(4);
    expect(relaxed.intervals).toHaveLength(4);
    expect(strict.totalDays).toBeLessThan(relaxed.totalDays);
  });

  it("老数据无损迁移：legacyIntervalDays 与 legacyGraduateLevelToReviews 保持合理映射", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(legacyIntervalDays)).toEqual([
      1, 2, 4, 8, 16, 32, 64,
    ]);
    expect(legacyIntervalDays(10)).toBe(512);
    expect(legacyGraduateLevelToReviews(4)).toBe(2);
    expect(legacyGraduateLevelToReviews(6)).toBe(3);
    expect(legacyGraduateLevelToReviews(7)).toBe(4);
    expect(legacyGraduateLevelToReviews(8)).toBe(5);
    expect(legacyGraduateLevelToReviews(10)).toBe(7);

    const legacyCard = {
      state: "reviewing" as const,
      level: 5,
      streak: 0,
      nextDue: addDays(studyDay(BASE_TIME), 16),
      lapses: 2,
    };
    expect(effectiveStability(legacyCard)).toBe(16);
    expect(effectiveDifficulty(legacyCard)).toBeGreaterThan(5.5);
  });

  it("日期推进按本地自然日计算", () => {
    const jan1 = studyDay(new Date(2025, 0, 1, 23, 59).getTime());
    expect(new Date(addDays(jan1, 31)).getDate()).toBe(1);
    expect(new Date(addDays(jan1, 32)).getMonth()).toBe(1);
  });

  it("一天从凌晨 5 点开始：5 点前算前一天，5 点后算次日", () => {
    const jan10 = studyDay(new Date(2025, 0, 10, 12, 0).getTime());
    // 凌晨 4:59 还是 1 月 9 日
    expect(studyDay(jan10 + 4 * 3600_000 + 59 * 60_000)).toBe(
      addDays(jan10, -1),
    );
    // 早上 5:00 起算 1 月 10 日
    expect(studyDay(jan10 + 5 * 3600_000)).toBe(jan10);
    expect(studyDay(jan10 + 23 * 3600_000)).toBe(jan10);
  });

  it("到期判断也按凌晨 5 点换日", () => {
    // nextDue = 1 月 10 日（日期锚点）
    const item = {
      ...createReviewProgress(BASE_TIME),
      nextDue: studyDay(new Date(2025, 0, 10, 12, 0).getTime()),
    };
    const jan10 = studyDay(new Date(2025, 0, 10, 12, 0).getTime());

    // 1 月 10 日凌晨 3 点：还算 1 月 9 日 → 没到期
    expect(isDue(item, jan10 + 3 * 3600_000)).toBe(false);
    expect(overdueDays(item, jan10 + 3 * 3600_000)).toBe(0);
    // 1 月 10 日早上 6 点：到期
    expect(isDue(item, jan10 + 6 * 3600_000)).toBe(true);
    expect(overdueDays(item, jan10 + 6 * 3600_000)).toBe(0);
    // 1 月 11 日凌晨 3 点：还算 1 月 10 日 → 逾期 0 天
    expect(overdueDays(item, jan10 + 24 * 3600_000 + 3 * 3600_000)).toBe(0);
    // 1 月 11 日早上 6 点：逾期 1 天
    expect(overdueDays(item, jan10 + 24 * 3600_000 + 6 * 3600_000)).toBe(1);
  });

  it("凌晨 2 点学出来的卡：那还算「昨天」，所以凌晨 5 点就到期", () => {
    const jan10 = studyDay(new Date(2025, 0, 10, 12, 0).getTime());
    // 1 月 11 日凌晨 2 点（学习日仍是 1 月 10 日）
    const lateNight = jan10 + 24 * 3600_000 + 2 * 3600_000;
    const item = createReviewProgress(lateNight);
    // 锚点统一为「明天」= 1 月 11 日这个学习日，它从凌晨 5 点开始
    expect(diffDays(jan10, item.nextDue)).toBe(1);
    expect(new Date(item.nextDue).getUTCHours()).toBe(10);
    expect(isDue(item, lateNight)).toBe(false);
    expect(isDue(item, jan10 + 24 * 3600_000 + 5 * 3600_000)).toBe(true);
  });

  it("nextDue 与 lastReview 写入 UTC 10:00 锚点：在 UTC-10 至 UTC+13:59 全时区都落在同一自然日且兼容旧版 0 点戳", () => {
    const progress = createReviewProgress(BASE_TIME);
    expect(new Date(progress.nextDue).getUTCHours()).toBe(10);
    expect(new Date(progress.lastReview!).getUTCHours()).toBe(10);

    // 验证同一份 UTC 10:00 时间戳在 UTC-10（夏威夷）到 UTC+13（新西兰夏令时）之间都属于同一天
    const dueDate = new Date(progress.nextDue);
    const expectedY = dueDate.getUTCFullYear();
    const expectedM = dueDate.getUTCMonth();
    const expectedD = dueDate.getUTCDate();
    for (const offsetMinutes of [
      -600, -480, -300, 0, 330, 480, 540, 660, 720, 780, 825,
    ]) {
      const shifted = new Date(progress.nextDue + offsetMinutes * 60_000);
      expect(shifted.getUTCFullYear()).toBe(expectedY);
      expect(shifted.getUTCMonth()).toBe(expectedM);
      expect(shifted.getUTCDate()).toBe(expectedD);
    }

    // 旧版存档的本地 0 点毫秒戳仍可正常判定到期与推进
    const legacyDue = addDays(studyDay(BASE_TIME), 1);
    const legacyCard = {
      ...progress,
      nextDue: legacyDue,
      lastReview: studyDay(BASE_TIME),
    };
    expect(isDue(legacyCard, BASE_TIME)).toBe(false);
    expect(isDue(legacyCard, legacyDue + 6 * 3600_000)).toBe(true);
    const advanced = advanceReview(
      legacyCard,
      90,
      legacyDue + 6 * 3600_000,
      0.9,
    );
    expect(new Date(advanced.nextDue).getUTCHours()).toBe(10);
    expect(new Date(advanced.lastReview!).getUTCHours()).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// 2. 算法：状态流转
// ---------------------------------------------------------------------------

describe("记忆模式：状态流转", () => {
  it("新学出来的题进入复习中，默认锚点为明天（第 1 天）", () => {
    const progress = createReviewProgress(BASE_TIME);
    expect(progress.state).toBe("reviewing");
    expect(progress.level).toBe(1);
    expect(diffDays(studyDay(BASE_TIME), progress.nextDue)).toBe(1);
    expect(stateOf(progress)).toBe("reviewing");
  });

  it("答对按 FSRS 推进稳定性；达到毕业稳定性阈值后变成已掌握", () => {
    let now = BASE_TIME;
    let progress = createReviewProgress(now);
    let steps = 0;
    while (progress.state === "reviewing" && steps < 10) {
      now = startOfDay(progress.nextDue) + 6 * 3600_000;
      const prevStability = effectiveStability(progress);
      progress = advanceReview(progress, 90, now, 0.9);
      steps += 1;
      if (progress.state === "reviewing") {
        expect(effectiveStability(progress)).toBeGreaterThan(prevStability);
      }
    }
    expect(progress.state).toBe("mastered");
    expect(progress.nextDue).toBe(0);
    expect(progress.stability).toBeUndefined();
    expect(steps).toBeLessThanOrEqual(5);
  });

  it("逾期后答对获得更大的稳定性增益（间隔效应）", () => {
    const start = createReviewProgress(BASE_TIME);
    const day1 = addDays(studyDay(BASE_TIME), 1) + 6 * 3600_000;
    const after1 = advanceReview(start, 90, day1, 0.9);
    const onTime = advanceReview(
      after1,
      90,
      startOfDay(after1.nextDue) + 6 * 3600_000,
      0.9,
    );
    const overdue = advanceReview(
      after1,
      90,
      addDays(after1.nextDue, 10) + 6 * 3600_000,
      0.9,
    );
    expect(effectiveStability(overdue)).toBeGreaterThan(
      effectiveStability(onTime),
    );
  });

  it("成熟卡遗忘后保留部分底层稳定性（不再一刀切打回 1 天）", () => {
    const mature = {
      state: "reviewing" as const,
      level: 4,
      streak: 0,
      nextDue: studyDay(BASE_TIME),
      lapses: 0,
      stability: 45,
      difficulty: 5.28,
      lastReview: addDays(studyDay(BASE_TIME), -45),
    };
    const failed = resetReview(mature, BASE_TIME);
    expect(failed.state).toBe("reviewing");
    expect(failed.level).toBe(1);
    expect(failed.lapses).toBe(1);
    expect(effectiveStability(failed)).toBeGreaterThan(1);
    expect(effectiveStability(failed)).toBeLessThan(45);
  });

  it("答错归零：留在复习中，level 回到 1", () => {
    let progress = advanceReview(
      createReviewProgress(BASE_TIME),
      90,
      BASE_TIME,
    );
    const failed = resetReview(progress, BASE_TIME);
    expect(failed.state).toBe("reviewing");
    expect(failed.level).toBe(1);
    expect(failed.lapses).toBe(1);
  });

  it("未到期不算 due，逾期天数可算", () => {
    const progress = createReviewProgress(BASE_TIME, 1);
    const day1 = addDays(studyDay(BASE_TIME), 1) + 6 * 60 * 60_000;
    const day3 = addDays(studyDay(BASE_TIME), 3) + 6 * 60 * 60_000;
    expect(isDue(progress, BASE_TIME)).toBe(false);
    expect(isDue(progress, day1)).toBe(true);
    expect(overdueDays(progress, day3)).toBe(2);
  });

  it("复习进度按对数稳定性单调递增并趋近 1", () => {
    expect(reviewProgress(createReviewProgress(BASE_TIME, 1), 90)).toBe(0);
    const early = reviewProgress(
      { ...createReviewProgress(BASE_TIME), stability: 4 },
      90,
    );
    const late = reviewProgress(
      { ...createReviewProgress(BASE_TIME), stability: 45 },
      90,
    );
    expect(early).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(early);
    expect(late).toBeLessThan(1);
  });
});

// ---------------------------------------------------------------------------
// 3. 学习流
// ---------------------------------------------------------------------------

describe("记忆模式：已掌握卡的不变量", () => {
  it("走完阈值：level / streak / nextDue 一起清零", () => {
    const progress = advanceReview(
      { ...createReviewProgress(BASE_TIME), level: 5, stability: 45 },
      90,
      addDays(BASE_TIME, 45),
    );
    expect(progress.state).toBe("mastered");
    expect(progress.level).toBe(0);
    expect(progress.streak).toBe(0);
    expect(progress.nextDue).toBe(0);
    expect(progress.stability).toBeUndefined();
  });

  it("净化把已掌握卡残留的 level / nextDue 也清掉", () => {
    expect(
      normalizeMemoryProgress({
        state: "mastered",
        level: 7,
        streak: 2,
        nextDue: 123,
        lapses: 4,
      }),
    ).toEqual({
      state: "mastered",
      level: 0,
      streak: 0,
      nextDue: 0,
      lapses: 4,
      rev: 0,
    });
  });

  it("离谱的 nextDue（超出 Date 上界）会被净化掉，避免「NaN 天后复习」", () => {
    expect(
      normalizeMemoryProgress({
        state: "reviewing",
        level: 2,
        streak: 0,
        nextDue: 1e30,
        lapses: 0,
      })?.nextDue,
    ).toBe(0);
  });
});

describe("记忆模式：净化", () => {
  it("合法进度能往返，非法结构被拒绝", () => {
    const raw = {
      state: "reviewing" as const,
      level: 3,
      streak: 0,
      nextDue: 123,
      lapses: 2,
    };
    // 净化会补上 rev：老数据没有戳 → 0，而且之后必须原样带回来（同步要用）
    expect(normalizeMemoryProgress(raw)).toEqual({ ...raw, rev: 0 });
    expect(normalizeMemoryProgress({ ...raw, rev: 12345 })).toEqual({
      ...raw,
      rev: 12345,
    });
    expect(normalizeMemoryProgress(null)).toBeNull();
    expect(
      normalizeMemoryProgress({ state: "learning", streak: 2, nextDue: 999 }),
    ).toEqual({
      state: "learning",
      level: 0,
      streak: 2,
      nextDue: 0,
      lapses: 0,
      rev: 0,
    });
  });

  it("设置净化把越界值钳到边界，并无损迁移旧版 graduateLevel", () => {
    expect(sanitizeMemorySettings({ graduateReviews: 1 })).toMatchObject({
      graduateReviews: 2,
    });
    expect(sanitizeMemorySettings({ graduateReviews: 99 })).toMatchObject({
      graduateReviews: 7,
    });
    expect(sanitizeMemorySettings({ targetRetention: 0.5 })).toMatchObject({
      targetRetention: 0.8,
    });
    expect(sanitizeMemorySettings({ targetRetention: 0.99 })).toMatchObject({
      targetRetention: 0.95,
    });
    // 旧版 graduateLevel 无损迁移（7 → 4 次，6 → 3 次）
    expect(sanitizeMemorySettings({ graduateLevel: 6 })).toMatchObject({
      graduateReviews: 3,
      targetRetention: 0.9,
    });
    expect(sanitizeMemorySettings({ graduateLevel: 7 })).toMatchObject({
      graduateReviews: 4,
      targetRetention: 0.9,
    });
    expect(graduateDaysForSettings(4, 0.9)).toBeGreaterThan(90);
    expect(sanitizeMemorySettings(undefined)).toEqual(
      createDefaultMemorySettings(),
    );
  });
});

// 保证 MemoryProgressMap 类型被用到（避免 lint 报未使用）
export type _MemoryProgressMap = MemoryProgressMap;

describe("记忆模式：复习间隔预览（reviewIntervalPreview）", () => {
  it("学习模式返回 null；复习模式答案页按判分前快照投影，降级后仍保持一致", () => {
    const learnSession = makeSession(["a"], { hash: "memory_preview_learn" });
    learnSession.startLearning();
    expect(learnSession.reviewIntervalPreview).toBeNull();

    const hash = "memory_preview_review";
    const card = {
      ...createReviewProgress(addDays(BASE_TIME, -10)),
      level: 3,
      stability: 10,
      difficulty: 5,
      reps: 3,
      lastReview: addDays(BASE_TIME, -10),
      nextDue: studyDay(BASE_TIME),
    };
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: card },
        settings: createDefaultMemorySettings(),
      },
    });
    const session = makeSession(["a"], { hash, now: BASE_TIME });
    session.startReview();

    const askingPreview = session.reviewIntervalPreview;
    expect(askingPreview).not.toBeNull();
    expect(askingPreview?.forget).toMatch(/^\d+ 天$/);
    expect(askingPreview?.fuzzy).toMatch(/^\d+ 天$/);
    expect(askingPreview?.know).toMatch(/^(\d+ 天|毕业)$/);

    // 答案页「知道」：三档预览与题干页完全一致
    session.pick("know");
    flushSync();
    expect(session.reviewIntervalPreview).toEqual(askingPreview);

    // 答案页改判「模糊」：虽然 progress[a] 已被改写，但预览仍按判分前快照投影
    session.changeAnswer("fuzzy");
    flushSync();
    expect(session.reviewIntervalPreview).toEqual(askingPreview);

    // 答案页再改判「忘记」：预览仍一致
    session.changeAnswer("forget");
    flushSync();
    expect(session.reviewIntervalPreview).toEqual(askingPreview);

    // 答案页改回「知道」：预览仍一致
    session.changeAnswer("know");
    flushSync();
    expect(session.reviewIntervalPreview).toEqual(askingPreview);
  });

  it("本轮已因「模糊」降级并重新入队后，知道 / 模糊预览保持已结算间隔，忘记仍按入轮基准重算", () => {
    const hash = "memory_preview_requeued";
    const card = {
      ...createReviewProgress(addDays(BASE_TIME, -15)),
      level: 4,
      stability: 15,
      difficulty: 5,
      reps: 4,
      lastReview: addDays(BASE_TIME, -15),
      nextDue: studyDay(BASE_TIME),
    };
    saveState(hash, {
      ...emptyState(),
      memory: {
        progress: { a: card },
        settings: createDefaultMemorySettings(),
      },
    });
    const session = makeSession(["a"], { hash, now: BASE_TIME });
    session.startReview();

    const firstPreview = session.reviewIntervalPreview!;
    // 第一次选模糊并点下一题重新入队
    session.pick("fuzzy");
    flushSync();
    session.advanceQuestionFlow();
    flushSync();

    // 重新回到题干页：知道 / 模糊都不会再改长期进度，均保持 firstPreview.fuzzy
    const requeuedPreview = session.reviewIntervalPreview!;
    expect(requeuedPreview.know).toBe(firstPreview.fuzzy);
    expect(requeuedPreview.fuzzy).toBe(firstPreview.fuzzy);
    expect(requeuedPreview.forget).toBe(firstPreview.forget);
  });
});
