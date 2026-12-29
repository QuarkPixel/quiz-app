/**
 * 进度导入/导出共享编解码与校验原语。
 *
 * 集中管理 BitSet 位图、活动池、UI 偏好、按库设置（含历史布局）与记忆模式
 * `memoryPayload` 的编解码与校验，供 `importExport.ts` 与 `v4`–`v10` 各版本解码器复用。
 */

import BitSet from "bitset";
import { sanitizeBankSettings } from "@/bankSettings";
import {
  MAX_DUE_TIMESTAMP,
  normalizeMemoryProgress,
} from "@/features/memory/normalize";
import { sanitizeMemorySettings } from "@/features/memory/settings";
import type {
  ActivePoolItem,
  BankSettings,
  MemoryProgress,
  MemoryProgressMap,
  MemoryStoredState,
  QuestionType,
  StoredState,
  UiPreferences,
} from "@/types";
import type { ProgressDecodeContext, ProgressQuestion } from "./types";

// ── 编码映射表 ───────────────────────────────────────────────────────────────

/** 记忆模式每条进度的状态编码 */
export const MEMORY_STATE_TO_CODE: Record<MemoryProgress["state"], number> = {
  learning: 0,
  reviewing: 1,
  mastered: 2,
};

const CODE_TO_MEMORY_STATE: readonly MemoryProgress["state"][] = [
  "learning",
  "reviewing",
  "mastered",
];

export const FILTER_TO_CODE: Record<string, number> = {
  all: 0,
  single: 1,
  multiple: 2,
  judgment: 3,
  blank: 4,
};

const CODE_TO_FILTER: readonly (QuestionType | "all")[] = [
  "all",
  "single",
  "multiple",
  "judgment",
  "blank",
];

// ── 基础值校验原语 ───────────────────────────────────────────────────────────

export function requireNonNegativeInteger(
  raw: unknown,
  message: string,
): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
    throw new Error(message);
  }
  return raw;
}

/**
 * 到期时间戳：非负的安全整数，且不超过 `Date` 能表示的上界。
 * 只查 `Number.isInteger` 会放过 `1e30`，那种值会让 `startOfDay` 得到
 * Invalid Date——卡片永远不到期，UI 还会显示「NaN 天后复习」。
 */
export function requireTimestamp(raw: unknown, message: string): number {
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    raw < 0 ||
    raw > MAX_DUE_TIMESTAMP
  ) {
    throw new Error(message);
  }
  return raw;
}

export function decodeFlag(raw: unknown, message: string): boolean {
  if (raw === 1 || raw === true) return true;
  if (raw === 0 || raw === false) return false;
  throw new Error(message);
}

// ── 题目索引 / BitSet 位图原语 ───────────────────────────────────────────────

export interface QuestionIndex {
  ids: string[];
  idToIndex: Map<string, number>;
}

export function buildQuestionIndex(
  questions: readonly ProgressQuestion[],
): QuestionIndex {
  const ids = questions.map((q) => q.id);
  const idToIndex = new Map<string, number>();

  ids.forEach((id, index) => {
    if (idToIndex.has(id)) {
      throw new Error(`题库结构无效：题目 id 重复：${id}`);
    }
    idToIndex.set(id, index);
  });

  return { ids, idToIndex };
}

export function requireQuestionIndex(
  id: string,
  idToIndex: Map<string, number>,
): number {
  const index = idToIndex.get(id);
  if (index === undefined) {
    throw new Error(`导出失败：进度包含题库中不存在的题目 id：${id}`);
  }
  return index;
}

export function getExportedMasteredIds(
  state: StoredState,
  questionIds: readonly string[],
  idToIndex: Map<string, number>,
): string[] {
  const activeIds = new Set(state.activePool.map((item) => item.id));
  const masteredSet = new Set<string>();

  for (const id of state.masteredIds) {
    if (activeIds.has(id)) continue;
    requireQuestionIndex(id, idToIndex);
    masteredSet.add(id);
  }

  return questionIds.filter((id) => masteredSet.has(id));
}

export function encodeMasteredBitmap(
  masteredIds: readonly string[],
  idToIndex: Map<string, number>,
): string {
  const bitmap = new BitSet();

  for (const id of masteredIds) {
    bitmap.set(requireQuestionIndex(id, idToIndex), 1);
  }

  return bitmap.toString(16);
}

export function decodeMasteredBitmap(
  raw: unknown,
  questionIds: readonly string[],
): string[] {
  if (typeof raw !== "string" || !/^[0-9a-f]+$/i.test(raw)) {
    throw new Error("数据格式无效：已掌握位图格式错误。");
  }

  const bitmap = BitSet.fromHexString(raw);
  const indexes = bitmap.toArray();

  for (const index of indexes) {
    if (!Number.isInteger(index) || index < 0 || index >= questionIds.length) {
      throw new Error("数据格式无效：已掌握位图索引越界。");
    }
  }

  return indexes.map((index) => questionIds[index]);
}

export function encodeMasteredMistakesBitmap(
  state: StoredState,
  masteredIds: readonly string[],
): string {
  const bitmap = new BitSet();

  masteredIds.forEach((id, index) => {
    if (state.masteredMistakes?.[id] === true) {
      bitmap.set(index, 1);
    }
  });

  return bitmap.toString(16);
}

export function decodeMasteredMistakesBitmap(
  raw: unknown,
  masteredIds: readonly string[],
): Record<string, boolean> {
  if (typeof raw !== "string" || !/^[0-9a-f]+$/i.test(raw)) {
    throw new Error("数据格式无效：已掌握错误位图格式错误。");
  }

  const bitmap = BitSet.fromHexString(raw);
  const result: Record<string, boolean> = {};

  for (const index of bitmap.toArray()) {
    if (!Number.isInteger(index) || index < 0 || index >= masteredIds.length) {
      throw new Error("数据格式无效：已掌握错误位图索引越界。");
    }
    result[masteredIds[index]] = true;
  }

  return result;
}

// ── 活动池编解码 ─────────────────────────────────────────────────────────────

export function encodeActivePool(
  activePool: readonly ActivePoolItem[],
  idToIndex: Map<string, number>,
): unknown[][] {
  return activePool.map((item) => [
    requireQuestionIndex(item.id, idToIndex),
    item.consecutiveCorrect,
    item.hasEverMistaken ? 1 : 0,
    item.lastSelectedRound,
    item.hasBeenShown ? 1 : 0,
  ]);
}

export function decodeActivePool(
  raw: unknown,
  questionIds: readonly string[],
): ActivePoolItem[] {
  if (!Array.isArray(raw)) {
    throw new Error("数据格式无效：活动池格式错误。");
  }

  const seenIndices = new Set<number>();
  return raw.map((item) => {
    if (!Array.isArray(item) || item.length !== 5) {
      throw new Error("数据格式无效：活动池条目格式错误。");
    }

    const [
      questionIndex,
      consecutiveCorrectRaw,
      hasEverMistakenRaw,
      lastSelectedRoundRaw,
      hasBeenShownRaw,
    ] = item;

    if (
      typeof questionIndex !== "number" ||
      !Number.isInteger(questionIndex) ||
      questionIndex < 0 ||
      questionIndex >= questionIds.length
    ) {
      throw new Error("数据格式无效：活动池题目索引错误。");
    }
    if (seenIndices.has(questionIndex)) {
      throw new Error("数据格式无效：活动池存在重复题目索引。");
    }
    seenIndices.add(questionIndex);

    return {
      id: questionIds[questionIndex],
      consecutiveCorrect: requireNonNegativeInteger(
        consecutiveCorrectRaw,
        "数据格式无效：活动池连续答对次数格式错误。",
      ),
      hasEverMistaken: decodeFlag(
        hasEverMistakenRaw,
        "数据格式无效：活动池答错标记格式错误。",
      ),
      hasBeenShown: decodeFlag(
        hasBeenShownRaw,
        "数据格式无效：活动池展示标记格式错误。",
      ),
      lastSelectedRound: requireNonNegativeInteger(
        lastSelectedRoundRaw,
        "数据格式无效：活动池轮次格式错误。",
      ),
    };
  });
}

// ── 设置与 UI 偏好编解码 ─────────────────────────────────────────────────────

/**
 * 按库设置 → 紧凑数组（v8+ 布局）。
 * 两个模式分支共用，避免加字段时漏改其中一处。
 */
export function encodeBankSettings(settings: BankSettings): unknown[] {
  return [
    settings.activePoolSize,
    settings.correctStreakToMaster,
    settings.correctStreakAfterMistake,
    settings.selectionMode,
    settings.notifyNewQuestionInPool ? 1 : 0,
    settings.retryBlankOnWrong ? 1 : 0,
    settings.autoSubmitOnSelection ? 1 : 0,
    settings.autoNextOnCorrect ? 1 : 0,
  ];
}

/** 按库设置的历史布局标识。 */
export type BankSettingsLayout =
  "v4-v5-legacy" | "v6-legacy" | "v7-legacy" | "v8-bank-only";

/**
 * 解码 settings 数组，只还原「按题库」的设置。
 *
 * - `v8-bank-only`：`[activePoolSize, correctStreakToMaster, correctStreakAfterMistake,
 *   selectionMode, notifyNewQuestionInPool, retryBlankOnWrong?, autoSubmitOnSelection?, autoNextOnCorrect?]`
 * - `v4-v5-legacy` / `v6-legacy` / `v7-legacy`：旧布局混有全局偏好字段，解码时忽略它们。
 */
export function decodeBankSettings(
  raw: readonly unknown[],
  layout: BankSettingsLayout,
): BankSettings {
  switch (layout) {
    case "v8-bank-only":
      return sanitizeBankSettings({
        activePoolSize: requireNonNegativeInteger(
          raw[0],
          "数据格式无效：活动池大小设置格式错误。",
        ),
        correctStreakToMaster: requireNonNegativeInteger(
          raw[1],
          "数据格式无效：掌握次数设置格式错误。",
        ),
        correctStreakAfterMistake: requireNonNegativeInteger(
          raw[2],
          "数据格式无效：错题掌握次数设置格式错误。",
        ),
        selectionMode: raw[3] === "sequential" ? "sequential" : "random",
        notifyNewQuestionInPool: decodeFlag(
          raw[4],
          "数据格式无效：新题提示设置格式错误。",
        ),
        retryBlankOnWrong:
          raw[5] !== undefined
            ? decodeFlag(raw[5], "数据格式无效：填空答错重写设置格式错误。")
            : false,
        autoSubmitOnSelection:
          raw[6] !== undefined
            ? decodeFlag(raw[6], "数据格式无效：选中自动提交设置格式错误。")
            : true,
        autoNextOnCorrect:
          raw[7] !== undefined
            ? decodeFlag(raw[7], "数据格式无效：答对自动下一题设置格式错误。")
            : false,
      });

    case "v4-v5-legacy":
      return sanitizeBankSettings({
        activePoolSize: requireNonNegativeInteger(
          raw[1],
          "数据格式无效：活动池大小设置格式错误。",
        ),
        correctStreakToMaster: requireNonNegativeInteger(
          raw[2],
          "数据格式无效：掌握次数设置格式错误。",
        ),
        correctStreakAfterMistake: requireNonNegativeInteger(
          raw[3],
          "数据格式无效：错题掌握次数设置格式错误。",
        ),
        selectionMode: raw[4] === "sequential" ? "sequential" : "random",
        notifyNewQuestionInPool: false,
        autoSubmitOnSelection: true,
        autoNextOnCorrect: false,
        retryBlankOnWrong: false,
      });

    case "v6-legacy":
      return sanitizeBankSettings({
        activePoolSize: requireNonNegativeInteger(
          raw[2],
          "数据格式无效：活动池大小设置格式错误。",
        ),
        correctStreakToMaster: requireNonNegativeInteger(
          raw[3],
          "数据格式无效：掌握次数设置格式错误。",
        ),
        correctStreakAfterMistake: requireNonNegativeInteger(
          raw[4],
          "数据格式无效：错题掌握次数设置格式错误。",
        ),
        selectionMode: raw[5] === "sequential" ? "sequential" : "random",
        notifyNewQuestionInPool: false,
        autoSubmitOnSelection: true,
        autoNextOnCorrect: false,
        retryBlankOnWrong: false,
      });

    case "v7-legacy":
      return sanitizeBankSettings({
        activePoolSize: requireNonNegativeInteger(
          raw[2],
          "数据格式无效：活动池大小设置格式错误。",
        ),
        correctStreakToMaster: requireNonNegativeInteger(
          raw[3],
          "数据格式无效：掌握次数设置格式错误。",
        ),
        correctStreakAfterMistake: requireNonNegativeInteger(
          raw[4],
          "数据格式无效：错题掌握次数设置格式错误。",
        ),
        selectionMode: raw[5] === "sequential" ? "sequential" : "random",
        notifyNewQuestionInPool: decodeFlag(
          raw[7],
          "数据格式无效：新题提示设置格式错误。",
        ),
        autoSubmitOnSelection: true,
        autoNextOnCorrect: false,
        retryBlankOnWrong: false,
      });
  }
}

export function encodeUiPreferences(ui: UiPreferences): unknown[] {
  return [ui.progressFocused ? 1 : 0, ui.showPool ? 1 : 0];
}

function decodeUiPreferences(raw: readonly unknown[]): UiPreferences {
  return {
    progressFocused: decodeFlag(raw[0], "数据格式无效：进度聚焦偏好格式错误。"),
    showPool: decodeFlag(raw[1], "数据格式无效：题池显示偏好格式错误。"),
  };
}

// ── 通用头部校验与刷题 / 双模式组合解码原语 ──────────────────────────────────

interface DecodedCompactHeader {
  masteredBitmapRaw: unknown;
  activeRaw: unknown;
  currentRound: number;
  filterCode: number;
  settingsRaw: readonly unknown[];
  ui: UiPreferences;
  masteredMistakesRaw: unknown;
  memoryRaw: unknown;
}

function decodeCompactHeader(
  compact: readonly unknown[],
  questionIds: readonly string[],
): DecodedCompactHeader {
  const [
    _version,
    questionCount,
    masteredBitmapRaw,
    activeRaw,
    currentRound,
    filterCode,
    settingsRaw,
    uiRaw,
    masteredMistakesRaw,
    memoryRaw,
  ] = compact;

  const decodedQuestionCount = requireNonNegativeInteger(
    questionCount,
    "数据格式无效：题目数量格式错误。",
  );
  if (decodedQuestionCount !== questionIds.length) {
    throw new Error("数据格式无效：题目数量不匹配。");
  }
  if (!Array.isArray(settingsRaw) || settingsRaw.length < 5) {
    throw new Error("数据格式无效：设置格式错误。");
  }
  if (!Array.isArray(uiRaw) || uiRaw.length < 2) {
    throw new Error("数据格式无效：UI 偏好格式错误。");
  }

  return {
    masteredBitmapRaw,
    activeRaw,
    currentRound: requireNonNegativeInteger(
      currentRound,
      "数据格式无效：当前轮次格式错误。",
    ),
    filterCode: requireNonNegativeInteger(
      filterCode,
      "数据格式无效：筛选类型格式错误。",
    ),
    settingsRaw,
    ui: decodeUiPreferences(uiRaw),
    masteredMistakesRaw,
    memoryRaw,
  };
}

function assertExpectedMode(
  expectedMode: ProgressDecodeContext["expectedMode"],
  isMemoryPayload: boolean,
): void {
  if (expectedMode === "memory" && !isMemoryPayload) {
    throw new Error("该进度备份属于刷题模式，无法导入到记忆模式题库。");
  }
  if (expectedMode === "quiz" && isMemoryPayload) {
    throw new Error("该进度备份属于记忆模式，无法导入到刷题模式题库。");
  }
}

export interface QuizCompactSpec {
  readonly expectedLength: 8 | 9;
  readonly hasMasteredMistakes: boolean;
  readonly settingsLayout: BankSettingsLayout;
}

/** 解码仅支持刷题模式的历史版本（v4–v8）。 */
export function decodeQuizCompact(
  ctx: ProgressDecodeContext,
  spec: QuizCompactSpec,
): StoredState {
  if (ctx.compact.length !== spec.expectedLength) {
    throw new Error("数据格式无效：结构不符合预期。");
  }
  assertExpectedMode(ctx.expectedMode, false);

  const header = decodeCompactHeader(ctx.compact, ctx.questionIds);
  const masteredIds = decodeMasteredBitmap(
    header.masteredBitmapRaw,
    ctx.questionIds,
  );
  const masteredMistakes = spec.hasMasteredMistakes
    ? decodeMasteredMistakesBitmap(header.masteredMistakesRaw, masteredIds)
    : {};
  const activePool = decodeActivePool(header.activeRaw, ctx.questionIds);
  const filterType: QuestionType | "all" =
    CODE_TO_FILTER[header.filterCode] ?? "all";

  return {
    masteredIds,
    masteredMistakes,
    activePool,
    currentRound: header.currentRound,
    filterType,
    settings: decodeBankSettings(header.settingsRaw, spec.settingsLayout),
    ui: header.ui,
  };
}

/** 记忆模式 `memoryPayload` 的历史协议布局标识。 */
export type MemoryPayloadLayout = "v9-ladder" | "v10-fsrs";

/** 解码同时支持刷题（9 元）与记忆（10 元）的双模式版本（v9–v10）。 */
export function decodeDualModeCompact(
  ctx: ProgressDecodeContext,
  memoryLayout: MemoryPayloadLayout,
): StoredState {
  const isMemoryPayload = ctx.compact[9] !== undefined;
  if (ctx.compact.length !== (isMemoryPayload ? 10 : 9)) {
    throw new Error("数据格式无效：结构不符合预期。");
  }
  assertExpectedMode(ctx.expectedMode, isMemoryPayload);

  const header = decodeCompactHeader(ctx.compact, ctx.questionIds);
  const settings = decodeBankSettings(header.settingsRaw, "v8-bank-only");

  if (isMemoryPayload) {
    const memory = decodeMemoryPayload(
      header.memoryRaw,
      ctx.questionIds,
      memoryLayout,
    );
    return {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: header.currentRound,
      filterType: "all",
      settings,
      ui: header.ui,
      memory,
    };
  }

  const masteredIds = decodeMasteredBitmap(
    header.masteredBitmapRaw,
    ctx.questionIds,
  );
  const masteredMistakes = decodeMasteredMistakesBitmap(
    header.masteredMistakesRaw,
    masteredIds,
  );
  const activePool = decodeActivePool(header.activeRaw, ctx.questionIds);
  const filterType: QuestionType | "all" =
    CODE_TO_FILTER[header.filterCode] ?? "all";

  return {
    masteredIds,
    masteredMistakes,
    activePool,
    currentRound: header.currentRound,
    filterType,
    settings,
    ui: header.ui,
  };
}

// ── 记忆模式 memoryPayload 解码 ──────────────────────────────────────────────

function isValidMemoryEntryLength(
  entry: unknown,
  layout: MemoryPayloadLayout,
): entry is unknown[] {
  if (!Array.isArray(entry)) return false;
  switch (layout) {
    case "v9-ladder":
      return entry.length === 6;
    case "v10-fsrs":
      return (
        entry.length === 6 ||
        entry.length === 7 ||
        entry.length === 9 ||
        entry.length === 10
      );
  }
}

/** 解码记忆模式的 memoryPayload（按版本布局区分 v9 阶梯格式与 v10 FSRS 格式）。 */
export function decodeMemoryPayload(
  raw: unknown,
  questionIds: readonly string[],
  layout: MemoryPayloadLayout,
): MemoryStoredState {
  if (!Array.isArray(raw) || raw.length < 3) {
    throw new Error("数据格式无效：记忆模式进度格式错误。");
  }

  const [progressRaw, settingsRaw] = raw as unknown[];

  if (!Array.isArray(progressRaw)) {
    throw new Error("数据格式无效：记忆模式进度格式错误。");
  }
  if (!Array.isArray(settingsRaw) || settingsRaw.length < 2) {
    throw new Error("数据格式无效：记忆模式设置格式错误。");
  }

  const progress: MemoryProgressMap = {};
  const seenIndices = new Set<number>();

  for (const entry of progressRaw) {
    if (!isValidMemoryEntryLength(entry, layout)) {
      throw new Error("数据格式无效：记忆模式进度条目格式错误。");
    }

    const [
      indexRaw,
      stateRaw,
      levelRaw,
      streakRaw,
      nextDueRaw,
      lapsesRaw,
      stabilityRaw,
      difficultyRaw,
      lastReviewRaw,
    ] = entry;

    if (
      typeof indexRaw !== "number" ||
      !Number.isInteger(indexRaw) ||
      indexRaw < 0 ||
      indexRaw >= questionIds.length
    ) {
      throw new Error("数据格式无效：记忆模式题目索引错误。");
    }
    if (seenIndices.has(indexRaw)) {
      throw new Error("数据格式无效：记忆模式存在重复题目索引。");
    }
    seenIndices.add(indexRaw);

    const stateCode = requireNonNegativeInteger(
      stateRaw,
      "数据格式无效：记忆模式状态格式错误。",
    );
    const state = CODE_TO_MEMORY_STATE[stateCode];
    if (!state) {
      throw new Error("数据格式无效：记忆模式状态不支持。");
    }

    if (
      (entry.length === 7 && state === "mastered") ||
      ((entry.length === 9 || entry.length === 10) && state !== "reviewing")
    ) {
      throw new Error("数据格式无效：记忆模式进度条目长度与状态不匹配。");
    }

    const item: MemoryProgress = {
      state,
      level: requireNonNegativeInteger(
        levelRaw,
        "数据格式无效：记忆模式复习等级格式错误。",
      ),
      streak: requireNonNegativeInteger(
        streakRaw,
        "数据格式无效：记忆模式连对次数格式错误。",
      ),
      nextDue: requireTimestamp(
        nextDueRaw,
        "数据格式无效：记忆模式到期时间格式错误。",
      ),
      lapses: requireNonNegativeInteger(
        lapsesRaw,
        "数据格式无效：记忆模式错误次数格式错误。",
      ),
    };

    if (entry.length === 7 && (state === "learning" || state === "reviewing")) {
      const fuzzyRaw = entry[6];
      if (fuzzyRaw !== 0 && fuzzyRaw !== 1) {
        throw new Error("数据格式无效：记忆模式模糊标记格式错误。");
      }
      if (fuzzyRaw === 1) {
        item.fuzzy = true;
      }
    }

    if ((entry.length === 9 || entry.length === 10) && state === "reviewing") {
      if (
        typeof stabilityRaw !== "number" ||
        !Number.isFinite(stabilityRaw) ||
        stabilityRaw <= 0
      ) {
        throw new Error("数据格式无效：记忆模式稳定性格式错误。");
      }
      if (
        typeof difficultyRaw !== "number" ||
        !Number.isFinite(difficultyRaw) ||
        difficultyRaw < 1 ||
        difficultyRaw > 10
      ) {
        throw new Error("数据格式无效：记忆模式难度格式错误。");
      }
      item.stability = stabilityRaw;
      item.difficulty = difficultyRaw;
      item.lastReview = requireTimestamp(
        lastReviewRaw,
        "数据格式无效：记忆模式最近复习时间格式错误。",
      );
      if (entry.length === 10) {
        const fuzzyRaw = entry[9];
        if (fuzzyRaw !== 0 && fuzzyRaw !== 1) {
          throw new Error("数据格式无效：记忆模式模糊标记格式错误。");
        }
        if (fuzzyRaw === 1) {
          item.fuzzy = true;
        }
      }
    }

    const normalized = normalizeMemoryProgress(item);
    if (normalized) {
      const { rev: _rev, ...withoutRev } = normalized;
      progress[questionIds[indexRaw]] = withoutRev;
    }
  }

  const graduateParam = requireNonNegativeInteger(
    settingsRaw[0],
    "数据格式无效：记忆模式毕业参数格式错误。",
  );
  const roundTarget = requireNonNegativeInteger(
    settingsRaw[1],
    "数据格式无效：记忆模式每轮题数格式错误。",
  );
  const lockRoundPool =
    settingsRaw[2] !== undefined
      ? decodeFlag(
          settingsRaw[2],
          "数据格式无效：记忆模式每轮限定题数格式错误。",
        )
      : undefined;

  let settingsInput: Record<string, unknown>;
  switch (layout) {
    case "v10-fsrs": {
      let targetRetention: number | undefined;
      if (settingsRaw[3] !== undefined) {
        if (
          typeof settingsRaw[3] !== "number" ||
          !Number.isFinite(settingsRaw[3])
        ) {
          throw new Error("数据格式无效：记忆模式目标留存率格式错误。");
        }
        targetRetention = settingsRaw[3];
      }
      settingsInput = {
        graduateReviews: graduateParam,
        roundTarget,
        ...(lockRoundPool ? { lockRoundPool: true } : {}),
        ...(targetRetention !== undefined ? { targetRetention } : {}),
      };
      break;
    }

    case "v9-ladder":
      // v9 历史格式：settingsRaw[0] 为旧版 graduateLevel，由 sanitizeMemorySettings 无损迁移
      settingsInput = {
        graduateLevel: graduateParam,
        roundTarget,
        ...(lockRoundPool ? { lockRoundPool: true } : {}),
      };
      break;
  }

  return {
    progress,
    settings: sanitizeMemorySettings(settingsInput),
  };
}
