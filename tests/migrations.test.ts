// @vitest-environment node
/**
 * `src/features/migrations/storage/` 本地存储版本化迁移框架与各版本迁移单元测试：
 *   - 注册表顺序校验、存储键不上传（`isSyncableKey === false`）与 `clearAllLocalStorage` 清理
 *   - 执行器语义：全新安装跳过旧迁移、老用户 v0 顺序升级、中间版本续升、高版本不降级、
 *     损坏版本号兜底、幂等性、单步失败保留已完成版本且不阻断启动、存储不可访问安全降级、`storageBus` 广播
 *   - v1（旧版三键合并与 `library.hash` 归一化）、v2（旧版记忆状态字段收敛）、v3（清理旧版 `localStorage` 中的同步前备份）
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STORAGE_KEY_GENERAL,
  STORAGE_KEY_STORAGE_VERSION,
  STORAGE_KEY_SYNC_PRE_BACKUP,
  STORAGE_PREFIX_STATE,
} from "@/config";
import { loadGeneralConfig } from "@/generalConfig";
import { subscribeStorageWrite } from "@/lib/storageBus";
import {
  LATEST_STORAGE_VERSION,
  STORAGE_MIGRATIONS,
  STORAGE_MIGRATIONS_VERSION_ORDER_OK,
  readStorageVersion,
  runStorageMigrations,
  validateMigrations,
  type StorageMigration,
} from "@/features/migrations/storage";
import {
  LEGACY_STORAGE_KEY_ACTIVE_BANK,
  LEGACY_STORAGE_KEY_DEFAULT_SETTINGS,
  LEGACY_STORAGE_KEY_LIBRARY,
  v1GeneralConfigMigration,
} from "@/features/migrations/storage/v1-general-config";
import { v2MemoryStateSchemaMigration } from "@/features/migrations/storage/v2-memory-state-schema";
import { v3SyncPreBackupCleanupMigration } from "@/features/migrations/storage/v3-sync-pre-backup-cleanup";
import { isSyncableKey } from "@/features/sync/storage";
import { clearAllLocalStorage } from "@/features/sync/localBackup";
import { makeQuotaError } from "./helpers/fixtures";

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("迁移注册表与存储契约", () => {
  it("内置迁移清单版本号从 1 开始严格递增且与 LATEST_STORAGE_VERSION 一致", () => {
    expect(STORAGE_MIGRATIONS_VERSION_ORDER_OK).toBe(true);
    expect(STORAGE_MIGRATIONS.length).toBeGreaterThanOrEqual(3);
    expect(() => validateMigrations(STORAGE_MIGRATIONS)).not.toThrow();
    STORAGE_MIGRATIONS.forEach((m, index) => {
      expect(m.version).toBe(index + 1);
    });
    expect(LATEST_STORAGE_VERSION).toBe(
      STORAGE_MIGRATIONS[STORAGE_MIGRATIONS.length - 1].version,
    );
  });

  it("validateMigrations 拒绝非正整数、重复或倒序版本号", () => {
    const stub = (version: number): StorageMigration => ({
      version,
      id: `v${version}`,
      description: "",
      run: () => [],
    });

    expect(() => validateMigrations([stub(0)])).toThrow();
    expect(() => validateMigrations([stub(-1)])).toThrow();
    expect(() => validateMigrations([stub(1.5)])).toThrow();
    expect(() => validateMigrations([stub(1), stub(1)])).toThrow();
    expect(() => validateMigrations([stub(2), stub(1)])).toThrow();
  });

  it("迁移版本号键绝不参与云同步，且会被 clearAllLocalStorage 一并清除", () => {
    expect(isSyncableKey(STORAGE_KEY_STORAGE_VERSION)).toBe(false);

    localStorage.setItem(
      STORAGE_KEY_STORAGE_VERSION,
      String(LATEST_STORAGE_VERSION),
    );
    clearAllLocalStorage();
    expect(localStorage.getItem(STORAGE_KEY_STORAGE_VERSION)).toBeNull();
  });
});

describe("runStorageMigrations 执行器语义", () => {
  it("全新用户首次启动：跳过旧迁移并直接写入最新版本号", () => {
    const spyRun = vi.fn(() => []);
    const custom: StorageMigration[] = [
      { version: 1, id: "m1", description: "", run: spyRun },
      { version: 2, id: "m2", description: "", run: spyRun },
    ];

    const result = runStorageMigrations({ migrations: custom });
    expect(result).toEqual({ status: "fresh", toVersion: 2 });
    expect(spyRun).not.toHaveBeenCalled();
    expect(readStorageVersion()).toBe(2);
  });

  it("已是最新版本或更高版本：直接跳过且不降级版本号", () => {
    localStorage.setItem(
      STORAGE_KEY_STORAGE_VERSION,
      String(LATEST_STORAGE_VERSION),
    );
    expect(runStorageMigrations()).toEqual({
      status: "up-to-date",
      version: LATEST_STORAGE_VERSION,
    });

    localStorage.setItem(
      STORAGE_KEY_STORAGE_VERSION,
      String(LATEST_STORAGE_VERSION + 5),
    );
    expect(runStorageMigrations()).toEqual({
      status: "up-to-date",
      version: LATEST_STORAGE_VERSION + 5,
    });
    expect(readStorageVersion()).toBe(LATEST_STORAGE_VERSION + 5);
  });

  it("从任意中间版本起仅按序执行更高版本迁移", () => {
    const order: number[] = [];
    const custom: StorageMigration[] = [
      {
        version: 1,
        id: "m1",
        description: "",
        run: () => {
          order.push(1);
          return [];
        },
      },
      {
        version: 2,
        id: "m2",
        description: "",
        run: (s) => {
          order.push(2);
          s.setItem("quiz_app_custom", "v2");
          return ["quiz_app_custom"];
        },
      },
      {
        version: 3,
        id: "m3",
        description: "",
        run: () => {
          order.push(3);
          return [];
        },
      },
    ];

    localStorage.setItem(STORAGE_KEY_STORAGE_VERSION, "1");
    const result = runStorageMigrations({ migrations: custom });
    expect(result).toEqual({
      status: "migrated",
      fromVersion: 1,
      toVersion: 3,
      applied: [2, 3],
      changed: [2],
    });
    expect(order).toEqual([2, 3]);
    expect(readStorageVersion()).toBe(3);
  });

  it("损坏的版本号视为 v0 并安全重跑幂等迁移", () => {
    localStorage.setItem(STORAGE_KEY_STORAGE_VERSION, "corrupted");
    localStorage.setItem(STORAGE_KEY_SYNC_PRE_BACKUP, '{"kind":"old"}');

    const result = runStorageMigrations();
    expect(result.status).toBe("migrated");
    if (result.status === "migrated") {
      expect(result.fromVersion).toBe(0);
      expect(result.toVersion).toBe(LATEST_STORAGE_VERSION);
      expect(result.changed).toContain(3);
    }
    expect(localStorage.getItem(STORAGE_KEY_SYNC_PRE_BACKUP)).toBeNull();
    expect(readStorageVersion()).toBe(LATEST_STORAGE_VERSION);
  });

  it("单条迁移失败时停止后续迁移、保留已完成版本号，且不抛异常阻断启动", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const v3Spy = vi.fn(() => []);
    const custom: StorageMigration[] = [
      {
        version: 1,
        id: "m1",
        description: "",
        run: (s) => {
          s.setItem("quiz_app_step1", "ok");
          return ["quiz_app_step1"];
        },
      },
      {
        version: 2,
        id: "m2",
        description: "",
        run: () => {
          throw makeQuotaError();
        },
      },
      {
        version: 3,
        id: "m3",
        description: "",
        run: v3Spy,
      },
    ];

    localStorage.setItem("quiz_app_general", "{}");
    const result = runStorageMigrations({ migrations: custom });

    expect(result.status).toBe("failed");
    if (result.status === "failed") {
      expect(result.fromVersion).toBe(0);
      expect(result.toVersion).toBe(1);
      expect(result.applied).toEqual([1]);
      expect(result.changed).toEqual([1]);
      expect(result.failedVersion).toBe(2);
    }
    expect(v3Spy).not.toHaveBeenCalled();
    expect(readStorageVersion()).toBe(1);
    expect(warnSpy).toHaveBeenCalled();
  });

  it("存储不可访问或完全不可写时优雅降级返回 unavailable", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(runStorageMigrations({ storage: null })).toEqual({
      status: "unavailable",
    });

    const blocked = createMemoryStorage();
    vi.spyOn(blocked, "setItem").mockImplementation(() => {
      throw makeQuotaError();
    });
    expect(runStorageMigrations({ storage: blocked })).toEqual({
      status: "unavailable",
    });
    expect(warnSpy).toHaveBeenCalled();
  });

  it("迁移写入键后通过 storageBus 广播，且重复执行为幂等空跑", () => {
    const notified: string[] = [];
    const unsubscribe = subscribeStorageWrite((key) => notified.push(key));

    localStorage.setItem(
      LEGACY_STORAGE_KEY_LIBRARY,
      JSON.stringify([
        { id: "b1", name: "库一", mode: "quiz", count: 5, addedAt: 1 },
      ]),
    );
    localStorage.setItem(LEGACY_STORAGE_KEY_ACTIVE_BANK, "b1");

    const first = runStorageMigrations();
    unsubscribe();

    expect(first.status).toBe("migrated");
    expect(notified).toContain(STORAGE_KEY_GENERAL);

    const second = runStorageMigrations();
    expect(second).toEqual({
      status: "up-to-date",
      version: LATEST_STORAGE_VERSION,
    });
  });
});

describe("v1：旧版拆分配置键迁入 quiz_app_general", () => {
  it("合并 library / active_bank / default_settings（拆分全局与按库设置）并清理旧键", () => {
    localStorage.setItem(
      LEGACY_STORAGE_KEY_LIBRARY,
      JSON.stringify([
        { hash: "b1", name: "库一", mode: "quiz", count: 10, addedAt: 1 },
        { id: "b2", name: "库二", mode: "memory", count: 20, addedAt: 2 },
      ]),
    );
    localStorage.setItem(LEGACY_STORAGE_KEY_ACTIVE_BANK, "b2");
    localStorage.setItem(
      LEGACY_STORAGE_KEY_DEFAULT_SETTINGS,
      JSON.stringify({
        activePoolSize: 40,
        soundEnabled: true,
        soundVolume: 0.4,
      }),
    );

    const touched = v1GeneralConfigMigration.run(localStorage);
    expect(touched).toContain(STORAGE_KEY_GENERAL);

    const cfg = loadGeneralConfig();
    expect(cfg.activeBank).toBe("b2");
    expect(cfg.library.map((b) => b.id)).toEqual(["b1", "b2"]);
    expect(cfg.defaultSettings.activePoolSize).toBe(40);
    expect(cfg.globalSettings.soundEnabled).toBe(true);
    expect(cfg.globalSettings.soundVolume).toBe(0.4);

    expect(localStorage.getItem(LEGACY_STORAGE_KEY_LIBRARY)).toBeNull();
    expect(localStorage.getItem(LEGACY_STORAGE_KEY_ACTIVE_BANK)).toBeNull();
    expect(
      localStorage.getItem(LEGACY_STORAGE_KEY_DEFAULT_SETTINGS),
    ).toBeNull();

    // 幂等：再次执行零写入
    expect(v1GeneralConfigMigration.run(localStorage)).toEqual([]);
  });

  it("旧键 JSON 损坏时优雅降级；写盘配额失败时保留旧键供下次重试", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    localStorage.setItem(LEGACY_STORAGE_KEY_LIBRARY, "not-json");
    localStorage.setItem(LEGACY_STORAGE_KEY_ACTIVE_BANK, "missing");
    localStorage.setItem(LEGACY_STORAGE_KEY_DEFAULT_SETTINGS, "{bad");

    const storage = createMemoryStorage({
      [LEGACY_STORAGE_KEY_LIBRARY]: "not-json",
      [LEGACY_STORAGE_KEY_ACTIVE_BANK]: "missing",
      [LEGACY_STORAGE_KEY_DEFAULT_SETTINGS]: "{bad",
    });
    vi.spyOn(storage, "setItem").mockImplementation(() => {
      throw makeQuotaError();
    });

    const result = runStorageMigrations({
      storage,
      migrations: [v1GeneralConfigMigration],
    });
    expect(result.status).toBe("failed");
    // 写盘失败时旧键未被误删
    expect(storage.getItem(LEGACY_STORAGE_KEY_LIBRARY)).toBe("not-json");
    expect(warnSpy).toHaveBeenCalled();

    // 正常存储上损坏旧键可完成降级迁移并清理旧键
    v1GeneralConfigMigration.run(localStorage);
    expect(loadGeneralConfig().library).toEqual([]);
    expect(localStorage.getItem(LEGACY_STORAGE_KEY_LIBRARY)).toBeNull();
  });

  it("quiz_app_general 已存在时：归一化 library.hash 并清理残留旧键", () => {
    localStorage.setItem(
      STORAGE_KEY_GENERAL,
      JSON.stringify({
        activeBank: "b1",
        library: [{ hash: "b1", name: "老库", count: 3, addedAt: 10 }],
      }),
    );
    localStorage.setItem(LEGACY_STORAGE_KEY_ACTIVE_BANK, "b1");

    const touched = v1GeneralConfigMigration.run(localStorage);
    expect(touched).toContain(STORAGE_KEY_GENERAL);
    expect(touched).toContain(LEGACY_STORAGE_KEY_ACTIVE_BANK);

    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY_GENERAL)!) as {
      library: Record<string, unknown>[];
    };
    expect(parsed.library[0]).toMatchObject({ id: "b1" });
    expect("hash" in parsed.library[0]).toBe(false);
    expect(localStorage.getItem(LEGACY_STORAGE_KEY_ACTIVE_BANK)).toBeNull();

    // 幂等
    expect(v1GeneralConfigMigration.run(localStorage)).toEqual([]);
  });

  it("quiz_app_general 存在但 JSON 损坏时：不覆写也不提前删除残留旧键", () => {
    localStorage.setItem(STORAGE_KEY_GENERAL, "{broken");
    localStorage.setItem(LEGACY_STORAGE_KEY_ACTIVE_BANK, "b1");
    localStorage.setItem(
      LEGACY_STORAGE_KEY_LIBRARY,
      JSON.stringify([
        { id: "b1", name: "老库", mode: "quiz", count: 3, addedAt: 10 },
      ]),
    );

    expect(v1GeneralConfigMigration.run(localStorage)).toEqual([]);
    expect(localStorage.getItem(STORAGE_KEY_GENERAL)).toBe("{broken");
    expect(localStorage.getItem(LEGACY_STORAGE_KEY_ACTIVE_BANK)).toBe("b1");
    expect(localStorage.getItem(LEGACY_STORAGE_KEY_LIBRARY)).not.toBeNull();
  });
});

describe("v2：题库状态旧版记忆模式字段收敛", () => {
  it("迁入顶层学习轮、memory.review/retry 与 graduateLevel，并删除旧键", () => {
    const key = `${STORAGE_PREFIX_STATE}bank_mem`;
    localStorage.setItem(
      key,
      JSON.stringify({
        masteredIds: [],
        activePool: [],
        currentRound: 0,
        filterType: "all",
        roundGoal: 5,
        roundMastered: 1,
        roundPoolIds: ["q1", "q2", "q3"],
        learningPool: [{ id: "q1" }, { id: "q2" }],
        memory: {
          progress: {},
          settings: { graduateLevel: 6, roundTarget: 5 },
          review: { day: 20260401, reviewedIds: ["q9"] },
          retry: { day: 20260401, targets: { q8: 2 } },
        },
      }),
    );

    const touched = v2MemoryStateSchemaMigration.run(localStorage);
    expect(touched).toEqual([key]);

    const migrated = JSON.parse(localStorage.getItem(key)!) as Record<
      string,
      unknown
    >;
    expect("roundGoal" in migrated).toBe(false);
    expect("roundMastered" in migrated).toBe(false);
    expect("roundPoolIds" in migrated).toBe(false);
    expect("learningPool" in migrated).toBe(false);

    const memory = migrated.memory as Record<string, unknown>;
    expect("review" in memory).toBe(false);
    expect("retry" in memory).toBe(false);
    expect(memory.settings).toMatchObject({
      graduateReviews: 3,
      roundTarget: 5,
    });
    expect(
      "graduateLevel" in (memory.settings as Record<string, unknown>),
    ).toBe(false);

    const sessions = memory.sessions as {
      learning?: { round: { cardIds: string[]; goal: number } };
      review?: {
        day: number;
        doneIds: string[];
        targets: Record<string, number>;
      };
    };
    expect(sessions.learning?.round.cardIds).toEqual(["q1", "q2"]);
    expect(sessions.learning?.round.goal).toBe(2);
    expect(sessions.review?.day).toBe(20260401);
    expect(sessions.review?.doneIds).toEqual(["q9"]);
    expect(sessions.review?.targets).toEqual({ q8: 2 });

    // 幂等：再次执行零写入
    expect(v2MemoryStateSchemaMigration.run(localStorage)).toEqual([]);
  });

  it("纯刷题题库与已干净的记忆题库零写入，损坏 JSON 安全跳过", () => {
    const quizKey = `${STORAGE_PREFIX_STATE}bank_quiz`;
    const cleanQuizRaw = JSON.stringify({
      masteredIds: ["q1"],
      activePool: [{ id: "q2", consecutiveCorrect: 1, hasEverMistaken: false }],
      currentRound: 3,
      filterType: "all",
    });
    const brokenKey = `${STORAGE_PREFIX_STATE}bank_broken`;
    localStorage.setItem(quizKey, cleanQuizRaw);
    localStorage.setItem(brokenKey, "{invalid");

    expect(v2MemoryStateSchemaMigration.run(localStorage)).toEqual([]);
    expect(localStorage.getItem(quizKey)).toBe(cleanQuizRaw);
    expect(localStorage.getItem(brokenKey)).toBe("{invalid");
  });

  it("已结束的旧版 roundGoal: 0 仅清理旧键，不凭空构造 memory 段", () => {
    const key = `${STORAGE_PREFIX_STATE}bank_done_round`;
    localStorage.setItem(
      key,
      JSON.stringify({
        masteredIds: [],
        activePool: [],
        currentRound: 0,
        filterType: "all",
        roundGoal: 0,
      }),
    );

    const touched = v2MemoryStateSchemaMigration.run(localStorage);
    expect(touched).toEqual([key]);
    const parsed = JSON.parse(localStorage.getItem(key)!) as Record<
      string,
      unknown
    >;
    expect("roundGoal" in parsed).toBe(false);
    expect("memory" in parsed).toBe(false);
  });
});

describe("v3：清理旧版残留于 localStorage 的 quiz_app_sync_pre_backup", () => {
  it("仅删除 localStorage 中的旧键，不影响 sessionStorage", () => {
    const ls = createMemoryStorage({
      [STORAGE_KEY_SYNC_PRE_BACKUP]: '{"kind":"quiz-app-backup"}',
      [STORAGE_KEY_GENERAL]: "{}",
    });

    expect(v3SyncPreBackupCleanupMigration.run(ls)).toEqual([
      STORAGE_KEY_SYNC_PRE_BACKUP,
    ]);
    expect(ls.getItem(STORAGE_KEY_SYNC_PRE_BACKUP)).toBeNull();
    expect(ls.getItem(STORAGE_KEY_GENERAL)).toBe("{}");

    // 幂等
    expect(v3SyncPreBackupCleanupMigration.run(ls)).toEqual([]);
  });
});
