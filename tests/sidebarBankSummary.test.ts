// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_PREFIX_QUESTIONS, STORAGE_PREFIX_STATE } from "@/config";
import {
  filterSidebarBanks,
  getBankSidebarBadge,
} from "@/components/layout/sidebarBankSummary";
import { addDays, studyDay } from "@/features/memory/algorithm";
import { addDayKeys, dayKeyOf } from "@/features/memory/day";
import type { BankSummary } from "@/source/types";
import {
  createEmptyStoredState,
  removeStoredState,
  saveState,
  subscribeLocalStateSave,
  subscribeStoredStateWrite,
} from "@/store";
import type { MemoryQuestion, Question, StoredState } from "@/types";

const FIXED_NOW = new Date(2026, 5, 10, 12, 0, 0).getTime();

function makeBank(
  overrides: Partial<BankSummary> & Pick<BankSummary, "id" | "name" | "mode">,
): BankSummary {
  return {
    count: 0,
    addedAt: FIXED_NOW,
    ...overrides,
  };
}

function seedBank(
  bankId: string,
  questions: Question[] | MemoryQuestion[],
  state: StoredState,
): void {
  localStorage.setItem(
    STORAGE_PREFIX_QUESTIONS + bankId,
    JSON.stringify(questions),
  );
  localStorage.setItem(STORAGE_PREFIX_STATE + bankId, JSON.stringify(state));
}

describe("filterSidebarBanks", () => {
  const banks: BankSummary[] = [
    makeBank({ id: "q1", name: "TypeScript 进阶", mode: "quiz", count: 20 }),
    makeBank({ id: "m1", name: "GRE Core Vocab", mode: "memory", count: 50 }),
    makeBank({ id: "q2", name: "前端八股", mode: "quiz", count: 30 }),
    makeBank({ id: "m2", name: "日语 N2 单词", mode: "memory", count: 40 }),
  ];

  it("returns all banks when query is empty and modeFilter is all", () => {
    expect(filterSidebarBanks(banks, "", "all")).toHaveLength(4);
    expect(filterSidebarBanks(banks, "   ", "all")).toHaveLength(4);
  });

  it("matches bank names case-insensitively and trims query", () => {
    expect(
      filterSidebarBanks(banks, "  typescript  ", "all").map((b) => b.id),
    ).toEqual(["q1"]);
    expect(
      filterSidebarBanks(banks, "gre core", "all").map((b) => b.id),
    ).toEqual(["m1"]);
  });

  it("filters by mode", () => {
    expect(filterSidebarBanks(banks, "", "quiz").map((b) => b.id)).toEqual([
      "q1",
      "q2",
    ]);
    expect(filterSidebarBanks(banks, "", "memory").map((b) => b.id)).toEqual([
      "m1",
      "m2",
    ]);
  });

  it("combines query and modeFilter", () => {
    expect(filterSidebarBanks(banks, "n2", "quiz")).toEqual([]);
    expect(filterSidebarBanks(banks, "n2", "memory").map((b) => b.id)).toEqual([
      "m2",
    ]);
  });
});

describe("getBankSidebarBadge", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("returns zero dueCount for memory bank when questions are missing", () => {
    const bank = makeBank({
      id: "missing-m",
      name: "缺失记忆库",
      mode: "memory",
      count: 12,
    });
    expect(getBankSidebarBadge(bank, FIXED_NOW)).toMatchObject({
      mode: "memory",
      dueCount: 0,
      progress: { done: 0, seen: 0, total: 0, segments: [] },
    });
  });

  it("counts due memory cards using reviewQueueTodayOf and excludes today's doneIds", () => {
    const today = studyDay(FIXED_NOW);
    const todayKey = dayKeyOf(FIXED_NOW);
    const questions: MemoryQuestion[] = [
      { id: "due-today", type: "memory", question: "q1", answer: "a1" },
      { id: "overdue", type: "memory", question: "q2", answer: "a2" },
      { id: "future", type: "memory", question: "q3", answer: "a3" },
      { id: "retry-today", type: "memory", question: "q4", answer: "a4" },
      { id: "done-today", type: "memory", question: "q5", answer: "a5" },
      { id: "mastered", type: "memory", question: "q6", answer: "a6" },
      { id: "learning", type: "memory", question: "q7", answer: "a7" },
    ];
    const state = createEmptyStoredState();
    state.memory = {
      settings: {
        roundTarget: 10,
        targetRetention: 0.9,
        graduateReviews: 5,
        lockRoundPool: false,
      },
      progress: {
        "due-today": {
          state: "reviewing",
          level: 1,
          streak: 0,
          nextDue: today,
          stability: 2,
          difficulty: 5,
          lapses: 0,
        },
        overdue: {
          state: "reviewing",
          level: 1,
          streak: 0,
          nextDue: addDays(today, -2),
          stability: 2,
          difficulty: 5,
          lapses: 0,
        },
        future: {
          state: "reviewing",
          level: 2,
          streak: 0,
          nextDue: addDays(today, 2),
          stability: 4,
          difficulty: 5,
          lapses: 0,
        },
        "retry-today": {
          state: "reviewing",
          level: 2,
          streak: 0,
          nextDue: addDays(today, 1),
          stability: 1,
          difficulty: 6,
          lapses: 1,
        },
        "done-today": {
          state: "reviewing",
          level: 1,
          streak: 0,
          nextDue: today,
          stability: 2,
          difficulty: 5,
          lapses: 0,
        },
        mastered: {
          state: "mastered",
          level: 6,
          streak: 0,
          nextDue: 0,
          stability: 30,
          difficulty: 4,
          lapses: 0,
        },
        learning: {
          state: "learning",
          level: 0,
          streak: 1,
          nextDue: 0,
          lapses: 0,
        },
      },
      sessions: {
        review: {
          day: todayKey,
          queue: [],
          currentId: null,
          answered: false,
          doneIds: ["done-today"],
          touchedIds: ["done-today", "retry-today"],
          targets: { "retry-today": 2 },
          streaks: { "retry-today": 0 },
          failed: ["retry-today"],
          rev: 1,
        },
      },
    };
    seedBank("mem-1", questions, state);

    const bank = makeBank({
      id: "mem-1",
      name: "记忆库",
      mode: "memory",
      count: questions.length,
    });
    // due-today + overdue + retry-today = 3（done-today 已过关被扣减）
    const badge = getBankSidebarBadge(bank, FIXED_NOW);
    expect(badge).toMatchObject({
      mode: "memory",
      dueCount: 3,
      progress: { done: 1, seen: 6, total: 7 },
    });
    expect(badge.progress.segments.length).toBeGreaterThan(0);
  });

  it("ignores retry targets and doneIds from a previous day's review session", () => {
    const today = studyDay(FIXED_NOW);
    const yesterdayKey = addDayKeys(dayKeyOf(FIXED_NOW), -1);
    const questions: MemoryQuestion[] = [
      { id: "c1", type: "memory", question: "q1", answer: "a1" },
      { id: "c2", type: "memory", question: "q2", answer: "a2" },
    ];
    const state = createEmptyStoredState();
    state.memory = {
      settings: {
        roundTarget: 10,
        targetRetention: 0.9,
        graduateReviews: 5,
        lockRoundPool: false,
      },
      progress: {
        c1: {
          state: "reviewing",
          level: 1,
          streak: 0,
          nextDue: today,
          stability: 2,
          difficulty: 5,
          lapses: 0,
        },
        c2: {
          state: "reviewing",
          level: 1,
          streak: 0,
          nextDue: addDays(today, 1),
          stability: 2,
          difficulty: 5,
          lapses: 0,
        },
      },
      sessions: {
        review: {
          day: yesterdayKey,
          queue: [],
          currentId: null,
          answered: false,
          doneIds: ["c1"],
          touchedIds: ["c1", "c2"],
          targets: { c2: 2 },
          streaks: { c2: 0 },
          failed: ["c2"],
          rev: 1,
        },
      },
    };
    seedBank("mem-2", questions, state);

    const bank = makeBank({
      id: "mem-2",
      name: "跨天记忆库",
      mode: "memory",
      count: questions.length,
    });
    // 只有 c1 到期；昨天的 doneIds 和 retry targets 均作废
    expect(getBankSidebarBadge(bank, FIXED_NOW)).toMatchObject({
      mode: "memory",
      dueCount: 1,
      progress: { done: 0, seen: 2, total: 2 },
    });
  });

  it("returns fallback totalCount for quiz bank when questions are missing", () => {
    const bank = makeBank({
      id: "missing-q",
      name: "缺失刷题库",
      mode: "quiz",
      count: 8,
    });
    expect(getBankSidebarBadge(bank, FIXED_NOW)).toMatchObject({
      mode: "quiz",
      masteredCount: 0,
      totalCount: 8,
      progress: { done: 0, seen: 0, total: 0, segments: [] },
    });
  });

  it("counts only existing mastered question IDs for quiz bank", () => {
    const questions: Question[] = [
      { id: "q1", type: "judgment", question: "题1", answer: true },
      { id: "q2", type: "judgment", question: "题2", answer: false },
      { id: "q3", type: "judgment", question: "题3", answer: true },
    ];
    const state = createEmptyStoredState();
    state.masteredIds = ["q1", "deleted-id", "q3"];
    seedBank("quiz-1", questions, state);

    const bank = makeBank({
      id: "quiz-1",
      name: "刷题库",
      mode: "quiz",
      count: questions.length,
    });
    expect(getBankSidebarBadge(bank, FIXED_NOW)).toMatchObject({
      mode: "quiz",
      masteredCount: 2,
      totalCount: 3,
      progress: { done: 2, seen: 0, total: 3, segments: [] },
    });
  });

  it("computes quiz activePool segments while excluding mastered and deleted IDs", () => {
    const questions: Question[] = [
      { id: "q1", type: "judgment", question: "题1", answer: true },
      { id: "q2", type: "judgment", question: "题2", answer: false },
      { id: "q3", type: "judgment", question: "题3", answer: true },
      { id: "q4", type: "judgment", question: "题4", answer: false },
    ];
    const state = createEmptyStoredState();
    state.masteredIds = ["q1"];
    state.activePool = [
      {
        id: "q1",
        consecutiveCorrect: 2,
        hasEverMistaken: false,
        hasBeenShown: true,
        lastSelectedRound: 0,
      },
      {
        id: "deleted-id",
        consecutiveCorrect: 0,
        hasEverMistaken: false,
        hasBeenShown: true,
        lastSelectedRound: 0,
      },
      {
        id: "q2",
        consecutiveCorrect: 0,
        hasEverMistaken: false,
        hasBeenShown: true,
        lastSelectedRound: 0,
      },
      {
        id: "q3",
        consecutiveCorrect: 1,
        hasEverMistaken: false,
        hasBeenShown: true,
        lastSelectedRound: 0,
      },
    ];
    seedBank("quiz-2", questions, state);

    const bank = makeBank({
      id: "quiz-2",
      name: "刷题库分段",
      mode: "quiz",
      count: questions.length,
    });
    const badge = getBankSidebarBadge(bank, FIXED_NOW);
    expect(badge).toMatchObject({
      mode: "quiz",
      masteredCount: 1,
      totalCount: 4,
      progress: { done: 1, seen: 2, total: 4 },
    });
    expect(badge.progress.segments.length).toBeGreaterThan(0);
    const totalPercent = badge.progress.segments.reduce(
      (sum, seg) => sum + seg.widthPercent,
      0,
    );
    expect(totalPercent).toBeCloseTo(100);
  });

  it("notifies local state save subscribers on saveState and removeStoredState without firing external bus", () => {
    const onLocal = vi.fn();
    const onExternal = vi.fn();
    const offLocal = subscribeLocalStateSave(onLocal);
    const offExternal = subscribeStoredStateWrite(onExternal);
    try {
      saveState("quiz-live", createEmptyStoredState());
      removeStoredState("quiz-live");
      expect(onLocal).toHaveBeenCalledTimes(2);
      expect(onLocal).toHaveBeenNthCalledWith(1, "quiz-live");
      expect(onLocal).toHaveBeenNthCalledWith(2, "quiz-live");
      expect(onExternal).not.toHaveBeenCalled();
    } finally {
      offLocal();
      offExternal();
    }
  });
});
