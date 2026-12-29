import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";

import GlobalSettings from "./harnesses/GlobalSettingsHarness.svelte";
import { globalSettingsStore } from "@/features/globalSettings.svelte";
import { appSound } from "@/sound";

/**
 * 全局设置面板里「音效」这一组的行为：
 *   - 音量是**子项**：音效关着时整行不渲染，打开才出现，并且比主项更小更淡；
 *   - 音量滑杆**每一档**都落盘并试听（不是松手才响）；
 *   - switch 按结果状态响开 / 关。
 *
 * 只测这一组；SyncSettings 的细节由 `syncSettings.test.ts` 守。
 */

let destroy: (() => void) | null = null;

function mountPanel(): void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const app = mount(GlobalSettings, {
    target: host,
    props: { open: true },
  });
  flushSync();
  destroy = () => {
    void unmount(app);
    host.remove();
  };
}

function soundSwitch(): HTMLElement {
  const el = document.querySelector<HTMLElement>("#global-sound-enabled");
  if (!el) throw new Error("找不到音效开关");
  return el;
}

beforeEach(() => {
  localStorage.clear();
  globalSettingsStore.reload();
});

afterEach(() => {
  vi.restoreAllMocks();
  destroy?.();
  destroy = null;
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  localStorage.clear();
  globalSettingsStore.reload();
});

describe("音效与音量子项", () => {
  it("音效关着不渲染音量行；打开后才出现，且标签更小更淡", () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    mountPanel();

    expect(
      document.querySelector("#global-sound-volume"),
      "音效关着时不该有音量子项",
    ).toBeNull();

    soundSwitch().click();
    flushSync();

    expect(play).toHaveBeenCalledWith("sound-enabled");
    const label = document.querySelector<HTMLElement>(
      'label[for="global-sound-volume"]',
    );
    expect(label, "打开音效后音量子项要出现").not.toBeNull();
    expect(label!.className).toContain("text-xs");
    expect(label!.className).toContain("text-muted-foreground");
    expect(
      label!.closest(".mb-1\\.5"),
      "子项下方要留出额外间距",
    ).not.toBeNull();
    expect(document.querySelector("#global-sound-volume")).not.toBeNull();
  });

  it("音量滑杆按一档就落盘并立刻试听（不用等松手）", () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    mountPanel();
    soundSwitch().click();
    flushSync();
    play.mockClear();

    const before = globalSettingsStore.value.soundVolume;
    const thumb = document.querySelector<HTMLElement>("#global-sound-volume");
    if (!thumb) throw new Error("音量滑杆没渲染出来");

    thumb.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    flushSync();

    expect(globalSettingsStore.value.soundVolume).toBeGreaterThan(before);
    expect(play).toHaveBeenCalledWith("volume-changed", {
      cooldownMs: 45,
      retrigger: "restart",
    });
  });

  it("字体切换：默认非衬线，切到衬线时落盘并响选择音效，重复点已选项不取消", () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    mountPanel();
    play.mockClear();

    const sansBtn = document.querySelector<HTMLButtonElement>(
      '#global-font-family [data-value="sans"]',
    );
    const serifBtn = document.querySelector<HTMLButtonElement>(
      '#global-font-family [data-value="serif"]',
    );
    if (!sansBtn || !serifBtn) throw new Error("找不到字体切换按钮");

    expect(sansBtn.getAttribute("data-state")).toBe("on");
    expect(serifBtn.getAttribute("data-state")).toBe("off");

    // 重复点击已选项：不取消选择，也不发声
    sansBtn.click();
    flushSync();
    expect(globalSettingsStore.value.fontFamily).toBe("sans");
    expect(sansBtn.getAttribute("data-state")).toBe("on");
    expect(play).not.toHaveBeenCalled();

    // 切到衬线体（即使 html 上残留历史内联 --app-font，也应清掉并立刻生效）
    document.documentElement.style.setProperty("--app-font", "stale");
    serifBtn.click();
    flushSync();
    expect(globalSettingsStore.value.fontFamily).toBe("serif");
    expect(serifBtn.getAttribute("data-state")).toBe("on");
    expect(document.documentElement.dataset.font).toBe("serif");
    expect(document.documentElement.style.getPropertyValue("--app-font")).toBe(
      "",
    );
    expect(play).toHaveBeenLastCalledWith("setting-choice");
  });

  it("数据管理默认收起，展开后显示导出/恢复/清空按钮，不含同步前备份", () => {
    mountPanel();

    const findBtn = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find((el) =>
        el.textContent?.includes(label),
      );

    const toggle = findBtn("数据管理");
    expect(toggle, "应有「数据管理」折叠触发按钮").toBeDefined();
    expect(toggle!.getAttribute("aria-expanded")).toBe("false");
    expect(findBtn("导出完整备份")).toBeUndefined();
    expect(findBtn("清空本地缓存")).toBeUndefined();

    toggle!.click();
    flushSync();

    expect(toggle!.getAttribute("aria-expanded")).toBe("true");
    expect(findBtn("导出完整备份")).toBeDefined();
    expect(findBtn("从备份恢复")).toBeDefined();
    expect(findBtn("清空本地缓存")).toBeDefined();
    expect(findBtn("恢复上次同步前备份")).toBeUndefined();
    expect(findBtn("恢复备份")).toBeUndefined();
  });
});
