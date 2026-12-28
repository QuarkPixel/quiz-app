// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  canSubmitCurrentAnswer,
  evaluateAnswer,
  getCorrectChoiceLetters,
} from "@/features/quiz/answer";
import { findNextEmptyBlankIndex } from "@/quiz/types/blank/logic";
import type { Question, QuestionType } from "@/types";

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------

function makeQuestion(
  id: string,
  type: QuestionType,
  answer: Question["answer"],
  options?: { text: string }[],
): Question {
  return {
    id,
    type,
    question: `q-${id}`,
    answer,
    options,
  };
}

// ---------------------------------------------------------------------------
// canSubmitCurrentAnswer
// ---------------------------------------------------------------------------

describe("canSubmitCurrentAnswer", () => {
  it("null question → false", () => {
    expect(canSubmitCurrentAnswer(null, [], [])).toBe(false);
  });

  it("允许空作答直接提交看答案（任意非 null 题目 → true）", () => {
    const j = makeQuestion("j", "judgment", true);
    const s = makeQuestion("s", "single", [0], [{ text: "A" }, { text: "B" }]);
    const m = makeQuestion(
      "m",
      "multiple",
      [0, 1],
      [{ text: "A" }, { text: "B" }],
    );
    const b = makeQuestion("b", "blank", ["alpha", "beta"]);
    for (const q of [j, s, m, b]) {
      expect(canSubmitCurrentAnswer(q, [], [])).toBe(true);
    }
  });
});

describe("findNextEmptyBlankIndex", () => {
  it("单空题始终返回 null", () => {
    expect(findNextEmptyBlankIndex(1, 0, [""])).toBeNull();
  });

  it("多空题优先向后寻找空位，再回绕到前面", () => {
    expect(findNextEmptyBlankIndex(3, 0, ["a", "", ""])).toBe(1);
    expect(findNextEmptyBlankIndex(3, 1, ["", "b", "c"])).toBe(0);
    expect(findNextEmptyBlankIndex(3, 2, ["a", "  ", "c"])).toBe(1);
  });

  it("没有其他空位时返回 null", () => {
    expect(findNextEmptyBlankIndex(2, 0, ["", "filled"])).toBeNull();
    expect(findNextEmptyBlankIndex(2, 1, ["a", "b"])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// evaluateAnswer
// ---------------------------------------------------------------------------

describe("evaluateAnswer / judgment", () => {
  it("选「正确」（index 0）匹配 answer=true", () => {
    const q = makeQuestion("a", "judgment", true);
    expect(evaluateAnswer(q, [0], [])).toBe(true);
    expect(evaluateAnswer(q, [1], [])).toBe(false);
  });

  it("选「错误」（index 1）匹配 answer=false", () => {
    const q = makeQuestion("a", "judgment", false);
    expect(evaluateAnswer(q, [1], [])).toBe(true);
    expect(evaluateAnswer(q, [0], [])).toBe(false);
  });

  it("空选择 → false", () => {
    expect(evaluateAnswer(makeQuestion("a", "judgment", true), [], [])).toBe(
      false,
    );
  });
});

describe("evaluateAnswer / single", () => {
  const q = makeQuestion(
    "s",
    "single",
    [1],
    [{ text: "A" }, { text: "B" }, { text: "C" }],
  );

  it("唯一正确索引匹配 → true", () => {
    expect(evaluateAnswer(q, [1], [])).toBe(true);
  });

  it("其他索引 → false", () => {
    expect(evaluateAnswer(q, [0], [])).toBe(false);
    expect(evaluateAnswer(q, [2], [])).toBe(false);
  });

  it("空选择 → false", () => {
    expect(evaluateAnswer(q, [], [])).toBe(false);
  });
});

describe("evaluateAnswer / multiple", () => {
  const q = makeQuestion(
    "m",
    "multiple",
    [0, 2],
    [{ text: "A" }, { text: "B" }, { text: "C" }, { text: "D" }],
  );

  it("全部正确且只选这些 → true（顺序无关）", () => {
    expect(evaluateAnswer(q, [0, 2], [])).toBe(true);
    expect(evaluateAnswer(q, [2, 0], [])).toBe(true);
  });

  it("多选 → false", () => {
    expect(evaluateAnswer(q, [0, 1, 2], [])).toBe(false);
  });

  it("少选 → false", () => {
    expect(evaluateAnswer(q, [0], [])).toBe(false);
  });

  it("选错 → false", () => {
    expect(evaluateAnswer(q, [0, 1], [])).toBe(false);
  });

  it("空选择 → false", () => {
    expect(evaluateAnswer(q, [], [])).toBe(false);
  });
});

describe("evaluateAnswer / blank", () => {
  it("单空匹配", () => {
    const q = makeQuestion("b", "blank", "apple");
    expect(evaluateAnswer(q, [], ["apple"])).toBe(true);
    expect(evaluateAnswer(q, [], ["pear"])).toBe(false);
  });

  it("单空：大小写、空格不影响（matchAnswer 已规范化）", () => {
    const q = makeQuestion("b", "blank", "on (an) average");
    expect(evaluateAnswer(q, [], ["on average"])).toBe(true);
    expect(evaluateAnswer(q, [], ["on an average"])).toBe(true);
  });

  it("多空全对 → true", () => {
    const q = makeQuestion("b", "blank", ["alpha", "beta"]);
    expect(evaluateAnswer(q, [], ["alpha", "beta"])).toBe(true);
  });

  it("多空：任一空字符串 → false", () => {
    const q = makeQuestion("b", "blank", ["alpha", "beta"]);
    expect(evaluateAnswer(q, [], ["alpha", ""])).toBe(false);
    expect(evaluateAnswer(q, [], ["", "beta"])).toBe(false);
    expect(evaluateAnswer(q, [], ["alpha", "   "])).toBe(false);
  });

  it("多空：某空错 → false", () => {
    const q = makeQuestion("b", "blank", ["alpha", "beta"]);
    expect(evaluateAnswer(q, [], ["alpha", "gamma"])).toBe(false);
  });

  it("Unicode 文本与转义元字符答案判分准确", () => {
    const q1 = makeQuestion("b-u", "blank", [
      "café",
      "π",
      "おはよう",
      "한국어",
      "𠀀",
    ]);
    expect(
      evaluateAnswer(q1, [], ["CAFÉ", "Π", "おはよう", "한국어", "𠀀"]),
    ).toBe(true);
    expect(
      evaluateAnswer(q1, [], ["caf", "π", "おはよう", "한국어", "𠀀"]),
    ).toBe(false);

    const q2 = makeQuestion("b-esc", "blank", "Newton = F \\= ma");
    expect(evaluateAnswer(q2, [], ["F = ma"])).toBe(true);
    expect(evaluateAnswer(q2, [], ["F"])).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// getCorrectChoiceLetters
// ---------------------------------------------------------------------------

describe("getCorrectChoiceLetters", () => {
  it("single：返回 shuffled 后正确项的位置字母", () => {
    const q = makeQuestion("s", "single", [2]);
    // shuffled: originalIndex 顺序 [1, 2, 0] → 题目位置 A=1, B=2, C=0
    const shuffled = [
      { text: "B", originalIndex: 1 },
      { text: "C", originalIndex: 2 },
      { text: "A", originalIndex: 0 },
    ];
    expect(getCorrectChoiceLetters(q, shuffled)).toBe("B");
  });

  it("multiple：多选时按字母排序后拼接", () => {
    const q = makeQuestion("m", "multiple", [0, 2]);
    // shuffled: [1, 2, 0, 3] → originalIndex=2 在 B 位，originalIndex=0 在 C 位
    const shuffled = [
      { text: "B", originalIndex: 1 },
      { text: "C", originalIndex: 2 },
      { text: "A", originalIndex: 0 },
      { text: "D", originalIndex: 3 },
    ];
    expect(getCorrectChoiceLetters(q, shuffled)).toBe("BC");
  });

  it("multiple：输入顺序不影响输出（结果会被 sort）", () => {
    const q = makeQuestion("m", "multiple", [2, 0]);
    const shuffled = [
      { text: "B", originalIndex: 1 },
      { text: "C", originalIndex: 2 },
      { text: "A", originalIndex: 0 },
      { text: "D", originalIndex: 3 },
    ];
    expect(getCorrectChoiceLetters(q, shuffled)).toBe("BC");
  });

  it("judgment 题型返回空串", () => {
    const q = makeQuestion("j", "judgment", true);
    expect(getCorrectChoiceLetters(q, [])).toBe("");
  });

  it("blank 题型返回空串", () => {
    const q = makeQuestion("b", "blank", "ans");
    expect(getCorrectChoiceLetters(q, [])).toBe("");
  });
});
