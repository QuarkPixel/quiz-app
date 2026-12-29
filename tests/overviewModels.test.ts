import { afterEach, describe, expect, it } from "vitest";
import { QuizSession } from "@/quiz/session/QuizSession.svelte";
import { MemorySession } from "@/features/memory/MemorySession.svelte";
import { globalSettingsStore } from "@/features/globalSettings.svelte";
import {
  computeQuizAccuracy,
  quizHeatmapCells,
} from "@/features/quiz/overview";
import { memoryHeatmapCells } from "@/features/memory/overview";
import { createActivePoolItem, saveState } from "@/store";
import { createDefaultTtsSettings } from "@/tts/settings";
import type {
  MemoryProgressMap,
  MemoryQuestion,
  Question,
  StoredState,
} from "@/types";

/**
 * 两个模式的总览视图模型（纯函数）。
 *
 * 这层以前埋在 `ReviewView.svelte` / `MemoryOverview.svelte` 的模板里，只能挂
 * 整个 Dialog 才能测；抽出来之后「状态 → 底色 + 标记 / 文案」可以直接断言。
 *
 * 断言的都是**口径**，不是像素：
 *   - 刷题：答错过未掌握 = 红 + 点、答错过已掌握 = 黄 + 对勾、全程对未掌握 = 黄 + 点、
 *     全程对已掌握 = 绿 + 对勾、没排进池 = 灰底
 *   - 记忆：未学习 = 灰底、学习中 = 灰底 + 掌握度色的点、复习中到期才加点、
 *     已掌握 = 绿底 + 对勾
 */

const HASH = "overview_model_hash";

/** 固定时间源：记忆模式要判「今天到期」，不能让测试跟着真实时钟漂 */
const NOW = new Date(2026, 5, 10, 9, 0, 0).getTime();

function baseState(): StoredState {
  return {
    masteredIds: [],
    masteredMistakes: {},
    activePool: [],
    currentRound: 0,
    filterType: "all",
    settings: {
      activePoolSize: 25,
      correctStreakToMaster: 3,
      correctStreakAfterMistake: 4,
      selectionMode: "sequential",
      notifyNewQuestionInPool: false,
      autoSubmitOnSelection: false,
      autoNextOnCorrect: false,
      retryBlankOnWrong: false,
      tts: createDefaultTtsSettings(),
    },
    ui: { progressFocused: false, showPool: false },
  };
}

/**
 * 五道题各占一种状态：已掌握 / 已掌握但曾答错 / 学习中 / 学习中且曾答错 / 还没刷到。
 * 「还需几次答对」由 `correctStreakToMaster = 3`、`correctStreakAfterMistake = 4`
 * 与 `consecutiveCorrect` 算出来，是确定的。
 */
const QUIZ_QUESTIONS: Question[] = [
  { id: "done", type: "judgment", question: "已经掌握", answer: true },
  {
    id: "done-mistake",
    type: "judgment",
    question: "掌握但答错过",
    answer: true,
  },
  { id: "learning", type: "judgment", question: "学习中", answer: true },
  {
    id: "learning-mistake",
    type: "judgment",
    question: "学习中且答错过",
    answer: true,
  },
  { id: "fresh", type: "judgment", question: "还没刷到", answer: true },
];

function mq(id: string): MemoryQuestion {
  return { id, type: "memory", question: `题-${id}`, answer: `答-${id}` };
}

const MEMORY_QUESTIONS: MemoryQuestion[] = [
  mq("m-new"),
  mq("m-learning"),
  mq("m-early"),
  mq("m-late"),
  mq("m-done"),
];

import {
  addDays,
  graduateDaysForSettings,
  studyDay,
} from "@/features/memory/algorithm";

const TODAY = studyDay(NOW);
const MEMORY_GRADUATE_REVIEWS = 4;
const MEMORY_GRADUATE_DAYS = graduateDaysForSettings(
  MEMORY_GRADUATE_REVIEWS,
  0.9,
);

const MEMORY_PROGRESS: MemoryProgressMap = {
  "m-learning": {
    state: "learning",
    level: 0,
    streak: 1,
    nextDue: 0,
    lapses: 0,
  },
  // 复习得浅，但还没到期（3 天后）
  "m-early": {
    state: "reviewing",
    level: 3,
    streak: 0,
    nextDue: addDays(TODAY, 3),
    lapses: 1,
  },
  // 复习得深，今天到期
  "m-late": {
    state: "reviewing",
    level: 6,
    streak: 0,
    nextDue: addDays(TODAY, -1),
    lapses: 0,
  },
  "m-done": { state: "mastered", level: 0, streak: 0, nextDue: 0, lapses: 2 },
};

function quizSession(): QuizSession {
  saveState(HASH, {
    ...baseState(),
    masteredIds: ["done", "done-mistake"],
    masteredMistakes: { "done-mistake": true },
    activePool: [
      {
        ...createActivePoolItem("learning"),
        consecutiveCorrect: 1,
        hasBeenShown: true,
      },
      {
        ...createActivePoolItem("learning-mistake"),
        consecutiveCorrect: 1,
        hasEverMistaken: true,
        hasBeenShown: true,
      },
    ],
  });
  return new QuizSession(
    { id: HASH, name: "总览题库", mode: "quiz", questions: QUIZ_QUESTIONS },
    { flash: () => {}, toast: () => {} },
  );
}

function memorySession(): MemorySession {
  saveState(HASH, {
    ...baseState(),
    memory: {
      progress: MEMORY_PROGRESS,
      settings: {
        graduateReviews: MEMORY_GRADUATE_REVIEWS,
        targetRetention: 0.9,
        roundTarget: 5,
        lockRoundPool: false,
      },
    },
  });
  return new MemorySession(
    {
      id: HASH,
      name: "总览题库",
      mode: "memory",
      questions: MEMORY_QUESTIONS,
    },
    { flash: () => {}, toast: () => {} },
    globalSettingsStore,
    { now: () => NOW },
  );
}

function byId<T extends { id: string }>(cells: T[]): Map<string, T> {
  return new Map(cells.map((cell) => [cell.id, cell]));
}

/** 从插值色里抠出某个颜色 token 的权重，用来断言「越接近目标越偏哪个色」 */
function tokenWeight(color: string, token: string): number {
  const match = new RegExp(`var\\(${token}\\)\\s+([\\d.]+)%`).exec(color);
  if (!match) throw new Error(`不是预期的插值色：${color}`);
  return Number.parseFloat(match[1]);
}

afterEach(() => {
  localStorage.clear();
});

describe("刷题模式：热力图格子", () => {
  it("已掌握 → 只有底色，不画标记（对勾是记忆模式的事）", () => {
    const cells = byId(quizHeatmapCells(quizSession()));

    expect(
      cells.get("done"),
      "一次没错过的已掌握：绿底，没有点也没有勾",
    ).toMatchObject({ paint: { className: "bg-success" } });
    expect(cells.get("done")!.mark).toBeUndefined();
    expect(
      cells.get("done-mistake"),
      "答错过的已掌握：黄底——红留给「还没掌握」的那些",
    ).toMatchObject({ paint: { className: "bg-warning" } });
    expect(cells.get("done-mistake")!.mark).toBeUndefined();
    expect(cells.get("done-mistake")!.status).toBe("已掌握");
  });

  it("活动题池 → 底色之上加一个「挖出来的」点（「该动手了」）", () => {
    const cells = byId(quizHeatmapCells(quizSession()));

    expect(
      cells.get("learning-mistake"),
      "答错过且还没掌握：红 + 点",
    ).toMatchObject({
      paint: { className: "bg-destructive" },
      mark: { kind: "dot", ink: { tone: "cutout" } },
    });
    expect(cells.get("learning"), "全程对的还没掌握：黄 + 点").toMatchObject({
      paint: { className: "bg-warning" },
      mark: { kind: "dot", ink: { tone: "cutout" } },
    });
  });

  it("没排进活动题池 → 中性灰，底色和标记都没有", () => {
    const cell = byId(quizHeatmapCells(quizSession())).get("fresh")!;
    expect(cell.paint).toBeUndefined();
    expect(cell.mark).toBeUndefined();
    expect(cell.status).toBe("未学习");
  });

  it("池里还没刷到的题也带点，文案不报一个还没意义的「还需几次」", () => {
    saveState(HASH, {
      ...baseState(),
      activePool: [createActivePoolItem("fresh")],
    });
    const session = new QuizSession(
      { id: HASH, name: "总览题库", mode: "quiz", questions: QUIZ_QUESTIONS },
      { flash: () => {}, toast: () => {} },
    );
    const cell = byId(quizHeatmapCells(session)).get("fresh")!;

    expect(cell.mark?.kind, "在池里就该有「轮到你」的点").toBe("dot");
    expect(cell.status).toBe("未刷到");
  });

  it("「还需几次答对」仍然按连对目标算，答错过的会说明原因", () => {
    const cells = byId(quizHeatmapCells(quizSession()));
    expect(cells.get("learning")!.status).toBe("还需 2 次答对");
    expect(cells.get("learning-mistake")!.status).toBe("还需 3 次答对");
  });
});

describe("记忆模式：热力图格子", () => {
  it("未学习 → 中性灰；已掌握 → 绿底 + 对勾", () => {
    const cells = byId(memoryHeatmapCells(memorySession()));

    expect(cells.get("m-new")!.paint).toBeUndefined();
    expect(cells.get("m-new")!.mark).toBeUndefined();
    expect(cells.get("m-new")!.status).toBe("未学习");
    expect(cells.get("m-done")).toMatchObject({
      paint: { className: "bg-success" },
      mark: { kind: "check", ink: { tone: "cutout" } },
    });
  });

  it("学习中 → 灰底 + 一个掌握度色的点，离「学出来」越近越绿", () => {
    const cell = byId(memoryHeatmapCells(memorySession())).get("m-learning")!;

    expect(
      cell.paint,
      "学习中不上色：灰本身就是「还没进复习」",
    ).toBeUndefined();
    expect(cell.mark?.kind).toBe("dot");
    if (cell.mark?.kind !== "dot") throw new Error("unreachable");
    // 掌握度色是「实心」那一档，不能走「挖」的墨（那条会带透明度）
    expect(cell.mark.ink.tone).toBe("accent");
    if (cell.mark.ink.tone !== "accent") throw new Error("unreachable");
    // streak 1 / 目标 3 → 还差 2 次，插值端点是 warning 那一侧
    expect(
      tokenWeight(cell.mark.ink.color, "--learning-color-high"),
    ).toBeCloseTo(66.67, 1);
    expect(cell.status).toBe("学习中 1/3");
  });

  it("复习中：到期的加一个点，没到期的只上色", () => {
    const cells = byId(memoryHeatmapCells(memorySession()));

    expect(cells.get("m-late")!.mark, "今天到期 → 该动手").toMatchObject({
      kind: "dot",
      ink: { tone: "cutout" },
    });
    expect(cells.get("m-late")!.status).toBe(
      `复习中 · 稳定 32/${MEMORY_GRADUATE_DAYS} 天，今天到期`,
    );
    expect(cells.get("m-early")!.mark, "还没到期 → 别催").toBeUndefined();
    expect(cells.get("m-early")!.status).toBe(
      `复习中 · 稳定 4/${MEMORY_GRADUATE_DAYS} 天`,
    );
  });

  it("复习中走橙色 → 绿色插值，复习得越深越绿", () => {
    const cells = byId(memoryHeatmapCells(memorySession()));
    const early = cells.get("m-early")!;
    const late = cells.get("m-late")!;

    for (const cell of [early, late]) {
      if (!cell.paint || !("color" in cell.paint)) {
        throw new Error("复习中应该走插值色");
      }
      expect(cell.paint.color).toContain("color-mix(in oklab");
      expect(cell.paint.color).toContain("var(--success)");
      expect(cell.paint.color).toContain("var(--warning)");
    }

    const earlyColor = (early.paint as { color: string }).color;
    const lateColor = (late.paint as { color: string }).color;
    expect(tokenWeight(lateColor, "--success")).toBeGreaterThan(
      tokenWeight(earlyColor, "--success"),
    );
  });
});

describe("刷题模式正确率（computeQuizAccuracy）", () => {
  it("没有任何提交记录时返回 null，仅展示但未提交的活动池题目不计入", () => {
    const state = {
      ...baseState(),
      masteredMistakes: {},
      activePool: [
        { ...createActivePoolItem("learning"), hasBeenShown: true },
        createActivePoolItem("fresh"),
      ],
      pendingIds: [],
    };
    expect(computeQuizAccuracy(QUIZ_QUESTIONS, state)).toEqual({
      attempted: 0,
      correct: 0,
      mistaken: 0,
      accuracy: null,
    });
  });

  it("同时计入已掌握与活动池中至少提交过一次答案的题目", () => {
    const session = quizSession();
    expect(computeQuizAccuracy(session.questions, session.appState)).toEqual({
      attempted: 4,
      correct: 2,
      mistaken: 2,
      accuracy: 50,
    });
  });

  it("尚未掌握任何题目时，只要有提交记录也能计算正确率", () => {
    const state = {
      ...baseState(),
      masteredMistakes: {},
      activePool: [
        {
          ...createActivePoolItem("learning"),
          consecutiveCorrect: 1,
          hasBeenShown: true,
        },
        {
          ...createActivePoolItem("learning-mistake"),
          consecutiveCorrect: 0,
          hasEverMistaken: true,
          hasBeenShown: true,
        },
      ],
      pendingIds: ["done", "done-mistake", "fresh"],
    };
    expect(computeQuizAccuracy(QUIZ_QUESTIONS, state)).toEqual({
      attempted: 2,
      correct: 1,
      mistaken: 1,
      accuracy: 50,
    });
  });
});
