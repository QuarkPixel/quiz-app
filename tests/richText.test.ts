// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseRichBlocks, parseRichInline } from "@/lib/richText";
import { createEmptyStoredState, isUntouchedStoredState } from "@/store";

describe("richText limited Markdown parser", () => {
  it("parses CJK bold and italic without surrounding spaces, including full-width punctuation", () => {
    expect(parseRichInline("这是**加粗**文本")).toEqual([
      { kind: "text", text: "这是" },
      { kind: "strong", children: [{ kind: "text", text: "加粗" }] },
      { kind: "text", text: "文本" },
    ]);

    expect(parseRichInline("这是**“重要”**概念")).toEqual([
      { kind: "text", text: "这是" },
      { kind: "strong", children: [{ kind: "text", text: "“重要”" }] },
      { kind: "text", text: "概念" },
    ]);

    expect(parseRichInline("一个*（斜体）*示例")).toEqual([
      { kind: "text", text: "一个" },
      { kind: "em", children: [{ kind: "text", text: "（斜体）" }] },
      { kind: "text", text: "示例" },
    ]);
  });

  it("keeps inline code literal and decodes HTML entities safely", () => {
    expect(parseRichInline("使用 `a < b && **x**` 判断")).toEqual([
      { kind: "text", text: "使用 " },
      { kind: "code", text: "a < b && **x**" },
      { kind: "text", text: " 判断" },
    ]);
  });

  it("treats raw HTML and unsupported Markdown as plain text (XSS-safe)", () => {
    const inline = parseRichInline("<script>alert(1)</script>");
    expect(inline.every((n) => n.kind === "text")).toBe(true);
    expect(inline.map((n) => (n.kind === "text" ? n.text : "")).join("")).toBe(
      "<script>alert(1)</script>",
    );

    const blocks = parseRichBlocks("# 一级标题");
    expect(blocks).toEqual([
      { kind: "paragraph", children: [{ kind: "text", text: "# 一级标题" }] },
    ]);
  });

  it("parses lists, code blocks, line breaks, and strikethrough", () => {
    const blocks = parseRichBlocks(
      "第一行\n第二行\n\n- **第一项**\n- ~~删除项~~\n\n```ts\nconst x = 1;\n```",
    );
    expect(blocks).toEqual([
      {
        kind: "paragraph",
        children: [
          { kind: "text", text: "第一行" },
          { kind: "br" },
          { kind: "text", text: "第二行" },
        ],
      },
      {
        kind: "list",
        ordered: false,
        start: 1,
        items: [
          [
            {
              kind: "paragraph",
              children: [
                {
                  kind: "strong",
                  children: [{ kind: "text", text: "第一项" }],
                },
              ],
            },
          ],
          [
            {
              kind: "paragraph",
              children: [
                { kind: "del", children: [{ kind: "text", text: "删除项" }] },
              ],
            },
          ],
        ],
      },
      { kind: "code", text: "const x = 1;" },
    ]);
  });

  it("parses nested lists inside ordered or unordered list items", () => {
    const blocks = parseRichBlocks(
      "1. **控制器**：指挥中心\n   - **指令计数器**：存放下一条指令地址\n   - **指令寄存器**：保存当前指令",
    );
    expect(blocks).toEqual([
      {
        kind: "list",
        ordered: true,
        start: 1,
        items: [
          [
            {
              kind: "paragraph",
              children: [
                {
                  kind: "strong",
                  children: [{ kind: "text", text: "控制器" }],
                },
                { kind: "text", text: "：指挥中心" },
              ],
            },
            {
              kind: "list",
              ordered: false,
              start: 1,
              items: [
                [
                  {
                    kind: "paragraph",
                    children: [
                      {
                        kind: "strong",
                        children: [{ kind: "text", text: "指令计数器" }],
                      },
                      { kind: "text", text: "：存放下一条指令地址" },
                    ],
                  },
                ],
                [
                  {
                    kind: "paragraph",
                    children: [
                      {
                        kind: "strong",
                        children: [{ kind: "text", text: "指令寄存器" }],
                      },
                      { kind: "text", text: "：保存当前指令" },
                    ],
                  },
                ],
              ],
            },
          ],
        ],
      },
    ]);
  });

  it("fast-paths plain single-line text in parseRichBlocks while preserving block syntax", () => {
    expect(parseRichBlocks("纯文本 2026 年答案")).toEqual([
      {
        kind: "paragraph",
        children: [{ kind: "text", text: "纯文本 2026 年答案" }],
      },
    ]);
    expect(parseRichBlocks("纯文本尾随空格  ")).toEqual([
      {
        kind: "paragraph",
        children: [{ kind: "text", text: "纯文本尾随空格" }],
      },
    ]);
    expect(parseRichBlocks("1. 有序列表")).toEqual([
      {
        kind: "list",
        ordered: true,
        start: 1,
        items: [
          [
            {
              kind: "paragraph",
              children: [{ kind: "text", text: "有序列表" }],
            },
          ],
        ],
      },
    ]);
  });
});

describe("isUntouchedStoredState activePool regression", () => {
  it("treats activePool items with progress or shown status as touched", () => {
    const empty = createEmptyStoredState();
    expect(isUntouchedStoredState(empty)).toBe(true);

    const withActiveProgress = {
      ...empty,
      activePool: [
        {
          id: "q1",
          consecutiveCorrect: 1,
          hasEverMistaken: false,
          hasBeenShown: true,
          lastSelectedRound: 1,
        },
      ],
    };
    expect(isUntouchedStoredState(withActiveProgress)).toBe(false);
  });
});
