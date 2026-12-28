// @vitest-environment node
/**
 * `src/generalConfig.ts` 单元测试：
 *   - 默认配置、损坏 JSON 降级、陈旧 activeBank 纠偏、库索引去重与旧版 `hash` 字段归一化
 *   - `updateGeneralConfig` 读-改-写不误伤兄弟字段
 *   - 旧版三键（`quiz_app_library` / `active_bank` / `default_settings`）一次性迁移与配额异常降级
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LEGACY_STORAGE_KEY_ACTIVE_BANK,
  LEGACY_STORAGE_KEY_DEFAULT_SETTINGS,
  LEGACY_STORAGE_KEY_LIBRARY,
  STORAGE_KEY_GENERAL,
} from "@/config";
import {
  createDefaultGeneralConfig,
  loadGeneralConfig,
  saveGeneralConfig,
  updateGeneralConfig,
} from "@/generalConfig";
import { makeQuotaError } from "./helpers/fixtures";

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("generalConfig 读写与归一化", () => {
  it("空存储返回默认配置，损坏 JSON 回落默认值且不抛错", () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(loadGeneralConfig()).toEqual(createDefaultGeneralConfig());

    localStorage.setItem(STORAGE_KEY_GENERAL, "{not valid json");
    expect(loadGeneralConfig()).toEqual(createDefaultGeneralConfig());
    expect(errSpy).toHaveBeenCalled();
  });

  it("normalize：去重题库 ID、兼容旧版 hash 字段、丢弃非法条目、修复陈旧 activeBank", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    localStorage.setItem(
      STORAGE_KEY_GENERAL,
      JSON.stringify({
        activeBank: "deleted-bank",
        library: [
          { hash: "b1", name: "旧版题库", count: 5, addedAt: 100 },
          { id: "b1", name: "重复应被丢弃", count: 9, addedAt: 200 },
          { id: "b2", name: "记忆库", mode: "memory", count: 10, addedAt: 300 },
          { id: "", name: "空 id 非法", count: 1, addedAt: 1 },
          { id: "b3", name: "非有限 count", count: Number.NaN, addedAt: 1 },
          null,
        ],
      }),
    );

    const cfg = loadGeneralConfig();
    expect(cfg.library).toEqual([
      { id: "b1", name: "旧版题库", mode: "quiz", count: 5, addedAt: 100 },
      { id: "b2", name: "记忆库", mode: "memory", count: 10, addedAt: 300 },
    ]);
    expect(cfg.activeBank).toBe("b1");
    expect(warnSpy).toHaveBeenCalled();
  });

  it("updateGeneralConfig：只更新 patch 字段，不覆盖其他兄弟字段", () => {
    saveGeneralConfig({
      ...createDefaultGeneralConfig(),
      activeBank: "b1",
      library: [
        { id: "b1", name: "库一", mode: "quiz", count: 3, addedAt: 10 },
      ],
    });

    const updated = updateGeneralConfig({
      globalSettings: {
        ...createDefaultGeneralConfig().globalSettings,
        soundEnabled: true,
      },
    });
    expect(updated.activeBank).toBe("b1");
    expect(updated.library).toHaveLength(1);
    expect(updated.globalSettings.soundEnabled).toBe(true);
    expect(loadGeneralConfig().globalSettings.soundEnabled).toBe(true);
  });
});

describe("旧版三键一次性迁移", () => {
  it("合并旧版 library / active_bank / default_settings（拆分混存的全局与按库设置）并清理旧键", () => {
    localStorage.setItem(
      LEGACY_STORAGE_KEY_LIBRARY,
      JSON.stringify([
        { id: "b1", name: "库一", mode: "quiz", count: 10, addedAt: 1 },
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

    const cfg = loadGeneralConfig();
    expect(cfg.activeBank).toBe("b2");
    expect(cfg.library.map((b) => b.id)).toEqual(["b1", "b2"]);
    expect(cfg.defaultSettings.activePoolSize).toBe(40);
    expect(cfg.globalSettings.soundEnabled).toBe(true);
    expect(cfg.globalSettings.soundVolume).toBe(0.4);

    // 已写入新键并清除旧键
    expect(localStorage.getItem(STORAGE_KEY_GENERAL)).not.toBeNull();
    expect(localStorage.getItem(LEGACY_STORAGE_KEY_LIBRARY)).toBeNull();
    expect(localStorage.getItem(LEGACY_STORAGE_KEY_ACTIVE_BANK)).toBeNull();
    expect(
      localStorage.getItem(LEGACY_STORAGE_KEY_DEFAULT_SETTINGS),
    ).toBeNull();
  });

  it("旧键损坏或迁移写盘遭遇配额满时优雅降级，不抛异常且保留可读结果", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    localStorage.setItem(LEGACY_STORAGE_KEY_LIBRARY, "not-json");
    localStorage.setItem(LEGACY_STORAGE_KEY_ACTIVE_BANK, "missing");
    localStorage.setItem(LEGACY_STORAGE_KEY_DEFAULT_SETTINGS, "{bad");

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw makeQuotaError();
    });

    const cfg = loadGeneralConfig();
    expect(cfg.activeBank).toBeNull();
    expect(cfg.library).toEqual([]);
    expect(warnSpy).toHaveBeenCalled();
  });
});
