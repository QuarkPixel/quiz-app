import { describe, expect, it } from "vitest";
import {
  addDays,
  advanceReview,
  learningGraduationWindow,
  reviewLoadWindow,
  scheduleReviewOffsets,
  studyDay,
} from "../src/features/memory/algorithm";
import { applyMemoryAnswerTransition } from "../src/features/memory/answer";
import { IDLE_FLOW, startReview as beginReviewRun } from "../src/features/memory/flow";
import { normalizeMemoryProgress } from "../src/features/memory/normalize";
import {
  createReviewSession,
  mergeReviewSession,
  normalizeReviewSession,
} from "../src/features/memory/session";
import { reviewForecastOf, dueCountOf, reviewQueueTodayOf } from "../src/features/memory/sessionQueries";
import { createDefaultMemorySettings } from "../src/features/memory/settings";
import type { MemoryProgress, RuntimeState } from "../src/types";

const BASE_TIME = new Date(2025, 0, 10, 12, 0).getTime();
const TODAY = studyDay(BASE_TIME);

function baseRuntime(progress: Record<string, MemoryProgress>): RuntimeState {
  return {
    activePool: [],
    masteredIds: [],
    masteredMistakes: {},
    currentRound: 0,
    settings: {
      activePoolSize: 5,
      correctStreakToMaster: 3,
      selectionMode: "random",
      autoAdvanceCorrect: false,
      allowSkip: false,
    },
    ui: { sidebarCollapsed: false },
    filterType: "all",
    memory: {
      progress,
      settings: createDefaultMemorySettings(),
    },
  };
}

describe("记忆模式：全局确定性负载均衡与首轮优先级", () => {
  it("学习出池窗口：忘记 [1,1] / 模糊 [1,2] / 一路知道 [1,3]", () => {
    expect(learningGraduationWindow(1, false)).toEqual([1, 1]);
    expect(learningGraduationWindow(1, true)).toEqual([1, 1]);
    expect(learningGraduationWindow(0, true)).toEqual([1, 2]);
    expect(learningGraduationWindow(0, false)).toEqual([1, 3]);
  });

  it("常规窗口大小随理想间隔平滑放宽，短期巩固不挪动", () => {
    expect(reviewLoadWindow(1)).toEqual([1, 1]);
    expect(reviewLoadWindow(2)).toEqual([2, 2]);
    expect(reviewLoadWindow(4)).toEqual([3, 5]);
    expect(reviewLoadWindow(14)).toEqual([12, 16]);
    expect(reviewLoadWindow(40)).toEqual([36, 44]);
    expect(reviewLoadWindow(120)).toEqual([115, 125]);
  });

  it("全局排班：即使「知道」的 id 排在前面，模糊卡也优先留在第 1 天，知道卡让位到第 2/3 天", () => {
    const day1 = addDays(TODAY, 1);
    const makeFirst = (extra?: Partial<MemoryProgress>): MemoryProgress => ({
      state: "reviewing",
      level: 1,
      streak: 0,
      nextDue: day1,
      lapses: 0,
      stability: 1,
      difficulty: 5.28,
      lastReview: TODAY,
      ...extra,
    });

    const progress: Record<string, MemoryProgress> = {
      a_clean1: makeFirst(),
      b_clean2: makeFirst(),
      c_clean3: makeFirst(),
      d_fuzzy1: makeFirst({ fuzzy: true }),
      e_fuzzy2: makeFirst({ fuzzy: true }),
      f_forget1: makeFirst({ lapses: 1 }),
    };

    const offsets = scheduleReviewOffsets(progress, BASE_TIME);
    expect(offsets.get("f_forget1")).toBe(1);
    expect(offsets.get("d_fuzzy1")).toBe(1);
    expect(offsets.get("e_fuzzy2")).toBe(1);

    const byDay = new Map<number, number>();
    for (const off of offsets.values()) {
      byDay.set(off, (byDay.get(off) ?? 0) + 1);
    }
    expect(byDay.get(1)).toBe(3);
    expect((byDay.get(2) ?? 0) + (byDay.get(3) ?? 0)).toBe(3);
  });

  it("跨天推进到第 1 天后，今日待复习数与昨日「预计待复习」完全一致（2/2/1）", () => {
    const day1 = addDays(TODAY, 1);
    const makeFirst = (extra?: Partial<MemoryProgress>): MemoryProgress => ({
      state: "reviewing",
      level: 1,
      streak: 0,
      nextDue: day1,
      lapses: 0,
      stability: 1,
      difficulty: 5.28,
      lastReview: TODAY,
      ...extra,
    });
    const questions = ["I-1-1", "I-1-2", "I-1-4", "I-1-5", "I-2-2"].map((id) => ({
      id,
      type: "memory" as const,
      question: id,
      answer: id,
    }));
    const progress: Record<string, MemoryProgress> = {
      "I-1-1": makeFirst(),
      "I-1-2": makeFirst(),
      "I-1-4": makeFirst({ fuzzy: true }),
      "I-1-5": makeFirst({ fuzzy: true }),
      "I-2-2": makeFirst(),
    };

    const day0Forecast = reviewForecastOf(
      {
        appState: baseRuntime(progress),
        flow: IDLE_FLOW,
        questions,
        now: BASE_TIME,
        round: null,
        savedSessions: undefined,
      },
      7,
    );
    expect([day0Forecast[1].count, day0Forecast[2].count, day0Forecast[3].count]).toEqual([2, 2, 1]);

    // 往前加一天到明天（12 月 23 日早上 6 点）
    const tomorrow = day1 + 6 * 3600_000;
    const inputTomorrow = {
      appState: baseRuntime(progress),
      flow: IDLE_FLOW,
      questions,
      now: tomorrow,
      round: null,
      savedSessions: undefined,
    };
    expect(dueCountOf(inputTomorrow)).toBe(2);
    expect(reviewQueueTodayOf(inputTomorrow).map((q) => q.id)).toEqual(["I-1-4", "I-1-5"]);
    const day1Forecast = reviewForecastOf(inputTomorrow, 7);
    expect([day1Forecast[0].count, day1Forecast[1].count, day1Forecast[2].count]).toEqual([2, 2, 1]);
  });

  it("全局排班：削平未来波峰，且不移动已到期/逾期卡，与键序无关", () => {
    const progressA: Record<string, MemoryProgress> = {
      overdue: {
        state: "reviewing",
        level: 2,
        streak: 0,
        nextDue: addDays(TODAY, -2),
        lapses: 0,
        stability: 4,
        difficulty: 5.28,
        lastReview: addDays(TODAY, -6),
      },
    };
    for (let i = 0; i < 10; i += 1) {
      progressA[`p_${i}`] = {
        state: "reviewing",
        level: 2,
        streak: 0,
        nextDue: addDays(TODAY, 4),
        lapses: 0,
        stability: 4,
        difficulty: 5.28,
        lastReview: TODAY,
      };
    }

    const progressB = Object.fromEntries(Object.entries(progressA).reverse());
    const offA = scheduleReviewOffsets(progressA, BASE_TIME);
    const offB = scheduleReviewOffsets(progressB, BASE_TIME);

    expect(offA).toEqual(offB);
    expect(offA.get("overdue")).toBe(-2);

    const dayCounts = new Map<number, number>();
    for (const [id, off] of offA) {
      if (id === "overdue") continue;
      dayCounts.set(off, (dayCounts.get(off) ?? 0) + 1);
    }
    // 原本第 4 天 10 题，平滑后分散到 [3, 5] 天
    expect(dayCounts.get(4) ?? 0).toBeLessThan(10);
    expect((dayCounts.get(3) ?? 0) + (dayCounts.get(4) ?? 0) + (dayCounts.get(5) ?? 0)).toBe(10);
  });

  it("reviewForecastOf 使用全局排班结果而非原始堆积值", () => {
    const questions = Array.from({ length: 10 }, (_, i) => ({
      id: `q${i}`,
      type: "memory" as const,
      question: `Q${i}`,
      answer: `A${i}`,
    }));
    const progress = Object.fromEntries(
      questions.map((q) => [
        q.id,
        {
          state: "reviewing" as const,
          level: 2,
          streak: 0,
          nextDue: addDays(TODAY, 3),
          lapses: 0,
          stability: 3,
          difficulty: 5.28,
          lastReview: TODAY,
        },
      ]),
    );
    const forecast = reviewForecastOf(
      {
        appState: baseRuntime(progress),
        flow: IDLE_FLOW,
        questions,
        now: BASE_TIME,
        round: null,
        savedSessions: undefined,
      },
      7,
    );
    expect(forecast[3].count).toBeLessThan(10);
    expect(forecast[2].count + forecast[3].count + forecast[4].count).toBe(10);
  });

  it("fuzzy 标记保留至首轮 reviewing (level === 1)，完成首次复习后清除", () => {
    const reviewingFuzzy = normalizeMemoryProgress({
      state: "reviewing",
      level: 1,
      streak: 0,
      nextDue: addDays(TODAY, 1),
      lapses: 0,
      fuzzy: true,
      stability: 1,
      difficulty: 5.28,
      lastReview: TODAY,
      rev: 3,
    });
    expect(reviewingFuzzy?.fuzzy).toBe(true);

    // level > 1 的复习卡不再保留 fuzzy
    const reviewingLevel2 = normalizeMemoryProgress({
      state: "reviewing",
      level: 2,
      streak: 0,
      nextDue: addDays(TODAY, 4),
      lapses: 0,
      fuzzy: true,
      stability: 4,
      difficulty: 5.28,
      lastReview: TODAY,
      rev: 4,
    });
    expect(reviewingLevel2?.fuzzy).toBeUndefined();

    // 学习中点模糊 → 出池进 level 1 时保留 fuzzy: true → 首次复习 advanceReview 后清除
    const afterFuzzy = applyMemoryAnswerTransition({
      run: "learning",
      questionId: "q1",
      kind: "fuzzy",
      baseState: baseRuntime({}),
      flow: IDLE_FLOW,
      streakToLearn: 1,
      requiredStreak: 1,
      now: BASE_TIME,
      savedSessions: undefined,
    });
    expect(afterFuzzy.state.memory?.progress.q1.fuzzy).toBe(true);

    const afterKnow = applyMemoryAnswerTransition({
      run: "learning",
      questionId: "q1",
      kind: "know",
      baseState: afterFuzzy.state,
      flow: afterFuzzy.flow,
      streakToLearn: 1,
      requiredStreak: 1,
      now: BASE_TIME,
      savedSessions: undefined,
    });
    const graduated = afterKnow.state.memory?.progress.q1!;
    expect(graduated.state).toBe("reviewing");
    expect(graduated.level).toBe(1);
    expect(graduated.fuzzy).toBe(true);
    expect(graduated.nextDue).toBe(addDays(TODAY, 1));

    const advanced = advanceReview(graduated, 116, addDays(TODAY, 1) + 6 * 3600_000);
    expect(advanced.fuzzy).toBeUndefined();
  });

  it("MemoryReviewSession.penalties 跨刷新净化与同步合并均保留，升级 模糊→忘记 正常结算", () => {
    const baseCard: MemoryProgress = {
      state: "reviewing",
      level: 3,
      streak: 0,
      nextDue: TODAY,
      lapses: 0,
      stability: 10,
      difficulty: 5.28,
      lastReview: addDays(TODAY, -10),
      rev: 1,
    };
    const session = createReviewSession({
      day: 20250110,
      queue: ["q1"],
      currentId: "q1",
      answered: false,
      doneIds: [],
      touchedIds: ["q1"],
      targets: { q1: 3 },
      failed: ["q1"],
      streaks: { q1: 0 },
      penalties: { q1: { kind: "fuzzy", base: baseCard } },
      rev: 2,
    });

    const restored = normalizeReviewSession(JSON.parse(JSON.stringify(session)));
    expect(restored?.penalties?.q1).toEqual({ kind: "fuzzy", base: baseCard });

    const forgetSide = createReviewSession({
      ...session,
      penalties: { q1: { kind: "forget", base: baseCard } },
      rev: 3,
    });
    const mergedAB = mergeReviewSession(session, forgetSide);
    const mergedBA = mergeReviewSession(forgetSide, session);
    expect(mergedAB?.penalties?.q1.kind).toBe("forget");
    expect(mergedBA?.penalties?.q1.kind).toBe("forget");

    const restoredFlow = beginReviewRun(["q1"], {
      target: restored!.targets,
      reviewed: restored!.doneIds,
      touched: restored!.touchedIds,
      failed: restored!.failed,
      streaks: restored!.streaks,
      penalties: restored!.penalties,
    });
    const upgraded = applyMemoryAnswerTransition({
      run: "reviewing",
      questionId: "q1",
      kind: "forget",
      baseState: baseRuntime({
        q1: { ...baseCard, stability: 12, nextDue: addDays(TODAY, 12) },
      }),
      flow: restoredFlow,
      streakToLearn: 3,
      requiredStreak: 3,
      now: BASE_TIME,
      savedSessions: undefined,
    });
    expect(upgraded.state.memory?.progress.q1.lapses).toBe(1);
    expect(
      upgraded.flow.run.kind === "reviewing" &&
        upgraded.flow.run.review.penalties?.q1.kind,
    ).toBe("forget");
  });
});
