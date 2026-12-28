// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  buildFlatItems,
  buildSectionLayouts,
  buildSections,
  COLLAPSED_ITEM_HEIGHT,
  estimateExpandedQuestionHeight,
  ESTIMATED_HEADER_HEIGHT,
  findQuestionTop,
  getVisibleRange,
  SECTION_GAP_PX,
  STICKY_HEADER_TOP_PX,
  type ResolveHeight,
} from "@/components/overview/list/layout";
import type {
  QuestionGroup,
  Section,
  SectionLayout,
} from "@/components/overview/list/types";
import type { Question } from "@/types";

function q(
  id: string,
  type: Question["type"] = "judgment",
  extra: Partial<Question> = {},
): Question {
  const base: Question =
    type === "single"
      ? {
          id,
          type: "single",
          question: `q-${id}`,
          options: [{ text: "A" }, { text: "B" }, { text: "C" }, { text: "D" }],
          answer: [0],
        }
      : type === "multiple"
        ? {
            id,
            type: "multiple",
            question: `q-${id}`,
            options: [
              { text: "A" },
              { text: "B" },
              { text: "C" },
              { text: "D" },
            ],
            answer: [0, 1],
          }
        : type === "memory"
          ? { id, type: "memory", question: `q-${id}`, answer: "记忆答案内容" }
          : type === "blank"
            ? { id, type: "blank", question: `q-${id}`, answer: ["答案"] }
            : { id, type: "judgment", question: `q-${id}`, answer: true };
  return { ...base, ...extra } as Question;
}

function groups(): QuestionGroup[] {
  return [
    {
      type: "judgment",
      items: [{ question: q("j1") }, { question: q("j2") }],
    },
    {
      type: "single",
      items: [{ question: q("s1", "single") }],
    },
  ];
}

function resolveFromMap(map: Record<string, number>): ResolveHeight {
  return (id, fallback) => (id in map ? map[id] : fallback);
}

describe("定高收起态 + 展开态兜底估算", () => {
  it("所有收起态题目无论题干长短、题型与选项数均严格等于固定 collapsedHeight", () => {
    const sections: Section[] = [
      {
        header: null,
        questionItems: [
          {
            type: "question",
            id: "j1",
            question: q("j1", "judgment", { question: "短题干" }),
          },
          {
            type: "question",
            id: "s1",
            question: q("s1", "single", {
              question: "第一行\n第二行\n第三行\n第四行",
              options: [
                { text: "A" },
                { text: "B" },
                { text: "C" },
                { text: "D" },
                { text: "E" },
                { text: "F" },
              ],
            }),
          },
          {
            type: "question",
            id: "m1",
            question: q("m1", "memory", {
              answer: "很长的记忆答案".repeat(30),
            }),
          },
        ],
      },
    ];
    const resolve: ResolveHeight = (_id, fallback) => fallback;
    const layouts = buildSectionLayouts(sections, resolve);

    expect(layouts[0].questionHeights).toEqual([
      COLLAPSED_ITEM_HEIGHT,
      COLLAPSED_ITEM_HEIGHT,
      COLLAPSED_ITEM_HEIGHT,
    ]);
    expect(layouts[0].questionOffsets).toEqual([
      0,
      COLLAPSED_ITEM_HEIGHT,
      COLLAPSED_ITEM_HEIGHT * 2,
    ]);
  });

  it("展开态估算大于收起态，且随选项数与多行题干增长", () => {
    const fourOpts = q("s4", "single", {
      options: [{ text: "A" }, { text: "B" }, { text: "C" }, { text: "D" }],
    });
    const sixOpts = q("s6", "single", {
      options: [
        { text: "A" },
        { text: "B" },
        { text: "C" },
        { text: "D" },
        { text: "E" },
        { text: "F" },
      ],
    });
    const multiLine = q("sm", "single", {
      question: "第一行\n第二行\n第三行",
      options: [{ text: "A" }, { text: "B" }, { text: "C" }, { text: "D" }],
    });

    expect(estimateExpandedQuestionHeight(fourOpts)).toBeGreaterThan(
      COLLAPSED_ITEM_HEIGHT,
    );
    expect(estimateExpandedQuestionHeight(sixOpts)).toBeGreaterThan(
      estimateExpandedQuestionHeight(fourOpts),
    );
    expect(estimateExpandedQuestionHeight(multiLine)).toBeGreaterThan(
      estimateExpandedQuestionHeight(fourOpts),
    );
  });
});

describe("buildFlatItems", () => {
  it("header 与 question 交错扁平化", () => {
    const flat = buildFlatItems(groups());
    expect(flat.map((f) => f.type)).toEqual([
      "header",
      "question",
      "question",
      "header",
      "question",
    ]);
    expect(flat.map((f) => f.id)).toEqual([
      "header-judgment",
      "j1",
      "j2",
      "header-single",
      "s1",
    ]);
  });

  it("header 带 count 与 questionType", () => {
    const flat = buildFlatItems(groups());
    const header = flat[0];
    expect(header.type).toBe("header");
    if (header.type === "header") {
      expect(header.count).toBe(2);
      expect(header.questionType).toBe("judgment");
    }
  });
});

describe("buildSections", () => {
  it("按 header 切分", () => {
    const sections = buildSections(buildFlatItems(groups()));
    expect(sections.length).toBe(2);
    expect(sections[0].header?.questionType).toBe("judgment");
    expect(sections[0].questionItems.map((q) => q.id)).toEqual(["j1", "j2"]);
    expect(sections[1].questionItems.map((q) => q.id)).toEqual(["s1"]);
  });
});

describe("buildSectionLayouts", () => {
  it("累计 y / gapBefore / 偏移 / 高度 / 总高", () => {
    const sections = buildSections(buildFlatItems(groups()));
    const resolve = resolveFromMap({
      "header-judgment": 30,
      "header-single": 30,
      j1: 100,
      j2: 100,
      s1: 240,
    });
    const layouts = buildSectionLayouts(sections, resolve);

    expect(layouts[0].gapBefore).toBe(0);
    expect(layouts[0].y).toBe(0);
    expect(layouts[0].headerHeight).toBe(30);
    expect(layouts[0].questionsTotalHeight).toBe(200);
    expect(layouts[0].questionOffsets).toEqual([0, 100]);
    expect(layouts[0].questionHeights).toEqual([100, 100]);

    // 第二段含 mt-3（SECTION_GAP_PX = 12）：30 + 200 + 12 = 242
    expect(layouts[1].gapBefore).toBe(SECTION_GAP_PX);
    expect(layouts[1].y).toBe(230 + SECTION_GAP_PX);
    expect(layouts[1].questionOffsets).toEqual([0]);
    expect(layouts[1].questionHeights).toEqual([240]);
  });

  it("未测量时按 expandedIds 区分定高收起常量与展开态兜底估算", () => {
    const sections: Section[] = [
      {
        header: {
          type: "header",
          id: "header-single",
          questionType: "single",
          count: 2,
        },
        questionItems: [
          { type: "question", id: "s1", question: q("s1", "single") },
          { type: "question", id: "s2", question: q("s2", "single") },
        ],
      },
    ];
    const resolve: ResolveHeight = (_id, fallback) => fallback;
    const layouts = buildSectionLayouts(sections, resolve, {
      expandedIds: new Set(["s2"]),
      collapsedHeight: 100,
    });

    expect(layouts[0].headerHeight).toBe(ESTIMATED_HEADER_HEIGHT);
    expect(layouts[0].questionHeights[0]).toBe(100);
    expect(layouts[0].questionHeights[1]).toBe(
      estimateExpandedQuestionHeight(q("s2", "single"), 100),
    );
    expect(layouts[0].questionOffsets).toEqual([0, 100]);
  });
});

describe("getVisibleRange", () => {
  function manyItemsLayout(
    count: number,
    expandedIndex?: number,
  ): SectionLayout {
    const items = Array.from({ length: count }, (_, i) => ({
      question: q(`q${i}`, "single"),
    }));
    const sections = buildSections(
      buildFlatItems([{ type: "single", items }], { withHeaders: true }),
    );
    const heights: Record<string, number> = { "header-single": 30 };
    for (let i = 0; i < count; i++) {
      heights[`q${i}`] = i === expandedIndex ? 320 : 100;
    }
    return buildSectionLayouts(sections, resolveFromMap(heights))[0];
  }

  it("视口在 section 缓冲外 → null", () => {
    const sec = manyItemsLayout(2);
    expect(getVisibleRange(sec, 1000, 400)).toBeNull();
  });

  it("视口覆盖顶部 → 返回从首项开始的缓冲窗口", () => {
    const sec = manyItemsLayout(50);
    expect(getVisibleRange(sec, 0, 200)).toEqual({ start: 0, end: 5 });
  });

  it("二分查找在中段且夹杂高展开卡时边界精确", () => {
    const sec = manyItemsLayout(100, 25);
    expect(getVisibleRange(sec, 2600, 400)).toEqual({ start: 21, end: 31 });
  });
});

describe("findQuestionTop", () => {
  it("返回让普通卡片居中的 scrollTop", () => {
    const sections = buildSections(buildFlatItems(groups()));
    const resolve = resolveFromMap({
      "header-judgment": 30,
      "header-single": 30,
      j1: 100,
      j2: 100,
      s1: 100,
    });
    const layouts = buildSectionLayouts(sections, resolve);
    expect(findQuestionTop(layouts, "j2", 200)).toBe(80);
  });

  it("展开后的高卡片若居中会把顶部挤到吸顶分组头之上，则退回顶对齐", () => {
    const sections = buildSections(buildFlatItems(groups()));
    const resolve = resolveFromMap({
      "header-judgment": 30,
      "header-single": 30,
      j1: 100,
      j2: 460,
      s1: 100,
    });
    const layouts = buildSectionLayouts(sections, resolve);
    expect(findQuestionTop(layouts, "j2", 300)).toBe(
      130 - (30 + STICKY_HEADER_TOP_PX),
    );
  });

  it("跨段定位计入非首段顶部的 SECTION_GAP_PX", () => {
    const sections = buildSections(buildFlatItems(groups()));
    const resolve = resolveFromMap({
      "header-judgment": 30,
      "header-single": 30,
      j1: 100,
      j2: 100,
      s1: 100,
    });
    const layouts = buildSectionLayouts(sections, resolve);
    expect(findQuestionTop(layouts, "s1", 400)).toBe(122);
  });

  it("找不到题目 → null", () => {
    const layouts = buildSectionLayouts(
      buildSections(buildFlatItems(groups())),
      resolveFromMap({}),
    );
    expect(findQuestionTop(layouts, "nope", 400)).toBeNull();
  });

  it("嵌入统一滚动容器时：按 listOffsetTop 累加坐标并在吸顶工具栏下方居中", () => {
    const sections = buildSections(buildFlatItems(groups()));
    const layouts = buildSectionLayouts(
      sections,
      resolveFromMap({
        "header-judgment": 30,
        j1: 100,
        j2: 100,
        "header-single": 30,
        s1: 500,
      }),
    );
    // listOffsetTop=200, stickyTopInset=60, viewportHeight=400
    // j2: questionY = 200 + 30 + 100 = 330, height = 100
    // centered = 330 - (400 + 60)/2 + 50 = 150
    expect(
      findQuestionTop(layouts, "j2", 400, {
        listOffsetTop: 200,
        stickyTopInset: 60,
      }),
    ).toBe(150);
    // 高卡片 s1: questionY = 200 + 230 + 12 + 30 = 472, topInset = 60 + 30 + 4 = 94
    // 居中会遮住顶部，退回顶对齐 472 - 94 = 378
    expect(
      findQuestionTop(layouts, "s1", 400, {
        listOffsetTop: 200,
        stickyTopInset: 60,
      }),
    ).toBe(378);
  });
});

/** 记忆模式只有一种题型，列表不要分组标题条：整段没有 header。 */
describe("无分组头（withHeaders: false）", () => {
  function flatWithoutHeaders() {
    return buildFlatItems(groups(), { withHeaders: false });
  }

  function layoutsWithoutHeaders() {
    const sections = buildSections(flatWithoutHeaders());
    const resolve = resolveFromMap({ j1: 100, j2: 100, s1: 100 });
    return { sections, layouts: buildSectionLayouts(sections, resolve) };
  }

  it("不插 header，题目跨组保持原顺序", () => {
    const flat = flatWithoutHeaders();
    expect(flat.map((f) => f.type)).toEqual([
      "question",
      "question",
      "question",
    ]);
    expect(flat.map((f) => f.id)).toEqual(["j1", "j2", "s1"]);
  });

  it("首项是题目 → 收成一段 header 为 null 的 section", () => {
    const sections = buildSections(flatWithoutHeaders());
    expect(sections.length).toBe(1);
    expect(sections[0].header).toBeNull();
    expect(sections[0].questionItems.map((q) => q.id)).toEqual([
      "j1",
      "j2",
      "s1",
    ]);
  });

  it("headerHeight 与 gapBefore 为 0，题目从 section 顶部开始累计", () => {
    const { layouts } = layoutsWithoutHeaders();
    expect(layouts[0].y).toBe(0);
    expect(layouts[0].gapBefore).toBe(0);
    expect(layouts[0].headerHeight).toBe(0);
    expect(layouts[0].questionOffsets).toEqual([0, 100, 200]);
    expect(layouts[0].questionHeights).toEqual([100, 100, 100]);
    expect(layouts[0].questionsTotalHeight).toBe(300);
  });

  it("不去查 header 的高度（null 头不该进 resolveHeight）", () => {
    const { sections } = layoutsWithoutHeaders();
    const resolve: ResolveHeight = (id, fallback) => {
      if (id.startsWith("header-")) throw new Error("无头段不该查 header 高度");
      return fallback;
    };
    expect(() => buildSectionLayouts(sections, resolve)).not.toThrow();
  });

  it("getVisibleRange 照常按题目位置给范围", () => {
    const { layouts } = layoutsWithoutHeaders();
    expect(getVisibleRange(layouts[0], 0, 200)).toEqual({
      start: 0,
      end: 2,
    });
  });

  it("findQuestionTop 不含 header 高度，高卡片退回顶对齐到 questionY", () => {
    const sections = buildSections(flatWithoutHeaders());
    const layouts = buildSectionLayouts(
      sections,
      resolveFromMap({ j1: 100, j2: 100, s1: 500 }),
    );
    expect(findQuestionTop(layouts, "j2", 200)).toBe(50);
    expect(findQuestionTop(layouts, "s1", 300)).toBe(200);
  });

  it("有头无头混排：首项是题目时补 null 段，遇到 header 再另起一段", () => {
    const [j1] = flatWithoutHeaders();
    const sections = buildSections([j1, ...buildFlatItems([groups()[0]])]);
    expect(sections.map((s) => s.header?.id ?? null)).toEqual([
      null,
      "header-judgment",
    ]);
    expect(sections[0].questionItems.map((q) => q.id)).toEqual(["j1"]);
    expect(sections[1].questionItems.map((q) => q.id)).toEqual(["j1", "j2"]);
  });
});
