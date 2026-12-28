// @vitest-environment node
/**
 * 记忆模式持久化/水合纯函数层单元测试（`src/features/memory/sessionStore.ts`）。
 */

import { describe, expect, it, vi } from "vitest";
import {
  buildLearningSessionOf,
  buildReviewSessionOf,
  buildSessions,
  loadMemoryState,
  memorySectionOf,
  planLearningQueueFromDisk,
  planReviewSessionFromDisk,
  promoteToHead,
  withProgress,
  withSyncedMasteredIds,
} from "@/features/memory/sessionStore";
import {
  addDays,
  createReviewProgress,
  isDue,
  isDueOnDay,
  overdueDays,
  scheduleReviewOffsets,
  studyDay,
} from "@/features/memory/algorithm";
import {
  addDayKeys,
  calendarKeyOf,
  dayKeyOf,
  normalizeDayKey,
} from "@/features/memory/day";
import { devDayOffset, devNow } from "@/features/memory/devClock";
import { loadStoredState, saveState } from "@/store";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import {
  createLearningSession,
  createReviewSession,
} from "@/features/memory/session";
import { showCard, startReview, type MemoryFlow } from "@/features/memory/flow";
import type { MemoryRoundState } from "@/types";
import {
  FIXED_NOW,
  makeMemoryQuestion,
  makeStoredState,
} from "./helpers/fixtures";

const identityShuffle = <T>(items: T[]): T[] => [...items];

describe("memorySectionOf / withProgress / withSyncedMasteredIds", () => {
  it("memorySectionOf：未传入的字段原样保留，显式传 undefined 则清除", () => {
    const savedSessions = {
      learning: createLearningSession({
        id: "s1",
        day: dayKeyOf(FIXED_NOW),
        round: { goal: 1, cardIds: ["q1"], masteredIds: [], answers: 0 },
        queue: ["q1"],
        currentId: "q1",
        answered: false,
        rev: 1,
      }),
    };
    const current = {
      progress: { q1: createReviewProgress(FIXED_NOW) },
      settings: createDefaultMemorySettings(),
      learnedDay: dayKeyOf(FIXED_NOW),
    };

    // patch 未写 sessions / learnedDay → 保留
    const kept = memorySectionOf(current, { progress: {} }, savedSessions);
    expect(kept.sessions).toBe(savedSessions);
    expect(kept.learnedDay).toBe(dayKeyOf(FIXED_NOW));
    expect(kept.settings).toEqual(current.settings);

    // patch 显式传 undefined → 清除
    const cleared = memorySectionOf(
      current,
      { sessions: undefined, learnedDay: undefined },
      savedSessions,
    );
    expect(cleared.sessions).toBeUndefined();
    expect(cleared.learnedDay).toBeUndefined();
  });

  it("withProgress：修订戳严格单调递增，且不破坏同库其他卡片与会话", () => {
    const questions = [makeMemoryQuestion("q1"), makeMemoryQuestion("q2")];
    const base = loadMemoryState({
      stored: makeStoredState({
        memory: {
          progress: {
            q1: { ...createReviewProgress(FIXED_NOW), rev: 5 },
            q2: { ...createReviewProgress(FIXED_NOW), rev: 2 },
          },
          settings: createDefaultMemorySettings(),
          learnedDay: dayKeyOf(FIXED_NOW),
        },
      }),
      questions,
      now: FIXED_NOW,
    });

    const next = withProgress(
      base,
      "q1",
      { ...createReviewProgress(FIXED_NOW), rev: 3 },
      undefined,
    );
    expect(next.progress.q1.rev!).toBeGreaterThan(5);
    const next2 = withProgress(
      { ...base, memory: next },
      "q1",
      { ...createReviewProgress(FIXED_NOW), rev: 3 },
      undefined,
    );
    expect(next2.progress.q1.rev).toBe(next.progress.q1.rev! + 1);
    expect(next.progress.q2.rev).toBe(2);
    expect(next.learnedDay).toBe(dayKeyOf(FIXED_NOW));
  });

  it("withSyncedMasteredIds：按 progress.state === 'mastered' 投影 masteredIds", () => {
    const questions = [makeMemoryQuestion("q1"), makeMemoryQuestion("q2")];
    const runtime = loadMemoryState({
      stored: makeStoredState({
        masteredIds: [],
        memory: {
          progress: {
            q1: {
              state: "mastered",
              level: 0,
              streak: 0,
              nextDue: 0,
              lapses: 0,
            },
            q2: createReviewProgress(FIXED_NOW),
          },
          settings: createDefaultMemorySettings(),
        },
      }),
      questions,
      now: FIXED_NOW,
    });
    expect(runtime.masteredIds).toEqual(["q1"]);

    // 非记忆模式原样返回
    const noMemory = withSyncedMasteredIds({
      ...runtime,
      memory: undefined,
      masteredIds: ["x"],
    });
    expect(noMemory.masteredIds).toEqual(["x"]);
  });
});

describe("loadMemoryState 边界与水合", () => {
  it("时钟偏快写出的未来 learnedDay 被钳位到 today，并丢弃已删题目的会话条目", () => {
    const today = dayKeyOf(FIXED_NOW);
    const futureDay = addDayKeys(today, 5);
    const questions = [makeMemoryQuestion("q1")];

    const loaded = loadMemoryState({
      stored: makeStoredState({
        memory: {
          progress: {},
          settings: createDefaultMemorySettings(),
          learnedDay: futureDay,
          sessions: {
            learning: createLearningSession({
              id: "s1",
              day: today,
              round: {
                goal: 1,
                cardIds: ["q1", "deleted"],
                masteredIds: [],
                answers: 0,
              },
              queue: ["deleted", "q1"],
              currentId: "deleted",
              answered: true,
              rev: 2,
            }),
          },
        },
      }),
      questions,
      now: FIXED_NOW,
    });

    expect(loaded.memory?.learnedDay).toBe(today);
    expect(loaded.memory?.sessions?.learning?.round.cardIds).toEqual(["q1"]);
    expect(loaded.memory?.sessions?.learning?.queue).toEqual(["q1"]);
    expect(loaded.memory?.sessions?.learning?.currentId).toBeNull();
    expect(loaded.activePool).toEqual([]);
  });
});

describe("buildLearningSessionOf / buildReviewSessionOf / buildSessions", () => {
  it("buildLearningSessionOf：同轮复用 id/day 并递增 rev，补齐缺失的未学卡", () => {
    const round: MemoryRoundState = {
      goal: 3,
      cardIds: ["q1", "q2", "q3"],
      masteredIds: ["q1"],
      answers: 0,
    };
    const previous = createLearningSession({
      id: "sess-1",
      day: dayKeyOf(FIXED_NOW),
      round: {
        goal: 3,
        cardIds: ["q1", "q2", "q3"],
        masteredIds: [],
        answers: 0,
      },
      queue: ["q1", "q2"],
      currentId: "q2",
      answered: false,
      rev: 4,
    });
    const idleFlow: MemoryFlow = { run: { kind: "idle" }, card: null };

    const built = buildLearningSessionOf({
      round,
      run: "idle",
      flow: idleFlow,
      previous,
      now: FIXED_NOW,
    });

    expect(built).toBeDefined();
    expect(built!.id).toBe("sess-1");
    expect(built!.rev).toBeGreaterThan(4);
    // 已掌握的 q1 必须从 idle 队列中剔除，缺失的未学卡 q3 补齐
    expect(built!.queue).toEqual(["q2", "q3"]);
    expect(built!.currentId).toBe("q2");

    // round 为 null 时返回 undefined
    expect(
      buildLearningSessionOf({
        round: null,
        run: "idle",
        flow: idleFlow,
        previous,
        now: FIXED_NOW,
      }),
    ).toBeUndefined();
  });

  it("buildReviewSessionOf：不在复习态时原样保留 previous；buildSessions 双空返回 undefined", () => {
    const prev = createReviewSession({
      day: dayKeyOf(FIXED_NOW),
      queue: ["q1"],
      currentId: "q1",
      answered: false,
      doneIds: ["q0"],
      touchedIds: ["q0"],
      targets: {},
      failed: [],
      streaks: {},
      rev: 3,
    });
    const idleFlow: MemoryFlow = { run: { kind: "idle" }, card: null };

    expect(
      buildReviewSessionOf({
        run: "idle",
        flow: idleFlow,
        previous: prev,
        now: FIXED_NOW,
      }),
    ).toBe(prev);
    expect(buildSessions(undefined, undefined)).toBeUndefined();
    expect(buildSessions(undefined, prev)).toEqual({ review: prev });
  });

  it("buildReviewSessionOf：跨天活跃复习落盘时始终盖当天 day，不继承昨天的 previous.day", () => {
    const today = dayKeyOf(FIXED_NOW);
    const yesterday = addDayKeys(today, -1);
    const prevYesterday = createReviewSession({
      day: yesterday,
      queue: ["q1"],
      currentId: "q1",
      answered: false,
      doneIds: ["q0"],
      touchedIds: ["q0"],
      targets: {},
      failed: [],
      streaks: {},
      rev: 5,
    });
    const activeReviewFlow = showCard(
      startReview(["q1", "q2"], {
        target: {},
        reviewed: ["q1"],
        touched: ["q1"],
        failed: [],
        streaks: {},
      }),
      "q2",
    );

    const built = buildReviewSessionOf({
      run: "reviewing",
      flow: activeReviewFlow,
      previous: prevYesterday,
      now: FIXED_NOW,
    });

    expect(built).toBeDefined();
    expect(built!.day).toBe(today);
    expect(built!.rev).toBeGreaterThan(5);
    expect(built!.doneIds).toEqual(["q1"]);
    expect(built!.queue).toEqual(["q1", "q2"]);
  });
});

describe("promoteToHead / planLearningQueueFromDisk / planReviewSessionFromDisk", () => {
  it("promoteToHead：命中则提到队头，不存在或为 null 时返回原序副本", () => {
    expect(promoteToHead(["a", "b", "c"], "c")).toEqual(["c", "a", "b"]);
    expect(promoteToHead(["a", "b", "c"], "z")).toEqual(["a", "b", "c"]);
    expect(promoteToHead(["a", "b"], null)).toEqual(["a", "b"]);
  });

  it("planLearningQueueFromDisk：可续做时保留队列顺序、补齐缺漏并把 currentId 提到队头", () => {
    const round: MemoryRoundState = {
      goal: 3,
      cardIds: ["q1", "q2", "q3"],
      masteredIds: [],
      answers: 0,
    };
    const stored = createLearningSession({
      id: "s1",
      day: dayKeyOf(FIXED_NOW),
      round,
      queue: ["q2", "q1"],
      currentId: "q1",
      answered: true,
      rev: 1,
    });

    const queue = planLearningQueueFromDisk({
      activePoolIds: ["q1", "q2", "q3"],
      stored,
      round,
      resumable: true,
      shuffle: identityShuffle,
    });
    expect(queue).toEqual(["q1", "q2", "q3"]);
  });

  it("planReviewSessionFromDisk：同一天保留计数与顺序，跨天清空计数并按可提取性升序排新队列", () => {
    const today = dayKeyOf(FIXED_NOW);
    const yesterday = addDayKeys(today, -1);
    const todayStart = studyDay(FIXED_NOW);

    const penalty = {
      kind: "fuzzy" as const,
      base: { ...createReviewProgress(todayStart), rev: 0 },
    };
    const prevSameDay = createReviewSession({
      day: today,
      queue: ["q2", "q1"],
      currentId: "q1",
      answered: true,
      doneIds: ["q0"],
      touchedIds: ["q0"],
      targets: { q2: 2 },
      failed: ["q2"],
      streaks: { q2: 1 },
      penalties: { q2: penalty },
      rev: 7,
    });

    const same = planReviewSessionFromDisk({
      today,
      todayIds: ["q1", "q2", "q3"],
      stored: prevSameDay,
      bumpRevOnNewDay: true,
      shuffle: identityShuffle,
    });
    expect(same.sameDay).toBe(true);
    expect(same.session.queue).toEqual(["q1", "q2", "q3"]);
    expect(same.session.doneIds).toEqual(["q0"]);
    expect(same.session.targets).toEqual({ q2: 2 });
    expect(same.session.penalties).toEqual({ q2: penalty });
    expect(same.session.rev).toBe(7);

    // 跨天：计数全清，新队列按可提取性升序（逾期越久 / stability 越小越靠前）
    const prevYesterday = { ...prevSameDay, day: yesterday };
    const overdueCard = {
      ...createReviewProgress(addDays(todayStart, -30)),
      stability: 2,
      lastReview: addDays(todayStart, -30),
      nextDue: addDays(todayStart, -28),
    };
    const mildCard = {
      ...createReviewProgress(addDays(todayStart, -2)),
      stability: 10,
      lastReview: addDays(todayStart, -2),
      nextDue: todayStart,
    };

    const cross = planReviewSessionFromDisk({
      today,
      todayIds: ["mild", "overdue"],
      stored: prevYesterday,
      bumpRevOnNewDay: true,
      shuffle: identityShuffle,
      progress: { mild: mildCard, overdue: overdueCard },
      now: FIXED_NOW,
    });
    expect(cross.sameDay).toBe(false);
    expect(cross.session.doneIds).toEqual([]);
    expect(cross.session.targets).toEqual({});
    expect(cross.session.failed).toEqual([]);
    expect(cross.session.penalties).toBeUndefined();
    expect(cross.session.rev).toBeGreaterThan(7);
    expect(cross.session.queue).toEqual(["overdue", "mild"]);
  });
});

describe("dayKeyOf 凌晨 5 点本地墙上时钟换日", () => {
  it("严格按本地墙上时钟 05:00 换日（跨月/跨年及非法值安全）", () => {
    // 04:59:59.999 仍算前一天；05:00:00.000 起算当天
    expect(dayKeyOf(new Date(2026, 2, 8, 4, 59, 59, 999).getTime())).toBe(
      20260307,
    );
    expect(dayKeyOf(new Date(2026, 2, 8, 5, 0, 0, 0).getTime())).toBe(20260308);
    expect(dayKeyOf(new Date(2026, 10, 1, 4, 30, 0, 0).getTime())).toBe(
      20261031,
    );
    expect(dayKeyOf(new Date(2026, 10, 1, 5, 0, 0, 0).getTime())).toBe(
      20261101,
    );
    // 跨年边界
    expect(dayKeyOf(new Date(2026, 0, 1, 3, 0, 0, 0).getTime())).toBe(20251231);
    // 非法时间戳返回 0
    expect(dayKeyOf(Number.NaN)).toBe(0);
    expect(dayKeyOf(1e20)).toBe(0);
  });

  it("calendarKeyOf 与 normalizeDayKey 对越界时间戳返回 0 / undefined（不产生 NaN）", () => {
    expect(calendarKeyOf(Number.NaN)).toBe(0);
    expect(calendarKeyOf(Number.POSITIVE_INFINITY)).toBe(0);
    expect(calendarKeyOf(1e20)).toBe(0);
    expect(calendarKeyOf(-1e20)).toBe(0);

    expect(normalizeDayKey(1e20)).toBeUndefined();
    // 1e15 是合法 Date（公元 33658 年），超出 DayKey 8 位上界 99991231，也应收窄为 undefined
    expect(normalizeDayKey(1e15)).toBeUndefined();
    expect(normalizeDayKey(Number.NaN)).toBeUndefined();
    expect(normalizeDayKey(Number.POSITIVE_INFINITY)).toBeUndefined();
    // 合法旧版 0 点时间戳仍正常换算
    expect(normalizeDayKey(new Date(2026, 5, 10, 0, 0, 0, 0).getTime())).toBe(
      20260610,
    );
  });
});

describe("devNow 夏令时切换与 devDayOffset 容错", () => {
  it("跨夏令时春跳（23h）与秋回（25h）时，devNow 始终精确推进指定学习日数", () => {
    const samples = [
      // 2026-03-08 America/Los_Angeles 春跳（02:00→03:00）前后关键时刻
      new Date(2026, 2, 7, 2, 30, 0, 0).getTime(),
      new Date(2026, 2, 7, 4, 30, 0, 0).getTime(),
      new Date(2026, 2, 8, 5, 30, 0, 0).getTime(),
      new Date(2026, 2, 8, 12, 0, 0, 0).getTime(),
      // 2026-11-01 America/Los_Angeles 秋回（02:00→01:00）前后关键时刻
      new Date(2026, 9, 31, 4, 30, 0, 0).getTime(),
      new Date(2026, 10, 1, 1, 30, 0, 0).getTime(),
      new Date(2026, 10, 1, 5, 30, 0, 0).getTime(),
      new Date(2026, 10, 1, 12, 0, 0, 0).getTime(),
    ];

    for (const sample of samples) {
      const baseKey = dayKeyOf(sample);
      for (const offset of [-2, -1, 0, 1, 2, 7]) {
        expect(dayKeyOf(devNow(offset, sample))).toBe(
          addDayKeys(baseKey, offset),
        );
      }
    }
  });

  it("localStorage 被禁用时 devDayOffset 返回 0 而不抛异常", () => {
    const spy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("SecurityError: storage blocked");
      });
    try {
      expect(devDayOffset()).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("nextDue <= 0 哨兵口径一致与 loadStoredState 钳位未来 learnedDay", () => {
  it("nextDue <= 0（含 0 / 负数 / NaN）在 isDueOnDay、isDue、overdueDays 与 scheduleReviewOffsets 均视为未到期", () => {
    const today = studyDay(FIXED_NOW);
    for (const nextDue of [0, -86_400_000, Number.NaN]) {
      const card = {
        ...createReviewProgress(FIXED_NOW),
        nextDue,
      };
      expect(isDueOnDay(card, today)).toBe(false);
      expect(isDue(card, FIXED_NOW)).toBe(false);
      expect(overdueDays(card, FIXED_NOW)).toBe(0);
      expect(scheduleReviewOffsets({ q1: card }, FIXED_NOW).has("q1")).toBe(
        false,
      );
    }
  });

  it("loadStoredState 读盘时将未来 learnedDay 钳位到 today", () => {
    const bankId = "store_clamp_learned_day_test";
    const today = dayKeyOf(FIXED_NOW);
    const futureDay = addDayKeys(today, 30);
    try {
      saveState(
        bankId,
        makeStoredState({
          memory: {
            progress: {},
            settings: createDefaultMemorySettings(),
            learnedDay: futureDay,
          },
        }),
      );
      expect(loadStoredState(bankId, today).memory?.learnedDay).toBe(today);

      // 默认参数使用 dayKeyOf(Date.now())，远未来的 20991231 也应被钳位
      saveState(
        bankId,
        makeStoredState({
          memory: {
            progress: {},
            settings: createDefaultMemorySettings(),
            learnedDay: 20991231,
          },
        }),
      );
      expect(loadStoredState(bankId).memory?.learnedDay).toBe(
        dayKeyOf(Date.now()),
      );
    } finally {
      localStorage.clear();
    }
  });
});
