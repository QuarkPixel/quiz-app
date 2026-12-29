/**
 * v2：收敛各题库 `quiz_app_state_<id>` 中遗留的旧版记忆模式字段。
 *
 * 历史字段：
 *   1. 顶层旧版学习轮字段：`round` / `roundGoal` / `roundMastered` / `roundPoolIds` / `learningPool`
 *      → 迁入 `memory.sessions.learning` 并清除顶层旧键；
 *   2. `memory.review` / `memory.retry`
 *      → 迁入 `memory.sessions.review` 并清除旧键；
 *   3. `memory.settings.graduateLevel`
 *      → 无损映射为 `memory.settings.graduateReviews` 并清除旧键。
 *
 * 复用 `store.ts` 与 `features/memory/normalize.ts` 的纯转换函数，避免两套逻辑漂移。
 * 仅对确实包含旧字段的题库执行写回，现代干净数据零写入。
 */

import { STORAGE_PREFIX_STATE } from "@/config/storage";
import { normalizeMemoryState } from "@/features/memory/normalize";
import { sanitizeMemorySettings } from "@/features/memory/settings";
import { isRecord } from "@/lib/utils";
import { normalizeStoredLearningSession } from "@/store";
import type { StorageMigration } from "./types";

const LEGACY_TOP_LEVEL_ROUND_KEYS = [
  "round",
  "roundGoal",
  "roundMastered",
  "roundPoolIds",
  "learningPool",
] as const;

function hasLegacyMemoryFields(parsed: Record<string, unknown>): boolean {
  for (const key of LEGACY_TOP_LEVEL_ROUND_KEYS) {
    if (key in parsed) return true;
  }

  if (isRecord(parsed.memory)) {
    if ("review" in parsed.memory || "retry" in parsed.memory) return true;
    if (
      isRecord(parsed.memory.settings) &&
      "graduateLevel" in parsed.memory.settings
    ) {
      return true;
    }
  }

  return false;
}

function collectStateKeys(storage: Storage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key !== null && key.startsWith(STORAGE_PREFIX_STATE)) {
      keys.push(key);
    }
  }
  return keys;
}

export const v2MemoryStateSchemaMigration = {
  version: 2,
  id: "v2-memory-state-schema",
  description:
    "将题库状态中的旧版顶层学习轮、memory.review/retry 与 graduateLevel 迁入现行 memory 结构",
  run(storage: Storage): readonly string[] {
    const stateKeys = collectStateKeys(storage);
    const touched: string[] = [];

    for (const key of stateKeys) {
      const raw = storage.getItem(key);
      if (raw === null) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!isRecord(parsed) || !hasLegacyMemoryFields(parsed)) continue;

      const memoryBase = normalizeMemoryState(parsed.memory);
      const migratedLearning = normalizeStoredLearningSession(parsed);
      const nextMemory =
        migratedLearning === undefined
          ? memoryBase
          : {
              ...(memoryBase ?? {
                progress: {},
                settings: sanitizeMemorySettings(undefined),
              }),
              sessions: {
                ...(memoryBase?.sessions ?? {}),
                learning: memoryBase?.sessions?.learning ?? migratedLearning,
              },
            };

      const next: Record<string, unknown> = { ...parsed };
      for (const legacyKey of LEGACY_TOP_LEVEL_ROUND_KEYS) {
        delete next[legacyKey];
      }
      if (nextMemory === undefined) {
        delete next.memory;
      } else {
        next.memory = nextMemory;
      }

      storage.setItem(key, JSON.stringify(next));
      touched.push(key);
    }

    return touched;
  },
} as const satisfies StorageMigration;
