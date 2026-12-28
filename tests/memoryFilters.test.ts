// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createMemoryFilterState,
  createMemorySortState,
  describeMemoryScope,
  hasMemoryScope,
  matchesMemoryFilter,
  sortMemoryRows,
  type MemoryFilterState,
  type MemoryLearningStatus,
  type SortableMemoryRow,
} from "@/features/memory/filters";
import type { MemoryProgress } from "@/types";

function filter(learning: MemoryLearningStatus[] = []): MemoryFilterState {
  return { learning: new Set(learning) };
}

describe("记忆模式：总览筛选范围与导出描述", () => {
  it("空筛选 + 空搜索词：没有收窄", () => {
    const state = createMemoryFilterState();

    expect(hasMemoryScope(state, "")).toBe(false);
    expect(describeMemoryScope(state, "")).toBe("");
  });

  it("只有空格组成的搜索词不算收窄", () => {
    const state = createMemoryFilterState();

    expect(hasMemoryScope(state, "   ")).toBe(false);
    expect(describeMemoryScope(state, "   ")).toBe("");
    expect(describeMemoryScope(filter(["reviewing"]), "\t ")).toBe("复习中");
  });

  it("勾了筛选：按界面顺序（已掌握 / 复习中 / 学习中 / 未学习）拼中文标签", () => {
    const state = filter(["unlearned", "reviewing", "mastered"]);

    expect(hasMemoryScope(state, "")).toBe(true);
    expect(describeMemoryScope(state, "")).toBe("已掌握+复习中+未学习");
  });

  it("搜索词以「搜索：」出现在筛选标签之后，并折成一行", () => {
    const state = filter(["learning"]);

    expect(hasMemoryScope(state, " foo ")).toBe(true);
    expect(describeMemoryScope(state, " foo ")).toBe("学习中+搜索：foo");
    expect(describeMemoryScope(createMemoryFilterState(), "  a \n b  ")).toBe(
      "搜索：a b",
    );
  });

  it("四态状态筛选严格命中对应状态（复习中不再漏网）", () => {
    const reviewingItem: MemoryProgress = {
      state: "reviewing",
      level: 1,
      streak: 0,
      nextDue: 1000,
      lapses: 0,
    };
    expect(
      matchesMemoryFilter({
        filter: filter(["learning"]),
        searchTerm: "",
        item: reviewingItem,
        id: "m1",
        question: "q",
        answer: "a",
      }),
    ).toBe(false);
    expect(
      matchesMemoryFilter({
        filter: filter(["reviewing"]),
        searchTerm: "",
        item: reviewingItem,
        id: "m1",
        question: "q",
        answer: "a",
      }),
    ).toBe(true);
  });

  it("已进入当前学习轮但尚未作答的卡片也归类为学习中", () => {
    expect(
      matchesMemoryFilter({
        filter: filter(["learning"]),
        searchTerm: "",
        item: undefined,
        inActiveRound: true,
        id: "m1",
        question: "q",
        answer: "a",
      }),
    ).toBe(true);
    expect(
      matchesMemoryFilter({
        filter: filter(["unlearned"]),
        searchTerm: "",
        item: undefined,
        inActiveRound: true,
        id: "m1",
        question: "q",
        answer: "a",
      }),
    ).toBe(false);
  });
});

describe("记忆模式：总览排序", () => {
  const rows: SortableMemoryRow[] = [
    { question: { id: "m10" }, item: undefined },
    {
      question: { id: "m2" },
      item: {
        state: "reviewing",
        level: 2,
        streak: 0,
        nextDue: 3000,
        lapses: 0,
      },
    },
    {
      question: { id: "m1" },
      item: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 },
    },
    {
      question: { id: "m4" },
      item: {
        state: "reviewing",
        level: 1,
        streak: 0,
        nextDue: 1000,
        lapses: 0,
      },
    },
    {
      question: { id: "m3" },
      item: { state: "mastered", level: 0, streak: 0, nextDue: 0, lapses: 0 },
    },
  ];

  it("默认按题号自然序升序排序（m2 在 m10 前），降序反转", () => {
    const asc = sortMemoryRows(rows, createMemorySortState()).map(
      (r) => r.question.id,
    );
    expect(asc).toEqual(["m1", "m2", "m3", "m4", "m10"]);

    const desc = sortMemoryRows(rows, { key: "id", direction: "desc" }).map(
      (r) => r.question.id,
    );
    expect(desc).toEqual(["m10", "m4", "m3", "m2", "m1"]);
  });

  it("按下次复习时间排序：复习中卡片在前，非复习中卡片始终留在末尾", () => {
    const asc = sortMemoryRows(rows, { key: "nextDue", direction: "asc" }).map(
      (r) => r.question.id,
    );
    expect(asc).toEqual(["m4", "m2", "m1", "m3", "m10"]);

    const desc = sortMemoryRows(rows, {
      key: "nextDue",
      direction: "desc",
    }).map((r) => r.question.id);
    expect(desc).toEqual(["m2", "m4", "m1", "m3", "m10"]);
  });

  it("按掌握程度排序：未学习 → 学习中 → 复习中(按 level) → 已掌握，降序反转", () => {
    const asc = sortMemoryRows(rows, { key: "mastery", direction: "asc" }).map(
      (r) => r.question.id,
    );
    expect(asc).toEqual(["m10", "m1", "m4", "m2", "m3"]);

    const desc = sortMemoryRows(rows, {
      key: "mastery",
      direction: "desc",
    }).map((r) => r.question.id);
    expect(desc).toEqual(["m3", "m2", "m4", "m1", "m10"]);
  });

  it("按掌握程度排序：学习轮内未作答卡片视为 streak=0 的学习中，排在未学习之后、已有连对之前", () => {
    const withActiveRound: SortableMemoryRow[] = [
      { question: { id: "m10" }, item: undefined, inActiveRound: false },
      { question: { id: "m5" }, item: undefined, inActiveRound: true },
      {
        question: { id: "m1" },
        item: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 },
        inActiveRound: true,
      },
    ];
    const asc = sortMemoryRows(withActiveRound, {
      key: "mastery",
      direction: "asc",
    }).map((r) => r.question.id);
    expect(asc).toEqual(["m10", "m5", "m1"]);
  });
});
