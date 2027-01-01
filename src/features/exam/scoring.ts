import { blankLogic } from "@/quiz/types/blank/logic";
import { judgmentLogic } from "@/quiz/types/judgment/logic";
import { multipleLogic } from "@/quiz/types/multiple/logic";
import { singleLogic } from "@/quiz/types/single/logic";
import type {
  ExamAnswerValue,
  ExamGrade,
  ExamQuestion,
  Question,
} from "@/types";
import {
  DEFAULT_EXAM_TIME_WEIGHTS,
  DEFAULT_EXAM_TYPE_SCORES,
} from "./settings";

/** 单题原始满分：优先使用题目的正有限 `score`，否则回落到题型默认分值。 */
export function questionMaxScore(question: ExamQuestion): number {
  if (
    typeof question.score === "number" &&
    Number.isFinite(question.score) &&
    question.score > 0
  ) {
    return question.score;
  }
  return DEFAULT_EXAM_TYPE_SCORES[question.type];
}

/** 整套试卷的原始总分。 */
export function totalRawScore(questions: readonly ExamQuestion[]): number {
  return questions.reduce((sum, q) => sum + questionMaxScore(q), 0);
}

/** 四舍五入到小数点后 1 位。 */
export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 格式化分数数字（整数不带 `.0`，小数最多保留 1 位）。 */
export function formatScoreNumber(value: number): string {
  const rounded = round1(value);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * 分数折算：`targetMaxScore` 为 `null` / `<= 0` 或 `rawTotal <= 0` 时按 1:1 返回原始分；
 * 否则返回 `raw * targetMaxScore / rawTotal`（保留 1 位小数）。
 */
export function scaleScore(
  raw: number,
  rawTotal: number,
  targetMaxScore: number | null | undefined,
): number {
  if (
    targetMaxScore === null ||
    targetMaxScore === undefined ||
    !Number.isFinite(targetMaxScore) ||
    targetMaxScore <= 0 ||
    rawTotal <= 0
  ) {
    return round1(raw);
  }
  return round1((raw * targetMaxScore) / rawTotal);
}

/** 判断某道题的作答值是否算「已作答」。 */
export function isExamQuestionAnswered(
  answer: ExamAnswerValue | undefined,
): boolean {
  if (answer === undefined) return false;
  if (typeof answer === "boolean") return true;
  if (typeof answer === "string") return answer.trim().length > 0;
  if (Array.isArray(answer)) {
    if (answer.length === 0) return false;
    return answer.some((item) =>
      typeof item === "string" ? item.trim().length > 0 : true,
    );
  }
  return false;
}

export interface ExamWeightedProgress {
  answeredCount: number;
  totalCount: number;
  actualWeightRatio: number;
  expectedWeightRatio: number;
  actualQuestionEquiv: number;
  expectedQuestionEquiv: number;
  remainingCount: number;
  markedCount: number;
}

/**
 * 计算按题型耗时权重折算的做题进度与预期时间进度。
 */
export function computeWeightedProgress(
  questions: readonly ExamQuestion[],
  answers: Readonly<Record<string, ExamAnswerValue>>,
  elapsedMs: number,
  durationMinutes: number | null,
  markedIds: readonly string[] = [],
): ExamWeightedProgress {
  const totalCount = questions.length;
  let answeredCount = 0;
  let totalWeight = 0;
  let answeredWeight = 0;

  for (const q of questions) {
    const w = DEFAULT_EXAM_TIME_WEIGHTS[q.type];
    totalWeight += w;
    if (isExamQuestionAnswered(answers[q.id])) {
      answeredCount += 1;
      answeredWeight += w;
    }
  }

  const actualWeightRatio = totalWeight > 0 ? answeredWeight / totalWeight : 0;
  const durationMs =
    durationMinutes !== null &&
    Number.isFinite(durationMinutes) &&
    durationMinutes > 0
      ? durationMinutes * 60_000
      : null;
  const expectedWeightRatio =
    durationMs !== null ? Math.min(1, Math.max(0, elapsedMs / durationMs)) : 0;

  const validIds = new Set(questions.map((q) => q.id));
  let markedCount = 0;
  for (const id of markedIds) {
    if (validIds.has(id)) markedCount += 1;
  }

  return {
    answeredCount,
    totalCount,
    actualWeightRatio,
    expectedWeightRatio,
    actualQuestionEquiv: round1(actualWeightRatio * totalCount),
    expectedQuestionEquiv: round1(expectedWeightRatio * totalCount),
    remainingCount: Math.max(0, totalCount - answeredCount),
    markedCount,
  };
}

export interface AutoGradeResult {
  status: "correct" | "wrong" | "pending";
  awardedScore: number;
  maxScore: number;
  isAuto: boolean;
}

/**
 * 自动判分单道考试题目。
 *
 * - 主观题（`subjective`）或缺少标准答案（`answer === undefined`）→ `pending`（待人工批改）
 * - 客观题且有标准答案 → 复用各题型 `logic.evaluateAnswer` 判分
 */
export function autoGradeQuestion(
  question: ExamQuestion,
  answer: ExamAnswerValue | undefined,
): AutoGradeResult {
  const maxScore = questionMaxScore(question);

  if (question.type === "subjective" || question.answer === undefined) {
    return { status: "pending", awardedScore: 0, maxScore, isAuto: false };
  }

  const asQuizQuestion: Question = {
    id: question.id,
    type: question.type,
    question: question.question,
    options: question.options,
    answer: question.answer,
  };

  let isCorrect = false;
  switch (question.type) {
    case "judgment": {
      if (typeof answer === "boolean") {
        isCorrect = judgmentLogic.evaluateAnswer(
          asQuizQuestion,
          [answer ? 0 : 1],
          [],
        );
      }
      break;
    }
    case "single": {
      if (Array.isArray(answer) && answer.every((v) => typeof v === "number")) {
        isCorrect = singleLogic.evaluateAnswer(
          asQuizQuestion,
          answer as number[],
          [],
        );
      }
      break;
    }
    case "multiple": {
      if (Array.isArray(answer) && answer.every((v) => typeof v === "number")) {
        isCorrect = multipleLogic.evaluateAnswer(
          asQuizQuestion,
          answer as number[],
          [],
        );
      }
      break;
    }
    case "blank": {
      const inputs =
        typeof answer === "string"
          ? [answer]
          : Array.isArray(answer)
            ? answer.map((v) => String(v))
            : [];
      isCorrect = blankLogic.evaluateAnswer(asQuizQuestion, [], inputs);
      break;
    }
  }

  return {
    status: isCorrect ? "correct" : "wrong",
    awardedScore: isCorrect ? maxScore : 0,
    maxScore,
    isAuto: true,
  };
}

export interface ExamAttemptScoreSummary {
  rawAwarded: number;
  rawPending: number;
  rawTotal: number;
  scaledAwarded: number;
  scaledPending: number;
  scaledTotal: number;
  hasScaling: boolean;
  hasPending: boolean;
  correctCount: number;
  wrongCount: number;
  partialCount: number;
  pendingCount: number;
}

/**
 * 汇总整次考试的原始分、待批改分、折算分与各状态题数。
 * 供 UI 渲染如 `89 (+25)` 与 `74.2 (+20.8)`。
 */
export function summarizeAttemptScores(
  questions: readonly ExamQuestion[],
  grades: Readonly<Record<string, ExamGrade>>,
  targetMaxScore: number | null | undefined,
): ExamAttemptScoreSummary {
  const rawTotal = round1(totalRawScore(questions));
  let rawAwarded = 0;
  let rawPending = 0;
  let correctCount = 0;
  let wrongCount = 0;
  let partialCount = 0;
  let pendingCount = 0;

  for (const q of questions) {
    const maxScore = questionMaxScore(q);
    const grade = grades[q.id];
    if (!grade || grade.status === "pending") {
      rawPending += maxScore;
      pendingCount += 1;
      continue;
    }
    const clampedScore = Math.min(maxScore, Math.max(0, grade.score));
    rawAwarded += clampedScore;
    switch (grade.status) {
      case "correct":
        correctCount += 1;
        break;
      case "wrong":
        wrongCount += 1;
        break;
      case "partial":
        partialCount += 1;
        break;
    }
  }

  rawAwarded = round1(rawAwarded);
  rawPending = round1(rawPending);

  const hasScaling =
    targetMaxScore !== null &&
    targetMaxScore !== undefined &&
    Number.isFinite(targetMaxScore) &&
    targetMaxScore > 0 &&
    rawTotal > 0 &&
    Math.abs(targetMaxScore - rawTotal) > 1e-6;

  const scaledAwarded = scaleScore(rawAwarded, rawTotal, targetMaxScore);
  const scaledPending = scaleScore(rawPending, rawTotal, targetMaxScore);
  const scaledTotal = hasScaling ? round1(targetMaxScore) : rawTotal;

  return {
    rawAwarded,
    rawPending,
    rawTotal,
    scaledAwarded,
    scaledPending,
    scaledTotal,
    hasScaling,
    hasPending: pendingCount > 0,
    correctCount,
    wrongCount,
    partialCount,
    pendingCount,
  };
}
