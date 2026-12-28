// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  applyMasterQuestions,
  applyUnmasterQuestions,
} from "@/quiz/session/quizMastery";
import {
  markQuestionShownInPool,
  reconcileQuizBankUpdate,
} from "@/quiz/session/quizSessionRestore";
import { ask } from "@/quiz/session/quizFlow";
import { reconcileMemoryBankUpdate } from "@/features/memory/bankUpdate";
import { applyMemoryUnmasterQuestions } from "@/features/memory/masteryActions";
import {
  IDLE_FLOW,
  queueOf,
  showCard,
  startLearning,
} from "@/features/memory/flow";
import {
  createMemoryRound,
  memoryRoundRemaining,
} from "@/features/memory/round";
import { createDefaultBankSettings } from "@/bankSettings";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import {
  describeFilter,
  createReviewFilterState,
} from "@/features/quiz/reviewFilters";
import { parseRichInline, parseRichBlocks } from "@/lib/richText";
import type { MemoryQuestion, Question, RuntimeState } from "@/types";

function makeQuizQuestion(id: string, text = `题干 ${id}`): Question {
  return {
    id,
    type: "judgment",
    question: text,
    answer: true,
  };
}

function makeRuntimeState(overrides: Partial<RuntimeState> = {}): RuntimeState {
  return {
    activePool: [],
    masteredIds: [],
    masteredMistakes: {},
    pendingIds: [],
    currentRound: 0,
    filterType: "all",
    settings: createDefaultBankSettings(),
    ui: { showPool: false, progressFocused: false },
    ...overrides,
  };
}

describe("quizMastery & quizSessionRestore", () => {
  it("applyMasterQuestions 批量标熟、去重并补齐活动池，applyUnmasterQuestions 可完整撤销", () => {
    const questions = [
      makeQuizQuestion("q1"),
      makeQuizQuestion("q2"),
      makeQuizQuestion("q3"),
    ];
    const initial = makeRuntimeState({
      activePool: [
        {
          id: "q1",
          consecutiveCorrect: 1,
          hasEverMistaken: true,
          hasBeenShown: true,
          lastSelectedRound: 1,
        },
        {
          id: "q2",
          consecutiveCorrect: 0,
          hasEverMistaken: false,
          hasBeenShown: false,
          lastSelectedRound: 0,
        },
      ],
      pendingIds: ["q3"],
      settings: {
        ...createDefaultBankSettings(),
        activePoolSize: 2,
        notifyNewQuestionInPool: true,
      },
    });

    const mastered = applyMasterQuestions(initial, questions, [
      "q1",
      "q1",
      "missing",
    ]);
    expect(mastered.newlyMastered).toEqual(["q1"]);
    expect(mastered.state.masteredIds).toEqual(["q1"]);
    expect(mastered.state.masteredMistakes["q1"]).toBe(true);
    expect(mastered.newlyPooled.map((q) => q.id)).toEqual(["q3"]);

    const unmastered = applyUnmasterQuestions(mastered.state, questions, [
      "q1",
    ]);
    expect(unmastered.changed).toBe(true);
    expect(unmastered.state.masteredIds).toEqual([]);
    expect("q1" in unmastered.state.masteredMistakes).toBe(false);
  });

  it("reconcileQuizBankUpdate 在当前题内容变化时返回 reset-current", () => {
    const prevQ = makeQuizQuestion("q1", "旧题干");
    const nextQ = makeQuizQuestion("q1", "新题干");
    const state = makeRuntimeState({
      activePool: [
        {
          id: "q1",
          consecutiveCorrect: 0,
          hasEverMistaken: false,
          hasBeenShown: true,
          lastSelectedRound: 0,
        },
      ],
    });

    const plan = reconcileQuizBankUpdate([nextQ], prevQ, state, ask(prevQ));
    expect(plan.kind).toBe("reset-current");
    if (plan.kind === "reset-current") {
      expect(plan.question.question).toBe("新题干");
    }
  });

  it("markQuestionShownInPool 幂等返回 changed 标记", () => {
    const state = makeRuntimeState({
      activePool: [
        {
          id: "q1",
          consecutiveCorrect: 0,
          hasEverMistaken: false,
          hasBeenShown: false,
          lastSelectedRound: 0,
        },
      ],
    });

    const first = markQuestionShownInPool(state, "q1");
    expect(first.changed).toBe(true);
    expect(first.state.activePool[0].hasBeenShown).toBe(true);

    const second = markQuestionShownInPool(first.state, "q1");
    expect(second.changed).toBe(false);
  });
});

describe("reconcileMemoryBankUpdate", () => {
  it("在 idle 态原地更新题库时同步剪枝 savedSessions 与 round 中已删除的卡片 ID", () => {
    const q1: MemoryQuestion = {
      id: "m1",
      type: "memory",
      question: "卡1",
      answer: "答1",
    };
    const q2: MemoryQuestion = {
      id: "m2",
      type: "memory",
      question: "卡2",
      answer: "答2",
    };
    const round = createMemoryRound(["m1", "m2"], 2);
    if (!round) throw new Error("expected round");
    const state = makeRuntimeState({
      memory: {
        progress: {},
        settings: createDefaultMemorySettings(),
        sessions: {
          learning: {
            id: "s1",
            day: 20260610,
            rev: 1,
            queue: ["m1", "m2"],
            currentId: "m2",
            answered: false,
            round,
          },
        },
      },
    });

    // 删除 m2，只保留 m1
    const result = reconcileMemoryBankUpdate({
      questions: [q1],
      appState: state,
      flow: IDLE_FLOW,
      run: "idle",
    });

    expect(result.round?.cardIds).toEqual(["m1"]);
    expect(result.savedSessions?.learning?.queue).toEqual(["m1"]);
    expect(result.savedSessions?.learning?.currentId).toBeNull();
    expect(q2.id).toBe("m2");
  });

  it("题库覆盖新增卡片后，原先被压成 0/1 的学习轮自动对齐到 roundTarget 并补卡进队列", () => {
    const q1: MemoryQuestion = {
      id: "I-2-6",
      type: "memory",
      question: "卡1",
      answer: "答1",
    };
    const q2: MemoryQuestion = {
      id: "I-2-8",
      type: "memory",
      question: "卡2",
      answer: "答2",
    };
    const q3: MemoryQuestion = {
      id: "I-2-9",
      type: "memory",
      question: "卡3",
      answer: "答3",
    };
    const round = {
      goal: 1,
      cardIds: ["I-2-6"],
      masteredIds: [],
      answers: 1,
    };
    const state = makeRuntimeState({
      settings: {
        ...makeRuntimeState().settings,
        selectionMode: "sequential",
      },
      memory: {
        progress: {
          "I-2-6": {
            state: "learning",
            level: 0,
            streak: 0,
            nextDue: 0,
            lapses: 0,
            fuzzy: true,
          },
        },
        settings: { ...createDefaultMemorySettings(), roundTarget: 3 },
        sessions: {
          learning: {
            id: "s1",
            day: 20260610,
            rev: 1,
            queue: ["I-2-6"],
            currentId: "I-2-6",
            answered: false,
            round,
          },
        },
      },
    });

    const result = reconcileMemoryBankUpdate({
      questions: [q1, q2, q3],
      appState: state,
      flow: IDLE_FLOW,
      run: "idle",
    });

    expect(result.round?.goal).toBe(3);
    expect(result.round?.cardIds).toEqual(["I-2-6", "I-2-8", "I-2-9"]);
    expect(result.savedSessions?.learning?.queue).toEqual([
      "I-2-6",
      "I-2-8",
      "I-2-9",
    ]);
    expect(result.savedSessions?.learning?.currentId).toBe("I-2-6");
  });

  it("学习态删卡时同步剪枝 flow.run.queue 并补入新卡，与 round 剩余卡片保持一致", () => {
    const q1: MemoryQuestion = {
      id: "m1",
      type: "memory",
      question: "卡1",
      answer: "答1",
    };
    const q3: MemoryQuestion = {
      id: "m3",
      type: "memory",
      question: "卡3",
      answer: "答3",
    };
    const round = createMemoryRound(["m1", "m2"], 2);
    if (!round) throw new Error("expected round");
    const state = makeRuntimeState({
      settings: {
        ...makeRuntimeState().settings,
        selectionMode: "sequential",
      },
      memory: {
        progress: {},
        settings: { ...createDefaultMemorySettings(), roundTarget: 2 },
        sessions: {
          learning: {
            id: "s1",
            day: 20260610,
            rev: 1,
            queue: ["m1", "m2"],
            currentId: "m1",
            answered: false,
            round,
          },
        },
      },
    });
    const learningFlow = showCard(startLearning(["m1", "m2"]), "m1");

    // 删除 m2，并新增 m3
    const result = reconcileMemoryBankUpdate({
      questions: [q1, q3],
      appState: state,
      flow: learningFlow,
      run: "learning",
    });

    expect(result.round).not.toBeNull();
    expect(queueOf(result.flow)).toEqual(["m1", "m3"]);
    expect(queueOf(result.flow)).toEqual(memoryRoundRemaining(result.round!));
    expect(result.savedSessions?.learning?.queue).toEqual(["m1", "m3"]);
    expect(result.action).toBe("save");
  });

  it("applyMemoryUnmasterQuestions 在学习态保留仍在轮内的 learning 卡并把重学的本轮已掌握卡补回队列", () => {
    const q1: MemoryQuestion = {
      id: "m1",
      type: "memory",
      question: "卡1",
      answer: "答1",
    };
    const q2: MemoryQuestion = {
      id: "m2",
      type: "memory",
      question: "卡2",
      answer: "答2",
    };
    const q3: MemoryQuestion = {
      id: "m3",
      type: "memory",
      question: "卡3",
      answer: "答3",
    };
    const questionsById = new Map([
      [q1.id, q1],
      [q2.id, q2],
      [q3.id, q3],
    ]);
    const round = {
      goal: 3,
      cardIds: ["m1", "m2", "m3"],
      masteredIds: ["m3"],
      answers: 2,
    };
    const state = makeRuntimeState({
      masteredIds: ["m3"],
      memory: {
        progress: {
          m1: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 },
          m3: { state: "mastered", level: 0, streak: 0, nextDue: 0, lapses: 0 },
        },
        settings: { ...createDefaultMemorySettings(), roundTarget: 3 },
      },
    });
    const learningFlow = showCard(startLearning(["m1", "m2"]), "m1");

    const result = applyMemoryUnmasterQuestions({
      appState: state,
      flow: learningFlow,
      round,
      savedSessions: undefined,
      questionsById,
      currentQuestionId: "m1",
      ids: ["m1", "m3"],
    });

    expect(result.changed).toBe(true);
    expect(result.wasCurrent).toBe(true);
    expect(result.round?.masteredIds).toEqual([]);
    // m1 仍在轮内不得从队列误删；m3 从 masteredIds 退回后必须补回队列
    expect(queueOf(result.flow)).toEqual(["m1", "m2", "m3"]);
  });
});

describe("reviewFilters & richText regressions", () => {
  it("describeFilter 遇到 none 时不会拼出尾随加号", () => {
    const state = createReviewFilterState();
    state.correctness.add("correct");
    state.correctness.add("none");
    expect(describeFilter(state)).toBe("正确");
  });

  it("parseRichInline 纯文本快路径与缓存输出一致，parseRichBlocks 缓存命中返回相同结构", () => {
    expect(parseRichInline("纯文本选项 A")).toEqual([
      { kind: "text", text: "纯文本选项 A" },
    ]);
    const rich1 = parseRichInline("含 **加粗** 文本");
    const rich2 = parseRichInline("含 **加粗** 文本");
    expect(rich1).toEqual(rich2);

    const blocks1 = parseRichBlocks("第一段\n\n- 列表项");
    const blocks2 = parseRichBlocks("第一段\n\n- 列表项");
    expect(blocks1).toEqual(blocks2);
  });
});
