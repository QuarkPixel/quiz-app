/**
 * 纯本地页面状态持久化存储（`quiz_app_ui_state`）。
 *
 * 负责跨切库、跨刷新保留用户的页面状态，包括：
 * - 按题库：记忆模式子路由（`home | learn | review`）、视图内弹层（`closed | settings | overview`）、
 *   总览搜索词、筛选栏展开状态、筛选条件与排序方式；
 * - 全局：全局设置对话框开关、关于窗口开关、侧边栏展开态、侧边栏搜索词与模式筛选。
 *
 * 不变量：
 * 1. **绝不参与云同步**：独立于 `quiz_app_general` 与 `quiz_app_state_<id>`，
 *    不会改动任何同步哈希，也不会触发防抖上传。
 * 2. **读宽容、写容错**：JSON 损坏或枚举值过期时静默降级为缺省值；写入配额错误仅 warn 不抛。
 * 3. **删除题库时同步清理**：避免孤儿条目无限累积。
 */

import { STORAGE_KEY_UI_STATE } from "@/config/storage";
import { isRecord } from "@/lib/utils";
import type { RouteMode } from "@/features/routing/route";
import type {
  MemoryFilterState,
  MemoryLearningStatus,
  MemorySortKey,
  MemorySortState,
  SortDirection,
} from "@/features/memory/filters";
import type { ReviewFilterState } from "@/features/quiz/reviewFilters";
import type {
  Correctness,
  LearningStatus,
} from "@/features/quiz/questionClassification";
import type { Question } from "@/types";
import type { SidebarModeFilter } from "@/components/layout/sidebarBankSummary";

export type PersistedViewModal = "closed" | "settings" | "overview";

export interface PersistedQuizOverviewFilter {
  learning: LearningStatus[];
  correctness: Correctness[];
  types: Question["type"][];
}

export interface PersistedMemoryOverviewFilter {
  learning: MemoryLearningStatus[];
}

export interface BankUiPageState {
  routeMode?: RouteMode;
  modal?: PersistedViewModal;
  overviewSearch?: string;
  overviewFilterOpen?: boolean;
  quizOverviewFilter?: PersistedQuizOverviewFilter;
  memoryOverviewFilter?: PersistedMemoryOverviewFilter;
  memoryOverviewSort?: MemorySortState;
}

export interface GlobalUiPageState {
  globalSettingsOpen?: boolean;
  sidebarOpen?: boolean;
  sidebarSearch?: string;
  sidebarModeFilter?: SidebarModeFilter;
  aboutOpen?: boolean;
}

export interface PersistedUiState {
  banks: Record<string, BankUiPageState>;
  global: GlobalUiPageState;
}

const VALID_ROUTE_MODES = new Set<string>(["home", "learn", "review"]);
const VALID_MODALS = new Set<string>(["closed", "settings", "overview"]);
const VALID_MEMORY_STATUS = new Set<string>([
  "unlearned",
  "learning",
  "reviewing",
  "mastered",
]);
const VALID_MEMORY_SORT_KEYS = new Set<string>(["id", "nextDue", "mastery"]);
const VALID_SORT_DIRS = new Set<string>(["asc", "desc"]);
const VALID_QUIZ_LEARNING = new Set<string>(["unlearned", "learning", "mastered"]);
const VALID_CORRECTNESS = new Set<string>(["correct", "incorrect"]);
const VALID_QUESTION_TYPES = new Set<string>([
  "judgment",
  "single",
  "multiple",
  "blank",
  "memory",
]);
const VALID_SIDEBAR_MODES = new Set<string>(["all", "quiz", "memory"]);

function filterStringArray<T extends string>(
  raw: unknown,
  allowed: ReadonlySet<string>,
): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (const item of raw) {
    if (typeof item === "string" && allowed.has(item) && !out.includes(item as T)) {
      out.push(item as T);
    }
  }
  return out;
}

function normalizeBankUiState(raw: unknown): BankUiPageState | null {
  if (!isRecord(raw)) return null;
  const state: BankUiPageState = {};

  if (typeof raw.routeMode === "string" && VALID_ROUTE_MODES.has(raw.routeMode)) {
    state.routeMode = raw.routeMode as RouteMode;
  }
  if (typeof raw.modal === "string" && VALID_MODALS.has(raw.modal)) {
    state.modal = raw.modal as PersistedViewModal;
  }
  if (typeof raw.overviewSearch === "string") {
    state.overviewSearch = raw.overviewSearch;
  }
  if (typeof raw.overviewFilterOpen === "boolean") {
    state.overviewFilterOpen = raw.overviewFilterOpen;
  }
  if (isRecord(raw.quizOverviewFilter)) {
    state.quizOverviewFilter = {
      learning: filterStringArray<LearningStatus>(
        raw.quizOverviewFilter.learning,
        VALID_QUIZ_LEARNING,
      ),
      correctness: filterStringArray<Correctness>(
        raw.quizOverviewFilter.correctness,
        VALID_CORRECTNESS,
      ),
      types: filterStringArray<Question["type"]>(
        raw.quizOverviewFilter.types,
        VALID_QUESTION_TYPES,
      ),
    };
  }
  if (isRecord(raw.memoryOverviewFilter)) {
    state.memoryOverviewFilter = {
      learning: filterStringArray<MemoryLearningStatus>(
        raw.memoryOverviewFilter.learning,
        VALID_MEMORY_STATUS,
      ),
    };
  }
  if (
    isRecord(raw.memoryOverviewSort) &&
    typeof raw.memoryOverviewSort.key === "string" &&
    VALID_MEMORY_SORT_KEYS.has(raw.memoryOverviewSort.key) &&
    typeof raw.memoryOverviewSort.direction === "string" &&
    VALID_SORT_DIRS.has(raw.memoryOverviewSort.direction)
  ) {
    state.memoryOverviewSort = {
      key: raw.memoryOverviewSort.key as MemorySortKey,
      direction: raw.memoryOverviewSort.direction as SortDirection,
    };
  }

  return Object.keys(state).length > 0 ? state : null;
}

function normalizeGlobalUiState(raw: unknown): GlobalUiPageState {
  if (!isRecord(raw)) return {};
  const state: GlobalUiPageState = {};

  if (typeof raw.globalSettingsOpen === "boolean") {
    state.globalSettingsOpen = raw.globalSettingsOpen;
  }
  if (typeof raw.sidebarOpen === "boolean") {
    state.sidebarOpen = raw.sidebarOpen;
  }
  if (typeof raw.sidebarSearch === "string") {
    state.sidebarSearch = raw.sidebarSearch;
  }
  if (
    typeof raw.sidebarModeFilter === "string" &&
    VALID_SIDEBAR_MODES.has(raw.sidebarModeFilter)
  ) {
    state.sidebarModeFilter = raw.sidebarModeFilter as SidebarModeFilter;
  }
  if (typeof raw.aboutOpen === "boolean") {
    state.aboutOpen = raw.aboutOpen;
  }

  return state;
}

function emptyState(): PersistedUiState {
  return { banks: {}, global: {} };
}

function readFromStorage(): PersistedUiState {
  if (typeof localStorage === "undefined") return emptyState();
  try {
    const rawText = localStorage.getItem(STORAGE_KEY_UI_STATE);
    if (!rawText) return emptyState();
    const parsed: unknown = JSON.parse(rawText);
    if (!isRecord(parsed)) return emptyState();

    const banks: Record<string, BankUiPageState> = {};
    if (isRecord(parsed.banks)) {
      for (const [bankId, entry] of Object.entries(parsed.banks)) {
        const normalized = normalizeBankUiState(entry);
        if (normalized) banks[bankId] = normalized;
      }
    }

    return {
      banks,
      global: normalizeGlobalUiState(parsed.global),
    };
  } catch {
    return emptyState();
  }
}

function writeToStorage(state: PersistedUiState): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY_UI_STATE, JSON.stringify(state));
  } catch (e) {
    console.warn("Failed to persist UI state:", e);
  }
}

/** 序列化 / 反序列化刷题总览筛选条件的便捷工具。 */
export function serializeQuizFilter(
  filter: ReviewFilterState,
): PersistedQuizOverviewFilter {
  return {
    learning: [...filter.learning],
    correctness: [...filter.correctness],
    types: [...filter.types],
  };
}

export function deserializeQuizFilter(
  raw: PersistedQuizOverviewFilter | undefined,
): ReviewFilterState {
  return {
    learning: new Set(raw?.learning ?? []),
    correctness: new Set(raw?.correctness ?? []),
    types: new Set(raw?.types ?? []),
  };
}

/** 序列化 / 反序列化记忆总览筛选条件的便捷工具。 */
export function serializeMemoryFilter(
  filter: MemoryFilterState,
): PersistedMemoryOverviewFilter {
  return { learning: [...filter.learning] };
}

export function deserializeMemoryFilter(
  raw: PersistedMemoryOverviewFilter | undefined,
): MemoryFilterState {
  return { learning: new Set(raw?.learning ?? []) };
}

class UiStateStore {
  private cache: PersistedUiState | null = null;

  private ensureLoaded(): PersistedUiState {
    if (this.cache === null) {
      this.cache = readFromStorage();
    }
    return this.cache;
  }

  getBankState(bankId: string): BankUiPageState {
    return this.ensureLoaded().banks[bankId] ?? {};
  }

  updateBankState(bankId: string, patch: Partial<BankUiPageState>): void {
    if (!bankId) return;
    const state = this.ensureLoaded();
    const prev = state.banks[bankId] ?? {};
    const next: BankUiPageState = { ...prev, ...patch };
    const merged: PersistedUiState = {
      ...state,
      banks: { ...state.banks, [bankId]: next },
    };
    this.cache = merged;
    writeToStorage(merged);
  }

  removeBankState(bankId: string): void {
    const state = this.ensureLoaded();
    if (!(bankId in state.banks)) return;
    const nextBanks = { ...state.banks };
    delete nextBanks[bankId];
    const merged: PersistedUiState = { ...state, banks: nextBanks };
    this.cache = merged;
    writeToStorage(merged);
  }

  getGlobalState(): GlobalUiPageState {
    return this.ensureLoaded().global;
  }

  updateGlobalState(patch: Partial<GlobalUiPageState>): void {
    const state = this.ensureLoaded();
    const nextGlobal: GlobalUiPageState = { ...state.global, ...patch };
    const merged: PersistedUiState = { ...state, global: nextGlobal };
    this.cache = merged;
    writeToStorage(merged);
  }

  /** 清空内存缓存（测试隔离或整库清空后调用）。 */
  resetCache(): void {
    this.cache = null;
  }
}

export const uiStateStore = new UiStateStore();
