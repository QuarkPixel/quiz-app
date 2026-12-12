import { beforeEach, describe, expect, it } from "vitest";
import { BankStore } from "@/source/bankStore";
import {
  applyQuestionDelete,
  applyQuestionSave,
  createDraftFromQuestion,
  createEmptyDraft,
  draftToQuestion,
  generateNextQuestionId,
} from "@/features/overview/questionEditor";
import type { MemoryQuestion, Question } from "@/types";

describe("questionEditor pure helpers", () => {
  it("generates collision-free next IDs preserving existing prefix", () => {
    expect(
      generateNextQuestionId([{ id: "q1" }, { id: "q4" }], "quiz"),
    ).toBe("q5");
    expect(
      generateNextQuestionId([{ id: "m2" }, { id: "m10" }], "memory"),
    ).toBe("m11");
    expect(generateNextQuestionId([], "quiz")).toBe("q1");
    expect(generateNextQuestionId([], "memory")).toBe("m1");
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

    expect(first.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(second.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(first.hash).not.toBe(second.hash);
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
    const result = store.updateBankQuestions(imported.hash, updated);
    expect(result).toEqual({ ok: true });

    const bank = store.getActiveBank();
    expect(bank?.hash).toBe(imported.hash);
    expect(bank?.questions).toEqual(updated);
    expect(store.listBanks()[0]?.count).toBe(2);
  });
});
