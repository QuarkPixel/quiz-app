/**
 * 本地存储版本化迁移注册表与执行器。
 *
 * ── 架构边界 ────────────────────────────────────────────────────────────────
 *
 * 1. **本模块（启动期一次性迁移）**：
 *    在 `src/main.ts` 挂载应用前运行，按版本号严格递增演化本机 `localStorage` 的
 *    键布局与存量结构，并将已完成的最高版本号持久化至 `STORAGE_KEY_STORAGE_VERSION`
 *    （设备本地键，不参与云同步）。
 * 2. **外部旧格式兼容（读时归一化 / 导入解码）**：
 *    历史备份文件（`src/features/migrations/progress/` v4–v10、`parseLocalBackup`）与云同步远端旧快照
 *    在启动迁移之后仍可能被读入，因此 `generalConfig` / `store` / `memory/normalize` /
 *    `memory/settings` 仍保留纯读时归一化；本模块直接复用同一套纯转换函数，保持单一真相。
 *
 * ── 新增迁移步骤 ────────────────────────────────────────────────────────────
 *
 * 1. 新增 `src/features/migrations/storage/v<N>-<slug>.ts`，导出 `version: N` 的 `StorageMigration`（确保幂等）；
 * 2. 追加到下方 `STORAGE_MIGRATIONS` 末尾（编译期护栏强制版本号严格连续 1..N）；
 * 3. 在 `tests/migrations.test.ts` 中补充该版本的正向、幂等与异常回归测试。
 */

import { STORAGE_KEY_STORAGE_VERSION } from "@/config/storage";
import { notifyStorageWrite } from "@/lib/storageBus";
import type {
  RunMigrationsOptions,
  RunMigrationsResult,
  StorageMigration,
} from "./types";
import { v1GeneralConfigMigration } from "./v1-general-config";
import { v2MemoryStateSchemaMigration } from "./v2-memory-state-schema";
import { v3SyncPreBackupCleanupMigration } from "./v3-sync-pre-backup-cleanup";

export type {
  RunMigrationsOptions,
  RunMigrationsResult,
  StorageMigration,
} from "./types";

/** 全部本地存储迁移的有序清单（版本号严格连续 1..N）。 */
export const STORAGE_MIGRATIONS = [
  v1GeneralConfigMigration,
  v2MemoryStateSchemaMigration,
  v3SyncPreBackupCleanupMigration,
] as const satisfies readonly StorageMigration[];

/**
 * 编译期护栏：强制 `STORAGE_MIGRATIONS` 的 `version` 从 1 开始严格连续递增，
 * 杜绝跳号、倒序或重复版本号。
 */
type AssertSequentialVersions<
  T extends readonly StorageMigration[],
  Acc extends readonly unknown[] = [],
> = T extends readonly [
  infer Head extends StorageMigration,
  ...infer Tail extends readonly StorageMigration[],
]
  ? Head["version"] extends [...Acc, unknown]["length"]
    ? AssertSequentialVersions<Tail, [...Acc, unknown]>
    : never
  : true;

export const STORAGE_MIGRATIONS_VERSION_ORDER_OK: AssertSequentialVersions<
  typeof STORAGE_MIGRATIONS
> = true;

/** 当前代码支持的最新本地存储结构版本号。 */
export const LATEST_STORAGE_VERSION: number =
  STORAGE_MIGRATIONS[STORAGE_MIGRATIONS.length - 1].version;

const APP_STORAGE_PREFIX = "quiz_app_";

function getDefaultLocalStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** 运行期校验（兜底单元测试中传入自定义 `migrations` 列表的场景）。 */
export function validateMigrations(
  migrations: readonly StorageMigration[],
): void {
  let prevVersion = 0;
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version <= 0) {
      throw new Error(
        `Invalid migration version: ${String(migration.version)} (${migration.id})`,
      );
    }
    if (migration.version <= prevVersion) {
      throw new Error(
        `Migration versions must be strictly increasing: v${migration.version} after v${prevVersion} (${migration.id})`,
      );
    }
    prevVersion = migration.version;
  }
}

function hasAnyAppStorageData(storage: Storage): boolean {
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (
      key !== null &&
      key.startsWith(APP_STORAGE_PREFIX) &&
      key !== STORAGE_KEY_STORAGE_VERSION
    ) {
      return true;
    }
  }
  return false;
}

/** 读取当前已完成的本地存储版本号；未记录或损坏返回 `null`。 */
export function readStorageVersion(
  storage: Storage | null = getDefaultLocalStorage(),
): number | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_KEY_STORAGE_VERSION);
    if (raw === null || raw.trim() === "") return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 按版本号顺序执行所有未完成的本地存储迁移。
 *
 * - 全新安装（无任何 `quiz_app_*` 键）：直接写入最新版本号并跳过历史迁移；
 * - 已有数据但无版本号（老用户升级）：视为 v0，依次执行 1..N；
 * - 每条迁移成功后立即持久化版本号；若中途失败（如配额满），停止后续迁移并保留
 *   已完成版本，确保下次启动可续跑，绝不抛异常阻断应用挂载。
 */
export function runStorageMigrations(
  options: RunMigrationsOptions = {},
): RunMigrationsResult {
  const migrations = options.migrations ?? STORAGE_MIGRATIONS;
  validateMigrations(migrations);

  const storage =
    options.storage !== undefined ? options.storage : getDefaultLocalStorage();
  if (!storage) {
    return { status: "unavailable" };
  }

  const latestVersion =
    migrations.length > 0 ? migrations[migrations.length - 1].version : 0;

  let storedVersion: number | null;
  let hasAppData: boolean;
  try {
    const raw = storage.getItem(STORAGE_KEY_STORAGE_VERSION);
    if (raw !== null) {
      const trimmed = raw.trim();
      const parsed = trimmed === "" ? Number.NaN : Number(trimmed);
      storedVersion = Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
    } else {
      storedVersion = null;
    }
    hasAppData = storedVersion !== null || hasAnyAppStorageData(storage);
  } catch (error) {
    console.warn("[migrations] 无法访问本地存储，已跳过迁移:", error);
    return { status: "unavailable" };
  }

  // 全新用户：无历史数据，直接标记最新版本，跳过旧迁移
  if (storedVersion === null && !hasAppData) {
    try {
      storage.setItem(STORAGE_KEY_STORAGE_VERSION, String(latestVersion));
      return { status: "fresh", toVersion: latestVersion };
    } catch (error) {
      console.warn("[migrations] 写入初始存储版本号失败:", error);
      return { status: "unavailable" };
    }
  }

  const fromVersion = storedVersion ?? 0;
  if (fromVersion >= latestVersion) {
    return { status: "up-to-date", version: fromVersion };
  }

  const pending = migrations.filter((m) => m.version > fromVersion);
  const applied: number[] = [];
  const changed: number[] = [];
  const touchedKeys = new Set<string>();
  let committedVersion = fromVersion;

  for (const migration of pending) {
    try {
      const modifiedKeys = migration.run(storage);
      storage.setItem(STORAGE_KEY_STORAGE_VERSION, String(migration.version));
      committedVersion = migration.version;
      applied.push(migration.version);
      if (modifiedKeys.length > 0) {
        changed.push(migration.version);
        for (const key of modifiedKeys) {
          touchedKeys.add(key);
        }
      }
    } catch (error) {
      console.warn(
        `[migrations] 迁移 v${migration.version} (${migration.id}) 失败:`,
        error,
      );
      if (options.notify !== false) {
        for (const key of touchedKeys) {
          notifyStorageWrite(key);
        }
      }
      return {
        status: "failed",
        fromVersion,
        toVersion: committedVersion,
        applied,
        changed,
        failedVersion: migration.version,
        error,
      };
    }
  }

  if (options.notify !== false) {
    for (const key of touchedKeys) {
      notifyStorageWrite(key);
    }
  }

  return {
    status: "migrated",
    fromVersion,
    toVersion: committedVersion,
    applied,
    changed,
  };
}
