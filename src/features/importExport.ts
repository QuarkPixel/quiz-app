/**
 * 进度导入/导出门面模块（按需懒加载）。
 *
 * - **导出（`exportProgress`）**：将长期学习进度（剥离短周期 `quizSession` / `memory.sessions`）
 *   封装为版本化对象 `ProgressEnvelopePayload`，经共享原语 `src/lib/compressedEnvelope.ts`
 *   输出 `{ "v": 2, "d": "<base64url(deflateRaw(json))>" }`；
 * - **导入（`importProgress`）**：双路径识别——
 *   1. 新格式版本化压缩信封（`kind: "quiz-app-progress"`）；
 *   2. 历史紧凑数组格式 `{16字符hash}.{base64url(deflateRaw(compactArray))}`，
 *      委托只读兼容层 `src/features/migrations/progress/`（v4–v10）解码。
 */

import { sanitizeBankSettings } from "@/bankSettings";
import {
  COMPRESSED_ENVELOPE_VERSION,
  PROGRESS_ENVELOPE_KIND,
  decodeEnvelopeResult,
  encodeEnvelope,
} from "@/lib/compressedEnvelope";
import { fromBase64url, inflateRaw } from "@/lib/compression";
import { isContentHash } from "@/lib/hash";
import { isRecord } from "@/lib/utils";
import {
  createEmptyExamStoredState,
  normalizeExamState,
  pruneExamState,
} from "@/features/exam/state";
import { normalizeDayKey } from "@/features/memory/day";
import {
  MAX_DUE_TIMESTAMP,
  normalizeMemoryProgress,
} from "@/features/memory/normalize";
import {
  createDefaultMemorySettings,
  sanitizeMemorySettings,
} from "@/features/memory/settings";
import { BANK_MODES, isBankMode } from "@/quiz/modes";
import {
  LATEST_PROGRESS_FORMAT_VERSION,
  MIN_SUPPORTED_PROGRESS_FORMAT_VERSION,
  PROGRESS_FORMAT_DECODERS,
  PROGRESS_FORMAT_VERSION_ORDER_OK,
  decodeProgressCompact,
  validateProgressFormatDecoders,
  type ImportProgressOptions,
  type ProgressDecodeContext,
  type ProgressFormatDecoder,
  type ProgressQuestion,
} from "@/features/migrations/progress";
import {
  buildQuestionIndex,
  getExportedMasteredIds,
  requireNonNegativeInteger,
  requireQuestionIndex,
  requireTimestamp,
} from "@/features/migrations/progress/primitives";
import type {
  ActivePoolItem,
  BankMode,
  BankSettings,
  DayKey,
  ExamStoredState,
  MemoryBankSettings,
  MemoryProgress,
  MemoryProgressMap,
  MemoryStoredState,
  QuestionType,
  StoredState,
  UiPreferences,
} from "@/types";

export {
  LATEST_PROGRESS_FORMAT_VERSION,
  MIN_SUPPORTED_PROGRESS_FORMAT_VERSION,
  PROGRESS_FORMAT_DECODERS,
  PROGRESS_FORMAT_VERSION_ORDER_OK,
  validateProgressFormatDecoders,
  type ImportProgressOptions,
  type ProgressDecodeContext,
  type ProgressFormatDecoder,
  type ProgressQuestion,
};

export { PROGRESS_ENVELOPE_KIND };
/** 进度压缩信封内载荷结构版本号。 */
export const PROGRESS_ENVELOPE_VERSION = 1;

interface ProgressEnvelopeBase {
  kind: typeof PROGRESS_ENVELOPE_KIND;
  version: typeof PROGRESS_ENVELOPE_VERSION;
  hash: string;
}

export interface QuizProgressPayload {
  masteredIds: string[];
  masteredMistakes: Record<string, boolean>;
  activePool: ActivePoolItem[];
  currentRound: number;
  filterType: QuestionType | "all";
  settings: BankSettings;
  ui: UiPreferences;
}

export interface MemoryProgressPayload {
  currentRound: number;
  settings: BankSettings;
  ui: UiPreferences;
  memory: {
    progress: MemoryProgressMap;
    settings: MemoryBankSettings;
    learnedDay?: DayKey;
  };
}

export interface ExamProgressPayload {
  currentRound: number;
  settings: BankSettings;
  ui: UiPreferences;
  exam: ExamStoredState;
}

export type ProgressEnvelopePayload =
  | (ProgressEnvelopeBase & {
      mode: "quiz";
      state: QuizProgressPayload;
    })
  | (ProgressEnvelopeBase & {
      mode: "memory";
      state: MemoryProgressPayload;
    })
  | (ProgressEnvelopeBase & {
      mode: "exam";
      state: ExamProgressPayload;
    });

const VALID_FILTER_TYPES = new Set<string>([
  "all",
  "single",
  "multiple",
  "judgment",
  "blank",
]);

function assertHashMatch(
  importedHash: string,
  expectedHash: string,
  verifyHash?: boolean,
): void {
  if (verifyHash && importedHash !== expectedHash) {
    throw new Error(
      `题库内容不匹配，无法导入进度。\n当前题库哈希：${expectedHash}\n进度文件哈希：${importedHash}\n请确认该进度文件是由相同题库导出的。`,
    );
  }
}

function assertExpectedMode(
  expectedMode: BankMode | undefined,
  actualMode: BankMode,
): void {
  if (expectedMode !== undefined && actualMode !== expectedMode) {
    throw new Error(
      `该进度备份属于${BANK_MODES[actualMode].label}，无法导入到${BANK_MODES[expectedMode].label}题库。`,
    );
  }
}

function stripExamActiveAttempt(exam: ExamStoredState): ExamStoredState {
  const { activeAttempt: _activeAttempt, ...durableExam } = exam;
  return durableExam;
}

function buildExamEnvelopePayload(
  state: StoredState,
  exam: ExamStoredState,
  hash: string,
): ProgressEnvelopePayload {
  return {
    kind: PROGRESS_ENVELOPE_KIND,
    version: PROGRESS_ENVELOPE_VERSION,
    hash,
    mode: "exam",
    state: {
      currentRound: state.currentRound,
      settings: sanitizeBankSettings(state.settings),
      ui: {
        progressFocused: state.ui.progressFocused,
        showPool: state.ui.showPool,
      },
      exam: stripExamActiveAttempt(exam),
    },
  };
}

function buildMemoryEnvelopePayload(
  state: StoredState,
  memory: MemoryStoredState,
  hash: string,
  idToIndex: Map<string, number>,
): ProgressEnvelopePayload {
  const settings = sanitizeMemorySettings(memory.settings);
  const progress: MemoryProgressMap = {};

  for (const [id, item] of Object.entries(memory.progress)) {
    if (!idToIndex.has(id)) {
      throw new Error(
        `导出失败：进度里有题库中不存在的题目 id（${id}）。` +
          `请确认这份进度属于当前题库（题库题目改动过就会对不上）。`,
      );
    }
    const { rev: _rev, ...withoutRev } = item;
    progress[id] = withoutRev;
  }

  return {
    kind: PROGRESS_ENVELOPE_KIND,
    version: PROGRESS_ENVELOPE_VERSION,
    hash,
    mode: "memory",
    state: {
      currentRound: state.currentRound,
      settings: sanitizeBankSettings(state.settings),
      ui: {
        progressFocused: state.ui.progressFocused,
        showPool: state.ui.showPool,
      },
      memory: {
        progress,
        settings,
        ...(memory.learnedDay !== undefined
          ? { learnedDay: memory.learnedDay }
          : {}),
      },
    },
  };
}

function buildQuizEnvelopePayload(
  state: StoredState,
  hash: string,
  ids: readonly string[],
  idToIndex: Map<string, number>,
): ProgressEnvelopePayload {
  const exportedMasteredIds = getExportedMasteredIds(state, ids, idToIndex);
  const masteredMistakes: Record<string, boolean> = {};
  for (const id of exportedMasteredIds) {
    if (state.masteredMistakes?.[id] === true) {
      masteredMistakes[id] = true;
    }
  }

  const activePool: ActivePoolItem[] = state.activePool.map((item) => {
    requireQuestionIndex(item.id, idToIndex);
    return {
      id: item.id,
      consecutiveCorrect: item.consecutiveCorrect,
      hasEverMistaken: item.hasEverMistaken,
      hasBeenShown: item.hasBeenShown,
      lastSelectedRound: item.lastSelectedRound,
    };
  });

  return {
    kind: PROGRESS_ENVELOPE_KIND,
    version: PROGRESS_ENVELOPE_VERSION,
    hash,
    mode: "quiz",
    state: {
      masteredIds: exportedMasteredIds,
      masteredMistakes,
      activePool,
      currentRound: state.currentRound,
      filterType: VALID_FILTER_TYPES.has(state.filterType)
        ? state.filterType
        : "all",
      settings: sanitizeBankSettings(state.settings),
      ui: {
        progressFocused: state.ui.progressFocused,
        showPool: state.ui.showPool,
      },
    },
  };
}

function decodeUiPreferences(raw: unknown): UiPreferences {
  if (
    !isRecord(raw) ||
    typeof raw.progressFocused !== "boolean" ||
    typeof raw.showPool !== "boolean"
  ) {
    throw new Error("数据格式无效：UI 偏好格式错误。");
  }
  return {
    progressFocused: raw.progressFocused,
    showPool: raw.showPool,
  };
}

function decodeMasteredIds(
  raw: unknown,
  questionIds: readonly string[],
  idSet: ReadonlySet<string>,
): string[] {
  if (!Array.isArray(raw)) {
    throw new Error("数据格式无效：已掌握题目列表格式错误。");
  }
  const seen = new Set<string>();
  for (const id of raw) {
    if (typeof id !== "string" || !idSet.has(id)) {
      throw new Error("数据格式无效：已掌握题目 id 不存在。");
    }
    seen.add(id);
  }
  return questionIds.filter((id) => seen.has(id));
}

function decodeActivePool(
  raw: unknown,
  idSet: ReadonlySet<string>,
): ActivePoolItem[] {
  if (!Array.isArray(raw)) {
    throw new Error("数据格式无效：活动池格式错误。");
  }
  const seen = new Set<string>();
  return raw.map((item) => {
    if (!isRecord(item) || typeof item.id !== "string") {
      throw new Error("数据格式无效：活动池条目格式错误。");
    }
    if (!idSet.has(item.id)) {
      throw new Error("数据格式无效：活动池题目 id 不存在。");
    }
    if (seen.has(item.id)) {
      throw new Error("数据格式无效：活动池存在重复题目 id。");
    }
    seen.add(item.id);
    if (
      typeof item.hasEverMistaken !== "boolean" ||
      typeof item.hasBeenShown !== "boolean"
    ) {
      throw new Error("数据格式无效：活动池标记格式错误。");
    }
    return {
      id: item.id,
      consecutiveCorrect: requireNonNegativeInteger(
        item.consecutiveCorrect,
        "数据格式无效：活动池连续答对次数格式错误。",
      ),
      hasEverMistaken: item.hasEverMistaken,
      hasBeenShown: item.hasBeenShown,
      lastSelectedRound: requireNonNegativeInteger(
        item.lastSelectedRound,
        "数据格式无效：活动池轮次格式错误。",
      ),
    };
  });
}

function decodeMemoryProgressMap(
  raw: unknown,
  idSet: ReadonlySet<string>,
): MemoryProgressMap {
  if (!isRecord(raw)) {
    throw new Error("数据格式无效：记忆模式进度格式错误。");
  }
  const progress: MemoryProgressMap = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!idSet.has(id)) {
      throw new Error("数据格式无效：记忆模式题目 id 不存在。");
    }
    if (!isRecord(value)) {
      throw new Error("数据格式无效：记忆模式进度条目格式错误。");
    }
    const state = value.state;
    if (state !== "learning" && state !== "reviewing" && state !== "mastered") {
      throw new Error("数据格式无效：记忆模式状态不支持。");
    }
    const item: MemoryProgress = {
      state,
      level: requireNonNegativeInteger(
        value.level,
        "数据格式无效：记忆模式复习等级格式错误。",
      ),
      streak: requireNonNegativeInteger(
        value.streak,
        "数据格式无效：记忆模式连对次数格式错误。",
      ),
      nextDue: requireTimestamp(
        value.nextDue,
        "数据格式无效：记忆模式到期时间格式错误。",
      ),
      lapses: requireNonNegativeInteger(
        value.lapses,
        "数据格式无效：记忆模式错误次数格式错误。",
      ),
    };
    if (value.fuzzy !== undefined) {
      if (typeof value.fuzzy !== "boolean") {
        throw new Error("数据格式无效：记忆模式模糊标记格式错误。");
      }
      if (value.fuzzy) item.fuzzy = true;
    }
    if (value.stability !== undefined) {
      if (
        typeof value.stability !== "number" ||
        !Number.isFinite(value.stability) ||
        value.stability <= 0
      ) {
        throw new Error("数据格式无效：记忆模式稳定性格式错误。");
      }
      item.stability = value.stability;
    }
    if (value.difficulty !== undefined) {
      if (
        typeof value.difficulty !== "number" ||
        !Number.isFinite(value.difficulty) ||
        value.difficulty < 1 ||
        value.difficulty > 10
      ) {
        throw new Error("数据格式无效：记忆模式难度格式错误。");
      }
      item.difficulty = value.difficulty;
    }
    if (value.lastReview !== undefined) {
      if (
        typeof value.lastReview !== "number" ||
        !Number.isSafeInteger(value.lastReview) ||
        value.lastReview < 0 ||
        value.lastReview > MAX_DUE_TIMESTAMP
      ) {
        throw new Error("数据格式无效：记忆模式最近复习时间格式错误。");
      }
      item.lastReview = value.lastReview;
    }

    const normalized = normalizeMemoryProgress(item);
    if (normalized) {
      const { rev: _rev, ...withoutRev } = normalized;
      progress[id] = withoutRev;
    }
  }
  return progress;
}

function decodeProgressEnvelopePayload(
  raw: unknown,
  expectedHash: string,
  questionIds: readonly string[],
  idSet: ReadonlySet<string>,
  options: ImportProgressOptions,
): StoredState {
  if (!isRecord(raw) || raw.kind !== PROGRESS_ENVELOPE_KIND) {
    throw new Error("数据格式无效：不是有效的进度备份信封。");
  }
  if (
    typeof raw.version !== "number" ||
    !Number.isInteger(raw.version) ||
    raw.version !== PROGRESS_ENVELOPE_VERSION
  ) {
    throw new Error("数据格式无效：进度格式版本不支持。");
  }
  if (!isContentHash(raw.hash)) {
    throw new Error("数据格式无效：题库内容哈希格式错误。");
  }
  if (!isBankMode(raw.mode)) {
    throw new Error("数据格式无效：题库模式不支持。");
  }
  if (!isRecord(raw.state)) {
    throw new Error("数据格式无效：结构不符合预期。");
  }

  assertHashMatch(raw.hash, expectedHash, options.verifyHash);
  assertExpectedMode(options.expectedMode, raw.mode);

  const stateRaw = raw.state;
  const currentRound = requireNonNegativeInteger(
    stateRaw.currentRound,
    "数据格式无效：当前轮次格式错误。",
  );
  const settings = sanitizeBankSettings(stateRaw.settings);
  const ui = decodeUiPreferences(stateRaw.ui);

  if (raw.mode === "memory") {
    if (!isRecord(stateRaw.memory)) {
      throw new Error("数据格式无效：记忆模式进度格式错误。");
    }
    const progress = decodeMemoryProgressMap(stateRaw.memory.progress, idSet);
    const memorySettings = sanitizeMemorySettings(stateRaw.memory.settings);
    const learnedDay = normalizeDayKey(stateRaw.memory.learnedDay);

    return {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound,
      filterType: "all",
      settings,
      ui,
      memory: {
        progress,
        settings: memorySettings,
        ...(learnedDay !== undefined ? { learnedDay } : {}),
      },
    };
  }

  if (raw.mode === "exam") {
    const normalized = normalizeExamState(stateRaw.exam);
    if (!normalized) {
      throw new Error("数据格式无效：考试模式进度格式错误。");
    }
    const exam =
      pruneExamState(stripExamActiveAttempt(normalized), idSet) ??
      createEmptyExamStoredState();
    return {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound,
      filterType: "all",
      settings,
      ui,
      exam,
    };
  }

  const masteredIds = decodeMasteredIds(
    stateRaw.masteredIds,
    questionIds,
    idSet,
  );
  const masteredSet = new Set(masteredIds);
  const masteredMistakes: Record<string, boolean> = {};
  if (isRecord(stateRaw.masteredMistakes)) {
    for (const [id, flagged] of Object.entries(stateRaw.masteredMistakes)) {
      if (flagged === true && masteredSet.has(id)) {
        masteredMistakes[id] = true;
      }
    }
  }
  const activePool = decodeActivePool(stateRaw.activePool, idSet);
  const filterType: QuestionType | "all" =
    typeof stateRaw.filterType === "string" &&
    VALID_FILTER_TYPES.has(stateRaw.filterType)
      ? (stateRaw.filterType as QuestionType | "all")
      : "all";

  return {
    masteredIds,
    masteredMistakes,
    activePool,
    currentRound,
    filterType,
    settings,
    ui,
  };
}

/**
 * 将长期学习进度导出为版本化压缩信封字符串（异步，因为压缩是异步的）。
 * 返回格式：`{ "v": 2, "d": "<base64url(deflateRaw(json))>" }`。
 */
export async function exportProgress(
  state: StoredState,
  hash: string,
  questions: readonly ProgressQuestion[],
  mode?: BankMode,
): Promise<string> {
  if (!isContentHash(hash)) {
    throw new Error("导出失败：题库内容哈希格式无效。");
  }
  const { ids, idToIndex } = buildQuestionIndex(questions);
  const resolvedMode: BankMode =
    mode ??
    (state.memory !== undefined
      ? "memory"
      : state.exam !== undefined
        ? "exam"
        : "quiz");

  let payload: ProgressEnvelopePayload;
  if (resolvedMode === "memory") {
    const memory = state.memory ?? {
      progress: {},
      settings: createDefaultMemorySettings(),
    };
    payload = buildMemoryEnvelopePayload(state, memory, hash, idToIndex);
  } else if (resolvedMode === "exam") {
    const exam = state.exam ?? createEmptyExamStoredState();
    payload = buildExamEnvelopePayload(state, exam, hash);
  } else {
    payload = buildQuizEnvelopePayload(state, hash, ids, idToIndex);
  }

  return encodeEnvelope(payload);
}

/**
 * 从编码字符串导入学习进度（异步）。
 * 支持新格式版本化压缩信封与历史 v4–v10 `{hash}.{base64url}` 格式。
 * 成功返回 `StoredState`，失败抛出 `Error`（message 为中文，可直接展示给用户）。
 */
export async function importProgress(
  encoded: string,
  hash: string,
  questions: readonly ProgressQuestion[],
  options: ImportProgressOptions = {},
): Promise<StoredState> {
  const { ids, idToIndex } = buildQuestionIndex(questions);
  const trimmed = encoded.trim();

  // 新格式路径：版本化压缩信封 JSON `{ "v": ..., "d": "..." }`
  if (trimmed.startsWith("{")) {
    const envelopeResult = await decodeEnvelopeResult(
      trimmed,
      COMPRESSED_ENVELOPE_VERSION,
    );
    if (!envelopeResult.ok) {
      switch (envelopeResult.reason) {
        case "not-json":
          throw new Error("内容已损坏，无法解析。");
        case "invalid-shape":
          throw new Error("格式无效：不是有效的进度备份信封。");
        case "unsupported-version":
          throw new Error("数据格式无效：压缩信封版本不支持。");
        case "corrupt":
          throw new Error("内容已损坏，无法解码或解压。");
      }
    }
    let payload: unknown;
    try {
      payload = JSON.parse(envelopeResult.json);
    } catch {
      throw new Error("内容已损坏，无法解析。");
    }
    return decodeProgressEnvelopePayload(
      payload,
      hash,
      ids,
      new Set(idToIndex.keys()),
      options,
    );
  }

  // 历史兼容路径：`{16字符hash}.{base64url(deflateRaw(compactArray))}`（v4–v10 只读解码）
  const dotIndex = trimmed.indexOf(".");
  if (dotIndex === -1) {
    throw new Error("格式无效：找不到版本分隔符，请检查导入内容是否完整。");
  }

  const importedHash = trimmed.slice(0, dotIndex);
  const base64urlPart = trimmed.slice(dotIndex + 1);

  assertHashMatch(importedHash, hash, options.verifyHash);

  // Base64url 解码
  let compressed: Uint8Array<ArrayBuffer>;
  try {
    compressed = fromBase64url(base64urlPart) as Uint8Array<ArrayBuffer>;
  } catch {
    throw new Error("内容已损坏，无法解码。");
  }

  // deflate-raw 解压
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await inflateRaw(compressed);
  } catch {
    throw new Error("解压失败，导入内容可能已损坏。");
  }

  // JSON 解析
  let compact: unknown;
  try {
    const json = new TextDecoder().decode(bytes);
    compact = JSON.parse(json);
  } catch {
    throw new Error("内容已损坏，无法解析。");
  }

  return decodeProgressCompact(compact, ids, options.expectedMode);
}
