/**
 * 进度导入/导出门面模块（按需懒加载）。
 *
 * - **导出（`exportProgress`）**：按 `LATEST_PROGRESS_FORMAT_VERSION` 将长期学习进度
 *   编码为紧凑数组并经 `deflate-raw` + Base64url 封装为 `{16字符hash}.{payload}`；
 * - **导入（`importProgress`）**：完成前缀哈希校验、Base64url 解码、解压与 JSON 解析，
 *   再将紧凑数组委托给 `src/features/migrations/progress/` 按版本号分发解码。
 */

import {
  deflateRaw,
  fromBase64url,
  inflateRaw,
  toBase64url,
} from "@/lib/compression";
import { sanitizeMemorySettings } from "@/features/memory/settings";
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
  FILTER_TO_CODE,
  MEMORY_STATE_TO_CODE,
  buildQuestionIndex,
  encodeActivePool,
  encodeBankSettings,
  encodeMasteredBitmap,
  encodeMasteredMistakesBitmap,
  encodeUiPreferences,
  getExportedMasteredIds,
} from "@/features/migrations/progress/primitives";
import type { MemoryStoredState, StoredState } from "@/types";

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

/** 记忆模式的最新紧凑格式（10 元数组，含 FSRS-5 字段与目标留存率）。 */
async function encodeMemoryProgress(
  formatVersion: number,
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
    formatVersion,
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
 * 将学习进度导出为紧凑编码字符串（异步，因为压缩是异步的）。
 * 返回格式：`{16字符hash}.{Base64url压缩数据}`。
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
  // 导入时记忆设置就会丢失。
  //
  // 记忆分支只关心 memory 段：`masteredIds` / `filterType` 是刷题模式的口径，
  // 提前算它们只会让「题库里没有的旧 id」这类刷题侧的问题把记忆模式的导出也带崩。
  if (memory) {
    return encodeMemoryProgress(
      LATEST_PROGRESS_FORMAT_VERSION,
      state,
      memory,
      hash,
      ids,
      idToIndex,
    );
  }

  const filterCode = FILTER_TO_CODE[state.filterType] ?? 0;
  const exportedMasteredIds = getExportedMasteredIds(state, ids, idToIndex);

  const compact: unknown[] = [
    LATEST_PROGRESS_FORMAT_VERSION,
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

/**
 * 从编码字符串导入学习进度（异步）。
 * 成功返回 `StoredState`，失败抛出 `Error`（message 为中文，可直接展示给用户）。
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

  return decodeProgressCompact(compact, ids, options.expectedMode);
}
