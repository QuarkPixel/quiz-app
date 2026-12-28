// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  matchAnswer,
  isPlainAnswer,
  extractLetters,
  expandAnswerCandidates,
  escapeAnswerLiteral,
} from "@/features/quiz/answerMatcher";

describe("括号可选 (xxx)", () => {
  it("括号内容存在时匹配", () => {
    expect(matchAnswer("on (an) average", "on an average")).toBe(true);
  });
  it("括号内容省略时匹配", () => {
    expect(matchAnswer("on (an) average", "on average")).toBe(true);
  });
  it("错误内容不匹配", () => {
    expect(matchAnswer("on (an) average", "in average")).toBe(false);
  });
  it("全角括号自动转半角", () => {
    expect(matchAnswer("on （an） average", "on an average")).toBe(true);
  });
  it("多个括号组合", () => {
    expect(matchAnswer("(be) (very) happy", "be very happy")).toBe(true);
    expect(matchAnswer("(be) (very) happy", "be happy")).toBe(true);
    expect(matchAnswer("(be) (very) happy", "very happy")).toBe(true);
    expect(matchAnswer("(be) (very) happy", "happy")).toBe(true);
  });
});

describe("括号内斜杠 (A/B)：词级选择", () => {
  it("选第一项", () => {
    expect(matchAnswer("on (an/the) average", "on an average")).toBe(true);
  });
  it("选第二项", () => {
    expect(matchAnswer("on (an/the) average", "on the average")).toBe(true);
  });
  it("括号整体省略", () => {
    expect(matchAnswer("on (an/the) average", "on average")).toBe(true);
  });
  it("错误选项不匹配", () => {
    expect(matchAnswer("on (an/the) average", "on a average")).toBe(false);
  });
  it("(be/get) used to 词级选择", () => {
    expect(matchAnswer("(be/get) used to", "be used to")).toBe(true);
    expect(matchAnswer("(be/get) used to", "get used to")).toBe(true);
    expect(matchAnswer("(be/get) used to", "used to")).toBe(true); // 括号可省略
  });
});

describe("外层斜杠 A/B：带前缀共享的分支匹配", () => {
  it("完整匹配第一分支", () => {
    expect(matchAnswer("fall ill/sick", "fall ill")).toBe(true);
  });
  it("前缀共享后匹配第二分支（核心场景）", () => {
    expect(matchAnswer("fall ill/sick", "fall sick")).toBe(true);
  });
  it("直接匹配第二分支", () => {
    expect(matchAnswer("fall ill/sick", "sick")).toBe(true);
  });
  it("不完整输入不匹配", () => {
    expect(matchAnswer("fall ill/sick", "fall")).toBe(false);
  });
  it("多余词不匹配", () => {
    expect(matchAnswer("fall ill/sick", "fall ill quickly")).toBe(false);
  });
  it("三个外层分支", () => {
    expect(matchAnswer("A/B/C", "A")).toBe(true);
    expect(matchAnswer("A/B/C", "B")).toBe(true);
    expect(matchAnswer("A/B/C", "C")).toBe(true);
    expect(matchAnswer("A/B/C", "D")).toBe(false);
  });
  it("整句级分支（be/get used to）", () => {
    expect(matchAnswer("be/get used to", "be")).toBe(true);
    expect(matchAnswer("be/get used to", "get used to")).toBe(true);
    expect(matchAnswer("be/get used to", "be used to")).toBe(true); // 宽松：be + 共享后缀
  });
});

describe("等号 A=B：完整答案级选择", () => {
  it("等号两侧分别作为完整答案匹配", () => {
    expect(matchAnswer("aa b / c = cc / d e", "aa b")).toBe(true);
    expect(matchAnswer("aa b / c = cc / d e", "aa c")).toBe(true);
    expect(matchAnswer("aa b / c = cc / d e", "cc")).toBe(true);
    expect(matchAnswer("aa b / c = cc / d e", "d e")).toBe(true);
    expect(matchAnswer("aa b / c = cc / d e", "cc e")).toBe(true);
  });

  it("不跨等号共享斜杠分支", () => {
    expect(matchAnswer("aa b / c = cc / d e", "aa d e")).toBe(false);
    expect(matchAnswer("aa b / c = cc / d e", "aa cc")).toBe(false);
  });

  it("全角等号等价处理", () => {
    expect(matchAnswer("alpha＝beta", "alpha")).toBe(true);
    expect(matchAnswer("alpha＝beta", "beta")).toBe(true);
  });
});

describe("规范化：忽略大小写、空格、标点", () => {
  it("忽略大小写", () => {
    expect(matchAnswer("On (An) Average", "ON AN AVERAGE")).toBe(true);
  });
  it("忽略多余空格", () => {
    expect(matchAnswer("on (an) average", "on  an  average")).toBe(true);
  });
  it("全角斜杠转半角", () => {
    expect(matchAnswer("fall ill／sick", "fall sick")).toBe(true);
  });
});

describe("多词前缀共享（外层斜杠跨词传递）", () => {
  it("draw/reach/come to a conclusion — 选 draw", () => {
    expect(
      matchAnswer("draw/reach/come to a conclusion", "draw a conclusion"),
    ).toBe(true);
  });
  it("draw/reach/come to a conclusion — 选 reach", () => {
    expect(
      matchAnswer("draw/reach/come to a conclusion", "reach a conclusion"),
    ).toBe(true);
  });
  it("draw/reach/come to a conclusion — 选 come", () => {
    expect(
      matchAnswer("draw/reach/come to a conclusion", "come to a conclusion"),
    ).toBe(true);
  });
  it("draw/reach/come to a conclusion — 错误动词", () => {
    expect(
      matchAnswer("draw/reach/come to a conclusion", "make a conclusion"),
    ).toBe(false);
  });
  it("前缀跨多个分支传递：go/come back home", () => {
    expect(matchAnswer("go/come back home", "go back home")).toBe(true);
    expect(matchAnswer("go/come back home", "come back home")).toBe(true);
    expect(matchAnswer("go/come back home", "back home")).toBe(false);
  });
  it("三路分支共享后缀：eat/drink/sleep well", () => {
    expect(matchAnswer("eat/drink/sleep well", "eat well")).toBe(true);
    expect(matchAnswer("eat/drink/sleep well", "drink well")).toBe(true);
    expect(matchAnswer("eat/drink/sleep well", "sleep well")).toBe(true);
    expect(matchAnswer("eat/drink/sleep well", "run well")).toBe(false);
  });
  it("前缀词后跟括号可选：start/begin (to) work", () => {
    expect(matchAnswer("start/begin (to) work", "start to work")).toBe(true);
    expect(matchAnswer("start/begin (to) work", "start work")).toBe(true);
    expect(matchAnswer("start/begin (to) work", "begin to work")).toBe(true);
    expect(matchAnswer("start/begin (to) work", "begin work")).toBe(true);
  });
});

describe("sth / sb 占位词自动可选", () => {
  it("remind sb of sth", () => {
    expect(matchAnswer("remind sb of sth", "remind sb of sth")).toBe(true);
    expect(matchAnswer("remind sb of sth", "remind of")).toBe(true);
    expect(matchAnswer("remind sb of sth", "remind of sth")).toBe(true);
    expect(matchAnswer("remind sb of sth", "remind sb of")).toBe(true);
  });
  it("ask sb to do sth", () => {
    expect(matchAnswer("ask sb to do sth", "ask to do")).toBe(true);
    expect(matchAnswer("ask sb to do sth", "ask sb to do")).toBe(true);
  });
  it("make progress 不含 sb/sth，不受影响", () => {
    expect(matchAnswer("make progress", "make progress")).toBe(true);
    expect(matchAnswer("make progress", "make")).toBe(false);
  });
  it("one's 视为可选（do one's homework）", () => {
    expect(matchAnswer("do one's homework", "do homework")).toBe(true);
    expect(matchAnswer("do one's homework", "do one's homework")).toBe(true);
    expect(matchAnswer("do one's homework", "do ones homework")).toBe(true);
  });
  it("sb's 视为可选", () => {
    expect(matchAnswer("hurt sb's feelings", "hurt feelings")).toBe(true);
    expect(matchAnswer("hurt sb's feelings", "hurt sb's feelings")).toBe(true);
  });
  it("全角/弯引号 apostrophe 也支持", () => {
    expect(matchAnswer("do one’s homework", "do homework")).toBe(true);
    expect(matchAnswer("do one‘s homework", "do homework")).toBe(true);
  });
});

describe("边界情况", () => {
  it("空输入返回 false", () => {
    expect(matchAnswer("something", "")).toBe(false);
    expect(matchAnswer("something", "   ")).toBe(false);
  });
  it("纯括号可选词", () => {
    expect(matchAnswer("make (both) ends meet", "make ends meet")).toBe(true);
    expect(matchAnswer("make (both) ends meet", "make both ends meet")).toBe(
      true,
    );
  });
});

describe("isPlainAnswer", () => {
  it("普通单词 / 短语 → true", () => {
    expect(isPlainAnswer("hello")).toBe(true);
    expect(isPlainAnswer("make progress")).toBe(true);
    expect(isPlainAnswer("北京")).toBe(true);
  });
  it("apostrophe 不算特殊（归一后无语法符号）", () => {
    expect(isPlainAnswer("can't")).toBe(true);
  });
  it("含括号 → false（含全角）", () => {
    expect(isPlainAnswer("on (an) average")).toBe(false);
    expect(isPlainAnswer("on （an） average")).toBe(false);
  });
  it("含斜杠 → false（含全角）", () => {
    expect(isPlainAnswer("fall ill/sick")).toBe(false);
    expect(isPlainAnswer("fall ill／sick")).toBe(false);
  });
  it("含等号 → false（含全角）", () => {
    expect(isPlainAnswer("alpha=beta")).toBe(false);
    expect(isPlainAnswer("alpha＝beta")).toBe(false);
  });
  it("含占位词 sb/sth → false", () => {
    expect(isPlainAnswer("remind sb of sth")).toBe(false);
  });
  it("含 one's（归一为 ones 占位词）→ false", () => {
    expect(isPlainAnswer("do one's homework")).toBe(false);
  });
});

describe("extractLetters", () => {
  it("保留原串下标，跳过空格/标点", () => {
    expect(extractLetters("a b")).toEqual([
      { norm: "a", index: 0, length: 1 },
      { norm: "b", index: 2, length: 1 },
    ]);
  });
  it("小写化字母、保留中文", () => {
    expect(extractLetters("中A")).toEqual([
      { norm: "中", index: 0, length: 1 },
      { norm: "a", index: 1, length: 1 },
    ]);
  });
  it("apostrophe 跳过（one's → ones，下标仍指原串）", () => {
    expect(extractLetters("one's")).toEqual([
      { norm: "o", index: 0, length: 1 },
      { norm: "n", index: 1, length: 1 },
      { norm: "e", index: 2, length: 1 },
      { norm: "s", index: 4, length: 1 },
    ]);
  });
  it("全角字母与数字归一为半角小写，下标仍指原串", () => {
    expect(extractLetters("Ａｂ１２")).toEqual([
      { norm: "a", index: 0, length: 1 },
      { norm: "b", index: 1, length: 1 },
      { norm: "1", index: 2, length: 1 },
      { norm: "2", index: 3, length: 1 },
    ]);
  });
});

describe("前缀吞噬回溯（外层与括号内斜杠）", () => {
  it("the attitude to/towards sth. — 完整覆盖各合法与非法输入", () => {
    const ans = "the attitude to/towards sth.";
    expect(matchAnswer(ans, "the attitude to")).toBe(true);
    expect(matchAnswer(ans, "the attitude to sth")).toBe(true);
    expect(matchAnswer(ans, "the attitude to sth.")).toBe(true);
    expect(matchAnswer(ans, "the attitude towards")).toBe(true);
    expect(matchAnswer(ans, "the attitude towards sth")).toBe(true);
    expect(matchAnswer(ans, "towards")).toBe(true);
    expect(matchAnswer(ans, "towards sth")).toBe(true);

    // 漏掉介词不能误判通过（即使写了 sth 也不行）
    expect(matchAnswer(ans, "the attitude")).toBe(false);
    expect(matchAnswer(ans, "the attitude sth")).toBe(false);
    expect(matchAnswer(ans, "the")).toBe(false);
    expect(matchAnswer(ans, "the sth")).toBe(false);
  });

  it("其他常见前缀包含对：in/into、on/onto、up/upon、a/an、be/become", () => {
    expect(matchAnswer("turn in/into sth.", "turn into")).toBe(true);
    expect(matchAnswer("turn in/into sth.", "turn in")).toBe(true);
    expect(matchAnswer("jump on/onto the stage", "jump onto the stage")).toBe(
      true,
    );
    expect(matchAnswer("depend up/upon sth.", "depend upon")).toBe(true);
    expect(matchAnswer("a/an hour", "an hour")).toBe(true);
    expect(matchAnswer("a/an hour", "a hour")).toBe(true);
    expect(matchAnswer("be/become aware of", "become aware of")).toBe(true);
    expect(matchAnswer("be/become aware of", "be aware of")).toBe(true);
  });

  it("括号内前缀包含：(to/towards)、(a/an) 以及可选括号与后续词前缀重叠", () => {
    expect(
      matchAnswer("the attitude (to/towards) sth.", "the attitude towards"),
    ).toBe(true);
    expect(
      matchAnswer("the attitude (to/towards) sth.", "the attitude to"),
    ).toBe(true);
    expect(matchAnswer("(a/an) apple", "an apple")).toBe(true);
    expect(matchAnswer("(a/an) apple", "a apple")).toBe(true);
    expect(matchAnswer("(be) before", "before")).toBe(true);
    expect(matchAnswer("(be) before", "be before")).toBe(true);
  });

  it("三路共享前缀与共享后缀：the key/answer/solution to sth.", () => {
    const ans = "the key/answer/solution to sth.";
    expect(matchAnswer(ans, "the key to")).toBe(true);
    expect(matchAnswer(ans, "the answer to")).toBe(true);
    expect(matchAnswer(ans, "the solution to")).toBe(true);
    expect(matchAnswer(ans, "the answer to sth")).toBe(true);
    expect(matchAnswer(ans, "the")).toBe(false);
    expect(matchAnswer(ans, "the to")).toBe(false);
  });
});

describe("占位短语 to do 与语法边界", () => {
  it("to do 作为整体可选，但不影响单独的 to 或 do", () => {
    expect(matchAnswer("want to do sth", "want")).toBe(true);
    expect(matchAnswer("want to do sth", "want to do")).toBe(true);
    expect(matchAnswer("want to do sth", "want to do sth")).toBe(true);
    expect(matchAnswer("want to do sth", "want to")).toBe(false);

    expect(matchAnswer("be used to", "be used")).toBe(false);
    expect(matchAnswer("do homework", "homework")).toBe(false);
    expect(isPlainAnswer("want to do")).toBe(false);
    expect(isPlainAnswer("be used to")).toBe(true);
  });

  it("全角字母、数字与畸形语法安全兜底", () => {
    expect(matchAnswer("hello 123", "ｈｅｌｌｏ　１２３")).toBe(true);
    expect(matchAnswer("(unclosed", "unclosed")).toBe(true);
    expect(matchAnswer("extra)", "extra")).toBe(true);
    expect(matchAnswer("a//b", "a")).toBe(true);
    expect(matchAnswer("a//b", "b")).toBe(true);
    expect(matchAnswer("/a/", "a")).toBe(true);
    expect(matchAnswer("=a=", "a")).toBe(true);
    expect(matchAnswer("()", "a")).toBe(false);
  });
});

describe("expandAnswerCandidates", () => {
  it("纯文本原样返回", () => {
    expect(expandAnswerCandidates("Make progress!")).toEqual([
      "Make progress!",
    ]);
  });

  it("展开的每个候选都严格满足 matchAnswer 为 true", () => {
    const answers = [
      "the attitude to/towards sth.",
      "on (an/the) average",
      "remind sb of sth",
      "do one's homework",
      "want to do sth",
      "draw/reach/come to a conclusion",
      "alpha = beta / gamma",
      "the key/answer/solution to sth.",
    ];
    for (const ans of answers) {
      const cands = expandAnswerCandidates(ans);
      expect(cands.length).toBeGreaterThan(0);
      for (const c of cands) {
        expect(matchAnswer(ans, c)).toBe(true);
      }
    }
  });

  it("大量可选节点时受上限保护，不会组合爆炸", () => {
    const huge = "(a) (b) (c) (d) (e) (f) (g) (h) (i) (j) core";
    const cands = expandAnswerCandidates(huge, 32);
    expect(cands.length).toBeLessThanOrEqual(32);
    expect(cands).toContain("core");
    expect(cands).toContain("a b c d e f g h i j core");
  });

  it("含转义元字符的答案展开不含反斜杠且不拆分字面分支", () => {
    const ans = "0.5 = 1\\/2 = sin\\(x\\)";
    const cands = expandAnswerCandidates(ans);
    expect(cands.length).toBeGreaterThan(0);
    for (const c of cands) {
      expect(c).not.toContain("\\");
      expect(matchAnswer(ans, c)).toBe(true);
    }
    expect(matchAnswer(ans, "1")).toBe(false);
    expect(matchAnswer(ans, "sin")).toBe(false);
  });
});

describe("Unicode 字符与数学符号支持", () => {
  it("变音拉丁字母（café）保留重音，支持大小写与 NFD/NFC 等价", () => {
    expect(matchAnswer("café", "café")).toBe(true);
    expect(matchAnswer("café", "CAFÉ")).toBe(true);
    expect(matchAnswer("café", "cafe\u0301")).toBe(true);
    expect(matchAnswer("cafe\u0301", "café")).toBe(true);
    expect(matchAnswer("café", "caf")).toBe(false);
    expect(matchAnswer("café", "cafe")).toBe(false);
  });

  it("希腊字母（π / α）保留并支持大小写匹配", () => {
    expect(matchAnswer("π", "π")).toBe(true);
    expect(matchAnswer("π", "Π")).toBe(true);
    expect(matchAnswer("α", "Α")).toBe(true);
    expect(matchAnswer("π", "α")).toBe(false);
    expect(matchAnswer("2πr", "2ΠR")).toBe(true);
  });

  it("日语假名与韩语谚文保留并准确匹配", () => {
    expect(matchAnswer("おはよう", "おはよう")).toBe(true);
    expect(matchAnswer("おはよう", "おはよ")).toBe(false);
    expect(matchAnswer("カタカナ", "カタカナ")).toBe(true);
    expect(matchAnswer("が", "か\u3099")).toBe(true);
    expect(matchAnswer("한국어", "한국어")).toBe(true);
    expect(matchAnswer("한국어", "한국")).toBe(false);
  });

  it("CJK 扩展 A/B（含 UTF-16 代理对）保留并保持正确下标", () => {
    expect(matchAnswer("㐀", "㐀")).toBe(true);
    expect(matchAnswer("𠀀", "𠀀")).toBe(true);
    expect(matchAnswer("𠀀", "𠀁")).toBe(false);
    expect(matchAnswer("𠀀/𠀁", "𠀀")).toBe(true);
    expect(matchAnswer("𠀀/𠀁", "𠀁")).toBe(true);
    expect(matchAnswer("𠀀/𠀁", "𠀂")).toBe(false);
    expect(extractLetters("𠀀b")).toEqual([
      { norm: "𠀀", index: 0, length: 2 },
      { norm: "b", index: 2, length: 1 },
    ]);
  });

  it("数学符号（± / ≤ / ≥ / × / ÷ / ∞ / +）保留并区分不同符号", () => {
    expect(matchAnswer("±1", "±1")).toBe(true);
    expect(matchAnswer("±1", "1")).toBe(false);
    expect(matchAnswer("x ≤ 0", "x≤0")).toBe(true);
    expect(matchAnswer("x ≤ 0", "x≥0")).toBe(false);
    expect(matchAnswer("2×3", "2×3")).toBe(true);
    expect(matchAnswer("2×3", "2÷3")).toBe(false);
    expect(matchAnswer("∞", "∞")).toBe(true);
    expect(matchAnswer("a + b", "a+b")).toBe(true);
    expect(matchAnswer("a + b", "a b")).toBe(false);
  });
});

describe("反斜杠转义语法元字符", () => {
  it("escapeAnswerLiteral 转义半角与全角语法元字符及反斜杠", () => {
    expect(escapeAnswerLiteral("achieve progress")).toBe("achieve progress");
    expect(escapeAnswerLiteral("F = ma")).toBe("F \\= ma");
    expect(escapeAnswerLiteral("1/2")).toBe("1\\/2");
    expect(escapeAnswerLiteral("sin(x)")).toBe("sin\\(x\\)");
    expect(escapeAnswerLiteral("a\\b")).toBe("a\\\\b");
    expect(escapeAnswerLiteral("F ＝ ma")).toBe("F \\＝ ma");
    expect(escapeAnswerLiteral("1／2")).toBe("1\\／2");
    expect(escapeAnswerLiteral("sin（x）")).toBe("sin\\（x\\）");
  });

  it("转义等号 \\= 不拆分分支，原输入通过且残缺输入不通过", () => {
    const ans = "Newton's second law = F \\= ma";
    expect(matchAnswer(ans, "Newton's second law")).toBe(true);
    expect(matchAnswer(ans, "F = ma")).toBe(true);
    expect(matchAnswer(ans, "F")).toBe(false);
    expect(matchAnswer(ans, "ma")).toBe(false);
  });

  it("转义斜杠 \\/ 不触发斜杠分支", () => {
    expect(matchAnswer("0.5 = 1\\/2", "1/2")).toBe(true);
    expect(matchAnswer("0.5 = 1\\/2", "1")).toBe(false);
    expect(matchAnswer("0.5 = 1\\/2", "2")).toBe(false);

    expect(matchAnswer("protocol = TCP\\/IP", "TCP/IP")).toBe(true);
    expect(matchAnswer("protocol = TCP\\/IP", "TCP")).toBe(false);
    expect(matchAnswer("protocol = TCP\\/IP", "IP")).toBe(false);
  });

  it("转义括号 \\( \\) 不触发可选组", () => {
    expect(matchAnswer("sine = sin\\(x\\)", "sin(x)")).toBe(true);
    expect(matchAnswer("sine = sin\\(x\\)", "sin")).toBe(false);
    expect(matchAnswer("sine = sin\\(x\\)", "x")).toBe(false);
  });

  it("括号组内的转义斜杠保留为字面词组", () => {
    expect(matchAnswer("on (1\\/2) day", "on 1/2 day")).toBe(true);
    expect(matchAnswer("on (1\\/2) day", "on day")).toBe(true);
    expect(matchAnswer("on (1\\/2) day", "on 1 day")).toBe(false);
  });

  it("全角转义语法符号同样生效", () => {
    expect(matchAnswer("Newton = F \\＝ ma", "F = ma")).toBe(true);
    expect(matchAnswer("Newton = F \\＝ ma", "F")).toBe(false);
    expect(matchAnswer("0.5 = 1\\／2", "1/2")).toBe(true);
    expect(matchAnswer("0.5 = 1\\／2", "1")).toBe(false);
    expect(matchAnswer("sine = sin\\（x\\）", "sin(x)")).toBe(true);
    expect(matchAnswer("sine = sin\\（x\\）", "sin")).toBe(false);
  });
});
