// @vitest-environment node
/**
 * `src/generalConfig.ts` 单元测试：
 *   - 默认配置、损坏 JSON 降级、陈旧 activeBank 纠偏、库索引去重与旧版 `hash` 字段归一化
 *   - `updateGeneralConfig` 读-改-写不误伤兄弟字段
 *
 * 注：旧版三键（`quiz_app_library` / `active_bank` / `default_settings`）的一次性迁移已收敛至
 * `src/features/migrations/storage/v1-general-config.ts`，对应测试见 `tests/migrations.test.ts`。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEY_GENERAL } from "@/config";
import {
  createDefaultGeneralConfig,
  loadGeneralConfig,
  saveGeneralConfig,
  updateGeneralConfig,
} from "@/generalConfig";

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
