/**
 * 移动端侧边栏抽屉音效回归测试。
 *
 * 确认抽屉因打开弹窗（全局设置 / 关于 / 外部触发的 showSync）联动收起时，
 * 只响新弹窗的 `dialog-open`，不再叠加 `sidebar-collapse`；而单纯手动收起
 * 抽屉时仍正常播放 `sidebar-collapse`。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, tick, unmount } from "svelte";
import { globalSettingsDialog } from "@/features/globalSettingsDialog.svelte";
import { appSound } from "@/sound";
import MobileSidebarHarness from "./harnesses/MobileSidebarHarness.svelte";

// 预加载移动端抽屉与弹窗按需 chunk，避免单测动态 import 等待
import "@/lib/components/ui/sidebar/sidebar-mobile-drawer.svelte";
import "@/components/settings/GlobalSettings.svelte";
import "@/components/about/AboutDialog.svelte";

const originalMatchMedia = window.matchMedia;

function installMobileMatchMedia(): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes("max-width"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  });
}

let app: ReturnType<typeof mount> | null = null;
let target: HTMLElement | null = null;
let play: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  localStorage.clear();
  globalSettingsDialog.close();
  installMobileMatchMedia();
  play = vi.spyOn(appSound, "play").mockReturnValue(false);
});

afterEach(async () => {
  globalSettingsDialog.close();
  if (app) await unmount(app);
  app = null;
  flushSync();
  target?.remove();
  target = null;
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  });
  play.mockRestore();
  localStorage.clear();
});

async function mountMobileSidebar() {
  let controls: {
    setOpenMobile: (open: boolean) => void;
    getOpenMobile: () => boolean;
    isMobile: () => boolean;
  } | null = null;

  target = document.createElement("div");
  document.body.appendChild(target);
  app = mount(MobileSidebarHarness, {
    target,
    props: {
      onReady: (c) => {
        controls = c;
      },
    },
  });
  flushSync();
  expect(controls).not.toBeNull();
  expect(controls!.isMobile()).toBe(true);

  await vi.waitFor(() => {
    controls!.setOpenMobile(true);
    flushSync();
    expect(document.querySelector('[data-mobile="true"]')).not.toBeNull();
  });
  await tick();
  flushSync();

  return controls!;
}

describe("移动端侧边栏抽屉音效", () => {
  it("打开抽屉响 sidebar-expand，点击「全局设置」联动收起时只响 dialog-open 不叠音", async () => {
    const controls = await mountMobileSidebar();
    expect(play).toHaveBeenCalledWith("sidebar-expand");

    play.mockClear();
    const settingsBtn = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-mobile="true"] button',
      ),
    ].find((btn) => btn.textContent?.includes("全局设置"));
    expect(settingsBtn).toBeDefined();

    settingsBtn!.click();
    flushSync();
    await tick();
    flushSync();

    expect(controls.getOpenMobile()).toBe(false);
    expect(globalSettingsDialog.open).toBe(true);
    expect(play.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      "dialog-open",
    ]);
  });

  it("点击「关于」联动收起抽屉时只响 dialog-open 不叠音", async () => {
    const controls = await mountMobileSidebar();
    play.mockClear();

    const aboutBtn = document.querySelector<HTMLButtonElement>(
      '[data-mobile="true"] button[aria-label="关于 Quiz! aPP."]',
    );
    expect(aboutBtn).not.toBeNull();

    aboutBtn!.click();
    flushSync();
    await tick();
    flushSync();

    expect(controls.getOpenMobile()).toBe(false);
    expect(play.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      "dialog-open",
    ]);
  });

  it("抽屉打开时由外部调用 globalSettingsDialog.showSync() 联动收起，只响 dialog-open", async () => {
    const controls = await mountMobileSidebar();
    play.mockClear();

    globalSettingsDialog.showSync();
    flushSync();
    await tick();
    flushSync();

    expect(controls.getOpenMobile()).toBe(false);
    expect(globalSettingsDialog.open).toBe(true);
    expect(play.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      "dialog-open",
    ]);
  });

  it("单纯手动收起抽屉（无弹窗打开）仍正常播放 sidebar-collapse", async () => {
    const controls = await mountMobileSidebar();
    play.mockClear();

    controls.setOpenMobile(false);
    flushSync();
    await tick();
    flushSync();

    expect(controls.getOpenMobile()).toBe(false);
    expect(play.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      "sidebar-collapse",
    ]);
  });
});
