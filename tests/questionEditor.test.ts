// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_PREFIX_STATE } from "@/config";
import { BankStore } from "@/source/bankStore";
import {
  applyQuestionDelete,
  applyQuestionSave,
  createDraftFromQuestion,
  createEmptyDraft,
  draftToQuestion,
  generateNextQuestionId,
} from "@/features/overview/questionEditor";
import {
  deleteOverviewQuestions,
  migrateQuestionIdInState,
  saveOverviewQuestion,
} from "@/features/overview/questionMutations";
import { subscribeStorageWrite } from "@/lib/storageBus";
import { createEmptyStoredState, loadStoredState, saveState } from "@/store";
import { blankLogic } from "@/quiz/types/blank/logic";
import type {
  ExamQuestion,
  MemoryQuestion,
  Question,
  StoredState,
} from "@/types";

describe("questionEditor pure helpers", () => {
  it("generates collision-free next IDs preserving existing prefix", () => {
    expect(generateNextQuestionId([{ id: "q1" }, { id: "q4" }], "quiz")).toBe(
      "q5",
    );
    expect(
      generateNextQuestionId([{ id: "m2" }, { id: "m10" }], "memory"),
    ).toBe("m11");
    expect(generateNextQuestionId([], "quiz")).toBe("q1");
    expect(generateNextQuestionId([], "memory")).toBe("m1");
    expect(generateNextQuestionId([], "exam")).toBe("e1");
  });

  it("round-trips exam questions including subjective, optional answer, and optional score", () => {
    const examSamples: ExamQuestion[] = [
      { id: "e1", type: "judgment", question: "无答案判断", score: 1.5 },
      {
        id: "e2",
        type: "single",
        question: "无答案单选",
        options: [{ text: "甲" }, { text: "乙" }],
      },
      {
        id: "e3",
        type: "multiple",
        question: "有答案多选",
        options: [{ text: "A" }, { text: "B" }, { text: "C" }],
        answer: [0, 2],
        score: 4,
      },
      { id: "e4", type: "blank", question: "无答案填空___", score: 5 },
      {
        id: "e5",
        type: "subjective",
        question: "主观题有参考答案",
        answer: "参考要点",
        score: 20,
      },
      {
        id: "e6",
        type: "subjective",
        question: "主观题无参考答案",
      },
    ];

    for (const q of examSamples) {
      const draft = createDraftFromQuestion(q);
      const built = draftToQuestion(draft, "exam");
      expect(built).toEqual({ ok: true, question: q });
    }

    const badScore = {
      ...createEmptyDraft("exam", "e7", "subjective"),
      question: "分值非法",
      score: "0",
    };
    expect(draftToQuestion(badScore, "exam").ok).toBe(false);
  });

  it("round-trips all 5 question types through draft conversion", () => {
    const samples: Question[] = [
      { id: "j1", type: "judgment", question: "地球是圆的", answer: true },
      {
        id: "s1",
        type: "single",
        question: "1+1=?",
        options: [{ text: "1" }, { text: "2" }],
        answer: [1],
      },
      {
        id: "m1",
        type: "multiple",
        question: "偶数有哪些",
        options: [{ text: "2" }, { text: "3" }, { text: "4" }],
        answer: [0, 2],
      },
      { id: "b1", type: "blank", question: "首都：___", answer: "北京" },
      {
        id: "b2",
        type: "blank",
        question: "___和___",
        answer: ["甲", "乙"],
      },
      { id: "c1", type: "memory", question: "HTTP 404", answer: "Not Found" },
    ];

    for (const q of samples) {
      const draft = createDraftFromQuestion(q);
      const built = draftToQuestion(draft);
      expect(built).toEqual({ ok: true, question: q });
    }
  });

  it("rejects invalid drafts (empty stem, blank options, missing answer)", () => {
    const empty = createEmptyDraft("quiz", "q1", "single");
    expect(draftToQuestion(empty).ok).toBe(false);

    const noAnswer = {
      ...empty,
      question: "题干",
      options: ["A", "B"],
      choiceAnswer: [],
    };
    expect(draftToQuestion(noAnswer).ok).toBe(false);
  });

  it("saves new/edited questions and rejects duplicate IDs or deleting the last question", () => {
    const q1: Question = {
      id: "q1",
      type: "judgment",
      question: "原题干",
      answer: true,
    };
    const q2: Question = {
      id: "q2",
      type: "judgment",
      question: "第二题",
      answer: false,
    };

    const added = applyQuestionSave([q1], null, q2);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.questions).toEqual([q1, q2]);

    const dup = applyQuestionSave(added.questions, "q2", {
      ...q2,
      id: "q1",
    });
    expect(dup.ok).toBe(false);

    const deleted = applyQuestionDelete(added.questions, "q1");
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.questions).toEqual([q2]);

    const lastDelete = applyQuestionDelete(deleted.questions, "q2");
    expect(lastDelete.ok).toBe(false);
  });
});

describe("BankStore random IDs and in-place question editing", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("assigns distinct random 16-hex IDs when importing duplicate banks", async () => {
    const store = new BankStore();
    const raw = JSON.stringify({
      mode: "quiz",
      title: "示例题库",
      questions: [
        { id: "q1", type: "judgment", question: "题 1", answer: true },
      ],
    });

    const first = await store.importBank("示例题库", raw);
    const second = await store.importBank("示例题库", raw);

    expect(first.kind).toBe("ok");
    expect(second.kind).toBe("ok");
    if (first.kind !== "ok" || second.kind !== "ok") return;

    expect(first.id).toMatch(/^[0-9a-f]{16}$/);
    expect(second.id).toMatch(/^[0-9a-f]{16}$/);
    expect(first.id).not.toBe(second.id);
    expect(store.listBanks()).toHaveLength(2);
  });

  it("updates questions in place and refreshes count without changing bank ID", async () => {
    const store = new BankStore();
    const raw = JSON.stringify({
      mode: "memory",
      title: "记忆卡",
      questions: [{ id: "m1", question: "正面1", answer: "背面1" }],
    });
    const imported = await store.importBank("记忆卡", raw);
    expect(imported.kind).toBe("ok");
    if (imported.kind !== "ok") return;

    const updated: MemoryQuestion[] = [
      { id: "m1", type: "memory", question: "正面1（已改）", answer: "背面1" },
      { id: "m2", type: "memory", question: "正面2", answer: "背面2" },
    ];
    const result = store.updateBankQuestions(imported.id, updated);
    expect(result).toEqual({ ok: true });

    const bank = store.getActiveBank();
    expect(bank?.id).toBe(imported.id);
    expect(bank?.questions).toEqual(updated);
    expect(store.listBanks()[0]?.count).toBe(2);
  });
});

describe("migrateQuestionIdInState & saveOverviewQuestion", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("returns the same reference when oldId === newId or no fields match", () => {
    const base = createEmptyStoredState();
    expect(migrateQuestionIdInState(base, "q1", "q1")).toBe(base);
    expect(migrateQuestionIdInState(base, "missing", "q9")).toBe(base);
  });

  it("migrates all Quiz ID-keyed fields without mutating the original state", () => {
    const base: StoredState = {
      ...createEmptyStoredState(),
      masteredIds: ["q1", "q2"],
      masteredMistakes: { q1: true, q2: false },
      activePool: [
        {
          id: "q1",
          consecutiveCorrect: 2,
          hasEverMistaken: true,
          hasBeenShown: true,
          lastSelectedRound: 4,
          rev: 7,
        },
        {
          id: "q3",
          consecutiveCorrect: 0,
          hasEverMistaken: false,
          hasBeenShown: false,
          lastSelectedRound: 4,
          rev: 1,
        },
      ],
      quizSession: {
        phase: "asking",
        currentId: "q1",
        lastAskedId: "q1",
        selectedAnswers: [],
        blankAnswerInputs: [],
        optionOrder: [0, 1],
        rev: 3,
      },
    };

    const migrated = migrateQuestionIdInState(base, "q1", "q1-renamed");

    expect(migrated).not.toBe(base);
    expect(migrated.masteredIds).toEqual(["q1-renamed", "q2"]);
    expect(migrated.masteredMistakes).toEqual({
      "q1-renamed": true,
      q2: false,
    });
    expect(migrated.activePool[0].id).toBe("q1-renamed");
    expect(migrated.activePool[0].consecutiveCorrect).toBe(2);
    expect(migrated.activePool[1].id).toBe("q3");
    expect(migrated.quizSession?.currentId).toBe("q1-renamed");
    expect(migrated.quizSession?.lastAskedId).toBe("q1-renamed");

    // Original state remains untouched
    expect(base.masteredIds).toEqual(["q1", "q2"]);
    expect(base.masteredMistakes).toEqual({ q1: true, q2: false });
    expect(base.activePool[0].id).toBe("q1");
    expect(base.quizSession?.currentId).toBe("q1");
  });

  it("migrates all Memory ID-keyed fields including progress and both sessions", () => {
    const base: StoredState = {
      ...createEmptyStoredState(),
      memory: {
        progress: {
          m1: {
            state: "reviewing",
            level: 2,
            streak: 0,
            nextDue: 1000,
            lapses: 1,
            stability: 4,
            difficulty: 5,
            lastReview: 500,
            rev: 9,
          },
          m2: {
            state: "learning",
            level: 0,
            streak: 1,
            nextDue: 0,
            lapses: 0,
            rev: 2,
          },
        },
        settings: {
          graduateReviews: 4,
          targetRetention: 0.9,
          roundTarget: 5,
          lockRoundPool: false,
        },
        sessions: {
          learning: {
            id: "l1",
            day: 20261219,
            round: {
              goal: 2,
              cardIds: ["m1", "m2"],
              masteredIds: ["m1"],
              answers: 1,
            },
            queue: ["m1", "m2"],
            currentId: "m1",
            answered: false,
            rev: 5,
          },
          review: {
            day: 20261219,
            queue: ["m1", "m2"],
            currentId: "m1",
            answered: true,
            doneIds: ["m1"],
            touchedIds: ["m1", "m2"],
            failed: ["m1"],
            streaks: { m1: 1, m2: 2 },
            targets: { m1: 2, m2: 1 },
            penalties: {
              m1: {
                kind: "fuzzy",
                base: {
                  state: "reviewing",
                  level: 2,
                  streak: 0,
                  nextDue: 100,
                  lapses: 0,
                  stability: 4,
                  difficulty: 5,
                  lastReview: 50,
                },
              },
            },
            rev: 6,
          },
        },
      },
    };

    const migrated = migrateQuestionIdInState(base, "m1", "m1-new");
    const mem = migrated.memory!;

    expect(mem.progress["m1"]).toBeUndefined();
    expect(mem.progress["m1-new"]).toEqual(base.memory!.progress["m1"]);
    expect(mem.progress["m2"]).toEqual(base.memory!.progress["m2"]);

    expect(mem.sessions?.learning?.round.cardIds).toEqual(["m1-new", "m2"]);
    expect(mem.sessions?.learning?.round.masteredIds).toEqual(["m1-new"]);
    expect(mem.sessions?.learning?.queue).toEqual(["m1-new", "m2"]);
    expect(mem.sessions?.learning?.currentId).toBe("m1-new");

    expect(mem.sessions?.review?.queue).toEqual(["m1-new", "m2"]);
    expect(mem.sessions?.review?.currentId).toBe("m1-new");
    expect(mem.sessions?.review?.doneIds).toEqual(["m1-new"]);
    expect(mem.sessions?.review?.touchedIds).toEqual(["m1-new", "m2"]);
    expect(mem.sessions?.review?.failed).toEqual(["m1-new"]);
    expect(mem.sessions?.review?.streaks).toEqual({ "m1-new": 1, m2: 2 });
    expect(mem.sessions?.review?.targets).toEqual({ "m1-new": 2, m2: 1 });
    expect(mem.sessions?.review?.penalties?.["m1"]).toBeUndefined();
    expect(mem.sessions?.review?.penalties?.["m1-new"]).toEqual(
      base.memory!.sessions!.review!.penalties!["m1"],
    );

    // Original memory section remains untouched
    expect(base.memory!.progress["m1"]).toBeDefined();
    expect(base.memory!.sessions?.review?.streaks).toEqual({ m1: 1, m2: 2 });
  });

  it("migrates all Exam ID-keyed fields across activeAttempt and records", () => {
    const base: StoredState = {
      ...createEmptyStoredState(),
      exam: {
        defaultConfig: { durationMinutes: 60, targetMaxScore: 100 },
        activeAttempt: {
          id: "att1",
          startedAt: 1000,
          config: { durationMinutes: 60, targetMaxScore: 100 },
          answers: { e1: true, e2: [0] },
          markedIds: ["e1", "e2"],
          highlights: {
            e1: [{ id: "h1", target: "stem", start: 0, end: 2, text: "ab" }],
          },
          grades: {
            e1: { status: "correct", score: 2, maxScore: 2, source: "auto" },
          },
          currentId: "e1",
          timeUpPrompted: false,
          elapsedMs: 500,
        },
        records: [
          {
            id: "rec1",
            startedAt: 100,
            submittedAt: 200,
            finishedAt: 300,
            config: { durationMinutes: null, targetMaxScore: null },
            answers: { e1: "答案" },
            markedIds: ["e1"],
            highlights: {},
            grades: {
              e1: {
                status: "partial",
                score: 5,
                maxScore: 10,
                source: "manual",
              },
            },
            currentId: "e1",
            timeUpPrompted: false,
            elapsedMs: 100,
          },
        ],
      },
    };

    const migrated = migrateQuestionIdInState(base, "e1", "e1-new");
    const exam = migrated.exam!;

    expect(exam.activeAttempt?.answers).toEqual({ "e1-new": true, e2: [0] });
    expect(exam.activeAttempt?.markedIds).toEqual(["e1-new", "e2"]);
    expect(exam.activeAttempt?.highlights["e1"]).toBeUndefined();
    expect(exam.activeAttempt?.highlights["e1-new"]).toHaveLength(1);
    expect(exam.activeAttempt?.grades["e1-new"]?.score).toBe(2);
    expect(exam.activeAttempt?.currentId).toBe("e1-new");

    expect(exam.records[0].answers).toEqual({ "e1-new": "答案" });
    expect(exam.records[0].markedIds).toEqual(["e1-new"]);
    expect(exam.records[0].grades["e1-new"]?.score).toBe(5);
    expect(exam.records[0].currentId).toBe("e1-new");

    // Original state remains untouched
    expect(base.exam!.activeAttempt?.currentId).toBe("e1");
    expect(base.exam!.records[0].answers["e1"]).toBe("答案");
  });

  it("saveOverviewQuestion persists migrated state and broadcasts storageBus write when ID changes", async () => {
    const store = new BankStore();
    const raw = JSON.stringify({
      mode: "quiz",
      title: "迁移测试",
      questions: [
        { id: "q1", type: "judgment", question: "题 1", answer: true },
        { id: "q2", type: "judgment", question: "题 2", answer: false },
      ],
    });
    const imported = await store.importBank("迁移测试", raw);
    expect(imported.kind).toBe("ok");
    if (imported.kind !== "ok") return;

    const initialState: StoredState = {
      ...createEmptyStoredState(),
      masteredIds: ["q1"],
      masteredMistakes: { q1: true },
    };
    saveState(imported.id, initialState);

    const listener = vi.fn();
    const unsub = subscribeStorageWrite(listener);
    try {
      const bank = store.getActiveBank()!;
      expect(bank.mode).toBe("quiz");
      if (bank.mode !== "quiz") return;
      const err = saveOverviewQuestion({
        source: store,
        bankId: imported.id,
        questions: bank.questions,
        originalId: "q1",
        next: {
          id: "q1-edited",
          type: "judgment",
          question: "题 1（已改编号）",
          answer: true,
        },
        noun: "题目",
      });

      expect(err).toBeNull();
      const loaded = loadStoredState(imported.id);
      expect(loaded.masteredIds).toEqual(["q1-edited"]);
      expect(loaded.masteredMistakes).toEqual({ "q1-edited": true });
      expect(listener).toHaveBeenCalledWith(STORAGE_PREFIX_STATE + imported.id);
    } finally {
      unsub();
    }
  });
});

describe("deleteOverviewQuestions", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("removes multiple selected questions atomically when at least one remains", async () => {
    const store = new BankStore();
    const raw = JSON.stringify({
      mode: "quiz",
      title: "批量删除测试",
      questions: [
        { id: "q1", type: "judgment", question: "题 1", answer: true },
        { id: "q2", type: "judgment", question: "题 2", answer: false },
        { id: "q3", type: "judgment", question: "题 3", answer: true },
      ],
    });
    const imported = await store.importBank("批量删除测试", raw);
    expect(imported.kind).toBe("ok");
    if (imported.kind !== "ok") return;

    const bank = store.getActiveBank()!;
    expect(bank.mode).toBe("quiz");
    if (bank.mode !== "quiz") return;
    const err = deleteOverviewQuestions({
      source: store,
      bankId: imported.id,
      questions: bank.questions,
      ids: ["q1", "q3"],
      noun: "题目",
    });

    expect(err).toBeNull();
    expect(store.getActiveBank()?.questions.map((q) => q.id)).toEqual(["q2"]);
    expect(store.listBanks()[0]?.count).toBe(1);
  });

  it("rejects batch delete that would leave fewer than 1 question", async () => {
    const store = new BankStore();
    const raw = JSON.stringify({
      mode: "memory",
      title: "至少保留一题测试",
      questions: [
        { id: "m1", type: "memory", question: "正 1", answer: "背 1" },
        { id: "m2", type: "memory", question: "正 2", answer: "背 2" },
      ],
    });
    const imported = await store.importBank("至少保留一题测试", raw);
    expect(imported.kind).toBe("ok");
    if (imported.kind !== "ok") return;

    const bank = store.getActiveBank()!;
    expect(bank.mode).toBe("memory");
    if (bank.mode !== "memory") return;
    const err = deleteOverviewQuestions({
      source: store,
      bankId: imported.id,
      questions: bank.questions,
      ids: ["m1", "m2"],
      noun: "卡片",
    });

    expect(err).toBe("题库至少需要保留一道卡片。");
    expect(store.getActiveBank()?.questions.map((q) => q.id)).toEqual([
      "m1",
      "m2",
    ]);
  });
});

describe("blankLogic validation and evaluation regressions", () => {
  const ctx = "第 1 题（id=b1）";

  it("rejects empty string, whitespace-only string, empty array, and blank array items", () => {
    expect(blankLogic.validate({ answer: "" }, ctx)).not.toEqual([]);
    expect(blankLogic.validate({ answer: "   " }, ctx)).not.toEqual([]);
    expect(blankLogic.validate({ answer: [] }, ctx)).not.toEqual([]);
    expect(blankLogic.validate({ answer: ["ok", ""] }, ctx)).not.toEqual([]);
    expect(blankLogic.validate({ answer: ["ok", "  "] }, ctx)).not.toEqual([]);
    expect(blankLogic.validate({ answer: "ok" }, ctx)).toEqual([]);
    expect(blankLogic.validate({ answer: ["a", "b"] }, ctx)).toEqual([]);
  });

  it("evaluates valid answers even when blankAnswerInputs has trailing empty entries", () => {
    const singleBlank: Question = {
      id: "b1",
      type: "blank",
      question: "首都：___",
      answer: "北京",
    };
    expect(blankLogic.evaluateAnswer(singleBlank, [], ["北京", ""])).toBe(true);
    expect(blankLogic.evaluateAnswer(singleBlank, [], ["北京", "   "])).toBe(
      true,
    );
    expect(blankLogic.evaluateAnswer(singleBlank, [], ["", "北京"])).toBe(
      false,
    );

    const multiBlank: Question = {
      id: "b2",
      type: "blank",
      question: "___和___",
      answer: ["甲", "乙"],
    };
    expect(blankLogic.evaluateAnswer(multiBlank, [], ["甲", "乙", ""])).toBe(
      true,
    );
    expect(blankLogic.evaluateAnswer(multiBlank, [], ["甲", ""])).toBe(false);

    const emptyAnswer: Question = {
      id: "b3",
      type: "blank",
      question: "空答案",
      answer: [],
    };
    expect(blankLogic.evaluateAnswer(emptyAnswer, [], [])).toBe(false);
  });
});
