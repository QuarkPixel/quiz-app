import type {
  ExamAnswerValue,
  ExamQuestion,
  ExamQuestionType,
  Question,
  QuestionType,
  QuizQuestionType,
} from "../types";
import {
  QUESTION_TYPE_ORDER,
  QUESTION_TYPES_LOGIC,
} from "../quiz/types/registry-logic";

export type ValidateQuizQuestionsResult =
  { ok: true; questions: Question[] } | { ok: false; errors: string[] };

export type ValidateExamQuestionsResult =
  { ok: true; questions: ExamQuestion[] } | { ok: false; errors: string[] };

const VALID_QUIZ_TYPES = new Set<string>(QUESTION_TYPE_ORDER);
const VALID_EXAM_TYPES = new Set<string>([
  ...QUESTION_TYPE_ORDER,
  "subjective",
]);

interface ValidateOptions {
  /**
   * 只接受这一种题型，并在输出时把 `type` 补上（记忆模式的题目允许省略 type，
   * 导入时统一补成 "memory"）。
   */
  onlyType?: QuestionType;
}

const QUIZ_TYPE_HINT = "judgment/single/multiple/blank";
const EXAM_TYPE_HINT = "judgment/single/multiple/blank/subjective";

function validateQuestionListBase(
  raw: unknown,
): { ok: true; items: unknown[] } | { ok: false; errors: string[] } {
  if (!Array.isArray(raw)) {
    return { ok: false, errors: ["questions 必须是数组。"] };
  }
  if (raw.length === 0) {
    return { ok: false, errors: ["题库为空。"] };
  }
  return { ok: true, items: raw };
}

function extractQuestionHeader(
  item: unknown,
  index: number,
  seenIds: Set<string>,
  errors: string[],
): { record: Record<string, unknown>; id: string; label: string } | null {
  const label = `第 ${index + 1} 题`;
  if (item === null || typeof item !== "object" || Array.isArray(item)) {
    errors.push(`${label}：不是对象。`);
    return null;
  }

  const record = item as Record<string, unknown>;
  const id = record.id;
  if (typeof id !== "string" || id.length === 0) {
    errors.push(`${label}：缺少 id 或 id 不是字符串。`);
    return null;
  }
  if (seenIds.has(id)) {
    errors.push(`${label}（id=${id}）：id 重复。`);
  }
  seenIds.add(id);

  return { record, id, label };
}

function validateQuestionStem(
  record: Record<string, unknown>,
  ctx: string,
  errors: string[],
): void {
  if (typeof record.question !== "string" || record.question.length === 0) {
    errors.push(`${ctx}：question 必须是非空字符串。`);
  }
}

/**
 * 校验 questions 数组的通用实现。
 *
 * 刷题模式（`validateQuizQuestions`）与记忆模式（`memoryModeDef.validateQuestions`）
 * 共用：通用层负责 id / question / 重复检查，题型专属字段交给对应的
 * `QuestionTypeLogic.validate`（记忆题型在 `src/quiz/types/memory/logic.ts`）。
 */
function validateQuestionsWithType(
  raw: unknown,
  options: ValidateOptions = {},
): ValidateQuizQuestionsResult {
  const base = validateQuestionListBase(raw);
  if (!base.ok) return base;

  const errors: string[] = [];
  const seenIds = new Set<string>();
  const questions: Question[] = [];

  for (let i = 0; i < base.items.length; i++) {
    const header = extractQuestionHeader(base.items[i], i, seenIds, errors);
    if (!header) continue;
    const { record, id, label } = header;

    let type: QuestionType;
    if (options.onlyType) {
      type = options.onlyType;
    } else {
      const rawType = record.type;
      if (
        typeof rawType !== "string" ||
        !VALID_QUIZ_TYPES.has(rawType as QuizQuestionType)
      ) {
        errors.push(
          `${label}（id=${id}）：type 不合法（应为 ${QUIZ_TYPE_HINT}）。`,
        );
        continue;
      }
      type = rawType as QuizQuestionType;
    }

    const ctx = `${label}（id=${id}）`;
    validateQuestionStem(record, ctx, errors);

    const logic = QUESTION_TYPES_LOGIC[type];
    errors.push(...logic.validate(record, ctx));

    questions.push({ ...record, type } as Question);
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, questions };
}

/**
 * 校验刷题模式的 questions 数组（四种题型，type 必填且必须在四型之内）。
 *
 * 由 `src/quiz/modes/quiz.ts` 的 BankModeDef 调用；`src/lib/bankFile.ts`
 * 负责先解析出 mode / state 再分发到这里。
 */
export function validateQuizQuestions(
  raw: unknown,
): ValidateQuizQuestionsResult {
  return validateQuestionsWithType(raw);
}

/**
 * 校验记忆模式的 questions 数组。
 *
 * 允许省略 `type`（LLM 生成的卡片通常不写），统一补成 `"memory"`；
 * 写了就必须是 `"memory"`。
 */
export function validateMemoryQuestions(
  raw: unknown,
): ValidateQuizQuestionsResult {
  if (!Array.isArray(raw)) {
    return { ok: false, errors: ["questions 必须是数组。"] };
  }

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const type = (item as Record<string, unknown>).type;
    if (type !== undefined && type !== "memory") {
      return {
        ok: false,
        errors: [
          `第 ${i + 1} 题（id=${String(
            (item as Record<string, unknown>).id ?? "?",
          )}）：记忆模式的题型只能是 "memory"。`,
        ],
      };
    }
  }

  return validateQuestionsWithType(raw, { onlyType: "memory" });
}

function validateOptionsOnly(
  record: Record<string, unknown>,
  ctx: string,
): string[] {
  const options = record.options;
  if (!Array.isArray(options) || options.length < 2) {
    return [`${ctx}：options 至少需要 2 项。`];
  }
  const errors: string[] = [];
  for (let i = 0; i < options.length; i++) {
    const opt = options[i];
    if (
      opt === null ||
      typeof opt !== "object" ||
      typeof (opt as { text?: unknown }).text !== "string"
    ) {
      errors.push(`${ctx}：options[${i}].text 必须是字符串。`);
    }
  }
  return errors;
}

/**
 * 校验考试模式的 questions 数组。
 *
 * 与刷题模式的区别：
 * - 允许 `subjective` 主观题；
 * - 所有题型的 `answer` 均可省略（交卷后进入待人工批改）；
 * - 可选 `score` 字段，提供时必须为正有限数。
 */
export function validateExamQuestions(
  raw: unknown,
): ValidateExamQuestionsResult {
  const base = validateQuestionListBase(raw);
  if (!base.ok) return base;

  const errors: string[] = [];
  const seenIds = new Set<string>();
  const questions: ExamQuestion[] = [];

  for (let i = 0; i < base.items.length; i++) {
    const header = extractQuestionHeader(base.items[i], i, seenIds, errors);
    if (!header) continue;
    const { record, id, label } = header;

    const rawType = record.type;
    if (typeof rawType !== "string" || !VALID_EXAM_TYPES.has(rawType)) {
      errors.push(
        `${label}（id=${id}）：type 不合法（应为 ${EXAM_TYPE_HINT}）。`,
      );
      continue;
    }
    const type = rawType as ExamQuestionType;
    const ctx = `${label}（id=${id}）`;
    const beforeErrorCount = errors.length;

    validateQuestionStem(record, ctx, errors);

    if (record.score !== undefined) {
      if (
        typeof record.score !== "number" ||
        !Number.isFinite(record.score) ||
        record.score <= 0
      ) {
        errors.push(`${ctx}：score 必须是大于 0 的有限数字。`);
      }
    }

    if (record.answer === undefined) {
      // 省略答案时，选择题仍需校验 options 结构
      if (type === "single" || type === "multiple") {
        errors.push(...validateOptionsOnly(record, ctx));
      }
    } else {
      const logic = QUESTION_TYPES_LOGIC[type];
      errors.push(...logic.validate(record, ctx));
    }

    if (errors.length === beforeErrorCount) {
      const examQuestion: ExamQuestion = {
        id,
        type,
        question: record.question as string,
      };
      if (
        (type === "single" || type === "multiple") &&
        Array.isArray(record.options)
      ) {
        examQuestion.options = record.options.map((opt) => ({
          text: (opt as { text: string }).text,
        }));
      }
      if (record.answer !== undefined) {
        examQuestion.answer = record.answer as ExamAnswerValue;
      }
      if (record.score !== undefined) {
        examQuestion.score = record.score as number;
      }
      questions.push(examQuestion);
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, questions };
}
