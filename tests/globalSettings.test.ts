import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  applyFontFamily,
  createDefaultGlobalSettings,
  sanitizeGlobalSettings,
} from "../src/globalSettings";
import { globalSettingsStore } from "../src/features/globalSettings.svelte";
import { SOUND_VOLUME_DEFAULT, STORAGE_KEY_GENERAL } from "../src/config";

beforeEach(() => {
  localStorage.clear();
  globalSettingsStore.reload();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  globalSettingsStore.reload();
});

describe("sanitizeGlobalSettings", () => {
  it("缺失 / 非对象时回落到代码默认值", () => {
    expect(sanitizeGlobalSettings(undefined)).toEqual(
      createDefaultGlobalSettings(),
    );
    expect(sanitizeGlobalSettings(null)).toEqual(createDefaultGlobalSettings());
    expect(sanitizeGlobalSettings("nope")).toEqual(
      createDefaultGlobalSettings(),
    );
  });

  it("只接受 boolean，其他值回退默认", () => {
    expect(
      sanitizeGlobalSettings({
        soundEnabled: true,
        autoSubmitOnSelection: false,
        autoNextOnCorrect: true,
      }),
    ).toEqual({
      soundEnabled: true,
      soundVolume: SOUND_VOLUME_DEFAULT,
      autoSubmitOnSelection: false,
      autoNextOnCorrect: true,
      fontFamily: "sans",
    });

    const defaults = createDefaultGlobalSettings();
    expect(
      sanitizeGlobalSettings({
        soundEnabled: 1,
        autoSubmitOnSelection: "yes",
        autoNextOnCorrect: 0,
      }),
    ).toEqual(defaults);
  });

  it("音量：只接受有限数字，钳到 0–1，保留两位小数", () => {
    expect(sanitizeGlobalSettings({ soundVolume: 0.35 }).soundVolume).toBe(
      0.35,
    );
    expect(sanitizeGlobalSettings({ soundVolume: 4 }).soundVolume).toBe(1);
    expect(sanitizeGlobalSettings({ soundVolume: -1 }).soundVolume).toBe(0);
    expect(
      sanitizeGlobalSettings({ soundVolume: 0.333 }).soundVolume,
    ).toBe(0.33);
    expect(sanitizeGlobalSettings({ soundVolume: "loud" }).soundVolume).toBe(
      SOUND_VOLUME_DEFAULT,
    );
    expect(sanitizeGlobalSettings({ soundVolume: NaN }).soundVolume).toBe(
      SOUND_VOLUME_DEFAULT,
    );
  });

  it("字体：只接受 sans / serif，其余回落默认 sans", () => {
    expect(sanitizeGlobalSettings({ fontFamily: "serif" }).fontFamily).toBe(
      "serif",
    );
    expect(sanitizeGlobalSettings({ fontFamily: "sans" }).fontFamily).toBe(
      "sans",
    );
    expect(sanitizeGlobalSettings({ fontFamily: "mono" }).fontFamily).toBe(
      "sans",
    );
    expect(sanitizeGlobalSettings({ fontFamily: 123 }).fontFamily).toBe("sans");
  });
});

describe("applyFontFamily", () => {
  afterEach(() => {
    delete document.documentElement.dataset.font;
  });

  it("serif 时在根节点写入 data-font=\"serif\"，切回 sans 时移除", () => {
    applyFontFamily("serif");
    expect(document.documentElement.dataset.font).toBe("serif");

    applyFontFamily("sans");
    expect(document.documentElement.dataset.font).toBeUndefined();
  });
});

describe("globalSettingsStore", () => {
  it("update 会合并并写回 general 配置的 globalSettings", () => {
    globalSettingsStore.update({ autoNextOnCorrect: true });

    expect(globalSettingsStore.value.autoNextOnCorrect).toBe(true);
    const general = JSON.parse(
      localStorage.getItem(STORAGE_KEY_GENERAL) ?? "{}",
    );
    expect(general.globalSettings.autoNextOnCorrect).toBe(true);
  });

  it("reload 会读取 external 写入的 general 配置", () => {
    localStorage.setItem(
      STORAGE_KEY_GENERAL,
      JSON.stringify({
        globalSettings: {
          soundEnabled: true,
          autoSubmitOnSelection: false,
          autoNextOnCorrect: true,
        },
      }),
    );

    globalSettingsStore.reload();

    expect(globalSettingsStore.value).toEqual({
      soundEnabled: true,
      soundVolume: SOUND_VOLUME_DEFAULT,
      autoSubmitOnSelection: false,
      autoNextOnCorrect: true,
      fontFamily: "sans",
    });
  });

  it("配额异常时不抛错", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceeded");
      });

    expect(() =>
      globalSettingsStore.update({ soundEnabled: true }),
    ).not.toThrow();
    expect(warn).toHaveBeenCalled();
    setItem.mockRestore();
  });
});
