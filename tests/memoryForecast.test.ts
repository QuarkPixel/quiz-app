import { describe, expect, it } from "vitest";
import { MemorySession } from "@/features/memory/MemorySession.svelte";
import {
  reviewForecastOf,
  todayReviewSummaryOf,
  type MemoryQueryInput,
} from "@/features/memory/sessionQueries";
import { IDLE_FLOW } from "@/features/memory/flow";
import { addDays, studyDay } from "@/features/memory/algorithm";
import { dayKeyOf } from "@/features/memory/day";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import { globalSettingsStore } from "@/features/globalSettings.svelte";
import {
  buildRuntimeState,
  createDefaultSettings,
  createDefaultUiPreferences,
  saveState,
} from "@/store";
import { MEMORY_ANSWER_CODE } from "@/quiz/types/memory/logic";
import type { MemoryBank } from "@/source/types";
import type {
  MemoryProgress,
  MemoryProgressMap,
  MemoryQuestion,
  StoredState,
} from "@/types";

// 2026-12-13 10:00（周日，weekday = 0）
const SUNDAY_MORNING = new Date(2026, 11, 13, 10, 0, 0).getTime();
// 2026-12-14 03:00（周一凌晨 3 点，按 5 点换日仍属于周日学习日）
const MONDAY_PRE_DAWN = new Date(2026, 11, 14, 3, 0, 0).getTime();

function makeQuestions(ids: string[]): MemoryQuestion[] {
  return ids.map((id) => ({
    id,
    type: "memory",
    question: `Q-${id}`,
    answer: `A-${id}`,
  }));
}

function reviewingAt(
  now: number,
  offsetDays: number,
  options?: {
    level?: number;
    stability?: number;
    lastReviewOffset?: number;
  },
): MemoryProgress {
  const today = studyDay(now);
  const stability = options?.stability ?? 2;
  const level = options?.level ?? 2;
  const lastReview = addDays(
    today,
    options?.lastReviewOffset ?? offsetDays - stability,
  );
  return {
    state: "reviewing",
    level,
    streak: 0,
    nextDue: addDays(today, offsetDays),
    lapses: 0,
    stability,
    difficulty: 5.28,
    lastReview,
  };
}

function makeQueryInput(
  ids: string[],
  progress: MemoryProgressMap,
  now: number,
  savedSessions?: StoredState["memory"] extends infer M
    ? M extends { sessions?: infer S }
      ? S
      : never
    : never,
  memorySettings = createDefaultMemorySettings(),
): MemoryQueryInput {
  const questions = makeQuestions(ids);
  const stored: StoredState = {
    masteredIds: [],
    masteredMistakes: {},
    activePool: [],
    currentRound: 0,
    filterType: "all",
    settings: createDefaultSettings(),
    ui: createDefaultUiPreferences(),
    memory: {
      progress,
      settings: memorySettings,
      ...(savedSessions ? { sessions: savedSessions } : {}),
    },
  };
  return {
    appState: buildRuntimeState(questions, stored),
    flow: IDLE_FLOW,
    questions,
    now,
    round: null,
    savedSessions,
  };
}

describe("reviewForecastOf & todayReviewSummaryOf", () => {
  it("从今天起顺延 7 天统计预计待复习量，包含逾期卡片且忽略 7 天外与非复习态", () => {
    const ids = [
      "overdue",
      "today",
      "d1a",
      "d1b",
      "d2",
      "d3",
      "d6",
      "d7",
      "learning",
      "mastered",
      "new",
    ];
    const progress: MemoryProgressMap = {
      overdue: reviewingAt(SUNDAY_MORNING, -2),
      // lastReviewOffset=-2 固定锚在今天，stability=14 确保今日复习后下次间隔 > 7 天，本用例专注基础分桶统计
      today: reviewingAt(SUNDAY_MORNING, 0, {
        level: 3,
        stability: 14,
        lastReviewOffset: -2,
      }),
      d1a: reviewingAt(SUNDAY_MORNING, 1),
      d1b: reviewingAt(SUNDAY_MORNING, 1),
      d2: reviewingAt(SUNDAY_MORNING, 2),
      d3: reviewingAt(SUNDAY_MORNING, 3),
      d6: reviewingAt(SUNDAY_MORNING, 6),
      d7: reviewingAt(SUNDAY_MORNING, 7),
      learning: {
        state: "learning",
        level: 0,
        streak: 1,
        nextDue: 0,
        lapses: 0,
      },
      mastered: {
        state: "mastered",
        level: 0,
        streak: 0,
        nextDue: 0,
        lapses: 0,
      },
    };

    const forecast = reviewForecastOf(
      makeQueryInput(ids, progress, SUNDAY_MORNING),
      7,
    );

    expect(forecast.map((d) => d.weekday)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(forecast.map((d) => d.count)).toEqual([2, 2, 1, 1, 0, 0, 1]);
    expect(forecast.map((d) => d.done)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it("遵循凌晨 5 点换日规则：周一凌晨 3 点首列仍为周日（SUN）", () => {
    const forecast = reviewForecastOf(
      makeQueryInput(
        ["q1"],
        { q1: reviewingAt(MONDAY_PRE_DAWN, 0) },
        MONDAY_PRE_DAWN,
      ),
      7,
    );

    expect(forecast[0].dayKey).toBe(20261213);
    expect(forecast[0].weekday).toBe(0);
    expect(forecast[1].weekday).toBe(1);
    expect(forecast[0].count).toBe(1);
  });

  it("今天已复习一部分或全部完成时，今日总量仍保持原本数量不扣减", () => {
    const todayKey = dayKeyOf(SUNDAY_MORNING);
    const ids = ["q1", "q2", "q3", "q4"];
    // 假设 q1 / q2 今天已经复习完（nextDue 被推到 4 天后），q3 / q4 仍待复习
    const progress: MemoryProgressMap = {
      q1: reviewingAt(SUNDAY_MORNING, 4, {
        level: 2,
        stability: 4,
        lastReviewOffset: 0,
      }),
      q2: reviewingAt(SUNDAY_MORNING, 4, {
        level: 2,
        stability: 4,
        lastReviewOffset: 0,
      }),
      q3: reviewingAt(SUNDAY_MORNING, 0),
      q4: reviewingAt(SUNDAY_MORNING, 0),
    };
    const savedSessions = {
      review: {
        day: todayKey,
        queue: ["q3", "q4"],
        currentId: null,
        answered: false,
        doneIds: ["q1", "q2"],
        touchedIds: ["q1", "q2"],
        targets: {},
        failed: [],
        streaks: {},
        rev: 1,
      },
    };

    const input = makeQueryInput(ids, progress, SUNDAY_MORNING, savedSessions);
    expect(todayReviewSummaryOf(input)).toEqual({ total: 4, done: 2 });

    const forecast = reviewForecastOf(input, 7);
    expect(forecast[0].count).toBe(4);
    expect(forecast[0].done).toBe(2);
    // q1 / q2 基准都在第 4 天，经全局负载均衡自动错开到相邻天（[3, 5] 合计 2 题）
    expect(forecast[3].count + forecast[4].count + forecast[5].count).toBe(2);
    expect(forecast[4].count).toBe(1);
  });

  it("端到端 MemorySession：复习完今日全部卡片并退出后，今日总量仍保留原本题数", () => {
    localStorage.clear();
    const questions = makeQuestions(["q1", "q2", "q3"]);
    const bank: MemoryBank = {
      id: "forecast-e2e-bank",
      name: "预报测试",
      mode: "memory",
      questions,
    };
    saveState(bank.id, {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: createDefaultUiPreferences(),
      memory: {
        progress: {
          q1: reviewingAt(SUNDAY_MORNING, 0),
          q2: reviewingAt(SUNDAY_MORNING, 0),
          q3: reviewingAt(SUNDAY_MORNING, 0),
        },
        settings: createDefaultMemorySettings(),
      },
    });

    const session = new MemorySession(
      bank,
      { flash: () => {}, toast: () => {} },
      globalSettingsStore,
      { now: () => SUNDAY_MORNING },
    );

    expect(session.reviewForecast[0]).toMatchObject({ count: 3, done: 0 });

    const reviewOne = () => {
      session.selectedAnswers = [MEMORY_ANSWER_CODE.know];
      session.submit();
      session.advanceQuestionFlow();
    };

    session.startReview();
    // 复习完第 1 题
    reviewOne();
    expect(session.reviewableCount).toBe(2);
    expect(session.reviewForecast[0]).toMatchObject({ count: 3, done: 1 });

    // 复习完剩余 2 题，本轮复习自动完成回到首页
    reviewOne();
    reviewOne();

    expect(session.run).toBe("idle");
    expect(session.reviewableCount).toBe(0);
    expect(session.reviewForecast[0]).toMatchObject({ count: 3, done: 3 });
  });

  it("明天待复习的卡按「知道」顺延推算，窗口内再次到期日也计入预计待复习量", () => {
    // q1 今天刚学完出池（S=1，明天首夜验货）；明天标「知道」后基准间隔 4 天 → 第 5 天再次出现
    const progress: MemoryProgressMap = {
      q1: reviewingAt(SUNDAY_MORNING, 1, {
        level: 1,
        stability: 1,
        lastReviewOffset: 0,
      }),
    };
    const forecast = reviewForecastOf(
      makeQueryInput(["q1"], progress, SUNDAY_MORNING),
      7,
    );

    expect(forecast.map((d) => d.count)).toEqual([0, 1, 0, 0, 0, 1, 0]);
  });

  it("今天尚未复习的卡按「知道」顺延推算，实际完成前后未来柱条保持一致", () => {
    const today = studyDay(SUNDAY_MORNING);
    const progress: MemoryProgressMap = {
      q1: reviewingAt(SUNDAY_MORNING, 0, {
        level: 1,
        stability: 1,
        lastReviewOffset: -1,
      }),
    };

    const before = reviewForecastOf(
      makeQueryInput(["q1"], progress, SUNDAY_MORNING),
      7,
    );
    // 第 0 天复习标「知道」→ 第 4 天再次出现
    expect(before.map((d) => d.count)).toEqual([1, 0, 0, 0, 1, 0, 0]);

    // 模拟今天实际完成 q1（标「知道」后 nextDue = 第 4 天，lastReview = 今天）
    const afterProgress: MemoryProgressMap = {
      q1: {
        state: "reviewing",
        level: 2,
        streak: 0,
        nextDue: addDays(today, 4),
        lapses: 0,
        stability: 4,
        difficulty: 5.28,
        lastReview: today,
      },
    };
    const after = reviewForecastOf(
      makeQueryInput(["q1"], afterProgress, SUNDAY_MORNING, {
        review: {
          day: dayKeyOf(SUNDAY_MORNING),
          queue: [],
          currentId: null,
          answered: false,
          doneIds: ["q1"],
          touchedIds: ["q1"],
          targets: {},
          failed: [],
          streaks: {},
          rev: 1,
        },
      }),
      7,
    );
    expect(after.map((d) => d.count)).toEqual([1, 0, 0, 0, 1, 0, 0]);
    expect(after[0].done).toBe(1);
  });

  it("高留存率下间隔更短时，同一张卡在 7 日窗口内可连续多次计入", () => {
    const progress: MemoryProgressMap = {
      q1: reviewingAt(SUNDAY_MORNING, 0, {
        level: 1,
        stability: 1,
        lastReviewOffset: -1,
      }),
    };
    const highRetention = {
      ...createDefaultMemorySettings(),
      targetRetention: 0.95,
    };
    const forecast = reviewForecastOf(
      makeQueryInput(
        ["q1"],
        progress,
        SUNDAY_MORNING,
        undefined,
        highRetention,
      ),
      7,
    );

    // 95% 留存率下，第 0 天标「知道」后约 2 天后（第 2 天）再审，第 2 天再标「知道」后约 4 天后（第 6 天）再审
    expect(forecast[0].count).toBe(1);
    const futureTotal = forecast.slice(1).reduce((sum, d) => sum + d.count, 0);
    expect(futureTotal).toBeGreaterThanOrEqual(2);
  });

  it("复习后达到毕业稳定性的卡片不会在后续日期重复计入", () => {
    // graduateReviews = 2，默认 90% 留存率；S=4 的卡再标一次「知道」即毕业
    const fastGraduate = {
      ...createDefaultMemorySettings(),
      graduateReviews: 2,
    };
    const progress: MemoryProgressMap = {
      q1: reviewingAt(SUNDAY_MORNING, 1, {
        level: 2,
        stability: 4,
        lastReviewOffset: -3,
      }),
    };
    const forecast = reviewForecastOf(
      makeQueryInput(["q1"], progress, SUNDAY_MORNING, undefined, fastGraduate),
      7,
    );

    expect(forecast.map((d) => d.count)).toEqual([0, 1, 0, 0, 0, 0, 0]);
  });
});
