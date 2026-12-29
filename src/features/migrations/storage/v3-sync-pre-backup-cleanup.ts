/**
 * v3：清理旧版残留于 `localStorage` 中的 `quiz_app_sync_pre_backup`。
 *
 * 同步前自动备份已迁至 `sessionStorage`（关闭标签页后自动清除，不占用 `localStorage` 配额）；
 * 本迁移负责清除旧版本在 `localStorage` 中遗留的同名键，不触碰 `sessionStorage`。
 */

import { STORAGE_KEY_SYNC_PRE_BACKUP } from "@/config/storage";
import type { StorageMigration } from "./types";

export const v3SyncPreBackupCleanupMigration = {
  version: 3,
  id: "v3-sync-pre-backup-cleanup",
  description: "清理旧版残留于 localStorage 的同步前备份键",
  run(storage: Storage): readonly string[] {
    if (storage.getItem(STORAGE_KEY_SYNC_PRE_BACKUP) === null) {
      return [];
    }
    storage.removeItem(STORAGE_KEY_SYNC_PRE_BACKUP);
    return [STORAGE_KEY_SYNC_PRE_BACKUP];
  },
} as const satisfies StorageMigration;
