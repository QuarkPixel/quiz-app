/**
 * 进度导入/导出功能模块
 *
 * 编码流程（导出）：
 *   StoredState + 当前题库 → 紧凑数组格式 → JSON → deflate-raw 压缩 → Base64url
 *
 * 最终格式：{16字符hash}.{Base64url压缩数据}
 *
 * 紧凑格式说明（v9 起按题库模式分叉，v10 起记忆模式升级为 FSRS）：
 *
 *   刷题模式：[version, questionCount, masteredBitmapHex, activePool[][], currentRound,
 *              filterTypeCode, settings[], ui[], masteredMistakesBitmapHex]
 *
 *   记忆模式：[version, questionCount, "", [], currentRound, 0, defaultSettings[],
 *              ui[], masteredMistakesBitmapHex, memoryPayload]
 *     - 前 9 项保持同一套结构（刷题专属字段填空值），这样两种模式可以共用
 *       `StoredState` 的骨架，也方便将来加第三种模式
 *     - memoryPayload = [progress[][], memorySettings[], trailing]
 *       - progress 每项（v10）：
 *         - 6 元（learning / mastered / 未迁移旧卡）：[index, stateCode, level, streak, nextDue, lapses]
 *         - 7 元（learning + fuzzy 或未迁移 reviewing + fuzzy）：[index, stateCode, level, streak, nextDue, lapses, fuzzy(0|1)]
 *         - 9 元（FSRS reviewing）：[index, stateCode, level, streak, nextDue, lapses,
 *           stability, difficulty, lastReview]
 *         - 10 元（FSRS reviewing + fuzzy）：[index, stateCode, level, streak, nextDue, lapses,
 *           stability, difficulty, lastReview, fuzzy(0|1)]
 *       - memorySettings（v10）：[graduateReviews, roundTarget, lockRoundPool(0|1), targetRetention]
 *       - memorySettings（v9 历史格式）：[graduateLevel, roundTarget, lockRoundPool(0|1)?]
 *         —— 解码时由 `sanitizeMemorySettings` 无损迁移到 `graduateReviews` + 默认 `targetRetention`
 *       - trailing：预留的追加字段（当前为 []）
 *
 *   - 题目 id 按当前题库顺序映射为 index
 *   - masteredBitmapHex：BitSet 的十六进制字符串，bit=1 表示已掌握；
 *     活动池中的题目即使同时出现在 masteredIds 里也按 bit=0 导出
 *   - masteredMistakesBitmapHex：以 masteredBitmapHex 解码后的 masteredIds 顺序为 index，
 *     bit=1 表示该已掌握题目在掌握前曾答错
 *   - activePool 每项：[questionIndex, consecutiveCorrect, hasEverMistaken(0|1), lastSelectedRound, hasBeenShown(0|1)]
 *   - filterTypeCode：all=0, single=1, multiple=2, judgment=3, blank=4
 *   - settings（v8 起只编码「按题库」的设置；音效等全局偏好不进进度备份）：[
 *       activePoolSize,
 *       correctStreakToMaster,
 *       correctStreakAfterMistake,
 *       selectionMode,
 *       notifyNewQuestionInPool(0|1),
 *       retryBlankOnWrong(0|1)?,
 *       autoSubmitOnSelection(0|1)?,
 *       autoNextOnCorrect(0|1)?,
 *     ]
 *   - v7 及更早的 settings 里混有 autoNextOnCorrect / autoSubmitOnSelection /
 *     soundEnabled 等全局字段，解码时会忽略它们（改为使用当前默认值）。
 */

import BitSet from "bitset";
import type {
  ActivePoolItem,
  BankMode,
  BankSettings,
  MemoryProgress,
  MemoryProgressMap,
  MemoryStoredState,
  QuestionType,
  StoredState,
  UiPreferences,
} from "../types";
import {
  deflateRaw,
  fromBase64url,
  inflateRaw,
  toBase64url,
} from "../lib/compression";
import { sanitizeBankSettings } from "../bankSettings";
import { sanitizeMemorySettings } from "./memory/settings";
import {
  MAX_DUE_TIMESTAMP,
  normalizeMemoryProgress,
} from "./memory/normalize";

/**
 * 进度编解码只依赖题目的 id，因此刷题模式（Question）与记忆模式
 * （MemoryQuestion）的题目都可以直接传入。
 */
export interface ProgressQuestion {
  id: string;
}

// ── filterType 编解码 ──────────────────────────────────────────────────────────

const FORMAT_VERSION = 10;
const MIN_SUPPORTED_FORMAT_VERSION = 4;

/** 记忆模式每条进度的状态编码 */
const MEMORY_STATE_TO_CODE: Record<MemoryProgress["state"], number> = {
  learning: 0,
  reviewing: 1,
  mastered: 2,
};

const CODE_TO_MEMORY_STATE: Array<MemoryProgress["state"]> = [
  "learning",
  "reviewing",
  "mastered",
];

const FILTER_TO_CODE: Record<string, number> = {
  all: 0,
  single: 1,
  multiple: 2,
  judgment: 3,
  blank: 4,
};

const CODE_TO_FILTER: Array<QuestionType | "all"> = [
  "all",
  "single",
  "multiple",
  "judgment",
  "blank",
];

function requireNonNegativeInteger(raw: unknown, message: string): number {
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
function requireTimestamp(raw: unknown, message: string): number {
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

function decodeFlag(raw: unknown, message: string): boolean {
  if (raw === 1 || raw === true) return true;
  if (raw === 0 || raw === false) return false;
  throw new Error(message);
}

// ── 题目索引 / bitmap 编解码 ───────────────────────────────────────────────────

interface QuestionIndex {
  ids: string[];
  idToIndex: Map<string, number>;
}

function buildQuestionIndex(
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

function requireQuestionIndex(
  id: string,
  idToIndex: Map<string, number>,
): number {
  const index = idToIndex.get(id);
  if (index === undefined) {
    throw new Error(`导出失败：进度包含题库中不存在的题目 id：${id}`);
  }
  return index;
}

function getExportedMasteredIds(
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

function encodeMasteredBitmap(
  masteredIds: readonly string[],
  idToIndex: Map<string, number>,
): string {
  const bitmap = new BitSet();

  for (const id of masteredIds) {
    bitmap.set(requireQuestionIndex(id, idToIndex), 1);
  }

  return bitmap.toString(16);
}

function decodeMasteredBitmap(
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

function encodeMasteredMistakesBitmap(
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

function decodeMasteredMistakesBitmap(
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

function encodeActivePool(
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

function decodeActivePool(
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

// ── 公开 API ──────────────────────────────────────────────────────────────────

// ── 两个分支共用的字段编码与收尾 ────────────────────────────────────────────

/**
 * 按库设置 → 紧凑数组（v8 布局）。
 *
 * 两个模式分支都用它：以前各写一份，加一个字段就得记得改两处，
 * 而漏掉的那一处不会报错——只会在导入之后「设置没回来」。
 * 对应的解码在 `decodeBankSettings`。
 */
function encodeBankSettings(settings: BankSettings): unknown[] {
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

/** UI 偏好 → 紧凑数组。 */
function encodeUiPreferences(ui: UiPreferences): unknown[] {
  return [ui.progressFocused ? 1 : 0, ui.showPool ? 1 : 0];
}

/** 紧凑数组 → `${hash}.${Base64url(deflate(json))}`：导出的唯一收尾。 */
async function compressToCode(
  hash: string,
  compact: unknown[],
): Promise<string> {
  const json = JSON.stringify(compact);
  const bytes = new TextEncoder().encode(json) as Uint8Array<ArrayBuffer>;
  const compressed = await deflateRaw(bytes);
  return `${hash}.${toBase64url(compressed)}`;
}

/**
 * 将学习进度导出为紧凑编码字符串（异步，因为压缩是异步的）
 * 返回格式：{16字符hash}.{Base64url压缩数据}
 *
 * 记忆模式题库（state.memory 有内容）会走 v9 的记忆分支，把刷题专属字段填成空值，
 * 这样解码端只需要看数组长度就能区分两种模式。
 */
export async function exportProgress(
  state: StoredState,
  hash: string,
  questions: readonly ProgressQuestion[],
): Promise<string> {
  const { ids, idToIndex } = buildQuestionIndex(questions);
  const memory = state.memory;

  // 有 memory 段 = 记忆模式题库（刷题模式题库不会有这一段）。这里不能按
  // 「progress 非空」判断：一道卡都还没学过的记忆题库会掉进刷题分支，
  // 导入时 graduateLevel / roundTarget 就丢了。
  //
  // 记忆分支只关心 memory 段：`masteredIds` / `filterType` 是刷题模式的口径，
  // 提前算它们只会让「题库里没有的旧 id」这类刷题侧的问题把记忆模式的导出也带崩。
  if (memory) {
    return encodeMemoryProgress(state, memory, hash, ids, idToIndex);
  }

  const filterCode = FILTER_TO_CODE[state.filterType] ?? 0;
  const exportedMasteredIds = getExportedMasteredIds(state, ids, idToIndex);

  const compact: unknown[] = [
    FORMAT_VERSION,
    ids.length,
    encodeMasteredBitmap(exportedMasteredIds, idToIndex),
    encodeActivePool(state.activePool, idToIndex),
    state.currentRound,
    filterCode,
    encodeBankSettings(state.settings),
    encodeUiPreferences(state.ui),
    encodeMasteredMistakesBitmap(state, exportedMasteredIds),
  ];

  return compressToCode(hash, compact);
}

/** 记忆模式的紧凑格式（见文件头 v9 说明）。 */
async function encodeMemoryProgress(
  state: StoredState,
  memory: MemoryStoredState,
  hash: string,
  ids: readonly string[],
  idToIndex: Map<string, number>,
): Promise<string> {
  const settings = sanitizeMemorySettings(memory.settings);

  const progress = Object.entries(memory.progress)
    .map(([id, item]) => {
      const index = idToIndex.get(id);
      if (index === undefined) {
        throw new Error(
          `导出失败：进度里有题库中不存在的题目 id（${id}）。` +
            `请确认这份进度属于当前题库（题库题目改动过就会对不上）。`,
        );
      }
      return [item, index] as const;
    })
    .sort((a, b) => a[1] - b[1])
    .map(([item, index]) => {
      const base = [
        index,
        MEMORY_STATE_TO_CODE[item.state] ?? 0,
        item.level,
        item.streak,
        item.nextDue,
        item.lapses,
      ];
      if (item.state === "learning" && item.fuzzy === true) {
        return [...base, 1];
      }
      if (item.state === "reviewing") {
        if (
          item.stability !== undefined &&
          item.difficulty !== undefined &&
          item.lastReview !== undefined
        ) {
          return item.level <= 1 && item.fuzzy === true
            ? [...base, item.stability, item.difficulty, item.lastReview, 1]
            : [...base, item.stability, item.difficulty, item.lastReview];
        }
        if (item.level <= 1 && item.fuzzy === true) {
          return [...base, 1];
        }
      }
      return base;
    });

  // 记忆分支用不上的刷题字段填空值：mastered bitmap 空串、活动池空数组。
  const compact: unknown[] = [
    FORMAT_VERSION,
    ids.length,
    "",
    [],
    state.currentRound,
    0,
    encodeBankSettings(state.settings),
    encodeUiPreferences(state.ui),
    "",
    [
      progress,
      [
        settings.graduateReviews,
        settings.roundTarget,
        settings.lockRoundPool ? 1 : 0,
        settings.targetRetention,
      ],
      [],
    ],
  ];

  return compressToCode(hash, compact);
}

/**
 * 解码 settings 数组，只还原「按题库」的设置。
 *
 * v8 起布局：[activePoolSize, correctStreakToMaster, correctStreakAfterMistake,
 *            selectionMode, notifyNewQuestionInPool]
 * v4-v7 的旧布局里混有 autoNextOnCorrect / autoSubmitOnSelection / soundEnabled，
 * 这些已成为全局设置，这里直接忽略（不会覆盖用户当前的全局偏好）。
 */
function decodeBankSettings(raw: unknown[], version: number): BankSettings {
  if (version >= 8) {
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
  }

  const activePoolSizeIndex = version >= 6 ? 2 : 1;
  const correctStreakToMasterIndex = version >= 6 ? 3 : 2;
  const correctStreakAfterMistakeIndex = version >= 6 ? 4 : 3;
  const selectionModeIndex = version >= 6 ? 5 : 4;

  return sanitizeBankSettings({
    activePoolSize: requireNonNegativeInteger(
      raw[activePoolSizeIndex],
      "数据格式无效：活动池大小设置格式错误。",
    ),
    correctStreakToMaster: requireNonNegativeInteger(
      raw[correctStreakToMasterIndex],
      "数据格式无效：掌握次数设置格式错误。",
    ),
    correctStreakAfterMistake: requireNonNegativeInteger(
      raw[correctStreakAfterMistakeIndex],
      "数据格式无效：错题掌握次数设置格式错误。",
    ),
    selectionMode:
      raw[selectionModeIndex] === "sequential" ? "sequential" : "random",
    notifyNewQuestionInPool:
      version >= 7
        ? decodeFlag(raw[7], "数据格式无效：新题提示设置格式错误。")
        : false,
    autoSubmitOnSelection: true,
    autoNextOnCorrect: false,
    retryBlankOnWrong: false,
  });
}

export interface ImportProgressOptions {
  /** 是否严格校验前缀内容哈希（右键「导入进度」时开启，防止把其他题库的进度导错库） */
  verifyHash?: boolean;
  /** 期望的题库模式；不匹配时直接拒绝，防止跨模式导入进度 */
  expectedMode?: BankMode;
}

/**
 * 从编码字符串导入学习进度（异步）
 * 成功返回 StoredState，失败抛出 Error（message 为中文，可直接展示给用户）
 */
export async function importProgress(
  encoded: string,
  hash: string,
  questions: readonly ProgressQuestion[],
  options: ImportProgressOptions = {},
): Promise<StoredState> {
  const { ids } = buildQuestionIndex(questions);
  const dotIndex = encoded.indexOf(".");
  if (dotIndex === -1) {
    throw new Error("格式无效：找不到版本分隔符，请检查导入内容是否完整。");
  }

  const importedHash = encoded.slice(0, dotIndex);
  const base64urlPart = encoded.slice(dotIndex + 1);

  if (options.verifyHash && importedHash !== hash) {
    throw new Error(
      `题库内容不匹配，无法导入进度。\n当前题库哈希：${hash}\n进度文件哈希：${importedHash}\n请确认该进度文件是由相同题库导出的。`,
    );
  }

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

  // 结构校验
  if (!Array.isArray(compact) || ![8, 9, 10].includes(compact.length)) {
    throw new Error("数据格式无效：结构不符合预期。");
  }

  const [
    version,
    questionCount,
    masteredBitmapRaw,
    activeRaw,
    currentRound,
    filterCode,
    settingsRaw,
    uiRaw,
    masteredMistakesRaw,
    memoryRaw,
  ] = compact as unknown[];

  if (typeof version !== "number" || !Number.isInteger(version)) {
    throw new Error("数据格式无效：进度格式版本格式错误。");
  }
  if (version < MIN_SUPPORTED_FORMAT_VERSION || version > FORMAT_VERSION) {
    throw new Error("数据格式无效：进度格式版本不支持。");
  }
  if (version >= 5 && version < 9 && compact.length !== 9) {
    throw new Error("数据格式无效：结构不符合预期。");
  }
  if (version === MIN_SUPPORTED_FORMAT_VERSION && compact.length !== 8) {
    throw new Error("数据格式无效：结构不符合预期。");
  }
  const isMemoryPayload = version >= 9 && memoryRaw !== undefined;
  if (version >= 9 && compact.length !== (isMemoryPayload ? 10 : 9)) {
    throw new Error("数据格式无效：结构不符合预期。");
  }
  if (options.expectedMode === "memory" && !isMemoryPayload) {
    throw new Error("该进度备份属于刷题模式，无法导入到记忆模式题库。");
  }
  if (options.expectedMode === "quiz" && isMemoryPayload) {
    throw new Error("该进度备份属于记忆模式，无法导入到刷题模式题库。");
  }
  const decodedQuestionCount = requireNonNegativeInteger(
    questionCount,
    "数据格式无效：题目数量格式错误。",
  );
  if (decodedQuestionCount !== ids.length) {
    throw new Error("数据格式无效：题目数量不匹配。");
  }
  if (!Array.isArray(settingsRaw) || settingsRaw.length < 5) {
    throw new Error("数据格式无效：设置格式错误。");
  }
  if (!Array.isArray(uiRaw) || uiRaw.length < 2) {
    throw new Error("数据格式无效：UI 偏好格式错误。");
  }

  // 还原数据
  const currentRoundValue = requireNonNegativeInteger(
    currentRound,
    "数据格式无效：当前轮次格式错误。",
  );
  const filterCodeValue = requireNonNegativeInteger(
    filterCode,
    "数据格式无效：筛选类型格式错误。",
  );

  const ui: UiPreferences = {
    progressFocused: decodeFlag(
      uiRaw[0],
      "数据格式无效：进度聚焦偏好格式错误。",
    ),
    showPool: decodeFlag(uiRaw[1], "数据格式无效：题池显示偏好格式错误。"),
  };

  // ── 记忆模式分支：只还原记忆进度段，刷题专属字段填空值 ──
  if (isMemoryPayload) {
    const memory = decodeMemoryPayload(memoryRaw, ids, version);
    return {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: currentRoundValue,
      filterType: "all",
      settings: decodeBankSettings(settingsRaw, version),
      ui,
      memory,
    };
  }

  const masteredIds = decodeMasteredBitmap(masteredBitmapRaw, ids);
  const masteredMistakes =
    version >= 5
      ? decodeMasteredMistakesBitmap(masteredMistakesRaw, masteredIds)
      : {};
  const activePool = decodeActivePool(activeRaw, ids);

  const filterType: QuestionType | "all" =
    CODE_TO_FILTER[filterCodeValue] ?? "all";

  const settings = decodeBankSettings(settingsRaw, version);

  return {
    masteredIds,
    masteredMistakes,
    activePool,
    currentRound: currentRoundValue,
    filterType,
    settings,
    ui,
  };
}

/** 解码记忆模式的 memoryPayload（兼容 v9 旧阶梯格式与 v10 FSRS 格式）。 */
function decodeMemoryPayload(
  raw: unknown,
  questionIds: readonly string[],
  version: number,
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
    const validLength =
      version >= 10
        ? Array.isArray(entry) &&
          (entry.length === 6 ||
            entry.length === 7 ||
            entry.length === 9 ||
            entry.length === 10)
        : Array.isArray(entry) && entry.length === 6;
    if (!validLength) {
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
    ] = entry as unknown[];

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
  let targetRetention: number | undefined;
  if (version >= 10 && settingsRaw[3] !== undefined) {
    if (
      typeof settingsRaw[3] !== "number" ||
      !Number.isFinite(settingsRaw[3])
    ) {
      throw new Error("数据格式无效：记忆模式目标留存率格式错误。");
    }
    targetRetention = settingsRaw[3];
  }

  const settingsInput =
    version >= 10
      ? {
          graduateReviews: graduateParam,
          roundTarget,
          ...(lockRoundPool ? { lockRoundPool: true } : {}),
          ...(targetRetention !== undefined ? { targetRetention } : {}),
        }
      : {
          // v9 历史格式：settingsRaw[0] 为旧版 graduateLevel，由 sanitizeMemorySettings 无损迁移
          graduateLevel: graduateParam,
          roundTarget,
          ...(lockRoundPool ? { lockRoundPool: true } : {}),
        };

  return {
    progress,
    settings: sanitizeMemorySettings(settingsInput),
  };
}
