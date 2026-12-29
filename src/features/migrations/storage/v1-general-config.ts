/**
 * v1：旧版拆分配置键迁入 `quiz_app_general`，并归一化题库索引中的旧版 `hash` 字段。
 *
 * 历史结构：
 *   - `quiz_app_library`          → `general.library`（旧条目可能用 `hash` 代替 `id`）
 *   - `quiz_app_active_bank`      → `general.activeBank`
 *   - `quiz_app_default_settings` → 拆分为 `general.defaultSettings` + `general.globalSettings`
 *
 * 迁移完成后删除上述三个旧键；若 `quiz_app_general` 已存在，仍会清理残留旧键
 * 并将 `library` 中遗留的 `hash` 条目就地归一化为 `id`。
 */

import { STORAGE_KEY_GENERAL } from "@/config/storage";
import {
  createDefaultBankSettings,
  sanitizeBankSettings,
} from "@/bankSettings";
import {
  createDefaultGlobalSettings,
  sanitizeGlobalSettings,
} from "@/globalSettings";
import { normalizeGeneralConfig, normalizeLibrary } from "@/generalConfig";
import { isRecord } from "@/lib/utils";
import type { BankSummary } from "@/source/types";
import type { StorageMigration } from "./types";

/** 旧版拆分键名，仅本迁移（及对应单元测试）感知。 */
export const LEGACY_STORAGE_KEY_LIBRARY = "quiz_app_library";
export const LEGACY_STORAGE_KEY_ACTIVE_BANK = "quiz_app_active_bank";
export const LEGACY_STORAGE_KEY_DEFAULT_SETTINGS = "quiz_app_default_settings";

const LEGACY_KEYS = [
  LEGACY_STORAGE_KEY_LIBRARY,
  LEGACY_STORAGE_KEY_ACTIVE_BANK,
  LEGACY_STORAGE_KEY_DEFAULT_SETTINGS,
] as const;

function removeLegacyKeys(storage: Storage): string[] {
  const removed: string[] = [];
  for (const key of LEGACY_KEYS) {
    if (storage.getItem(key) !== null) {
      storage.removeItem(key);
      removed.push(key);
    }
  }
  return removed;
}

function hasLegacyHashInLibrary(raw: unknown): boolean {
  if (!isRecord(raw) || !Array.isArray(raw.library)) return false;
  return raw.library.some((item) => isRecord(item) && "hash" in item);
}

export const v1GeneralConfigMigration = {
  version: 1,
  id: "v1-general-config",
  description:
    "将旧版拆分键（library / active_bank / default_settings）迁入 quiz_app_general 并归一化 library.hash",
  run(storage: Storage): readonly string[] {
    const existingGeneralRaw = storage.getItem(STORAGE_KEY_GENERAL);

    if (existingGeneralRaw === null) {
      const legacyLibraryRaw = storage.getItem(LEGACY_STORAGE_KEY_LIBRARY);
      const legacyActiveRaw = storage.getItem(LEGACY_STORAGE_KEY_ACTIVE_BANK);
      const legacyDefaultsRaw = storage.getItem(
        LEGACY_STORAGE_KEY_DEFAULT_SETTINGS,
      );

      if (
        legacyLibraryRaw === null &&
        legacyActiveRaw === null &&
        legacyDefaultsRaw === null
      ) {
        return [];
      }

      let library: BankSummary[] = [];
      if (legacyLibraryRaw !== null) {
        try {
          library = normalizeLibrary(JSON.parse(legacyLibraryRaw));
        } catch (e) {
          console.warn("[migrations:v1] Failed to parse legacy library:", e);
        }
      }

      let defaultSettings = createDefaultBankSettings();
      let globalSettings = createDefaultGlobalSettings();
      if (legacyDefaultsRaw !== null) {
        try {
          const parsed: unknown = JSON.parse(legacyDefaultsRaw);
          defaultSettings = sanitizeBankSettings(parsed);
          // 旧版把全局字段和按库字段混在同一个对象里，这里一并拆出来。
          globalSettings = sanitizeGlobalSettings(parsed);
        } catch (e) {
          console.warn(
            "[migrations:v1] Failed to parse legacy default settings:",
            e,
          );
        }
      }

      const activeBank =
        legacyActiveRaw !== null &&
        library.some((bank) => bank.id === legacyActiveRaw)
          ? legacyActiveRaw
          : (library[0]?.id ?? null);

      const consolidated = normalizeGeneralConfig({
        activeBank,
        library,
        defaultSettings,
        globalSettings,
      });

      // 先落盘新键，成功后再删旧键：若写盘因配额失败，保留旧键以便下次重试。
      storage.setItem(STORAGE_KEY_GENERAL, JSON.stringify(consolidated));
      const removed = removeLegacyKeys(storage);
      return [STORAGE_KEY_GENERAL, ...removed];
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(existingGeneralRaw);
    } catch {
      // JSON 损坏时不提前清理可能残留的旧键，留给 loadGeneralConfig() 走默认降级
      return [];
    }

    const touched: string[] = [];
    if (hasLegacyHashInLibrary(parsed)) {
      const normalized = normalizeGeneralConfig(parsed);
      // 先落盘归一化后的新键，成功后再删残留旧键
      storage.setItem(STORAGE_KEY_GENERAL, JSON.stringify(normalized));
      touched.push(STORAGE_KEY_GENERAL);
    }
    touched.push(...removeLegacyKeys(storage));

    return touched;
  },
} as const satisfies StorageMigration;
