/**
 * 刷题模式的「屏上会话」：刷新 / 换设备之后要回到同一道题、同一页。
 *
 * 覆盖四件事：
 *   1. 题干页恢复（含选项顺序原样还原）；
 *   2. 判分页恢复（对错、作答、选项顺序）——但「视作正确」不可用；
 *   3. 那道题已经不在池子 / 题库里 → 正常出题，不留一条死记录；
 *   4. 题库改过（选项数量对不上）→ 重新打乱，而不是给一屏空选项。
 */

import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { QuizSession } from "@/quiz/session/QuizSession.svelte";
import type { QuizBank } from "@/source/types";
import type { Question, QuestionType, StoredState } from "@/types";
import {
  createActivePoolItem,
  createDefaultSettings,
  saveState,
} from "@/store";
import { globalSettingsStore } from "@/features/globalSettings.svelte";

const HASH = "quiz_session_resume_hash";

function q(
  id: string,
  type: QuestionType,
  answer: Question["answer"],
  options?: { text: string }[],
): Question {
  return { id, type, question: `q-${id}`, answer, options };
}

function makeBank(): QuizBank {
  return {
    id: HASH,
    name: "resume bank",
    mode: "quiz",
    questions: [
      q("judgment_1", "judgment", true),
      q(
        "single_1",
        "single",
        [0],
        [{ text: "A" }, { text: "B" }, { text: "C" }],
      ),
      q("blank_1", "blank", "hello"),
    ],
  };
}

function makeDeps() {
  return {
    flash: vi.fn(),
    toast: vi.fn(),
  };
}

function emptyState(): StoredState {
  return {
    masteredIds: [],
    masteredMistakes: {},
    activePool: [],
    currentRound: 0,
    filterType: "all",
    settings: createDefaultSettings(),
    ui: { progressFocused: false, showPool: false },
  };
}

function seed(state: Partial<StoredState>): void {
  saveState(HASH, { ...emptyState(), ...state });
}

function open(): QuizSession {
  const session = new QuizSession(makeBank(), makeDeps());
  session.initialize();
  return session;
}

beforeEach(() => {
  localStorage.clear();
  globalSettingsStore.reload();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("刷题模式：刷新后回到同一道题", () => {
  it("题干页：回到同一道题、同一套选项顺序", () => {
    seed({
      activePool: [createActivePoolItem("single_1", 1)],
      quizSession: {
        currentId: "single_1",
        phase: "asking",
        selectedAnswers: [],
        blankAnswerInputs: [],
        optionOrder: [2, 0, 1],
        rev: 1,
      },
    });

    const session = open();
    expect(session.currentQuestion?.id).toBe("single_1");
    expect(session.showResult).toBe(false);
    expect(session.shuffledOptions.map((opt) => opt.originalIndex)).toEqual([
      2, 0, 1,
    ]);
    // 恢复出来的题干页照常能答
    expect(session.canTreatAsCorrect).toBe(false);
  });

  it("判分页：对错、作答、选项顺序都还在；但「视作正确」不可用", () => {
    seed({
      activePool: [createActivePoolItem("single_1", 1)],
      quizSession: {
        currentId: "single_1",
        phase: "judged",
        correct: false,
        selectedAnswers: [1],
        blankAnswerInputs: [],
        optionOrder: [1, 2, 0],
        rev: 2,
      },
    });

    const session = open();
    expect(session.currentQuestion?.id).toBe("single_1");
    expect(session.showResult).toBe(true);
    expect(session.isCorrect).toBe(false);
    expect(session.selectedAnswers).toEqual([1]);
    expect(session.shuffledOptions.map((opt) => opt.originalIndex)).toEqual([
      1, 2, 0,
    ]);
    // 判分前快照不落盘 → 反悔入口不出现（而不是点了没反应）
    expect(session.canTreatAsCorrect).toBe(false);
    expect(() => session.treatLastAnswerAsCorrect()).not.toThrow();
    expect(session.isCorrect).toBe(false);
  });

  it("判分后点下一题：正常出下一道，会话记录跟着换", () => {
    seed({
      activePool: [createActivePoolItem("single_1", 1)],
      quizSession: {
        currentId: "single_1",
        phase: "judged",
        correct: true,
        selectedAnswers: [0],
        blankAnswerInputs: [],
        optionOrder: [0, 1, 2],
        lastAskedId: "single_1",
        rev: 2,
      },
    });

    const session = open();
    session.advanceQuestionFlow();
    expect(session.currentQuestion).not.toBeNull();
    expect(session.showResult).toBe(false);
    const stored = JSON.parse(
      localStorage.getItem(`quiz_app_state_${HASH}`) ?? "{}",
    ) as StoredState;
    expect(stored.quizSession?.phase).toBe("asking");
    expect(stored.quizSession?.currentId).toBe(session.currentQuestion?.id);
  });
});

describe("刷题模式：会话失效时正常出题", () => {
  it("那道题已经不在池子里（被掌握了）→ 不恢复，重新出题", () => {
    seed({
      // `single_1` 已经掌握：既不在池子里，也不会被 `fillActivePool` 补回来
      masteredIds: ["single_1"],
      masteredMistakes: { single_1: false },
      activePool: [createActivePoolItem("judgment_1", 1)],
      quizSession: {
        currentId: "single_1",
        phase: "asking",
        selectedAnswers: [],
        blankAnswerInputs: [],
        optionOrder: [0, 1, 2],
        rev: 1,
      },
    });

    const session = open();
    expect(session.currentQuestion).not.toBeNull();
    expect(session.currentQuestion?.id).not.toBe("single_1");
  });

  it("题库改过（选项数量对不上）→ 重新打乱，不给一屏空选项", () => {
    seed({
      activePool: [createActivePoolItem("single_1", 1)],
      quizSession: {
        currentId: "single_1",
        phase: "asking",
        selectedAnswers: [],
        blankAnswerInputs: [],
        // 题目有 3 个选项，这里只存了 2 个——题库被改过
        optionOrder: [0, 1],
        rev: 1,
      },
    });

    const session = open();
    expect(session.currentQuestion?.id).toBe("single_1");
    expect(session.shuffledOptions).toHaveLength(3);
    expect(
      session.shuffledOptions.map((opt) => opt.originalIndex).sort(),
    ).toEqual([0, 1, 2]);
  });

  it("空题库：不留下指向不存在的会话", () => {
    const bank: QuizBank = {
      id: HASH,
      name: "empty",
      mode: "quiz",
      questions: [],
    };
    const session = new QuizSession(bank, makeDeps());
    session.initialize();
    expect(session.currentQuestion).toBeNull();
    const stored = JSON.parse(
      localStorage.getItem(`quiz_app_state_${HASH}`) ?? "{}",
    ) as StoredState;
    expect(stored.quizSession).toBeUndefined();
  });

  it("订正重填页（phase=retrying）：刷新后回到空输入框，提交不重复计入算法", () => {
    seed({
      activePool: [
        {
          ...createActivePoolItem("blank_1", 1),
          hasEverMistaken: true,
          consecutiveCorrect: 0,
        },
      ],
      currentRound: 3,
      settings: { ...createDefaultSettings(), retryBlankOnWrong: true },
      quizSession: {
        currentId: "blank_1",
        phase: "retrying",
        selectedAnswers: [],
        blankAnswerInputs: [""],
        optionOrder: [],
        rev: 4,
      },
    });

    const session = open();
    expect(session.currentQuestion?.id).toBe("blank_1");
    expect(session.showResult).toBe(false);
    expect(session.blankAnswerInputs).toEqual([""]);
    expect(session.hasWorkInProgress).toBe(true);

    session.blankAnswerInputs = ["hello"];
    session.submit();
    expect(session.showResult).toBe(true);
    expect(session.isCorrect).toBe(true);
    expect(session.appState.currentRound).toBe(3);
    expect(session.currentPoolItem?.consecutiveCorrect).toBe(0);
  });

  it("reloadFromStorage：当前题在远端已掌握 → 重读后立刻切到下一道未掌握题目", () => {
    saveState(HASH, {
      ...emptyState(),
      activePool: [
        createActivePoolItem("single_1", 1),
        createActivePoolItem("judgment_1", 1),
      ],
      currentRound: 1,
      quizSession: {
        currentId: "single_1",
        phase: "asking",
        selectedAnswers: [],
        blankAnswerInputs: [""],
        optionOrder: [0, 1, 2],
        rev: 1,
      },
    });

    const session = open();
    expect(session.currentQuestion?.id).toBe("single_1");

    // 模拟远端已掌握 single_1（与 blank_1），只剩 judgment_1
    saveState(HASH, {
      ...emptyState(),
      masteredIds: ["single_1", "blank_1"],
      activePool: [createActivePoolItem("judgment_1", 2)],
      currentRound: 2,
      quizSession: {
        currentId: "single_1",
        phase: "asking",
        selectedAnswers: [],
        blankAnswerInputs: [""],
        optionOrder: [0, 1, 2],
        rev: 1,
      },
    });

    session.reloadFromStorage();
    expect(session.currentQuestion?.id).toBe("judgment_1");
  });

  it("reloadFromStorage：所有题目在远端已掌握 → 重读后立刻进入全部掌握态", () => {
    saveState(HASH, {
      ...emptyState(),
      activePool: [createActivePoolItem("single_1", 1)],
      currentRound: 1,
      quizSession: {
        currentId: "single_1",
        phase: "asking",
        selectedAnswers: [],
        blankAnswerInputs: [""],
        optionOrder: [0, 1, 2],
        rev: 1,
      },
    });

    const session = open();
    expect(session.currentQuestion?.id).toBe("single_1");

    saveState(HASH, {
      ...emptyState(),
      masteredIds: ["single_1", "judgment_1", "blank_1"],
      activePool: [],
      currentRound: 5,
      quizSession: {
        currentId: "single_1",
        phase: "asking",
        selectedAnswers: [],
        blankAnswerInputs: [""],
        optionOrder: [0, 1, 2],
        rev: 1,
      },
    });

    session.reloadFromStorage();
    expect(session.currentQuestion).toBeNull();
    expect(session.appState.masteredIds).toHaveLength(3);
  });

  it("只读挂载 initialize() 不写盘（防止双端仅点开看一眼就误触发云同步或假冲突）", () => {
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const session = open();
    expect(session.currentQuestion).not.toBeNull();
    expect(setItemSpy).not.toHaveBeenCalled();

    // 已有盘上会话时恢复同样不写盘
    setItemSpy.mockRestore();
    seed({
      activePool: [createActivePoolItem("single_1", 1)],
      quizSession: {
        currentId: "single_1",
        phase: "asking",
        selectedAnswers: [],
        blankAnswerInputs: [],
        optionOrder: [0, 1, 2],
        rev: 1,
      },
    });
    const setItemSpy2 = vi.spyOn(Storage.prototype, "setItem");
    const resumed = open();
    expect(resumed.currentQuestion?.id).toBe("single_1");
    expect(setItemSpy2).not.toHaveBeenCalled();
    setItemSpy2.mockRestore();
  });

  it("applyImportedState 导入空活动池与失效题型筛选时自动补池并归一化，不卡空屏", () => {
    const session = open();
    session.applyImportedState({
      ...emptyState(),
      activePool: [],
      filterType: "multiple", // 当前题库没有多选题
    });
    expect(session.appState.filterType).toBe("all");
    expect(session.appState.activePool.length).toBeGreaterThan(0);
    expect(session.currentQuestion).not.toBeNull();
  });

  it("updateBank 删光当前筛选题型时自动归一化 filterType 并出剩余题目，不卡空屏", () => {
    const session = open();
    session.applyImportedState({
      ...emptyState(),
      filterType: "blank",
    });
    expect(session.appState.filterType).toBe("blank");
    expect(session.currentQuestion?.id).toBe("blank_1");

    // 删掉填空题，仅保留单选题
    const remainingQuestions = makeBank().questions.filter(
      (q) => q.type === "single",
    );
    session.updateBank({
      ...makeBank(),
      questions: remainingQuestions,
    });
    expect(session.appState.filterType).toBe("single");
    expect(session.currentQuestion?.id).toBe("single_1");
  });

  it("恢复填空题会话时，若题库空位数变少则截断多余的 blankAnswerInputs", () => {
    seed({
      activePool: [createActivePoolItem("blank_1", 1)],
      quizSession: {
        currentId: "blank_1",
        phase: "asking",
        selectedAnswers: [],
        blankAnswerInputs: ["first", "stale-second", ""],
        optionOrder: [],
        rev: 1,
      },
    });

    const session = open();
    expect(session.currentQuestion?.id).toBe("blank_1");
    expect(session.blankAnswerInputs).toEqual(["first"]);
  });

  it("题库改型后（single → blank / blank → single）拒绝恢复不兼容的 judged / retrying / asking 会话", () => {
    // 1. 原本是 single 的 judged 会话，但题库里该 ID 已变成 blank
    seed({
      activePool: [createActivePoolItem("blank_1", 1)],
      quizSession: {
        currentId: "blank_1",
        phase: "judged",
        correct: false,
        selectedAnswers: [1],
        blankAnswerInputs: [],
        optionOrder: [0, 1, 2],
        rev: 3,
      },
    });
    const sessionFromSingleToBlank = open();
    expect(sessionFromSingleToBlank.showResult).toBe(false);
    expect(sessionFromSingleToBlank.selectedAnswers).toEqual([]);

    // 2. 原本是 single 的 judged 会话，选项数量变更（4 → 3）
    seed({
      activePool: [createActivePoolItem("single_1", 1)],
      quizSession: {
        currentId: "single_1",
        phase: "judged",
        correct: true,
        selectedAnswers: [3],
        blankAnswerInputs: [],
        optionOrder: [3, 0, 1, 2],
        rev: 3,
      },
    });
    const sessionOptionCountChanged = open();
    expect(sessionOptionCountChanged.showResult).toBe(false);
    expect(sessionOptionCountChanged.selectedAnswers).toEqual([]);

    // 3. 原本是 blank 的 retrying 会话，但题库里该 ID 已变成 single
    seed({
      activePool: [createActivePoolItem("single_1", 1)],
      quizSession: {
        currentId: "single_1",
        phase: "retrying",
        selectedAnswers: [],
        blankAnswerInputs: [""],
        optionOrder: [],
        rev: 4,
      },
    });
    const sessionFromBlankToSingle = open();
    expect(sessionFromBlankToSingle.hasWorkInProgress).toBe(false);
  });

  it("asking 阶段选项数量变化时重新打乱并清空旧的 selectedAnswers", () => {
    seed({
      activePool: [createActivePoolItem("single_1", 1)],
      quizSession: {
        currentId: "single_1",
        phase: "asking",
        selectedAnswers: [3],
        blankAnswerInputs: [],
        optionOrder: [3, 0, 1, 2],
        rev: 2,
      },
    });

    const session = open();
    expect(session.currentQuestion?.id).toBe("single_1");
    expect(session.shuffledOptions).toHaveLength(3);
    expect(session.selectedAnswers).toEqual([]);
  });
});
