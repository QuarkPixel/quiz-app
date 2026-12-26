import type { Question } from "@/types";
import {
  escapeAnswerLiteral,
  extractLetters,
  matchAnswer,
} from "./answerMatcher";

/** 填空题的收窄类型（`type: "blank"` 且 `answer` 为字符串或字符串数组）。 */
export interface BlankQuestion extends Question {
  type: "blank";
  answer: string | string[];
}

export function isBlankQuestion(
  question: Question | null | undefined,
): question is BlankQuestion {
  return (
    question?.type === "blank" &&
    (typeof question.answer === "string" || Array.isArray(question.answer))
  );
}

export interface BlankSynonymAddition {
  /** 空位下标（单空固定为 0） */
  index: number;
  /** 该空原有答案 */
  existing: string;
  /** 本次追加的分支文本（已 trim 并转义语法元字符） */
  added: string;
  /** 追加后的新答案文本 */
  next: string;
}

export interface BlankSynonymResult {
  /** 是否存在至少一处有效追加 */
  changed: boolean;
  /** 追加后的完整 answer 字段（保持 string / string[] 原形状） */
  nextAnswer: string | string[];
  /** 实际发生追加的空位明细，供确认弹窗展示 */
  additions: BlankSynonymAddition[];
  /** 预填了新答案的题目副本（不修改原对象） */
  nextQuestion: BlankQuestion;
}

/**
 * 把用户在某一个空位上的作答追加为该空答案的 `=` 等价分支。
 * 跳过以下情况：
 *   - 空输入或不含任何可匹配字面字符（如 `"==="`、`"..."`）
 *   - 已经能被 `matchAnswer` 判对的输入
 * 追加前对语法元字符（`=`、`/`、`(`、`)`、`\` 及全角）转义，并校验后置不变式
 * `matchAnswer(next, rawAdded) === true`。
 */
function appendBlankValue(
  existing: string,
  userInput: string,
): { added: string; next: string } | null {
  const rawAdded = userInput.trim();
  if (rawAdded.length === 0) return null;
  if (extractLetters(rawAdded).length === 0) return null;
  if (matchAnswer(existing, rawAdded)) return null;

  const added = escapeAnswerLiteral(rawAdded);
  const base = existing.trim();
  const next = base.length > 0 ? `${base} = ${added}` : added;
  if (!matchAnswer(next, rawAdded)) return null;
  return { added, next };
}

/**
 * 基于当前填空题与用户各空输入，计算追加 `=` 等价答案后的结果。
 */
export function buildBlankSynonymUpdate(
  question: BlankQuestion,
  userInputs: readonly string[],
): BlankSynonymResult {
  const additions: BlankSynonymAddition[] = [];

  if (Array.isArray(question.answer)) {
    const nextList = question.answer.map((existing, index) => {
      const appended = appendBlankValue(existing, userInputs[index] ?? "");
      if (appended === null) return existing;
      additions.push({
        index,
        existing,
        added: appended.added,
        next: appended.next,
      });
      return appended.next;
    });
    return {
      changed: additions.length > 0,
      nextAnswer: nextList,
      additions,
      nextQuestion: { ...question, answer: nextList },
    };
  }

  const existing = question.answer;
  const appended = appendBlankValue(existing, userInputs[0] ?? "");
  if (appended !== null) {
    additions.push({
      index: 0,
      existing,
      added: appended.added,
      next: appended.next,
    });
  }
  const nextAnswer = appended?.next ?? existing;
  return {
    changed: additions.length > 0,
    nextAnswer,
    additions,
    nextQuestion: { ...question, answer: nextAnswer },
  };
}
