/**
 * 进度导出编码实现（按当前最新格式版本写入）。
 *
 * 编码流程：
 *   StoredState + 当前题库 → 紧凑数组格式 → JSON → deflate-raw 压缩 → Base64url
 *   最终格式：`{16字符hash}.{Base64url压缩数据}`
 */

import { deflateRaw, toBase64url } from "@/lib/compression";
import { sanitizeMemorySettings } from "@/features/memory/settings";
import type { MemoryStoredState, StoredState } from "@/types";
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
} from "./primitives";
import type { ProgressQuestion } from "./types";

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

/** 将学习进度编码为指定版本的紧凑进度串。 */
export async function encodeProgress(
  formatVersion: number,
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
      formatVersion,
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
    formatVersion,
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
