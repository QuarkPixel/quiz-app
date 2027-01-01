import { STORAGE_PREFIX_STATE } from "@/config";
import { pruneExamState } from "@/features/exam/state";
import { same } from "@/features/sync/model/same";
import { toastStore } from "@/features/toast.svelte";
import { parseBankFileJson } from "@/lib/bankFile";
import { notifyStorageWrite } from "@/lib/storageBus";
import { isQuizSessionCompatibleWithQuestion } from "@/quiz/session/quizSessionRestore";
import { appSound } from "@/sound";
import type { QuizSource, UpdateBankQuestionsResult } from "@/source/types";
import { loadStoredState, saveState } from "@/store";
import type {
  BankMode,
  ExamAttempt,
  ExamQuestion,
  MemoryLearningSession,
  MemoryQuestion,
  MemoryReviewSession,
  MemoryStoredState,
  Question,
  QuizSessionState,
  StoredState,
} from "@/types";

export interface BankDiffItem {
  id: string;
  question: string;
}

export interface BankKeptItem extends BankDiffItem {
  /** 题号相同，但题干 / 选项 / 答案等内容有变更 */
  modified: boolean;
  /** 该题在当前本地状态中已有学习进度 */
  hasProgress: boolean;
}

export interface BankRemovedItem extends BankDiffItem {
  /** 该题在当前本地状态中已有学习进度（移除后将被一并清理） */
  hasProgress: boolean;
}

export type BankVersionAnalysis =
  | { ok: false; errors: string[] }
  | {
      ok: true;
      mode: BankMode;
      title?: string;
      questions: Question[] | MemoryQuestion[] | ExamQuestion[];
      added: BankDiffItem[];
      kept: BankKeptItem[];
      removed: BankRemovedItem[];
      keptModifiedCount: number;
      removedWithProgressCount: number;
      /** 题目 ID 的 Jaccard 重合度（0–100 整数） */
      similarity: number;
    };

function modeLabel(mode: BankMode): string {
  switch (mode) {
    case "memory":
      return "记忆";
    case "exam":
      return "考试";
    case "quiz":
      return "刷题";
  }
}

function buildProgressIdSet(mode: BankMode, state: StoredState): Set<string> {
  const ids = new Set<string>(state.masteredIds);
  if (mode === "memory") {
    const progress = state.memory?.progress;
    if (progress) {
      for (const id of Object.keys(progress)) ids.add(id);
    }
    return ids;
  }

  if (mode === "exam") {
    const exam = state.exam;
    if (exam) {
      const collectAttempt = (attempt: ExamAttempt) => {
        for (const id of Object.keys(attempt.answers)) ids.add(id);
        for (const id of attempt.markedIds) ids.add(id);
        for (const id of Object.keys(attempt.highlights)) ids.add(id);
        for (const id of Object.keys(attempt.grades)) ids.add(id);
      };
      if (exam.activeAttempt) collectAttempt(exam.activeAttempt);
      for (const record of exam.records) collectAttempt(record);
    }
    return ids;
  }

  for (const item of state.activePool) {
    if (item.consecutiveCorrect > 0 || item.hasEverMistaken) {
      ids.add(item.id);
    }
  }
  if (state.masteredMistakes) {
    for (const [id, hadMistake] of Object.entries(state.masteredMistakes)) {
      if (hadMistake) ids.add(id);
    }
  }
  return ids;
}

/**
 * 解析并比对新版本题库文本与当前题库的差异。
 * 纯函数：不修改入参，不产生副作用。
 */
export function analyzeBankVersionImport(params: {
  mode: BankMode;
  currentQuestions: readonly (Question | MemoryQuestion | ExamQuestion)[];
  currentState: StoredState;
  rawText: string;
}): BankVersionAnalysis {
  const { mode, currentQuestions, currentState, rawText } = params;
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, errors: ["请先粘贴或拖入新版本题库 JSON。"] };
  }

  const parsed = parseBankFileJson(trimmed);
  if (!parsed.ok) {
    return { ok: false, errors: parsed.errors };
  }

  if (parsed.mode !== mode) {
    return {
      ok: false,
      errors: [
        `模式不匹配：当前为${modeLabel(mode)}题库，导入内容为${modeLabel(parsed.mode)}题库。`,
      ],
    };
  }

  const oldMap = new Map<string, Question | MemoryQuestion | ExamQuestion>();
  for (const q of currentQuestions) oldMap.set(q.id, q);

  const newMap = new Map<string, Question | MemoryQuestion | ExamQuestion>();
  for (const q of parsed.questions) newMap.set(q.id, q);

  const progressIds = buildProgressIdSet(mode, currentState);

  const added: BankDiffItem[] = [];
  const kept: BankKeptItem[] = [];
  let keptModifiedCount = 0;

  for (const nextQ of parsed.questions) {
    const prevQ = oldMap.get(nextQ.id);
    if (!prevQ) {
      added.push({ id: nextQ.id, question: nextQ.question });
    } else {
      const modified = !same(prevQ, nextQ);
      if (modified) keptModifiedCount += 1;
      kept.push({
        id: nextQ.id,
        question: nextQ.question,
        modified,
        hasProgress: progressIds.has(nextQ.id),
      });
    }
  }

  const removed: BankRemovedItem[] = [];
  let removedWithProgressCount = 0;

  for (const prevQ of currentQuestions) {
    if (!newMap.has(prevQ.id)) {
      const hasProgress = progressIds.has(prevQ.id);
      if (hasProgress) removedWithProgressCount += 1;
      removed.push({
        id: prevQ.id,
        question: prevQ.question,
        hasProgress,
      });
    }
  }

  const unionSize = oldMap.size + added.length;
  const similarity =
    unionSize === 0 ? 100 : Math.round((kept.length / unionSize) * 100);

  return {
    ok: true,
    mode: parsed.mode,
    ...(parsed.title !== undefined ? { title: parsed.title } : {}),
    questions: parsed.questions,
    added,
    kept,
    removed,
    keptModifiedCount,
    removedWithProgressCount,
    similarity,
  };
}

function filterIds(
  ids: readonly string[],
  validIds: ReadonlySet<string>,
): string[] | null {
  const next = ids.filter((id) => validIds.has(id));
  return next.length === ids.length ? null : next;
}

function filterRecordByKeys<V>(
  record: Record<string, V> | undefined,
  validIds: ReadonlySet<string>,
): Record<string, V> | null {
  if (!record) return null;
  let changed = false;
  const next: Record<string, V> = {};
  for (const [key, value] of Object.entries(record)) {
    if (validIds.has(key)) {
      next[key] = value;
    } else {
      changed = true;
    }
  }
  return changed ? next : null;
}

function pruneQuizSession(
  session: QuizSessionState | undefined,
  validIds: ReadonlySet<string>,
  nextQuestionsById?: ReadonlyMap<
    string,
    Question | MemoryQuestion | ExamQuestion
  >,
): { changed: boolean; value: QuizSessionState | undefined } {
  if (!session) return { changed: false, value: undefined };
  if (!validIds.has(session.currentId)) {
    return { changed: true, value: undefined };
  }
  const nextQuestion = nextQuestionsById?.get(session.currentId);
  if (
    nextQuestion &&
    nextQuestion.type !== "memory" &&
    nextQuestion.type !== "subjective" &&
    nextQuestion.answer !== undefined &&
    !isQuizSessionCompatibleWithQuestion(session, nextQuestion as Question)
  ) {
    return { changed: true, value: undefined };
  }
  if (session.lastAskedId !== undefined && !validIds.has(session.lastAskedId)) {
    const { lastAskedId: _, ...rest } = session;
    return { changed: true, value: rest as QuizSessionState };
  }
  return { changed: false, value: session };
}

function pruneMemoryLearningSession(
  session: MemoryLearningSession | undefined,
  validIds: ReadonlySet<string>,
): { changed: boolean; value: MemoryLearningSession | undefined } {
  if (!session) return { changed: false, value: undefined };

  const cardIds = filterIds(session.round.cardIds, validIds);
  const nextCardIds = cardIds ?? session.round.cardIds;
  if (nextCardIds.length === 0) {
    return { changed: true, value: undefined };
  }

  const masteredIds = filterIds(session.round.masteredIds, validIds);
  const queue = filterIds(session.queue, validIds);
  const nextGoal = Math.min(session.round.goal, nextCardIds.length);
  const goalChanged = nextGoal !== session.round.goal;
  const currentRemoved =
    session.currentId !== null && !validIds.has(session.currentId);

  if (!cardIds && !masteredIds && !queue && !goalChanged && !currentRemoved) {
    return { changed: false, value: session };
  }

  return {
    changed: true,
    value: {
      ...session,
      round: {
        ...session.round,
        goal: nextGoal,
        cardIds: nextCardIds,
        masteredIds: masteredIds ?? session.round.masteredIds,
      },
      queue: queue ?? session.queue,
      currentId: currentRemoved ? null : session.currentId,
      answered: currentRemoved ? false : session.answered,
    },
  };
}

function pruneMemoryReviewSession(
  session: MemoryReviewSession | undefined,
  validIds: ReadonlySet<string>,
): { changed: boolean; value: MemoryReviewSession | undefined } {
  if (!session) return { changed: false, value: undefined };

  const queue = filterIds(session.queue, validIds);
  const doneIds = filterIds(session.doneIds, validIds);
  const touchedIds = filterIds(session.touchedIds, validIds);
  const failed = filterIds(session.failed, validIds);
  const targets = filterRecordByKeys(session.targets, validIds);
  const streaks = filterRecordByKeys(session.streaks, validIds);
  const penalties = filterRecordByKeys(session.penalties, validIds);
  const currentRemoved =
    session.currentId !== null && !validIds.has(session.currentId);

  if (
    !queue &&
    !doneIds &&
    !touchedIds &&
    !failed &&
    !targets &&
    !streaks &&
    !penalties &&
    !currentRemoved
  ) {
    return { changed: false, value: session };
  }

  const nextQueue = queue ?? session.queue;
  const nextDoneIds = doneIds ?? session.doneIds;
  const nextCurrentId = currentRemoved ? null : session.currentId;
  if (
    nextQueue.length === 0 &&
    nextDoneIds.length === 0 &&
    nextCurrentId === null
  ) {
    return { changed: true, value: undefined };
  }

  return {
    changed: true,
    value: {
      ...session,
      queue: nextQueue,
      currentId: nextCurrentId,
      answered: currentRemoved ? false : session.answered,
      doneIds: nextDoneIds,
      touchedIds: touchedIds ?? session.touchedIds,
      failed: failed ?? session.failed,
      targets: targets ?? session.targets,
      streaks: streaks ?? session.streaks,
      ...(session.penalties !== undefined
        ? { penalties: penalties ?? session.penalties }
        : {}),
    },
  };
}

function pruneMemorySection(
  memory: MemoryStoredState | undefined,
  validIds: ReadonlySet<string>,
): MemoryStoredState | null {
  if (!memory) return null;

  const progress = filterRecordByKeys(memory.progress, validIds);
  const learning = pruneMemoryLearningSession(
    memory.sessions?.learning,
    validIds,
  );
  const review = pruneMemoryReviewSession(memory.sessions?.review, validIds);

  if (!progress && !learning.changed && !review.changed) {
    return null;
  }

  const nextSessions =
    memory.sessions && (learning.value || review.value)
      ? {
          ...(learning.value ? { learning: learning.value } : {}),
          ...(review.value ? { review: review.value } : {}),
        }
      : undefined;

  const nextMemory: MemoryStoredState = {
    ...memory,
    progress: progress ?? memory.progress,
  };
  if (nextSessions) {
    nextMemory.sessions = nextSessions;
  } else {
    delete nextMemory.sessions;
  }
  return nextMemory;
}

/**
 * 清理 `StoredState` 中已不在 `validIds` 集合内的题目进度与会话残留；
 * 传入 `nextQuestionsById` 时同时清理与新题型 / 选项结构不兼容的 `quizSession`。
 * 纯函数，不修改入参；若无需变更则原样返回 `state`。
 */
export function pruneRemovedQuestionIdsFromState(
  state: StoredState,
  validIds: ReadonlySet<string>,
  nextQuestionsById?: ReadonlyMap<
    string,
    Question | MemoryQuestion | ExamQuestion
  >,
): StoredState {
  const masteredIds = filterIds(state.masteredIds, validIds);
  const nextActivePool = state.activePool.filter((item) =>
    validIds.has(item.id),
  );
  const activePoolChanged = nextActivePool.length !== state.activePool.length;
  const masteredMistakes = filterRecordByKeys(state.masteredMistakes, validIds);
  const quizSession = pruneQuizSession(
    state.quizSession,
    validIds,
    nextQuestionsById,
  );
  const memory = pruneMemorySection(state.memory, validIds);
  const prunedExam = state.exam ? pruneExamState(state.exam, validIds) : null;
  const examChanged =
    state.exam !== undefined &&
    prunedExam !== undefined &&
    !same(state.exam, prunedExam);

  if (
    !masteredIds &&
    !activePoolChanged &&
    !masteredMistakes &&
    !quizSession.changed &&
    !memory &&
    !examChanged
  ) {
    return state;
  }

  const next: StoredState = {
    ...state,
    masteredIds: masteredIds ?? state.masteredIds,
    activePool: activePoolChanged ? nextActivePool : state.activePool,
    ...(masteredMistakes ? { masteredMistakes } : {}),
    ...(memory ? { memory } : {}),
    ...(examChanged && prunedExam ? { exam: prunedExam } : {}),
  };

  if (quizSession.changed) {
    if (quizSession.value) {
      next.quizSession = quizSession.value;
    } else {
      delete next.quizSession;
    }
  }

  return next;
}

function formatPersistError(
  result: Exclude<UpdateBankQuestionsResult, { ok: true }>,
): string {
  appSound.play("action-failed");
  if (result.kind === "quota") {
    return "浏览器存储空间不足，无法导入新版本。";
  }
  if (result.kind === "invalid") {
    return result.errors.join("；");
  }
  return "未找到当前题库。";
}

/**
 * 应用已分析通过的新版本题库：可选先备份原题库为副本，再更新题目列表并清理被移除题目的本地进度。
 * 成功返回 `null`，失败返回错误文案。
 */
export async function applyBankVersionImport(params: {
  source: QuizSource;
  bankId: string;
  analysis: Extract<BankVersionAnalysis, { ok: true }>;
  noun: "题目" | "卡片";
  /** 导入前是否先调用 `duplicateBank` 将原题库（含进度）备份为「（副本）」 */
  backupOriginal?: boolean;
}): Promise<string | null> {
  const { source, bankId, analysis, noun, backupOriginal = false } = params;

  if (backupOriginal) {
    const dup = await source.duplicateBank(bankId);
    if (dup.kind !== "ok") {
      appSound.play("action-failed");
      if (dup.kind === "quota") {
        return "浏览器存储空间不足，无法备份原题库副本。";
      }
      return dup.errors.join("；");
    }
  }

  const persisted = source.updateBankQuestions(bankId, analysis.questions);
  if (!persisted.ok) {
    return formatPersistError(persisted);
  }

  const validIds = new Set(analysis.questions.map((q) => q.id));
  const nextQuestionsById = new Map(analysis.questions.map((q) => [q.id, q]));
  const currentState = loadStoredState(bankId);
  const prunedState = pruneRemovedQuestionIdsFromState(
    currentState,
    validIds,
    nextQuestionsById,
  );
  if (prunedState !== currentState) {
    saveState(bankId, prunedState);
    notifyStorageWrite(STORAGE_PREFIX_STATE + bankId);
  }

  appSound.play("data-imported");
  toastStore.show(
    "已导入新版本",
    `共 ${analysis.questions.length} 道${noun}（保留 ${analysis.kept.length} · 新增 ${analysis.added.length} · 移除 ${analysis.removed.length}）${backupOriginal ? "，已备份原题库副本。" : "。"}`,
    "success",
  );
  return null;
}
