import { isRecord } from "@/lib/utils";
import type { ExamConfig, ExamQuestionType } from "@/types";
import { round1 } from "./scoring";

/** 考试模式各题型默认分值（题目未显式指定 `score` 时使用）。 */
export const DEFAULT_EXAM_TYPE_SCORES: Record<ExamQuestionType, number> = {
  judgment: 1,
  single: 2,
  multiple: 3,
  blank: 4,
  subjective: 10,
};

/** 考试模式各题型加权耗时权重（用于进度与预期节奏对比）。 */
export const DEFAULT_EXAM_TIME_WEIGHTS: Record<ExamQuestionType, number> = {
  single: 1,
  multiple: 1,
  judgment: 1,
  blank: 2,
  subjective: 20,
};

/** 默认考试配置（不限时、按原始分 1:1 计分）。 */
export const DEFAULT_EXAM_SETTINGS: ExamConfig = {
  durationMinutes: null,
  targetMaxScore: null,
};

export function createDefaultExamConfig(): ExamConfig {
  return { ...DEFAULT_EXAM_SETTINGS };
}

/**
 * 解析表单中的考试时长（分钟）输入：合法正数四舍五入为正整数，
 * 空串或非法 / 非正输入返回 `null`（由调用方决定回退原值，避免意外切为不限时）。
 */
export function parseDurationMinutesInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const rounded = Math.round(parsed);
  return rounded > 0 ? rounded : null;
}

/**
 * 解析表单中的目标满分输入：合法正数保留 1 位小数，
 * 空串或非法 / 非正输入返回 `null`（由调用方决定回退原值）。
 */
export function parseTargetMaxScoreInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const rounded = round1(parsed);
  return rounded > 0 ? rounded : null;
}

/** 净化考试配置：非法或非正数一律规整为 `null`。 */
export function sanitizeExamSettings(
  raw: unknown,
  fallback: ExamConfig = DEFAULT_EXAM_SETTINGS,
): ExamConfig {
  if (!isRecord(raw)) {
    return { ...fallback };
  }

  let durationMinutes: number | null = fallback.durationMinutes;
  if (raw.durationMinutes === null) {
    durationMinutes = null;
  } else if (
    typeof raw.durationMinutes === "number" &&
    Number.isFinite(raw.durationMinutes) &&
    raw.durationMinutes > 0
  ) {
    durationMinutes = Math.round(raw.durationMinutes);
  }

  let targetMaxScore: number | null = fallback.targetMaxScore;
  if (raw.targetMaxScore === null) {
    targetMaxScore = null;
  } else if (
    typeof raw.targetMaxScore === "number" &&
    Number.isFinite(raw.targetMaxScore) &&
    raw.targetMaxScore > 0
  ) {
    targetMaxScore = round1(raw.targetMaxScore);
  }

  return { durationMinutes, targetMaxScore };
}
