import { isRecord } from "@/lib/utils";
import type {
  ExamAnswerValue,
  ExamAttempt,
  ExamConfig,
  ExamGrade,
  ExamHighlight,
  ExamQuestion,
  ExamRecord,
  ExamStoredState,
} from "@/types";
import {
  addHighlight,
  isExamHighlightTarget,
  removeHighlight,
  toggleHighlight,
} from "./highlights";
import { autoGradeQuestion, questionMaxScore, round1 } from "./scoring";
import { createDefaultExamConfig, sanitizeExamSettings } from "./settings";

export function createEmptyExamStoredState(
  defaultConfig: ExamConfig = createDefaultExamConfig(),
): ExamStoredState {
  return {
    records: [],
    defaultConfig: sanitizeExamSettings(defaultConfig),
  };
}

function generateAttemptId(): string {
  return `exam_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 创建一次新的考试作答实例（进行中状态）。 */
export function createExamAttempt(params: {
  questions: readonly ExamQuestion[];
  config: ExamConfig;
  now?: number;
  id?: string;
}): ExamAttempt {
  const {
    questions,
    config,
    now = Date.now(),
    id = generateAttemptId(),
  } = params;
  return {
    id,
    startedAt: now,
    config: sanitizeExamSettings(config),
    answers: {},
    markedIds: [],
    highlights: {},
    currentId: questions[0]?.id ?? null,
    timeUpPrompted: false,
    elapsedMs: 0,
  };
}

/** 切换某道题的「标记 / 存疑」状态。 */
export function toggleQuestionMark(
  markedIds: readonly string[],
  questionId: string,
): string[] {
  if (markedIds.includes(questionId)) {
    return markedIds.filter((id) => id !== questionId);
  }
  return [...markedIds, questionId];
}

/** 切换作答中某题的标记状态；取消标记时同步清除该题的文本划重点。 */
export function toggleAttemptMark(
  attempt: ExamAttempt,
  questionId: string,
): ExamAttempt {
  const markedIds = toggleQuestionMark(attempt.markedIds, questionId);
  const removedMark =
    attempt.markedIds.includes(questionId) && !markedIds.includes(questionId);
  let highlights = attempt.highlights;
  if (removedMark && highlights[questionId]) {
    highlights = { ...highlights };
    delete highlights[questionId];
  }
  return {
    ...attempt,
    markedIds,
    highlights,
  };
}

/** 向进行中的作答添加划重点；新增成功时自动标记对应题目。 */
export function addAttemptHighlight(
  attempt: ExamAttempt,
  questionId: string,
  input: Omit<ExamHighlight, "id"> & { id?: string },
): ExamAttempt {
  const prev = attempt.highlights[questionId] ?? [];
  const next = addHighlight(prev, input);
  if (next.length === prev.length) return attempt;
  const markedIds = attempt.markedIds.includes(questionId)
    ? attempt.markedIds
    : [...attempt.markedIds, questionId];
  return {
    ...attempt,
    markedIds,
    highlights: { ...attempt.highlights, [questionId]: next },
  };
}

/** 移除进行中作答的某条划重点；移除后若该题已无划重点则同步取消标记。 */
export function removeAttemptHighlight(
  attempt: ExamAttempt,
  questionId: string,
  highlightId: string,
): ExamAttempt {
  const prev = attempt.highlights[questionId] ?? [];
  const next = removeHighlight(prev, highlightId);
  if (next.length === prev.length) return attempt;
  const highlights = { ...attempt.highlights };
  if (next.length === 0) delete highlights[questionId];
  else highlights[questionId] = next;
  const markedIds =
    next.length === 0
      ? attempt.markedIds.filter((id) => id !== questionId)
      : attempt.markedIds;
  return {
    ...attempt,
    markedIds,
    highlights,
  };
}

/** 切换进行中作答的某条划重点，并与题目标记状态保持联动。 */
export function toggleAttemptHighlight(
  attempt: ExamAttempt,
  questionId: string,
  input: Omit<ExamHighlight, "id"> & { id?: string },
): ExamAttempt {
  const prev = attempt.highlights[questionId] ?? [];
  const next = toggleHighlight(prev, input);
  if (next.length === prev.length) return attempt;
  const highlights = { ...attempt.highlights };
  if (next.length === 0) delete highlights[questionId];
  else highlights[questionId] = next;
  let markedIds = attempt.markedIds;
  if (next.length > prev.length && !markedIds.includes(questionId)) {
    markedIds = [...markedIds, questionId];
  } else if (next.length < prev.length && next.length === 0) {
    markedIds = markedIds.filter((id) => id !== questionId);
  }
  return {
    ...attempt,
    markedIds,
    highlights,
  };
}

/** 交卷：对全部题目执行自动判分并生成完整的已归档 `ExamRecord`。 */
export function submitExamAttempt(
  attempt: ExamAttempt,
  questions: readonly ExamQuestion[],
  now = Date.now(),
): ExamRecord {
  const grades: Record<string, ExamGrade> = {};
  for (const q of questions) {
    const result = autoGradeQuestion(q, attempt.answers[q.id]);
    grades[q.id] = {
      status: result.status,
      score: result.awardedScore,
      maxScore: result.maxScore,
      source: result.isAuto ? "auto" : "manual",
    };
  }
  return {
    id: attempt.id,
    startedAt: attempt.startedAt,
    submittedAt: now,
    finishedAt: now,
    config: attempt.config,
    answers: attempt.answers,
    markedIds: attempt.markedIds,
    highlights: attempt.highlights,
    grades,
    elapsedMs: attempt.elapsedMs,
  };
}

/** 人工批改已归档记录中的单题分数：自动推导 `status` 并标记 `source: "manual"`。 */
export function applyManualGrade(
  record: ExamRecord,
  question: ExamQuestion,
  rawScore: number,
): ExamRecord {
  const maxScore = questionMaxScore(question);
  const clamped = Number.isFinite(rawScore)
    ? Math.min(maxScore, Math.max(0, round1(rawScore)))
    : 0;
  const status: ExamGrade["status"] =
    clamped >= maxScore ? "correct" : clamped <= 0 ? "wrong" : "partial";

  return {
    ...record,
    grades: {
      ...record.grades,
      [question.id]: {
        status,
        score: clamped,
        maxScore,
        source: "manual",
      },
    },
  };
}

/** 归档一条已交卷记录：倒序插入 `records` 并清空 `activeAttempt`。 */
export function archiveExamRecord(
  examState: ExamStoredState,
  record: ExamRecord,
): ExamStoredState {
  return {
    ...examState,
    activeAttempt: undefined,
    records: [record, ...examState.records],
  };
}

/** 删除一条历史考试记录。 */
export function deleteExamRecord(
  examState: ExamStoredState,
  recordId: string,
): ExamStoredState {
  const next = examState.records.filter((r) => r.id !== recordId);
  if (next.length === examState.records.length) return examState;
  return {
    ...examState,
    records: next,
  };
}

function normalizeAnswers(raw: unknown): Record<string, ExamAnswerValue> {
  if (!isRecord(raw)) return {};
  const result: Record<string, ExamAnswerValue> = {};
  for (const [id, value] of Object.entries(raw)) {
    if (typeof value === "boolean" || typeof value === "string") {
      result[id] = value;
    } else if (Array.isArray(value)) {
      if (value.every((v) => typeof v === "number" && Number.isFinite(v))) {
        result[id] = value as number[];
      } else if (value.every((v) => typeof v === "string")) {
        result[id] = value as string[];
      }
    }
  }
  return result;
}

function normalizeHighlights(raw: unknown): Record<string, ExamHighlight[]> {
  if (!isRecord(raw)) return {};
  const result: Record<string, ExamHighlight[]> = {};
  for (const [qId, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    const cleaned: ExamHighlight[] = [];
    for (const item of list) {
      if (
        isRecord(item) &&
        typeof item.id === "string" &&
        item.id.length > 0 &&
        isExamHighlightTarget(item.target) &&
        typeof item.start === "number" &&
        Number.isInteger(item.start) &&
        item.start >= 0 &&
        typeof item.end === "number" &&
        Number.isInteger(item.end) &&
        item.end > item.start &&
        typeof item.text === "string"
      ) {
        cleaned.push({
          id: item.id,
          target: item.target,
          start: item.start,
          end: item.end,
          text: item.text,
        });
      }
    }
    if (cleaned.length > 0) result[qId] = cleaned;
  }
  return result;
}

function normalizeGrades(raw: unknown): Record<string, ExamGrade> {
  if (!isRecord(raw)) return {};
  const result: Record<string, ExamGrade> = {};
  for (const [qId, item] of Object.entries(raw)) {
    if (!isRecord(item)) continue;
    const status = item.status;
    if (
      status !== "correct" &&
      status !== "wrong" &&
      status !== "partial" &&
      status !== "pending"
    ) {
      continue;
    }
    const source = item.source === "manual" ? "manual" : "auto";
    const score =
      typeof item.score === "number" && Number.isFinite(item.score)
        ? Math.max(0, item.score)
        : 0;
    const maxScore =
      typeof item.maxScore === "number" &&
      Number.isFinite(item.maxScore) &&
      item.maxScore > 0
        ? item.maxScore
        : 0;
    result[qId] = { status, score, maxScore, source };
  }
  return result;
}

function normalizeMarkedIds(raw: unknown): string[] {
  return Array.isArray(raw)
    ? [...new Set(raw.filter((id): id is string => typeof id === "string"))]
    : [];
}

function normalizeAttempt(raw: unknown): ExamAttempt | undefined {
  if (!isRecord(raw) || typeof raw.id !== "string" || raw.id.length === 0) {
    return undefined;
  }
  const startedAt =
    typeof raw.startedAt === "number" && Number.isFinite(raw.startedAt)
      ? raw.startedAt
      : 0;
  const elapsedMs =
    typeof raw.elapsedMs === "number" && Number.isFinite(raw.elapsedMs)
      ? Math.max(0, raw.elapsedMs)
      : 0;
  const currentId = typeof raw.currentId === "string" ? raw.currentId : null;

  return {
    id: raw.id,
    startedAt,
    config: sanitizeExamSettings(raw.config),
    answers: normalizeAnswers(raw.answers),
    markedIds: normalizeMarkedIds(raw.markedIds),
    highlights: normalizeHighlights(raw.highlights),
    currentId,
    timeUpPrompted: raw.timeUpPrompted === true,
    elapsedMs,
  };
}

function normalizeRecord(raw: unknown): ExamRecord | undefined {
  if (!isRecord(raw) || typeof raw.id !== "string" || raw.id.length === 0) {
    return undefined;
  }
  const startedAt =
    typeof raw.startedAt === "number" && Number.isFinite(raw.startedAt)
      ? raw.startedAt
      : 0;
  const submittedAt =
    typeof raw.submittedAt === "number" && Number.isFinite(raw.submittedAt)
      ? raw.submittedAt
      : startedAt;
  const finishedAt =
    typeof raw.finishedAt === "number" && Number.isFinite(raw.finishedAt)
      ? raw.finishedAt
      : submittedAt;
  const elapsedMs =
    typeof raw.elapsedMs === "number" && Number.isFinite(raw.elapsedMs)
      ? Math.max(0, raw.elapsedMs)
      : 0;

  return {
    id: raw.id,
    startedAt,
    submittedAt,
    finishedAt,
    config: sanitizeExamSettings(raw.config),
    answers: normalizeAnswers(raw.answers),
    markedIds: normalizeMarkedIds(raw.markedIds),
    highlights: normalizeHighlights(raw.highlights),
    grades: normalizeGrades(raw.grades),
    elapsedMs,
  };
}

/** 读盘时净化 `StoredState.exam` 段；非法或缺失时返回 `undefined`。 */
export function normalizeExamState(raw: unknown): ExamStoredState | undefined {
  if (!isRecord(raw)) return undefined;
  const rawActiveAttempt = normalizeAttempt(raw.activeAttempt);
  const records: ExamRecord[] = [];
  if (Array.isArray(raw.records)) {
    for (const item of raw.records) {
      const normalized = normalizeRecord(item);
      if (normalized) records.push(normalized);
    }
  }
  // 不变量：已归档进 `records` 的同 ID 考试不可再作为 `activeAttempt` 复活。
  const activeAttempt =
    rawActiveAttempt && !records.some((r) => r.id === rawActiveAttempt.id)
      ? rawActiveAttempt
      : undefined;
  const defaultConfig = sanitizeExamSettings(raw.defaultConfig);
  return {
    ...(activeAttempt ? { activeAttempt } : {}),
    records,
    defaultConfig,
    ...(raw.autoNextOnSelection === true ? { autoNextOnSelection: true } : {}),
  };
}

function pruneCommonFields<
  T extends Pick<ExamAttempt, "answers" | "markedIds" | "highlights">,
>(
  source: T,
  validIds: ReadonlySet<string>,
): {
  answers: Record<string, ExamAnswerValue>;
  markedIds: string[];
  highlights: Record<string, ExamHighlight[]>;
} {
  const answers: Record<string, ExamAnswerValue> = {};
  for (const [id, v] of Object.entries(source.answers)) {
    if (validIds.has(id)) answers[id] = v;
  }
  const markedIds = source.markedIds.filter((id) => validIds.has(id));
  const highlights: Record<string, ExamHighlight[]> = {};
  for (const [id, list] of Object.entries(source.highlights)) {
    if (validIds.has(id)) highlights[id] = list;
  }
  return { answers, markedIds, highlights };
}

/** 按当前题库有效 ID 集合裁剪 `exam` 状态中的孤立题目引用。 */
export function pruneExamState(
  exam: ExamStoredState | undefined,
  validIds: ReadonlySet<string>,
): ExamStoredState | undefined {
  if (!exam) return undefined;

  const pruneAttempt = (attempt: ExamAttempt): ExamAttempt => {
    const common = pruneCommonFields(attempt, validIds);
    const currentId =
      attempt.currentId !== null && validIds.has(attempt.currentId)
        ? attempt.currentId
        : null;
    return {
      ...attempt,
      ...common,
      currentId,
    };
  };

  const pruneRecord = (record: ExamRecord): ExamRecord => {
    const common = pruneCommonFields(record, validIds);
    const grades: Record<string, ExamGrade> = {};
    for (const [id, g] of Object.entries(record.grades)) {
      if (validIds.has(id)) grades[id] = g;
    }
    return {
      ...record,
      ...common,
      grades,
    };
  };

  const activeAttempt =
    exam.activeAttempt &&
    !exam.records.some((r) => r.id === exam.activeAttempt?.id)
      ? pruneAttempt(exam.activeAttempt)
      : undefined;

  return {
    ...(activeAttempt ? { activeAttempt } : {}),
    records: exam.records.map(pruneRecord),
    defaultConfig: exam.defaultConfig,
    ...(exam.autoNextOnSelection === true ? { autoNextOnSelection: true } : {}),
  };
}
