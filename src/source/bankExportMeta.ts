import { sanitizeBankSettings } from "../bankSettings";
import { isExamQuestionAnswered } from "../features/exam/scoring";
import { graduateDaysForSettings } from "../features/memory/algorithm";
import { sanitizeMemorySettings } from "../features/memory/settings";
import {
  MEMORY_PROGRESS_MAX_LEVEL,
  memoryCardProgressLevel,
} from "../features/memory/sessionQueries";
import {
  getLearningLevelWeight,
  getMaxLearningLevel,
  getRemainingCorrectLevel,
} from "../features/quiz/learningProgress";
import type { BankMode, StoredState } from "../types";

/**
 * 计算题库加权学习进度百分比（0–100），用于导出文件名与侧边栏/弹窗默认百分比显示。
 */
export function computeBankProgressPercent(
  mode: BankMode,
  questions: readonly { id: string }[],
  storedState: StoredState,
): number {
  const total = questions.length;
  if (total === 0) return 0;

  const questionIds = new Set(questions.map((q) => q.id));

  if (mode === "memory") {
    const progress = storedState.memory?.progress ?? {};
    const memSettings = sanitizeMemorySettings(storedState.memory?.settings);
    const graduateDays = graduateDaysForSettings(
      memSettings.graduateReviews,
      memSettings.targetRetention,
    );
    let weighted = 0;
    for (const question of questions) {
      const item = progress[question.id];
      if (!item) continue;
      if (item.state === "mastered") {
        weighted += 1;
      } else {
        const level = memoryCardProgressLevel(item, graduateDays);
        weighted += getLearningLevelWeight(level, MEMORY_PROGRESS_MAX_LEVEL);
      }
    }
    return Math.round((weighted / total) * 100);
  }

  if (mode === "exam") {
    const active = storedState.exam?.activeAttempt;
    if (active) {
      let answered = 0;
      for (const question of questions) {
        if (isExamQuestionAnswered(active.answers[question.id])) {
          answered += 1;
        }
      }
      return Math.round((answered / total) * 100);
    }
    return storedState.exam && storedState.exam.records.length > 0 ? 100 : 0;
  }

  const masteredSet = new Set(
    storedState.masteredIds.filter((id) => questionIds.has(id)),
  );
  const runtimeLike = {
    settings: sanitizeBankSettings(storedState.settings),
  };
  const maxLevel = Math.max(1, getMaxLearningLevel(runtimeLike));

  let weighted = masteredSet.size;
  for (const item of storedState.activePool) {
    if (!questionIds.has(item.id) || masteredSet.has(item.id)) continue;
    const level = getRemainingCorrectLevel(item, runtimeLike);
    weighted += getLearningLevelWeight(level, maxLevel);
  }
  return Math.round((weighted / total) * 100);
}

/** 构造导出文件的基础文件名（不含扩展名）。 */
export function formatExportBaseName(params: {
  name: string;
  includeQuestions: boolean;
  includeProgress: boolean;
  percent?: number;
}): string {
  const { name, includeQuestions, includeProgress, percent = 0 } = params;
  if (!includeProgress) return name;
  return includeQuestions
    ? `${name} (${percent}%)`
    : `${name} 进度 (${percent}%)`;
}
