// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  addDays,
  diffDays,
  advanceReview,
  fuzzyReview,
  reviewLoadWindow,
  scheduleReviewOffsets,
  studyDay,
} from "@/features/memory/algorithm";
import { applyMemoryAnswerTransition } from "@/features/memory/answer";
import {
  IDLE_FLOW,
  startReview as beginReviewRun,
} from "@/features/memory/flow";
import { normalizeMemoryProgress } from "@/features/memory/normalize";
import {
  createReviewSession,
  normalizeReviewSession,
} from "@/features/memory/session";
import {
  reviewForecastOf,
  dueCountOf,
  reviewQueueTodayOf,
} from "@/features/memory/sessionQueries";
import { dayKeyOf } from "@/features/memory/day";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import { createDefaultTtsSettings } from "@/tts/settings";
import type { MemoryProgress, RuntimeState } from "@/types";

const BASE_TIME = new Date(2025, 0, 10, 12, 0).getTime();
const TODAY = studyDay(BASE_TIME);

function baseRuntime(progress: Record<string, MemoryProgress>): RuntimeState {
  return {
    activePool: [],
    pendingIds: [],
    masteredIds: [],
    masteredMistakes: {},
    currentRound: 0,
    settings: {
      activePoolSize: 5,
      correctStreakToMaster: 3,
      correctStreakAfterMistake: 4,
      selectionMode: "random",
      notifyNewQuestionInPool: false,
      autoSubmitOnSelection: false,
      autoNextOnCorrect: false,
      retryBlankOnWrong: false,
      tts: createDefaultTtsSettings(),
    },
    ui: { progressFocused: false, showPool: false },
    filterType: "all",
    memory: {
      progress,
      settings: createDefaultMemorySettings(),
    },
  };
}

describe("记忆模式：全局确定性负载均衡与首轮优先级", () => {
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
    const questions = ["I-1-1", "I-1-2", "I-1-4", "I-1-5", "I-2-2"].map(
      (id) => ({
        id,
        type: "memory" as const,
        question: id,
        answer: id,
      }),
    );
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
    expect([
      day0Forecast[1].count,
      day0Forecast[2].count,
      day0Forecast[3].count,
    ]).toEqual([2, 2, 1]);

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
    expect(reviewQueueTodayOf(inputTomorrow).map((q) => q.id)).toEqual([
      "I-1-4",
      "I-1-5",
    ]);
    const day1Forecast = reviewForecastOf(inputTomorrow, 7);
    expect([
      day1Forecast[0].count,
      day1Forecast[1].count,
      day1Forecast[2].count,
    ]).toEqual([2, 2, 1]);

    // 复习完今天的两题（I-1-4、I-1-5 被推进到 +4 天后），今天的槽位必须被冻结住，
    // 不能把明天/后天的卡提前拉回今天导致 2/2/1 变成 4/1/0
    const afterDoneProgress: Record<string, MemoryProgress> = {
      ...progress,
      "I-1-4": {
        ...progress["I-1-4"],
        level: 2,
        nextDue: addDays(day1, 4),
        stability: 4,
        lastReview: day1,
      },
      "I-1-5": {
        ...progress["I-1-5"],
        level: 2,
        nextDue: addDays(day1, 4),
        stability: 4,
        lastReview: day1,
      },
    };
    delete afterDoneProgress["I-1-4"].fuzzy;
    delete afterDoneProgress["I-1-5"].fuzzy;

    const afterDoneInput = {
      appState: baseRuntime(afterDoneProgress),
      flow: IDLE_FLOW,
      questions,
      now: tomorrow,
      round: null,
      savedSessions: {
        review: {
          day: dayKeyOf(tomorrow),
          queue: [],
          currentId: null,
          answered: false,
          doneIds: ["I-1-4", "I-1-5"],
          touchedIds: ["I-1-4", "I-1-5"],
          targets: {},
          failed: [],
          streaks: {},
          rev: 2,
        },
      },
    };
    expect(dueCountOf(afterDoneInput)).toBe(0);
    expect(reviewQueueTodayOf(afterDoneInput)).toEqual([]);
    const afterDoneForecast = reviewForecastOf(afterDoneInput, 7);
    expect([
      afterDoneForecast[0].count,
      afterDoneForecast[1].count,
      afterDoneForecast[2].count,
    ]).toEqual([2, 2, 1]);
    expect(afterDoneForecast[0].done).toBe(2);

    // 推进到第 2 天（1 月 12 日）：剩余 3 张「一路知道」卡虽然 nextDue=第 1 天（origOffset=-1），
    // 但仍落在各自允许顺延窗口内，必须继续保持 2 / 1（而非全部雪崩成 3 / 0 并误标逾期 1 天）
    const day2 = addDays(TODAY, 2);
    const day2Morning = day2 + 6 * 3600_000;
    const day2Offsets = scheduleReviewOffsets(afterDoneProgress, day2Morning);
    const day2Input = {
      appState: baseRuntime(afterDoneProgress),
      flow: IDLE_FLOW,
      questions,
      now: day2Morning,
      round: null,
      savedSessions: undefined,
    };
    expect(dueCountOf(day2Input)).toBe(2);
    const day2Forecast = reviewForecastOf(day2Input, 7);
    expect([day2Forecast[0].count, day2Forecast[1].count]).toEqual([2, 1]);
    // 当天待复习卡偏移应为 0（今天复习），不是 -1（逾期 1 天）
    for (const q of reviewQueueTodayOf(day2Input)) {
      expect(day2Offsets.get(q.id)).toBe(0);
    }

    // 推进到第 3 天（假设第 2 天这 2 张复习完了，剩最后 1 张）：最后 1 张仍为 offset=0（今天复习）
    const day2DueIds = new Set(reviewQueueTodayOf(day2Input).map((q) => q.id));
    const afterDay2Progress: Record<string, MemoryProgress> = {
      ...afterDoneProgress,
    };
    for (const id of day2DueIds) {
      afterDay2Progress[id] = {
        ...afterDay2Progress[id],
        level: 2,
        nextDue: addDays(day2, 4),
        stability: 4,
        lastReview: day2,
      };
    }
    const day3 = addDays(TODAY, 3);
    const day3Morning = day3 + 6 * 3600_000;
    const day3Offsets = scheduleReviewOffsets(afterDay2Progress, day3Morning);
    const remainingId = ["I-1-1", "I-1-2", "I-2-2"].find(
      (id) => !day2DueIds.has(id),
    )!;
    expect(day3Offsets.get(remainingId)).toBe(0);

    // 若第 3 天也没复习，推进到第 4 天才真正超出窗口成为逾期
    const day4Morning = addDays(TODAY, 4) + 6 * 3600_000;
    expect(
      scheduleReviewOffsets(afterDay2Progress, day4Morning).get(remainingId),
    ).toBeLessThan(0);
  });

  it("常规复习卡（level >= 2）按自身间隔平滑，临近到期不弹回尖峰，实际逐日分摊", () => {
    const day4 = addDays(TODAY, 4);
    const progress: Record<string, MemoryProgress> = {};
    for (let i = 0; i < 10; i += 1) {
      progress[`r_${i}`] = {
        state: "reviewing",
        level: 2,
        streak: 0,
        nextDue: day4,
        lapses: 0,
        stability: 4,
        difficulty: 5.28,
        lastReview: TODAY,
      };
    }

    // 第 0 天（origOffset=4）：分散到第 3/4/5 天
    const countByAbsDay = (
      now: number,
      p: Record<string, MemoryProgress>,
      occupied = 0,
    ) => {
      const today = studyDay(now);
      const map = new Map<number, number>();
      for (const off of scheduleReviewOffsets(p, now, occupied).values()) {
        const abs = diffDays(TODAY, addDays(today, off));
        map.set(abs, (map.get(abs) ?? 0) + 1);
      }
      return [map.get(3) ?? 0, map.get(4) ?? 0, map.get(5) ?? 0];
    };

    const distDay0 = countByAbsDay(BASE_TIME, progress);
    expect(distDay0[0]).toBeGreaterThan(0);
    expect(distDay0[2]).toBeGreaterThan(0);
    expect(distDay0[0] + distDay0[1] + distDay0[2]).toBe(10);

    // 第 2 天（origOffset=2）：不能坍缩成 [0, 10, 0]
    const day2 = addDays(TODAY, 2) + 6 * 3600_000;
    expect(countByAbsDay(day2, progress)).toEqual(distDay0);

    // 第 3 天（origOffset=1）：提前分摊的那批卡真的在今天到期
    const day3 = addDays(TODAY, 3) + 6 * 3600_000;
    expect(countByAbsDay(day3, progress)).toEqual(distDay0);
    const day3Due = [...scheduleReviewOffsets(progress, day3).entries()]
      .filter(([, off]) => off <= 0)
      .map(([id]) => id);
    expect(day3Due.length).toBe(distDay0[0]);

    // 第 3 天复习完这批卡后，推进到第 4 天：仍有部分留在第 5 天
    const afterDay3: Record<string, MemoryProgress> = { ...progress };
    for (const id of day3Due) {
      afterDay3[id] = {
        ...afterDay3[id],
        level: 3,
        nextDue: addDays(addDays(TODAY, 3), 14),
        stability: 14,
        lastReview: addDays(TODAY, 3),
      };
    }
    const day4Morning = addDays(TODAY, 4) + 6 * 3600_000;
    const day4Due = [...scheduleReviewOffsets(afterDay3, day4Morning).entries()]
      .filter(([id, off]) => !day3Due.includes(id) && off <= 0)
      .map(([id]) => id);
    expect(day4Due.length).toBe(distDay0[1]);
  });

  it("当日内降级待补连对、复习落到明天、或同日新学大量卡片，都不会把未来卡拽回今天", () => {
    const day1 = addDays(TODAY, 1);
    const day1Morning = day1 + 6 * 3600_000;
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
    const baseQuestions = ["I-1-1", "I-1-2", "I-1-4", "I-1-5", "I-2-2"].map(
      (id) => ({
        id,
        type: "memory" as const,
        question: id,
        answer: id,
      }),
    );
    const progress: Record<string, MemoryProgress> = {
      "I-1-1": makeFirst(),
      "I-1-2": makeFirst(),
      "I-1-4": makeFirst({ fuzzy: true }),
      "I-1-5": makeFirst({ fuzzy: true }),
      "I-2-2": makeFirst(),
    };

    // 场景 A：复习中点「忘记」I-1-4（nextDue 立刻改到明天，但尚未进入 doneIds，仍在 retry targets 中）
    const afterForgetProgress: Record<string, MemoryProgress> = {
      ...progress,
      "I-1-4": {
        ...progress["I-1-4"],
        lapses: 1,
        nextDue: addDays(day1, 1),
        lastReview: day1,
      },
    };
    delete afterForgetProgress["I-1-4"].fuzzy;
    const retryInput = {
      appState: baseRuntime(afterForgetProgress),
      flow: IDLE_FLOW,
      questions: baseQuestions,
      now: day1Morning,
      round: null,
      savedSessions: {
        review: {
          day: dayKeyOf(day1Morning),
          queue: ["I-1-5", "I-1-4"],
          currentId: "I-1-5",
          answered: false,
          doneIds: [],
          touchedIds: ["I-1-4"],
          targets: { "I-1-4": 3 },
          failed: ["I-1-4"],
          streaks: { "I-1-4": 0 },
          rev: 1,
        },
      },
    };
    // 今日队列只应包含未复习的 I-1-5 + 待重练的 I-1-4，绝不能把 I-1-1 拽回今天
    expect(reviewQueueTodayOf(retryInput).map((q) => q.id)).toEqual([
      "I-1-5",
      "I-1-4",
    ]);
    expect(dueCountOf(retryInput)).toBe(1);

    // 场景 B：今日 2 张都完成，且都因降级/高留存落到明天（+1 天）
    const bothToTomorrow: Record<string, MemoryProgress> = {
      ...progress,
      "I-1-4": {
        ...progress["I-1-4"],
        lapses: 1,
        nextDue: addDays(day1, 1),
        lastReview: day1,
      },
      "I-1-5": {
        ...progress["I-1-5"],
        lapses: 1,
        nextDue: addDays(day1, 1),
        lastReview: day1,
      },
    };
    delete bothToTomorrow["I-1-4"].fuzzy;
    delete bothToTomorrow["I-1-5"].fuzzy;
    const doneSession = {
      review: {
        day: dayKeyOf(day1Morning),
        queue: [],
        currentId: null,
        answered: false,
        doneIds: ["I-1-4", "I-1-5"],
        touchedIds: ["I-1-4", "I-1-5"],
        targets: {},
        failed: [],
        streaks: {},
        rev: 2,
      },
    };
    const afterBothDoneInput = {
      appState: baseRuntime(bothToTomorrow),
      flow: IDLE_FLOW,
      questions: baseQuestions,
      now: day1Morning,
      round: null,
      savedSessions: doneSession,
    };
    expect(dueCountOf(afterBothDoneInput)).toBe(0);
    expect(reviewQueueTodayOf(afterBothDoneInput)).toEqual([]);

    // 场景 C：今日复习清零后，同日下午新学 15 张卡（nextDue = 明天），不能让今日待复习重新亮起
    const newQuestions = Array.from({ length: 15 }, (_, i) => ({
      id: `N-${i}`,
      type: "memory" as const,
      question: `N-${i}`,
      answer: `N-${i}`,
    }));
    const withNewCards: Record<string, MemoryProgress> = { ...bothToTomorrow };
    for (const q of newQuestions) {
      withNewCards[q.id] = {
        state: "reviewing",
        level: 1,
        streak: 0,
        nextDue: addDays(day1, 1),
        lapses: 0,
        stability: 1,
        difficulty: 5.28,
        lastReview: day1,
      };
    }
    const afterLearnInput = {
      appState: baseRuntime(withNewCards),
      flow: IDLE_FLOW,
      questions: [...baseQuestions, ...newQuestions],
      now: day1Morning,
      round: null,
      savedSessions: doneSession,
    };
    expect(dueCountOf(afterLearnInput)).toBe(0);
    expect(reviewQueueTodayOf(afterLearnInput)).toEqual([]);
  });

  it("首轮复习点「模糊」保留 fuzzy 标记，不被误判为「一路知道」而推迟 2 天", () => {
    const firstClean: MemoryProgress = {
      state: "reviewing",
      level: 1,
      streak: 0,
      nextDue: addDays(TODAY, 1),
      lapses: 0,
      stability: 1,
      difficulty: 5.28,
      lastReview: TODAY,
    };
    const day1 = addDays(TODAY, 1);
    const day1Morning = day1 + 6 * 3600_000;
    const afterFuzzy = fuzzyReview(firstClean, day1Morning);
    expect(afterFuzzy.level).toBe(1);
    expect(afterFuzzy.fuzzy).toBe(true);

    // 与同日新学的 4 张「一路知道」卡放在一起排班：模糊卡必须优先留在自身锚点日，不向后让位
    const anchorOffset = diffDays(day1, afterFuzzy.nextDue);
    const day2 = addDays(TODAY, 2);
    const progress: Record<string, MemoryProgress> = {
      a_clean1: { ...firstClean, nextDue: day2, lastReview: day1 },
      b_clean2: { ...firstClean, nextDue: day2, lastReview: day1 },
      c_clean3: { ...firstClean, nextDue: day2, lastReview: day1 },
      d_clean4: { ...firstClean, nextDue: day2, lastReview: day1 },
      z_reviewed_fuzzy: afterFuzzy,
    };
    const offsets = scheduleReviewOffsets(progress, day1Morning);
    expect(offsets.get("z_reviewed_fuzzy")).toBe(anchorOffset);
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
    expect(
      (dayCounts.get(3) ?? 0) +
        (dayCounts.get(4) ?? 0) +
        (dayCounts.get(5) ?? 0),
    ).toBe(10);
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
    expect(diffDays(TODAY, graduated.nextDue)).toBe(1);

    const advanced = advanceReview(
      graduated,
      116,
      addDays(TODAY, 1) + 6 * 3600_000,
    );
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

    const restored = normalizeReviewSession(
      JSON.parse(JSON.stringify(session)),
    );
    expect(restored?.penalties?.q1).toEqual({ kind: "fuzzy", base: baseCard });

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
