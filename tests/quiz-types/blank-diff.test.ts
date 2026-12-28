// @vitest-environment node
import { describe, it, expect } from "vitest";
import { computeBlankDiff } from "@/quiz/types/blank/diff";
import type { BlankDiffSegment } from "@/quiz/types/blank/diff";

/** 渲染必须逐字还原用户原始输入：equal + extra 拼起来 === userInput。 */
function visibleUserText(segs: BlankDiffSegment[]): string {
  return segs
    .filter((s) => s.type !== "missing")
    .map((s) => s.text)
    .join("");
}

describe("computeBlankDiff —— 展示条件", () => {
  it("空输入不展示", () => {
    expect(computeBlankDiff("", "hello")).toBeNull();
    expect(computeBlankDiff("   ", "hello")).toBeNull();
  });

  it("纯标点输入或纯语法空答案不展示", () => {
    expect(computeBlankDiff("...", "hello")).toBeNull();
    expect(computeBlankDiff("hello", "()")).toBeNull();
  });

  it("相似度低于阈值不展示（含特殊格式答案）", () => {
    expect(computeBlankDiff("xyz", "accommodate")).toBeNull();
    expect(
      computeBlankDiff("completely wrong", "the attitude to/towards sth."),
    ).toBeNull();
  });
});

describe("computeBlankDiff —— 特殊格式答案支持", () => {
  it("含括号可选：省略括号时不对可选词标漏", () => {
    expect(computeBlankDiff("on avrage", "on (an) average")).toEqual<
      BlankDiffSegment[]
    >([
      { type: "equal", text: "on av" },
      { type: "missing", text: "e" },
      { type: "equal", text: "rage" },
    ]);
  });

  it("含括号分支：自动对齐用户选择的分支", () => {
    expect(computeBlankDiff("on an avrage", "on (an/the) average")).toEqual<
      BlankDiffSegment[]
    >([
      { type: "equal", text: "on an av" },
      { type: "missing", text: "e" },
      { type: "equal", text: "rage" },
    ]);

    expect(computeBlankDiff("on the avrage", "on (an/the) average")).toEqual<
      BlankDiffSegment[]
    >([
      { type: "equal", text: "on the av" },
      { type: "missing", text: "e" },
      { type: "equal", text: "rage" },
    ]);
  });

  it("含外层斜杠：对齐最贴近的共享前缀分支", () => {
    expect(computeBlankDiff("fall sik", "fall ill/sick")).toEqual<
      BlankDiffSegment[]
    >([
      { type: "equal", text: "fall si" },
      { type: "missing", text: "c" },
      { type: "equal", text: "k" },
    ]);
  });

  it("含外层斜杠 + 占位词：the attitude to/towards sth.", () => {
    expect(
      computeBlankDiff("the attitud towards", "the attitude to/towards sth."),
    ).toEqual<BlankDiffSegment[]>([
      { type: "equal", text: "the attitud" },
      { type: "missing", text: "e" },
      { type: "equal", text: " towards" },
    ]);

    expect(
      computeBlankDiff(
        "the attitude toward sth",
        "the attitude to/towards sth.",
      ),
    ).toEqual<BlankDiffSegment[]>([
      { type: "equal", text: "the attitude toward" },
      { type: "missing", text: "s" },
      { type: "equal", text: " sth" },
    ]);
  });

  it("含占位词 sb / sth / one's / to do：用户省略占位词时不误报缺失", () => {
    expect(computeBlankDiff("remnd of", "remind sb of sth")).toEqual<
      BlankDiffSegment[]
    >([
      { type: "equal", text: "rem" },
      { type: "missing", text: "i" },
      { type: "equal", text: "nd of" },
    ]);

    const hw = computeBlankDiff("do homewrok", "do one's homework");
    expect(hw).not.toBeNull();
    expect(visibleUserText(hw!)).toBe("do homewrok");
    // 不应强行把可选的 one's 标成 missing
    expect(
      hw!.some((s) => s.type === "missing" && s.text.includes("one")),
    ).toBe(false);

    expect(computeBlankDiff("ask not to d", "ask sb (not) to do sth")).toEqual<
      BlankDiffSegment[]
    >([
      { type: "equal", text: "ask not to d" },
      { type: "missing", text: "o" },
    ]);
  });

  it("含等号分支：自动选择更接近的一侧", () => {
    expect(computeBlankDiff("alpa", "alpha = beta")).toEqual<
      BlankDiffSegment[]
    >([
      { type: "equal", text: "alp" },
      { type: "missing", text: "h" },
      { type: "equal", text: "a" },
    ]);

    expect(
      computeBlankDiff("make headwa", "make progress = make headway"),
    ).toEqual<BlankDiffSegment[]>([
      { type: "equal", text: "make headwa" },
      { type: "missing", text: "y" },
    ]);
  });

  it("大量可选节点时快速收敛且保留用户原文", () => {
    const huge = "(a) (b) (c) (d) (e) (f) (g) (h) (i) (j) accommodate";
    const segs = computeBlankDiff("accomodate", huge);
    expect(segs).toEqual<BlankDiffSegment[]>([
      { type: "equal", text: "accom" },
      { type: "missing", text: "m" },
      { type: "equal", text: "odate" },
    ]);
  });
});

describe("computeBlankDiff —— diff 片段", () => {
  it("漏字符：accomodate → accommodate", () => {
    expect(computeBlankDiff("accomodate", "accommodate")).toEqual<
      BlankDiffSegment[]
    >([
      { type: "equal", text: "accom" },
      { type: "missing", text: "m" },
      { type: "equal", text: "odate" },
    ]);
  });

  it("多字符标 extra：helllo → hello", () => {
    const segs = computeBlankDiff("helllo", "hello");
    expect(segs).not.toBeNull();
    expect(segs!.some((s) => s.type === "extra")).toBe(true);
    expect(visibleUserText(segs!)).toBe("helllo");
  });

  it("多余字符贴近词边界时不重复补答案侧空格", () => {
    expect(computeBlankDiff("make x progress", "make progress")).toEqual<
      BlankDiffSegment[]
    >([
      { type: "equal", text: "make " },
      { type: "extra", text: "x" },
      { type: "equal", text: " progress" },
    ]);
  });

  it("连续缺失多个词时保留词间空格，不把缺失词粘连在一起（含词首字母撞车场景）", () => {
    const segs = computeBlankDiff(
      "stand in the big house",
      "stand in front of the big house",
    );
    expect(segs).toEqual<BlankDiffSegment[]>([
      { type: "equal", text: "stand in " },
      { type: "missing", text: "front of" },
      { type: "equal", text: " the big house" },
    ]);
  });
});

describe("computeBlankDiff —— 保留用户原始输入样貌", () => {
  it("大小写与标点原样保留、不计为差异", () => {
    expect(computeBlankDiff("Hello!", "hello")).toEqual<BlankDiffSegment[]>([
      { type: "equal", text: "Hello!" },
    ]);
  });

  it("前后空格原样保留", () => {
    expect(computeBlankDiff(" hello ", "hello")).toEqual<BlankDiffSegment[]>([
      { type: "equal", text: " hello " },
    ]);
  });

  it("全角字母原样保留并准确标出缺失", () => {
    const segs = computeBlankDiff("ｈｅｌｏ", "hello");
    expect(segs).not.toBeNull();
    expect(visibleUserText(segs!)).toBe("ｈｅｌｏ");
    expect(segs!.some((s) => s.type === "missing" && s.text === "l")).toBe(
      true,
    );
  });

  it("多词答案保留词间空格，缺字符插在自然位置", () => {
    const segs = computeBlankDiff("make progres", "make progress");
    expect(segs).toEqual<BlankDiffSegment[]>([
      { type: "equal", text: "make progres" },
      { type: "missing", text: "s" },
    ]);
  });

  it("保留用户大小写的同时标出漏字符", () => {
    const segs = computeBlankDiff("Make Progres", "make progress");
    expect(segs).not.toBeNull();
    expect(visibleUserText(segs!)).toBe("Make Progres");
    expect(segs!.some((s) => s.type === "missing" && s.text === "s")).toBe(
      true,
    );
  });

  it("缺失内容跨词时用自然分隔展示，不把单词粘在一起", () => {
    expect(
      computeBlankDiff("answer of the question", "the answer to the question"),
    ).toEqual<BlankDiffSegment[]>([
      { type: "missing", text: "the" },
      { type: "equal", text: " answer " },
      { type: "missing", text: "t" },
      { type: "equal", text: "o" },
      { type: "extra", text: "f" },
      { type: "equal", text: " the question" },
    ]);
  });

  it("缺失字符取答案原文大小写", () => {
    // 用户漏掉首字母 H；missing 段应显示答案里的大写 H
    const segs = computeBlankDiff("ello", "Hello");
    expect(segs).toEqual<BlankDiffSegment[]>([
      { type: "missing", text: "H" },
      { type: "equal", text: "ello" },
    ]);
  });

  it("含非 BMP 代理对（CJK 扩展 B 𠀀）时按完整码点切片，不切半个代理对", () => {
    expect(computeBlankDiff("测𠀀试文", "测𠀀试文本")).toEqual<
      BlankDiffSegment[]
    >([
      { type: "equal", text: "测𠀀试文" },
      { type: "missing", text: "本" },
    ]);
    expect(computeBlankDiff("测试文本", "测𠀀试文本")).toEqual<
      BlankDiffSegment[]
    >([
      { type: "equal", text: "测" },
      { type: "missing", text: "𠀀" },
      { type: "equal", text: "试文本" },
    ]);
  });

  it("含 NFD 组合音标簇（cafe\\u0301）时保持完整簇不断裂", () => {
    expect(computeBlankDiff("cafe\u0301s", "café")).toEqual<BlankDiffSegment[]>(
      [
        { type: "equal", text: "cafe\u0301" },
        { type: "extra", text: "s" },
      ],
    );
  });
});
