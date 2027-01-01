import type { Question, QuizSessionState, RuntimeState } from "@/types";
import type { ShuffledOption } from "../types/types";
import { applyAnswer, fillActivePool } from "@/algorithm";
import { rebuildRuntimeState, shuffle } from "@/features/quiz";
import { nextRev } from "@/lib/rev";
import { ask, type QuizFlow } from "./quizFlow";

/** 为填空题准备与空位数量一致的空输入数组（非填空题保持长度为 1 的占位数组）。 */
export function emptyBlankInputs(question: Question | null): string[] {
  const answerCount =
    question?.type === "blank" && Array.isArray(question.answer)
      ? question.answer.length
      : 1;
  return Array(answerCount).fill("");
}

/** 把题目选项摊成可作答的形状（`originalIndex` 记它在题库里的原位置）。 */
export function buildShuffledOptions(question: Question): ShuffledOption[] {
  if (!question.options) return [];
  return shuffle(
    question.options.map((opt, idx) => ({ ...opt, originalIndex: idx })),
  );
}

/**
 * 按存下来的顺序还原选项。
 *
 * 顺序必须**原样还原**：答案页要标「你选了哪个」，顺序变了就等于换了一道题。
 * 题库改过（数量对不上 / 下标越界 / 重复）时返回 `null`，由调用方重新打乱。
 */
export function restoreShuffledOptions(
  question: Question,
  order: readonly number[],
): ShuffledOption[] | null {
  if (!question.options) return [];
  if (order.length !== question.options.length) return null;

  const restored: ShuffledOption[] = [];
  const seen = new Set<number>();
  for (const originalIndex of order) {
    const option = question.options[originalIndex];
    if (option === undefined || seen.has(originalIndex)) return null;
    seen.add(originalIndex);
    restored.push({ ...option, originalIndex });
  }
  return restored;
}

export interface RestoredQuizSession {
  flow: QuizFlow;
  lastAskedId: string;
  shuffledOptions: ShuffledOption[];
  selectedAnswers: number[];
  blankAnswerInputs: string[];
}

function hasNonEmptyBlankInput(inputs: readonly string[]): boolean {
  return inputs.some((value) => value.trim().length > 0);
}

/**
 * 校验落盘的 `QuizSessionState` 与当前题库里的 `Question` 是否结构兼容。
 *
 * 题库版本导入或原地编辑可能改变同 ID 题目的题型（如 `single` → `blank`）或选项数量，
 * 若仍按旧会话还原 `judged` / `retrying` 画面会导致选项越界或答案错位。
 */
export function isQuizSessionCompatibleWithQuestion(
  session: QuizSessionState,
  question: Question,
): boolean {
  if (question.type === "memory" || question.type === "subjective")
    return false;

  switch (session.phase) {
    case "retrying":
      return (
        question.type === "blank" &&
        session.optionOrder.length === 0 &&
        session.selectedAnswers.length === 0
      );

    case "judged": {
      switch (question.type) {
        case "single":
        case "multiple": {
          const optionCount = question.options?.length ?? 0;
          if (optionCount === 0) return false;
          if (restoreShuffledOptions(question, session.optionOrder) === null) {
            return false;
          }
          if (session.selectedAnswers.length === 0) return false;
          if (
            question.type === "single" &&
            session.selectedAnswers.length !== 1
          ) {
            return false;
          }
          return session.selectedAnswers.every(
            (idx) => Number.isInteger(idx) && idx >= 0 && idx < optionCount,
          );
        }
        case "judgment":
          return (
            session.optionOrder.length === 0 &&
            session.selectedAnswers.length === 1 &&
            (session.selectedAnswers[0] === 0 ||
              session.selectedAnswers[0] === 1)
          );
        case "blank": {
          if (
            session.optionOrder.length > 0 ||
            session.selectedAnswers.length > 0
          ) {
            return false;
          }
          const answerCount = Array.isArray(question.answer)
            ? question.answer.length
            : 1;
          return session.blankAnswerInputs.length === answerCount;
        }
      }
    }

    case "asking": {
      switch (question.type) {
        case "single":
        case "multiple":
          return !hasNonEmptyBlankInput(session.blankAnswerInputs);
        case "judgment":
          return (
            session.optionOrder.length === 0 &&
            !hasNonEmptyBlankInput(session.blankAnswerInputs)
          );
        case "blank":
          return (
            session.optionOrder.length === 0 &&
            session.selectedAnswers.length === 0
          );
      }
    }
  }
}

/**
 * 纯函数还原「屏上停在哪」。
 *
 * 返回 `null` 时由调用方正常出题（没有会话 / 那道题已经不在池子里 / 题库改过了）。
 */
export function resolveRestoredQuizSession(
  session: QuizSessionState | undefined,
  questions: readonly Question[],
  activePool: RuntimeState["activePool"],
): RestoredQuizSession | null {
  if (!session) return null;
  const inPool = activePool.some((item) => item.id === session.currentId);
  const question = questions.find((q) => q.id === session.currentId);
  if (!inPool || !question) return null;
  if (!isQuizSessionCompatibleWithQuestion(session, question)) return null;

  const restoredOptions = restoreShuffledOptions(question, session.optionOrder);
  const shuffledOptions = restoredOptions ?? buildShuffledOptions(question);
  const selectedAnswers =
    restoredOptions === null ? [] : [...session.selectedAnswers];
  const answerCount =
    question.type === "blank" && Array.isArray(question.answer)
      ? question.answer.length
      : 1;
  const blankAnswerInputs = Array.from(
    { length: answerCount },
    (_, idx) => session.blankAnswerInputs[idx] ?? "",
  );

  const flow: QuizFlow =
    session.phase === "judged"
      ? {
          kind: "judged",
          question,
          correct: session.correct === true,
          rewind: null,
          queued: [],
        }
      : session.phase === "retrying"
        ? {
            kind: "retrying",
            question,
            queued: [],
          }
        : ask(question);

  return {
    flow,
    lastAskedId: session.lastAskedId ?? session.currentId,
    shuffledOptions,
    selectedAnswers,
    blankAnswerInputs,
  };
}

/**
 * 将活动池中指定题目记为已展示（返回是否发生变更，避免与 `$state` proxy 做引用相等比较）。
 */
export function markQuestionShownInPool(
  state: RuntimeState,
  questionId: string,
): { state: RuntimeState; changed: boolean } {
  const itemIndex = state.activePool.findIndex(
    (item) => item.id === questionId,
  );
  const item = state.activePool[itemIndex];
  if (!item || item.hasBeenShown) return { state, changed: false };

  const activePool = [...state.activePool];
  activePool[itemIndex] = {
    ...item,
    hasBeenShown: true,
    rev: nextRev(item.rev ?? 0),
  };
  return { state: { ...state, activePool }, changed: true };
}

/**
 * 「视作正确」的纯状态重算：仅回滚目标题在提交前的池项状态并按答对重算，
 * 保留判分后用户对 `ui`、`settings`、`filterType`、其他题目掌握/重学与
 * `resetRev` 等做出的所有变更。
 */
export function rewindAnswerAndApplyCorrect(
  currentState: RuntimeState,
  rewindState: RuntimeState,
  questionId: string,
): RuntimeState {
  const prevItem = rewindState.activePool.find(
    (item) => item.id === questionId,
  );
  const currentIndex = currentState.activePool.findIndex(
    (item) => item.id === questionId,
  );
  if (!prevItem || currentIndex === -1) return currentState;

  const currentItem = currentState.activePool[currentIndex];
  const restoredPool = [...currentState.activePool];
  restoredPool[currentIndex] = {
    ...prevItem,
    rev: Math.max(prevItem.rev ?? 0, currentItem.rev ?? 0),
  };

  const baseState: RuntimeState = {
    ...currentState,
    currentRound: Math.max(
      rewindState.currentRound,
      currentState.currentRound - 1,
    ),
    activePool: restoredPool,
  };

  return applyAnswer(baseState, questionId, true);
}

function refreshQueued(
  queued: readonly Question[],
  questionsById: ReadonlyMap<string, Question>,
  activePoolIds: ReadonlySet<string>,
): Question[] {
  const refreshed: Question[] = [];
  for (const item of queued) {
    if (!activePoolIds.has(item.id)) continue;
    const latest = questionsById.get(item.id);
    if (latest) refreshed.push(latest);
  }
  return refreshed;
}

function sameQuestionList(
  prev: readonly Question[],
  next: readonly Question[],
): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    if (prev[i] !== next[i]) return false;
  }
  return true;
}

export type QuizBankUpdatePlan =
  | { kind: "select-next"; appState: RuntimeState }
  | { kind: "save-only"; appState: RuntimeState }
  | { kind: "update-flow"; appState: RuntimeState; flow: QuizFlow }
  | {
      kind: "reset-current";
      appState: RuntimeState;
      phase: "asking" | "retrying";
      question: Question;
      queued: readonly Question[];
      shuffledOptions: ShuffledOption[];
      blankAnswerInputs: string[];
    };

/**
 * 题库原地更新（增删改题 / 云同步拉取）后的纯状态收敛决策。
 */
export function reconcileQuizBankUpdate(
  questions: Question[],
  prevCurrent: Question | null,
  prevState: RuntimeState,
  flow: QuizFlow,
): QuizBankUpdatePlan {
  const appState = fillActivePool(
    rebuildRuntimeState(questions, prevState, prevState.filterType),
  );
  const questionsById = new Map(questions.map((q) => [q.id, q]));
  const activePoolIds = new Set(appState.activePool.map((item) => item.id));

  switch (flow.kind) {
    case "empty":
      return appState.activePool.length > 0
        ? { kind: "select-next", appState }
        : { kind: "save-only", appState };

    case "preview": {
      const refreshedQueued = refreshQueued(
        flow.queued,
        questionsById,
        activePoolIds,
      );
      if (refreshedQueued.length === 0) {
        return { kind: "select-next", appState };
      }
      return {
        kind: "update-flow",
        appState,
        flow: {
          kind: "preview",
          queued: refreshedQueued as [Question, ...Question[]],
        },
      };
    }

    case "judged": {
      const updated = questionsById.get(flow.question.id);
      if (!updated) {
        return { kind: "select-next", appState };
      }
      const refreshedQueued = refreshQueued(
        flow.queued,
        questionsById,
        activePoolIds,
      );
      const optionCountChanged =
        (updated.options?.length ?? 0) !== (flow.question.options?.length ?? 0);
      if (updated.type !== flow.question.type || optionCountChanged) {
        if (!activePoolIds.has(updated.id)) {
          return { kind: "select-next", appState };
        }
        return {
          kind: "reset-current",
          appState,
          phase: "asking",
          question: updated,
          queued: refreshedQueued,
          shuffledOptions: buildShuffledOptions(updated),
          blankAnswerInputs: emptyBlankInputs(updated),
        };
      }
      return {
        kind: "update-flow",
        appState,
        flow: {
          ...flow,
          question: updated,
          queued: refreshedQueued,
        },
      };
    }

    case "asking":
    case "retrying": {
      const target = prevCurrent ?? flow.question;
      const updated = questionsById.get(target.id);
      const stillInPool =
        updated !== undefined && activePoolIds.has(updated.id);

      if (!updated || !stillInPool) {
        return { kind: "select-next", appState };
      }

      const refreshedQueued = refreshQueued(
        flow.queued,
        questionsById,
        activePoolIds,
      );

      if (JSON.stringify(updated) !== JSON.stringify(target)) {
        const phase =
          flow.kind === "retrying" && updated.type === "blank"
            ? "retrying"
            : "asking";
        return {
          kind: "reset-current",
          appState,
          phase,
          question: updated,
          queued: refreshedQueued,
          shuffledOptions: buildShuffledOptions(updated),
          blankAnswerInputs: emptyBlankInputs(updated),
        };
      }

      if (!sameQuestionList(flow.queued, refreshedQueued)) {
        return {
          kind: "update-flow",
          appState,
          flow: {
            ...flow,
            question: updated,
            queued: refreshedQueued,
          },
        };
      }

      return { kind: "save-only", appState };
    }
  }
}
