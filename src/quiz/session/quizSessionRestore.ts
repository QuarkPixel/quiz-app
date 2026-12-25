import type { Question, QuizSessionState, RuntimeState } from "@/types";
import type { ShuffledOption } from "../types/types";
import { fillActivePool } from "@/algorithm";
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

  const shuffledOptions =
    restoreShuffledOptions(question, session.optionOrder) ??
    buildShuffledOptions(question);
  const selectedAnswers = [...session.selectedAnswers];
  const answerCount =
    question.type === "blank" && Array.isArray(question.answer)
      ? question.answer.length
      : 1;
  const blankAnswerInputs = Array.from(
    { length: Math.max(answerCount, session.blankAnswerInputs.length) },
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
      : session.phase === "retrying" && question.type === "blank"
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

export type QuizBankUpdatePlan =
  | { kind: "select-next"; appState: RuntimeState }
  | { kind: "save-only"; appState: RuntimeState }
  | {
      kind: "reset-current";
      appState: RuntimeState;
      question: Question;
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

  if (flow.kind === "empty") {
    return appState.activePool.length > 0
      ? { kind: "select-next", appState }
      : { kind: "save-only", appState };
  }

  const updated = prevCurrent
    ? questions.find((q) => q.id === prevCurrent.id)
    : undefined;
  const stillInPool =
    updated !== undefined &&
    appState.activePool.some((item) => item.id === updated.id);

  if (!updated || !stillInPool) {
    return { kind: "select-next", appState };
  }

  if (JSON.stringify(updated) !== JSON.stringify(prevCurrent)) {
    return {
      kind: "reset-current",
      appState,
      question: updated,
      shuffledOptions: buildShuffledOptions(updated),
      blankAnswerInputs: emptyBlankInputs(updated),
    };
  }

  return { kind: "save-only", appState };
}
