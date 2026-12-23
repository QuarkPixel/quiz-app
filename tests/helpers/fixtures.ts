/**
 * 共享领域数据工厂：统一造题、造题库、造持久化状态与模拟配额错误。
 */

import {
  createDefaultSettings,
  createDefaultUiPreferences,
} from "@/store";
import type { MemoryBank, QuizBank } from "@/source/types";
import type {
  MemoryQuestion,
  Question,
  StoredState,
} from "@/types";

/** 确定性基准时间：2025-01-01 10:30:00（本地时间，安全避开凌晨 5 点换日线）。 */
export const FIXED_NOW = new Date(2025, 0, 1, 10, 30, 0).getTime();

export function makeMemoryQuestion(
  id: string,
  overrides: Partial<MemoryQuestion> = {},
): MemoryQuestion {
  return {
    id,
    type: "memory",
    question: `题-${id}`,
    answer: `答-${id}`,
    ...overrides,
  };
}

export function makeJudgmentQuestion(
  id: string,
  answer = true,
  overrides: Partial<Question> = {},
): Question {
  return {
    id,
    type: "judgment",
    question: `判断-${id}`,
    answer,
    ...overrides,
  };
}

export function makeSingleQuestion(
  id: string,
  overrides: Partial<Question> = {},
): Question {
  return {
    id,
    type: "single",
    question: `单选-${id}`,
    options: [{ text: "选项 A" }, { text: "选项 B" }, { text: "选项 C" }],
    answer: [0],
    ...overrides,
  };
}

export function makeMultipleQuestion(
  id: string,
  overrides: Partial<Question> = {},
): Question {
  return {
    id,
    type: "multiple",
    question: `多选-${id}`,
    options: [{ text: "选项 A" }, { text: "选项 B" }, { text: "选项 C" }],
    answer: [0, 2],
    ...overrides,
  };
}

export function makeBlankQuestion(
  id: string,
  answer: string[] = ["答案"],
  overrides: Partial<Question> = {},
): Question {
  return {
    id,
    type: "blank",
    question: `填空-${id}：___`,
    answer,
    ...overrides,
  };
}

export function makeMemoryBank(
  ids: string[],
  id = "memory_test_hash",
  name = "记忆题库",
): MemoryBank {
  return {
    id,
    name,
    mode: "memory",
    questions: ids.map((qid) => makeMemoryQuestion(qid)),
  };
}

export function makeQuizBank(
  questions: Question[],
  id = "quiz_test_hash",
  name = "刷题题库",
): QuizBank {
  return {
    id,
    name,
    mode: "quiz",
    questions,
  };
}

export function makeStoredState(
  overrides: Partial<StoredState> = {},
): StoredState {
  return {
    masteredIds: [],
    masteredMistakes: {},
    activePool: [],
    currentRound: 0,
    filterType: "all",
    settings: createDefaultSettings(),
    ui: createDefaultUiPreferences(),
    ...overrides,
  };
}

export function makeQuotaError(name = "QuotaExceededError"): DOMException {
  return new DOMException("Storage quota exceeded", name);
}
