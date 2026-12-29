/**
 * 本地存储版本化迁移框架的类型定义。
 *
 * 每条迁移独立成一个文件（`v<N>-<slug>.ts`），在 `src/features/migrations/storage/index.ts` 中
 * 按版本号严格递增登记，由 `runStorageMigrations()` 在应用启动时按序执行。
 */

export interface StorageMigration {
  /** 严格递增的正整数版本号（1, 2, 3, ...），不可跳过或重复。 */
  readonly version: number;
  /** 机器可读的稳定标识（用于日志与诊断）。 */
  readonly id: string;
  /** 简短说明该迁移变更了什么。 */
  readonly description: string;
  /**
   * 针对 `storage` 执行一次性迁移。
   *
   * 约束：
   * - 必须幂等：在已迁移的数据上再次执行应安全空跑并返回空数组；
   * - 返回本次实际改写或删除的键名列表（用于判定是否发生改动与通过 `storageBus` 广播）。
   */
  run(storage: Storage): readonly string[];
}

export interface RunMigrationsOptions {
  /** 自定义存储实现（默认使用全局 `localStorage`）。 */
  storage?: Storage | null;
  /** 自定义迁移清单（默认使用 `STORAGE_MIGRATIONS`，供单元测试注入）。 */
  migrations?: readonly StorageMigration[];
  /** 是否在迁移修改键后经 `storageBus` 广播（默认 `true`）。 */
  notify?: boolean;
}

/** `runStorageMigrations()` 的显式结果判别联合。 */
export type RunMigrationsResult =
  | {
      /** 存储不可访问或不可写入（例如隐私模式 / 浏览器拦截）。 */
      status: "unavailable";
    }
  | {
      /** 全新安装（本地没有任何应用键），直接写入最新版本号并跳过历史迁移。 */
      status: "fresh";
      toVersion: number;
    }
  | {
      /** 已是最新（或更高）版本，无需迁移。 */
      status: "up-to-date";
      version: number;
    }
  | {
      /** 成功按序执行了待迁移版本。 */
      status: "migrated";
      fromVersion: number;
      toVersion: number;
      applied: readonly number[];
      changed: readonly number[];
    }
  | {
      /** 某条迁移或版本持久化失败，已停止后续迁移；`toVersion` 为已成功落盘的最高版本。 */
      status: "failed";
      fromVersion: number;
      toVersion: number;
      applied: readonly number[];
      changed: readonly number[];
      failedVersion: number;
      error: unknown;
    };
