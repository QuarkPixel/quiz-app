import { STORAGE_PREFIX_STATE } from "@/config";
import { pruneRemovedQuestionIdsFromState } from "@/features/overview/bankVersionImport";
import {
  applyQuestionDelete,
  applyQuestionSave,
} from "@/features/overview/questionEditor";
import { toastStore } from "@/features/toast.svelte";
import { notifyStorageWrite } from "@/lib/storageBus";
import { appSound } from "@/sound";
import type { QuizSource, UpdateBankQuestionsResult } from "@/source/types";
import { loadStoredState, saveState } from "@/store";
import type {
  BankQuestion,
  ExamAttempt,
  ExamStoredState,
  MemoryLearningSession,
  MemoryReviewSession,
  MemoryStoredState,
  QuizSessionState,
  StoredState,
} from "@/types";

function replaceIdInArray(
  ids: readonly string[],
  oldId: string,
  newId: string,
): string[] | null {
  if (!ids.includes(oldId)) return null;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const mapped = id === oldId ? newId : id;
    if (!seen.has(mapped)) {
      seen.add(mapped);
      result.push(mapped);
    }
  }
  return result;
}

function replaceIdKeyInRecord<V>(
  record: Record<string, V>,
  oldId: string,
  newId: string,
): Record<string, V> | null {
  if (!Object.prototype.hasOwnProperty.call(record, oldId)) return null;
  const result: Record<string, V> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === oldId) {
      if (!Object.prototype.hasOwnProperty.call(record, newId)) {
        result[newId] = value;
      }
    } else {
      result[key] = value;
    }
  }
  return result;
}

function migrateQuizSession(
  session: QuizSessionState | undefined,
  oldId: string,
  newId: string,
): QuizSessionState | null {
  if (!session) return null;
  const nextCurrentId = session.currentId === oldId ? newId : session.currentId;
  const nextLastAskedId =
    session.lastAskedId === oldId ? newId : session.lastAskedId;
  if (
    nextCurrentId === session.currentId &&
    nextLastAskedId === session.lastAskedId
  ) {
    return null;
  }
  return {
    ...session,
    currentId: nextCurrentId,
    ...(session.lastAskedId !== undefined
      ? { lastAskedId: nextLastAskedId }
      : {}),
  };
}

/**
 * 编译期穷尽护栏：新增 `MemoryLearningSession` / `MemoryReviewSession` 字段时，
 * 必须在此显式声明改题号时是否需要迁移（避免漏迁 `penalties` 等按题号索引的字段）。
 */
type IdMigrationFieldKind =
  "id" | "id-array" | "id-record" | "nested" | "scalar";

const _LEARNING_SESSION_MIGRATION_GUARD = {
  id: "scalar",
  day: "scalar",
  round: "nested",
  queue: "id-array",
  currentId: "id",
  answered: "scalar",
  rev: "scalar",
} as const satisfies Record<keyof MemoryLearningSession, IdMigrationFieldKind>;

const _REVIEW_SESSION_MIGRATION_GUARD = {
  day: "scalar",
  queue: "id-array",
  currentId: "id",
  answered: "scalar",
  doneIds: "id-array",
  touchedIds: "id-array",
  failed: "id-array",
  streaks: "id-record",
  targets: "id-record",
  penalties: "id-record",
  rev: "scalar",
} as const satisfies Record<keyof MemoryReviewSession, IdMigrationFieldKind>;

const _EXAM_ATTEMPT_MIGRATION_GUARD = {
  id: "scalar",
  startedAt: "scalar",
  submittedAt: "scalar",
  finishedAt: "scalar",
  config: "scalar",
  answers: "id-record",
  markedIds: "id-array",
  highlights: "id-record",
  grades: "id-record",
  currentId: "id",
  timeUpPrompted: "scalar",
  elapsedMs: "scalar",
} as const satisfies Record<keyof ExamAttempt, IdMigrationFieldKind>;

void _LEARNING_SESSION_MIGRATION_GUARD;
void _REVIEW_SESSION_MIGRATION_GUARD;
void _EXAM_ATTEMPT_MIGRATION_GUARD;

function migrateMemoryLearningSession(
  session: MemoryLearningSession | undefined,
  oldId: string,
  newId: string,
): MemoryLearningSession | null {
  if (!session) return null;
  const cardIds = replaceIdInArray(session.round.cardIds, oldId, newId);
  const masteredIds = replaceIdInArray(session.round.masteredIds, oldId, newId);
  const queue = replaceIdInArray(session.queue, oldId, newId);
  const nextCurrentId = session.currentId === oldId ? newId : session.currentId;
  const currentChanged = nextCurrentId !== session.currentId;

  if (!cardIds && !masteredIds && !queue && !currentChanged) return null;

  return {
    ...session,
    round:
      cardIds || masteredIds
        ? {
            ...session.round,
            cardIds: cardIds ?? session.round.cardIds,
            masteredIds: masteredIds ?? session.round.masteredIds,
          }
        : session.round,
    queue: queue ?? session.queue,
    currentId: nextCurrentId,
  };
}

function migrateMemoryReviewSession(
  session: MemoryReviewSession | undefined,
  oldId: string,
  newId: string,
): MemoryReviewSession | null {
  if (!session) return null;
  const queue = replaceIdInArray(session.queue, oldId, newId);
  const doneIds = replaceIdInArray(session.doneIds, oldId, newId);
  const touchedIds = replaceIdInArray(session.touchedIds, oldId, newId);
  const failed = replaceIdInArray(session.failed, oldId, newId);
  const streaks = replaceIdKeyInRecord(session.streaks, oldId, newId);
  const targets = replaceIdKeyInRecord(session.targets, oldId, newId);
  const penalties = session.penalties
    ? replaceIdKeyInRecord(session.penalties, oldId, newId)
    : null;
  const nextCurrentId = session.currentId === oldId ? newId : session.currentId;
  const currentChanged = nextCurrentId !== session.currentId;

  if (
    !queue &&
    !doneIds &&
    !touchedIds &&
    !failed &&
    !streaks &&
    !targets &&
    !penalties &&
    !currentChanged
  ) {
    return null;
  }

  return {
    ...session,
    queue: queue ?? session.queue,
    currentId: nextCurrentId,
    doneIds: doneIds ?? session.doneIds,
    touchedIds: touchedIds ?? session.touchedIds,
    failed: failed ?? session.failed,
    streaks: streaks ?? session.streaks,
    targets: targets ?? session.targets,
    ...(penalties
      ? { penalties }
      : session.penalties
        ? { penalties: session.penalties }
        : {}),
  };
}

function migrateMemorySection(
  memory: MemoryStoredState | undefined,
  oldId: string,
  newId: string,
): MemoryStoredState | null {
  if (!memory) return null;
  const progress = replaceIdKeyInRecord(memory.progress, oldId, newId);
  const learning = migrateMemoryLearningSession(
    memory.sessions?.learning,
    oldId,
    newId,
  );
  const review = migrateMemoryReviewSession(
    memory.sessions?.review,
    oldId,
    newId,
  );

  if (!progress && !learning && !review) return null;

  return {
    ...memory,
    progress: progress ?? memory.progress,
    sessions:
      memory.sessions && (learning || review)
        ? {
            ...memory.sessions,
            ...(learning ? { learning } : {}),
            ...(review ? { review } : {}),
          }
        : memory.sessions,
  };
}

function migrateExamAttempt(
  attempt: ExamAttempt,
  oldId: string,
  newId: string,
): ExamAttempt | null {
  const answers = replaceIdKeyInRecord(attempt.answers, oldId, newId);
  const markedIds = replaceIdInArray(attempt.markedIds, oldId, newId);
  const highlights = replaceIdKeyInRecord(attempt.highlights, oldId, newId);
  const grades = replaceIdKeyInRecord(attempt.grades, oldId, newId);
  const nextCurrentId = attempt.currentId === oldId ? newId : attempt.currentId;
  const currentChanged = nextCurrentId !== attempt.currentId;

  if (!answers && !markedIds && !highlights && !grades && !currentChanged) {
    return null;
  }

  return {
    ...attempt,
    answers: answers ?? attempt.answers,
    markedIds: markedIds ?? attempt.markedIds,
    highlights: highlights ?? attempt.highlights,
    grades: grades ?? attempt.grades,
    currentId: nextCurrentId,
  };
}

function migrateExamSection(
  exam: ExamStoredState | undefined,
  oldId: string,
  newId: string,
): ExamStoredState | null {
  if (!exam) return null;
  const activeAttempt = exam.activeAttempt
    ? migrateExamAttempt(exam.activeAttempt, oldId, newId)
    : null;
  let recordsChanged = false;
  const records = exam.records.map((record) => {
    const migrated = migrateExamAttempt(record, oldId, newId);
    if (migrated) {
      recordsChanged = true;
      return migrated;
    }
    return record;
  });

  if (!activeAttempt && !recordsChanged) return null;

  return {
    ...exam,
    ...(activeAttempt
      ? { activeAttempt }
      : exam.activeAttempt
        ? { activeAttempt: exam.activeAttempt }
        : {}),
    records: recordsChanged ? records : exam.records,
  };
}

/**
 * 在编辑已有题目/卡片的编号时，同步迁移 `StoredState` 中所有按题目 ID 索引的进度与会话字段。
 * 纯函数，不修改入参；若无需变更则原样返回 `state`。
 */
export function migrateQuestionIdInState(
  state: StoredState,
  oldId: string,
  newId: string,
): StoredState {
  if (oldId === newId) return state;

  const masteredIds = replaceIdInArray(state.masteredIds, oldId, newId);
  const activePoolChanged = state.activePool.some((item) => item.id === oldId);
  const activePool = activePoolChanged
    ? state.activePool.map((item) =>
        item.id === oldId ? { ...item, id: newId } : item,
      )
    : null;
  const masteredMistakes = state.masteredMistakes
    ? replaceIdKeyInRecord(state.masteredMistakes, oldId, newId)
    : null;
  const quizSession = migrateQuizSession(state.quizSession, oldId, newId);
  const memory = migrateMemorySection(state.memory, oldId, newId);
  const exam = migrateExamSection(state.exam, oldId, newId);

  if (
    !masteredIds &&
    !activePool &&
    !masteredMistakes &&
    !quizSession &&
    !memory &&
    !exam
  ) {
    return state;
  }

  return {
    ...state,
    masteredIds: masteredIds ?? state.masteredIds,
    activePool: activePool ?? state.activePool,
    ...(masteredMistakes ? { masteredMistakes } : {}),
    ...(quizSession ? { quizSession } : {}),
    ...(memory ? { memory } : {}),
    ...(exam ? { exam } : {}),
  };
}

function formatPersistError(
  result: Exclude<UpdateBankQuestionsResult, { ok: true }>,
  actionLabel: string,
): string {
  appSound.play("action-failed");
  if (result.kind === "quota") {
    return `浏览器存储空间不足，无法${actionLabel}。`;
  }
  if (result.kind === "invalid") {
    return result.errors.join("；");
  }
  return "未找到当前题库。";
}

/**
 * 在总览中新增或编辑题目/卡片，并统一处理持久化、音效与 Toast 提示。
 * 成功返回 `null`，失败返回错误信息字符串。
 */
export function saveOverviewQuestion<T extends BankQuestion>(params: {
  source: QuizSource;
  bankId: string;
  questions: readonly T[];
  originalId: string | null;
  next: T;
  noun: "题目" | "卡片";
  /** 静默成功音效（当调用方紧接着会播结果音时使用，避免叠音） */
  silentSound?: boolean;
}): string | null {
  const { source, bankId, questions, originalId, next, noun, silentSound } =
    params;
  const mutated = applyQuestionSave(questions, originalId, next);
  if (!mutated.ok) return mutated.error;

  const persisted = source.updateBankQuestions(bankId, mutated.questions);
  if (!persisted.ok) return formatPersistError(persisted, "保存");

  if (originalId !== null && originalId !== next.id) {
    const currentState = loadStoredState(bankId);
    const migratedState = migrateQuestionIdInState(
      currentState,
      originalId,
      next.id,
    );
    if (migratedState !== currentState) {
      saveState(bankId, migratedState);
      notifyStorageWrite(STORAGE_PREFIX_STATE + bankId);
    }
  }

  if (!silentSound) appSound.play("bank-renamed");
  toastStore.show(
    originalId === null ? `已添加${noun}` : "已保存修改",
    `${noun} ${next.id} 已更新。`,
    "success",
  );
  return null;
}

function pruneDeletedQuestionsState(
  bankId: string,
  remainingQuestions: readonly { id: string }[],
): void {
  const validIds = new Set(remainingQuestions.map((q) => q.id));
  const currentState = loadStoredState(bankId);
  const prunedState = pruneRemovedQuestionIdsFromState(currentState, validIds);
  if (prunedState !== currentState) {
    saveState(bankId, prunedState);
    notifyStorageWrite(STORAGE_PREFIX_STATE + bankId);
  }
}

/**
 * 在总览中删除题目/卡片，并统一处理持久化、音效与 Toast 提示。
 * 成功返回 `null`，失败返回错误信息字符串。
 */
export function deleteOverviewQuestion<T extends BankQuestion>(params: {
  source: QuizSource;
  bankId: string;
  questions: readonly T[];
  id: string;
  noun: "题目" | "卡片";
}): string | null {
  const { source, bankId, questions, id, noun } = params;
  const mutated = applyQuestionDelete(questions, id);
  if (!mutated.ok) return mutated.error;

  const persisted = source.updateBankQuestions(bankId, mutated.questions);
  if (!persisted.ok) return formatPersistError(persisted, "删除");

  pruneDeletedQuestionsState(bankId, mutated.questions);
  appSound.play("bank-deleted");
  toastStore.show(`已删除${noun}`, `${noun} ${id} 已从题库移除。`, "success");
  return null;
}

/**
 * 在总览中批量删除题目/卡片（至少保留 1 道），并统一处理持久化、音效与 Toast 提示。
 * 成功返回 `null`，失败返回错误信息字符串。
 */
export function deleteOverviewQuestions<T extends BankQuestion>(params: {
  source: QuizSource;
  bankId: string;
  questions: readonly T[];
  ids: readonly string[];
  noun: "题目" | "卡片";
}): string | null {
  const { source, bankId, questions, ids, noun } = params;
  const targetIds = new Set(ids);
  if (targetIds.size === 0) return null;

  const remaining = questions.filter((q) => !targetIds.has(q.id));
  const deletedCount = questions.length - remaining.length;
  if (deletedCount === 0) {
    const message = `未找到要删除的${noun}。`;
    appSound.play("action-failed");
    toastStore.show(`无法删除${noun}`, message, "destructive");
    return message;
  }

  if (remaining.length < 1) {
    const message = `题库至少需要保留一道${noun}。`;
    appSound.play("action-failed");
    toastStore.show(`无法删除${noun}`, message, "destructive");
    return message;
  }

  const persisted = source.updateBankQuestions(bankId, remaining);
  if (!persisted.ok) {
    const message = formatPersistError(persisted, "删除");
    toastStore.show(`无法删除${noun}`, message, "destructive");
    return message;
  }

  pruneDeletedQuestionsState(bankId, remaining);
  appSound.play("bank-deleted");
  toastStore.show(
    `已删除 ${deletedCount} 道${noun}`,
    `已从题库移除选中的${noun}。`,
    "success",
  );
  return null;
}
