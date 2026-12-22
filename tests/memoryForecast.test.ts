import { describe, expect, it } from "vitest";
import { MemorySession } from "../src/features/memory/MemorySession.svelte";
import {
  reviewForecastOf,
  todayReviewSummaryOf,
  type MemoryQueryInput,
} from "../src/features/memory/sessionQueries";
import { IDLE_FLOW } from "../src/features/memory/flow";
import { addDays, studyDay } from "../src/features/memory/algorithm";
import { dayKeyOf } from "../src/features/memory/day";
import { createDefaultMemorySettings } from "../src/features/memory/settings";
import { globalSettingsStore } from "../src/features/globalSettings.svelte";
import {
  buildRuntimeState,
  createDefaultSettings,
  createDefaultUiPreferences,
  saveState,
} from "../src/store";
import { MEMORY_ANSWER_CODE } from "../src/quiz/types/memory/logic";
import type { MemoryBank } from "../src/source/types";
import type {
  MemoryProgress,
  MemoryProgressMap,
  MemoryQuestion,
  StoredState,
} from "../src/types";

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

function reviewingAt(now: number, offsetDays: number): MemoryProgress {
  return {
    state: "reviewing",
    level: 2,
    streak: 0,
    nextDue: addDays(studyDay(now), offsetDays),
    lapses: 0,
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
      settings: createDefaultMemorySettings(),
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
      today: reviewingAt(SUNDAY_MORNING, 0),
      d1a: reviewingAt(SUNDAY_MORNING, 1),
      d1b: reviewingAt(SUNDAY_MORNING, 1),
      d2: reviewingAt(SUNDAY_MORNING, 2),
      d3: reviewingAt(SUNDAY_MORNING, 3),
      d6: reviewingAt(SUNDAY_MORNING, 6),
      d7: reviewingAt(SUNDAY_MORNING, 7),
      learning: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 },
      mastered: { state: "mastered", level: 0, streak: 0, nextDue: 0, lapses: 0 },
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
      makeQueryInput(["q1"], { q1: reviewingAt(MONDAY_PRE_DAWN, 0) }, MONDAY_PRE_DAWN),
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
      q1: reviewingAt(SUNDAY_MORNING, 4),
      q2: reviewingAt(SUNDAY_MORNING, 4),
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
});
