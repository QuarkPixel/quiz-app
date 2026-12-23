// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildBlankSynonymUpdate,
  type BlankQuestion,
} from "../src/features/quiz/blankSynonym";
import { matchAnswer } from "../src/features/quiz/answerMatcher";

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
});
