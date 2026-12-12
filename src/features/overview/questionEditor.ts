import type {
  BankMode,
  MemoryQuestion,
  Question,
  QuestionType,
  QuizQuestionType,
} from "@/types";
import { QUESTION_TYPES_LOGIC } from "@/quiz/types/registry-logic";

/**
 * 题目编辑表单的统一草稿模型（刷题四型 + 记忆卡片共用）。
 *
 * 把各题型专属字段摊平在同一个草稿里，切题型时保留已填的题干、编号和选项，
 * 避免用户在「单选 ↔ 多选」之间切换时把刚输好的选项清空。
 */
export interface QuestionDraft {
  id: string;
  type: QuestionType;
  question: string;
  judgmentAnswer: boolean;
  options: string[];
  choiceAnswer: number[];
  blankAnswers: string[];
  memoryAnswer: string;
}

export type DraftBuildResult =
  | { ok: true; question: Question }
  | { ok: false; error: string };

export type QuestionListMutationResult<Q extends Question = Question> =
  | { ok: true; questions: Q[] }
  | { ok: false; error: string };

/**
 * 为新题目生成不与现有题目冲突的编号。
 *
 * 尽量延续当前题库的编号风格（如 `q12` → `q13`、`m5` → `m6`、`10` → `11`）；
 * 识别不出规律时回退到递增数字编号。
 */
export function generateNextQuestionId(
  existing: readonly { id: string }[],
  mode: BankMode,
): string {
  const used = new Set(existing.map((q) => q.id));
  const prefixMax = new Map<string, number>();

  for (const { id } of existing) {
    const match = /^(.*?)(\d+)$/.exec(id);
    if (!match) continue;
    const prefix = match[1];
    const num = Number.parseInt(match[2], 10);
    if (!Number.isSafeInteger(num)) continue;
    const prev = prefixMax.get(prefix) ?? 0;
    if (num > prev) prefixMax.set(prefix, num);
  }

  let preferredPrefix = mode === "memory" ? "m" : "q";
  let bestCount = -1;
  if (prefixMax.size > 0) {
    const counts = new Map<string, number>();
    for (const { id } of existing) {
      const match = /^(.*?)(\d+)$/.exec(id);
      if (!match) continue;
      counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
    }
    for (const [prefix, count] of counts.entries()) {
      if (count > bestCount) {
        bestCount = count;
        preferredPrefix = prefix;
      }
    }
  }

  let nextNum = (prefixMax.get(preferredPrefix) ?? 0) + 1;
  while (used.has(`${preferredPrefix}${nextNum}`)) {
    nextNum += 1;
  }
  return `${preferredPrefix}${nextNum}`;
}

/** 创建新建题目的默认草稿。 */
export function createEmptyDraft(
  mode: BankMode,
  nextId: string,
  quizType: QuizQuestionType = "single",
): QuestionDraft {
  return {
    id: nextId,
    type: mode === "memory" ? "memory" : quizType,
    question: "",
    judgmentAnswer: true,
    options: ["", ""],
    choiceAnswer: [0],
    blankAnswers: [""],
    memoryAnswer: "",
  };
}

/** 从已有题目构造可编辑草稿。 */
export function createDraftFromQuestion(question: Question): QuestionDraft {
  const options =
    question.options && question.options.length > 0
      ? question.options.map((opt) => opt.text)
      : ["", ""];

  const choiceAnswer =
    (question.type === "single" || question.type === "multiple") &&
    Array.isArray(question.answer)
      ? question.answer.filter(
          (idx): idx is number =>
            typeof idx === "number" && idx >= 0 && idx < options.length,
        )
      : [0];

  const blankAnswers =
    question.type === "blank"
      ? Array.isArray(question.answer)
        ? (question.answer as string[]).map((s) => String(s))
        : [String(question.answer)]
      : [""];

  return {
    id: question.id,
    type: question.type,
    question: question.question,
    judgmentAnswer:
      question.type === "judgment" ? Boolean(question.answer) : true,
    options,
    choiceAnswer: choiceAnswer.length > 0 ? choiceAnswer : [0],
    blankAnswers: blankAnswers.length > 0 ? blankAnswers : [""],
    memoryAnswer:
      question.type === "memory" ? String(question.answer) : "",
  };
}

/** 把编辑草稿还原并校验为合法的 `Question`。 */
export function draftToQuestion(draft: QuestionDraft): DraftBuildResult {
  const id = draft.id.trim();
  if (id.length === 0) {
    return { ok: false, error: "题目编号不能为空。" };
  }

  const stem = draft.question.trim();
  if (stem.length === 0) {
    return { ok: false, error: "题干不能为空。" };
  }

  let candidate: Question;

  switch (draft.type) {
    case "judgment":
      candidate = {
        id,
        type: "judgment",
        question: stem,
        answer: draft.judgmentAnswer,
      };
      break;

    case "single":
    case "multiple": {
      const trimmedOptions = draft.options.map((text) => text.trim());
      if (trimmedOptions.length < 2) {
        return { ok: false, error: "选择题至少需要 2 个选项。" };
      }
      if (trimmedOptions.some((text) => text.length === 0)) {
        return { ok: false, error: "存在空白选项，请补充完整或删除。" };
      }
      const uniqueAnswer = [...new Set(draft.choiceAnswer)]
        .filter((idx) => idx >= 0 && idx < trimmedOptions.length)
        .sort((a, b) => a - b);

      if (draft.type === "single" && uniqueAnswer.length !== 1) {
        return { ok: false, error: "单选题必须选择 1 个正确答案。" };
      }
      if (draft.type === "multiple" && uniqueAnswer.length === 0) {
        return { ok: false, error: "多选题至少需要选择 1 个正确答案。" };
      }
      candidate = {
        id,
        type: draft.type,
        question: stem,
        options: trimmedOptions.map((text) => ({ text })),
        answer: uniqueAnswer,
      };
      break;
    }

    case "blank": {
      const blanks = draft.blankAnswers.map((s) => s.trim());
      if (blanks.length === 0 || blanks.some((s) => s.length === 0)) {
        return { ok: false, error: "填空题答案不能为空。" };
      }
      candidate = {
        id,
        type: "blank",
        question: stem,
        answer: blanks.length === 1 ? blanks[0] : blanks,
      };
      break;
    }

    case "memory": {
      const answer = draft.memoryAnswer.trim();
      if (answer.length === 0) {
        return { ok: false, error: "答案不能为空。" };
      }
      const memoryQuestion: MemoryQuestion = {
        id,
        type: "memory",
        question: stem,
        answer,
      };
      candidate = memoryQuestion;
      break;
    }
  }

  const errors = QUESTION_TYPES_LOGIC[candidate.type].validate(
    candidate as unknown as Record<string, unknown>,
    `题目（id=${candidate.id}）`,
  );
  if (errors.length > 0) {
    return { ok: false, error: errors[0] };
  }

  return { ok: true, question: candidate };
}

/** 将新建或编辑后的题目写入题目列表（含重复编号检查）。 */
export function applyQuestionSave<Q extends Question>(
  questions: readonly Q[],
  originalId: string | null,
  nextQuestion: Q,
): QuestionListMutationResult<Q> {
  const duplicate = questions.some(
    (q) => q.id === nextQuestion.id && q.id !== originalId,
  );
  if (duplicate) {
    return {
      ok: false,
      error: `编号「${nextQuestion.id}」已存在，请更换其他编号。`,
    };
  }

  if (originalId === null) {
    return { ok: true, questions: [...questions, nextQuestion] };
  }

  const index = questions.findIndex((q) => q.id === originalId);
  if (index === -1) {
    return { ok: false, error: "未找到要编辑的题目。" };
  }

  const next = [...questions];
  next[index] = nextQuestion;
  return { ok: true, questions: next };
}

/** 从题目列表中删除指定题目（至少保留 1 道题）。 */
export function applyQuestionDelete<Q extends Question>(
  questions: readonly Q[],
  targetId: string,
): QuestionListMutationResult<Q> {
  if (questions.length <= 1) {
    return { ok: false, error: "题库至少需要保留一道题目。" };
  }
  const next = questions.filter((q) => q.id !== targetId);
  if (next.length === questions.length) {
    return { ok: false, error: "未找到要删除的题目。" };
  }
  return { ok: true, questions: next };
}
