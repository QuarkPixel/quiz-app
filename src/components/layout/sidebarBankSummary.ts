import { sanitizeBankSettings } from "@/bankSettings";
import { STORAGE_PREFIX_QUESTIONS } from "@/config";
import { IDLE_FLOW } from "@/features/memory/flow";
import {
  bankLearningProgressOf,
  reviewableCountOf,
  type MemoryQueryInput,
} from "@/features/memory/sessionQueries";
import {
  computeLearningSegments,
  type SegmentedProgress,
} from "@/features/quiz/learningProgress";
import type { BankSummary } from "@/source/types";
import { loadStoredState } from "@/store";
import type { BankMode, MemoryQuestion, Question } from "@/types";

export type SidebarModeFilter = "all" | BankMode;

export type BankSidebarBadge =
  | { mode: "memory"; dueCount: number; progress: SegmentedProgress }
  | {
      mode: "quiz";
      masteredCount: number;
      totalCount: number;
      progress: SegmentedProgress;
    };

const EMPTY_PROGRESS: SegmentedProgress = {
  done: 0,
  seen: 0,
  total: 0,
  segments: [],
};

const parsedQuestionsCache = new Map<
  string,
  { raw: string; questions: Question[] | MemoryQuestion[] }
>();

export function readBankQuestions(
  bankId: string,
): Question[] | MemoryQuestion[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX_QUESTIONS + bankId);
    if (!raw) {
      parsedQuestionsCache.delete(bankId);
      return null;
    }
    const cached = parsedQuestionsCache.get(bankId);
    if (cached && cached.raw === raw) {
      return cached.questions;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      parsedQuestionsCache.delete(bankId);
      return null;
    }
    const questions = parsed as Question[] | MemoryQuestion[];
    parsedQuestionsCache.set(bankId, { raw, questions });
    return questions;
  } catch {
    parsedQuestionsCache.delete(bankId);
    return null;
  }
}

/**
 * 计算侧边栏单条题库的轻量角标信息。
 *
 * 记忆模式直接复用 `reviewableCountOf`（内部基于 `reviewQueueTodayOf` 并扣减
 * 今日 `doneIds`），保证与记忆首页「待复习」计数使用同一套判据。
 */
export function getBankSidebarBadge(
  bank: BankSummary,
  now: number,
): BankSidebarBadge {
  const questions = readBankQuestions(bank.id);
  const storedState = loadStoredState(bank.id);

  if (bank.mode === "memory") {
    if (!questions) {
      return {
        mode: "memory",
        dueCount: 0,
        progress: EMPTY_PROGRESS,
      };
    }
    const input: MemoryQueryInput = {
      appState: {
        ...storedState,
        masteredMistakes: storedState.masteredMistakes ?? {},
        pendingIds: [],
      },
      flow: IDLE_FLOW,
      questions: questions as MemoryQuestion[],
      now,
      round: null,
      savedSessions: storedState.memory?.sessions,
    };
    return {
      mode: "memory",
      dueCount: reviewableCountOf(input),
      progress: bankLearningProgressOf(input),
    };
  }

  if (!questions) {
    return {
      mode: "quiz",
      masteredCount: 0,
      totalCount: bank.count,
      progress: EMPTY_PROGRESS,
    };
  }
  const quizQuestions = questions as Question[];
  const questionIds = new Set(quizQuestions.map((q) => q.id));
  const masteredSet = new Set(
    storedState.masteredIds.filter((id) => questionIds.has(id)),
  );
  const activeItems = storedState.activePool.filter(
    (item) => questionIds.has(item.id) && !masteredSet.has(item.id),
  );
  const runtimeLike = {
    activePool: activeItems,
    settings: sanitizeBankSettings(storedState.settings),
  };
  return {
    mode: "quiz",
    masteredCount: masteredSet.size,
    totalCount: quizQuestions.length,
    progress: {
      done: masteredSet.size,
      seen: activeItems.length,
      total: quizQuestions.length,
      segments: computeLearningSegments(quizQuestions, runtimeLike),
    },
  };
}

/** 按名称（不区分大小写）和模式筛选侧边栏题库列表。 */
export function filterSidebarBanks(
  banks: readonly BankSummary[],
  query: string,
  modeFilter: SidebarModeFilter,
): BankSummary[] {
  const normalizedQuery = query.trim().toLowerCase();
  return banks.filter((bank) => {
    if (modeFilter !== "all" && bank.mode !== modeFilter) return false;
    if (normalizedQuery.length > 0) {
      return bank.name.toLowerCase().includes(normalizedQuery);
    }
    return true;
  });
}
