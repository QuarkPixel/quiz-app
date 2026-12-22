import { STORAGE_PREFIX_QUESTIONS } from "@/config";
import { IDLE_FLOW } from "@/features/memory/flow";
import {
  reviewableCountOf,
  type MemoryQueryInput,
} from "@/features/memory/sessionQueries";
import type { BankSummary } from "@/source/types";
import { loadStoredState } from "@/store";
import type { BankMode, MemoryQuestion, Question } from "@/types";

export type SidebarModeFilter = "all" | BankMode;

export type BankSidebarBadge =
  | { mode: "memory"; dueCount: number }
  | { mode: "quiz"; masteredCount: number; totalCount: number };

export function readBankQuestions(
  bankId: string,
): Question[] | MemoryQuestion[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX_QUESTIONS + bankId);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? (parsed as Question[] | MemoryQuestion[])
      : null;
  } catch {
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
    if (!questions) return { mode: "memory", dueCount: 0 };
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
    };
  }

  if (!questions) {
    return { mode: "quiz", masteredCount: 0, totalCount: bank.count };
  }
  const questionIds = new Set(questions.map((q) => q.id));
  const masteredCount = storedState.masteredIds.filter((id) =>
    questionIds.has(id),
  ).length;
  return {
    mode: "quiz",
    masteredCount,
    totalCount: questions.length,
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
