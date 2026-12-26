import type { Question } from "../../types";
import type {
  QuestionCopyContext,
  QuestionCopyPattern,
  QuestionKeyboardAction,
  QuestionKeyboardEvent,
  ShuffledOption,
} from "./types";
import { finalizeQuestionCopyText } from "./copy";

/**
 * 选择题（single / multiple）共享的校验逻辑。
 * 错误消息文本严格匹配原 validateQuestions.ts 的写法，避免回归。
 */
export function validateChoiceQuestion(
  item: Record<string, unknown>,
  ctx: string,
  isSingle: boolean,
): string[] {
  const errors: string[] = [];
  const options = item.options;
  const answer = item.answer;

  if (!Array.isArray(options) || options.length === 0) {
    errors.push(`${ctx}：选择题 options 必须是非空数组。`);
    return errors;
  }
  for (let j = 0; j < options.length; j++) {
    const opt = options[j] as Record<string, unknown>;
    if (!opt || typeof opt.text !== "string") {
      errors.push(`${ctx}：选项 ${j} 缺少 text 字段。`);
    }
  }
  if (!Array.isArray(answer) || !answer.every((n) => Number.isInteger(n))) {
    errors.push(`${ctx}：选择题 answer 必须是整数数组。`);
    return errors;
  }
  if (isSingle && answer.length !== 1) {
    errors.push(`${ctx}：单选题 answer 必须只有一个索引。`);
  } else if (!isSingle && answer.length === 0) {
    errors.push(`${ctx}：多选题 answer 必须至少包含一个索引。`);
  }
  if (!isSingle && new Set(answer as number[]).size !== answer.length) {
    errors.push(`${ctx}：多选题 answer 不能包含重复索引。`);
  }
  for (const n of answer as number[]) {
    if (n < 0 || n >= options.length) {
      errors.push(`${ctx}：answer 索引 ${n} 超出 options 范围。`);
    }
  }
  return errors;
}

/** 选择题（single / multiple）共享的判分逻辑：选项下标集合完全一致。 */
export function evaluateChoiceAnswer(
  question: Question,
  selectedAnswers: readonly number[],
): boolean {
  const correctAnswers = question.answer as number[];
  if (selectedAnswers.length === 0) return false;
  return (
    selectedAnswers.length === correctAnswers.length &&
    selectedAnswers.every((a) => correctAnswers.includes(a))
  );
}

/**
 * 选择题（single / multiple）共享的答案文字摘要：按索引升序取 option.text，斜杠拼接。
 */
export function formatChoiceAnswerText(
  question: { options?: { text: string }[]; answer: unknown },
): string {
  const indices = question.answer as number[];
  if (!question.options) return "";
  return indices
    .slice()
    .sort((a, b) => a - b)
    .map((idx) => question.options![idx]?.text ?? "")
    .filter(Boolean)
    .join(" / ");
}

/**
 * 选择题（single / multiple）共享的答错反馈字母拼接。
 * 按正确索引在 shuffled 后的位置取字母，A 起始；缺失索引忽略，排序后拼接。
 */
export function choiceLetters(
  question: { answer: unknown },
  shuffledOptions: { originalIndex: number }[],
): string {
  return indicesToLetters(question.answer as number[], shuffledOptions);
}

function displayOptions(
  question: Question,
  shuffledOptions: ShuffledOption[],
): ShuffledOption[] {
  if (shuffledOptions.length > 0) return shuffledOptions;
  return (
    question.options?.map((opt, originalIndex) => ({
      ...opt,
      originalIndex,
    })) ?? []
  );
}

export function submitOrNextAction(
  showResult: boolean,
  event: QuestionKeyboardEvent,
): QuestionKeyboardAction | null {
  if (event.code !== "Space" && event.code !== "Enter") {
    return null;
  }

  return showResult ? { kind: "next" } : { kind: "submit" };
}

export function getChoiceAnswerIndexForKey(
  question: Question,
  shuffledOptions: ShuffledOption[],
  key: string,
): number | null {
  const normalized = key.trim().toLowerCase();
  const options = displayOptions(question, shuffledOptions);
  let position = -1;

  if (/^[a-z]$/.test(normalized)) {
    position = normalized.charCodeAt(0) - 97;
  } else if (/^[1-9]$/.test(normalized)) {
    position = Number(normalized) - 1;
  } else {
    return null;
  }

  if (position < 0 || position >= options.length) return null;

  return options[position]?.originalIndex ?? null;
}

function copyChoiceLetter(position: number): string {
  return String.fromCharCode(65 + position);
}

function indicesToLetters(
  answers: readonly number[],
  options: readonly { originalIndex: number }[],
): string {
  return answers
    .map((originalIndex) =>
      options.findIndex((opt) => opt.originalIndex === originalIndex),
    )
    .filter((position) => position >= 0)
    .sort((a, b) => a - b)
    .map(copyChoiceLetter)
    .join("");
}

function choiceCopyLetters(
  question: Question,
  shuffledOptions: ShuffledOption[],
  answers: number[],
): string {
  return indicesToLetters(answers, displayOptions(question, shuffledOptions));
}

export function formatChoiceCopyText(
  question: Question,
  context: QuestionCopyContext,
  heading: string,
  pattern: QuestionCopyPattern,
): string {
  const options = displayOptions(question, context.shuffledOptions);
  const lines = [
    `${heading}：`,
    question.question,
    ...options.map((opt, idx) => `${copyChoiceLetter(idx)}. ${opt.text}`),
  ];

  const correctAnswer = choiceCopyLetters(
    question,
    context.shuffledOptions,
    question.answer as number[],
  );
  const myAnswer = choiceCopyLetters(
    question,
    context.shuffledOptions,
    context.selectedAnswers,
  );

  return finalizeQuestionCopyText(lines, pattern, {
    correctAnswer,
    myAnswer,
  });
}
