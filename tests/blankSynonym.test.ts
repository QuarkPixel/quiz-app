// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildBlankSynonymUpdate,
  type BlankQuestion,
} from "@/features/quiz/blankSynonym";
import { matchAnswer } from "@/features/quiz/answerMatcher";

describe("buildBlankSynonymUpdate", () => {
  it("appends trimmed user input with '=' for single-blank answer", () => {
    const q: BlankQuestion = {
      id: "b1",
      type: "blank",
      question: "取得进步",
      answer: "make progress",
    };

    const result = buildBlankSynonymUpdate(q, ["  achieve progress  "]);
    expect(result.changed).toBe(true);
    expect(result.nextAnswer).toBe("make progress = achieve progress");
    expect(result.nextQuestion.answer).toBe("make progress = achieve progress");
    expect(result.additions).toEqual([
      {
        index: 0,
        existing: "make progress",
        added: "achieve progress",
        next: "make progress = achieve progress",
      },
    ]);
    // 原对象不被修改
    expect(q.answer).toBe("make progress");
    // 追加后能被判分器判对
    expect(matchAnswer(result.nextAnswer as string, "achieve progress")).toBe(
      true,
    );
  });

  it("skips empty or already-matching input for single-blank answer", () => {
    const q: BlankQuestion = {
      id: "b2",
      type: "blank",
      question: "测试",
      answer: "hello/hi=hey",
    };

    expect(buildBlankSynonymUpdate(q, [""]).changed).toBe(false);
    expect(buildBlankSynonymUpdate(q, ["   "]).changed).toBe(false);
    expect(buildBlankSynonymUpdate(q, ["HELLO"]).changed).toBe(false);
    expect(buildBlankSynonymUpdate(q, ["hey!"]).changed).toBe(false);
    expect(buildBlankSynonymUpdate(q, ["hi"]).changed).toBe(false);
  });

  it("appends only to differing non-empty blanks in multi-blank answer", () => {
    const q: BlankQuestion = {
      id: "b3",
      type: "blank",
      question: "___ / ___ / ___",
      answer: ["one", "two", "three"],
    };

    const result = buildBlankSynonymUpdate(q, ["one", "  second ", ""]);
    expect(result.changed).toBe(true);
    expect(result.nextAnswer).toEqual(["one", "two = second", "three"]);
    expect(result.additions).toEqual([
      {
        index: 1,
        existing: "two",
        added: "second",
        next: "two = second",
      },
    ]);
    expect(q.answer).toEqual(["one", "two", "three"]);
    expect(matchAnswer((result.nextAnswer as string[])[1], "second")).toBe(
      true,
    );
  });

  it("returns changed=false when all multi-blank inputs are empty or match", () => {
    const q: BlankQuestion = {
      id: "b4",
      type: "blank",
      question: "___ / ___",
      answer: ["alpha", "beta"],
    };

    expect(buildBlankSynonymUpdate(q, ["ALPHA", "  "]).changed).toBe(false);
    expect(buildBlankSynonymUpdate(q, ["", ""]).changed).toBe(false);
  });

  it("escapes syntax metacharacters ('=', '/', '()') so added synonyms match verbatim without partial false positives", () => {
    const cases: Array<{
      existing: string;
      input: string;
      mustFail: string[];
    }> = [
      {
        existing: "Newton's second law",
        input: "F = ma",
        mustFail: ["F", "ma"],
      },
      {
        existing: "0.5",
        input: "1/2",
        mustFail: ["1", "2"],
      },
      {
        existing: "Transmission Control Protocol",
        input: "TCP/IP",
        mustFail: ["TCP", "IP"],
      },
      {
        existing: "sine",
        input: "sin(x)",
        mustFail: ["sin", "x"],
      },
      {
        existing: "Newton's second law",
        input: "F ＝ ma",
        mustFail: ["F", "ma"],
      },
    ];

    for (const { existing, input, mustFail } of cases) {
      const q: BlankQuestion = {
        id: "b-meta",
        type: "blank",
        question: "test",
        answer: existing,
      };
      const result = buildBlankSynonymUpdate(q, [input]);
      expect(result.changed).toBe(true);
      const next = result.nextAnswer as string;
      expect(matchAnswer(next, existing)).toBe(true);
      expect(matchAnswer(next, input)).toBe(true);
      for (const bad of mustFail) {
        expect(matchAnswer(next, bad)).toBe(false);
      }
    }
  });

  it("supports sequential synonym additions containing syntax metacharacters", () => {
    const q1: BlankQuestion = {
      id: "b-seq",
      type: "blank",
      question: "test",
      answer: "half",
    };
    const r1 = buildBlankSynonymUpdate(q1, ["1/2"]);
    expect(r1.changed).toBe(true);
    const r2 = buildBlankSynonymUpdate(r1.nextQuestion, ["F = ma"]);
    expect(r2.changed).toBe(true);
    const finalAns = r2.nextAnswer as string;
    expect(matchAnswer(finalAns, "half")).toBe(true);
    expect(matchAnswer(finalAns, "1/2")).toBe(true);
    expect(matchAnswer(finalAns, "F = ma")).toBe(true);
    expect(matchAnswer(finalAns, "1")).toBe(false);
    expect(matchAnswer(finalAns, "F")).toBe(false);
  });

  it("rejects unmatchable inputs with zero literal characters", () => {
    const q: BlankQuestion = {
      id: "b-unmatchable",
      type: "blank",
      question: "test",
      answer: "hello",
    };

    for (const garbage of [
      "===",
      "...",
      "()",
      "///",
      "---",
      "???",
      "＝／（）",
    ]) {
      const res = buildBlankSynonymUpdate(q, [garbage]);
      expect(res.changed).toBe(false);
      expect(res.additions).toEqual([]);
      expect(res.nextAnswer).toBe("hello");
    }

    const multi: BlankQuestion = {
      id: "b-multi-unmatchable",
      type: "blank",
      question: "___ / ___",
      answer: ["alpha", "beta"],
    };
    expect(buildBlankSynonymUpdate(multi, ["alpha", "..."]).changed).toBe(
      false,
    );
  });

  it("accepts non-ASCII Unicode synonyms (Greek, accented Latin, CJK Ext B)", () => {
    const q: BlankQuestion = {
      id: "b-unicode",
      type: "blank",
      question: "test",
      answer: "pi",
    };
    const r1 = buildBlankSynonymUpdate(q, ["π"]);
    expect(r1.changed).toBe(true);
    expect(matchAnswer(r1.nextAnswer as string, "π")).toBe(true);

    const r2 = buildBlankSynonymUpdate(r1.nextQuestion, ["café"]);
    expect(r2.changed).toBe(true);
    expect(matchAnswer(r2.nextAnswer as string, "café")).toBe(true);
    expect(matchAnswer(r2.nextAnswer as string, "caf")).toBe(false);
  });
});
