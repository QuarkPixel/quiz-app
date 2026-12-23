// @vitest-environment node
/**
 * 刷题模式屏上会话净化单元测试（`src/quiz/session/quizSession.ts`）。
 * 覆盖非法结构、已删题目、超长数组截断、非有限整数与未知 phase 降级。
 */

import { describe, expect, it } from "vitest";
import {
  createQuizSession,
  normalizeQuizSession,
} from "@/quiz/session/quizSession";

describe("createQuizSession", () => {
  it("按 phase 构造判别联合，负数/NaN rev 归零", () => {
    expect(createQuizSession({ currentId: "q1", rev: -5 })).toEqual({
      currentId: "q1",
      phase: "asking",
      selectedAnswers: [],
      blankAnswerInputs: [],
      optionOrder: [],
      rev: 0,
    });

    expect(
      createQuizSession({
        currentId: "q1",
        phase: "judged",
        correct: true,
        lastAskedId: "q0",
        rev: 3.9,
      }),
    ).toEqual({
      currentId: "q1",
      phase: "judged",
      correct: true,
      selectedAnswers: [],
      blankAnswerInputs: [],
      optionOrder: [],
      lastAskedId: "q0",
      rev: 3,
    });

    expect(createQuizSession({ currentId: "q1", phase: "retrying" }).phase).toBe(
      "retrying",
    );
  });
});

describe("normalizeQuizSession 脏数据清洗", () => {
  it("非对象、空 currentId、或 currentId 不在 validIds 中时返回 undefined", () => {
    expect(normalizeQuizSession(null)).toBeUndefined();
    expect(normalizeQuizSession("bad")).toBeUndefined();
    expect(normalizeQuizSession({ currentId: "   " })).toBeUndefined();
    expect(
      normalizeQuizSession({ currentId: "deleted" }, new Set(["q1", "q2"])),
    ).toBeUndefined();
  });

  it("已删的 lastAskedId 被剔除，未知 phase 回落到 asking，correct 非布尔强制 false", () => {
    const valid = new Set(["q1", "q2"]);
    const normalized = normalizeQuizSession(
      {
        currentId: " q1 ",
        lastAskedId: "deleted",
        phase: "unknown-phase",
        rev: Number.NaN,
      },
      valid,
    );
    expect(normalized).toEqual({
      currentId: "q1",
      phase: "asking",
      selectedAnswers: [],
      blankAnswerInputs: [],
      optionOrder: [],
      rev: 0,
    });

    const judged = normalizeQuizSession(
      { currentId: "q1", phase: "judged", correct: "yes" },
      valid,
    );
    expect(judged?.phase === "judged" && judged.correct).toBe(false);
  });

  it("超长数组截断（selectedAnswers/blankAnswerInputs<=50, optionOrder<=200）并过滤非法元素", () => {
    const raw = {
      currentId: "q1",
      selectedAnswers: [...Array(60).keys(), -3, Number.NaN, "bad"],
      blankAnswerInputs: [
        ...Array.from({ length: 60 }, (_, i) => `b${i}`),
        123,
        null,
      ],
      optionOrder: Array.from({ length: 250 }, (_, i) => i),
    };
    const normalized = normalizeQuizSession(raw)!;
    expect(normalized.selectedAnswers).toHaveLength(50);
    expect(normalized.blankAnswerInputs).toHaveLength(50);
    expect(normalized.optionOrder).toHaveLength(200);

    const mixed = normalizeQuizSession({
      currentId: "q1",
      selectedAnswers: [-2, 1.8, Number.POSITIVE_INFINITY, "4"],
      blankAnswerInputs: ["ok", 42, null, "also-ok"],
    })!;
    expect(mixed.selectedAnswers).toEqual([0, 1, 0, 4]);
    expect(mixed.blankAnswerInputs).toEqual(["ok", "also-ok"]);
  });
});
