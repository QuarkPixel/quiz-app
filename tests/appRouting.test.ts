/**
 * `App.svelte` 启动对账与侧边栏切题库的集成回归测试。
 *
 * 钉住「侧边栏高亮的是 A，但主视图展示的还是 B，必须先切别的再切回 A 才恢复」的 bug：
 * 当 URL 指向题库 A 而 `localStorage` 里记着题库 B 时，`App` 必须在读取初始
 * `activeBank` 之前先让 `router.start(source)` 完成对账，避免 `App` 停留在 B
 * 而后挂载的 `Sidebar` 高亮 A。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount, type Component } from "svelte";

import App from "@/App.svelte";
import { STORAGE_KEY_GENERAL } from "@/config";
import { createDefaultSettings } from "@/store";
import { activeScreenText } from "./helpers/dom";
import { router } from "@/features/routing/context";
import { uiStateStore } from "@/features/uiState/uiStateStore";

const HASH_A = "aaaabbbbccccdddd";
const HASH_B = "eeeeffff00001111";

function seedTwoQuizBanks(storedActive: string): void {
  localStorage.setItem(
    STORAGE_KEY_GENERAL,
    JSON.stringify({
      activeBank: storedActive,
      defaultSettings: createDefaultSettings(),
      library: [
        { id: HASH_A, name: "题库甲", mode: "quiz", count: 1, addedAt: 1 },
        { id: HASH_B, name: "题库乙", mode: "quiz", count: 1, addedAt: 2 },
      ],
      globalSettings: {},
    }),
  );
  localStorage.setItem(
    `quiz_app_questions_${HASH_A}`,
    JSON.stringify([
      {
        id: "qa-1",
        type: "judgment",
        question: "这是题库甲的题目",
        answer: true,
      },
    ]),
  );
  localStorage.setItem(
    `quiz_app_questions_${HASH_B}`,
    JSON.stringify([
      {
        id: "qb-1",
        type: "judgment",
        question: "这是题库乙的题目",
        answer: false,
      },
    ]),
  );
}

/** 等懒加载的 `QuizView` 挂进 DOM，并跳过正在退场的过渡层。 */
async function waitForText(expected: string): Promise<void> {
  await vi.waitFor(
    () => {
      flushSync();
      expect(activeScreenText(document.body)).toContain(expected);
    },
    { timeout: 5000 },
  );
}

function liveText(): string {
  return activeScreenText(document.body);
}

function sidebarButton(name: string): HTMLButtonElement {
  const button = [
    ...document.body.querySelectorAll<HTMLButtonElement>(
      '[data-sidebar="menu-button"]',
    ),
  ].find((el) => el.textContent?.includes(name));
  expect(button, `找不到侧边栏按钮「${name}」`).toBeTruthy();
  return button!;
}

function isSidebarButtonActive(name: string): boolean {
  const value = sidebarButton(name).getAttribute("data-active");
  return value === "" || value === "true";
}

let mountedApp: ReturnType<typeof mount> | null = null;

beforeEach(() => {
  localStorage.clear();
  uiStateStore.resetCache();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  if (mountedApp !== null) {
    void unmount(mountedApp);
    mountedApp = null;
  }
  router.stop();
  localStorage.clear();
  uiStateStore.resetCache();
  window.history.replaceState(null, "", "/");
});

describe("App 启动对账与侧边栏切题库", () => {
  it("URL 指向 A 而本地记着 B：侧边栏高亮 A 且主视图立刻展示 A（不串成 B）", async () => {
    seedTwoQuizBanks(HASH_B);
    window.history.replaceState(null, "", `/?bank=${HASH_A}`);

    mountedApp = mount(App as Component, { target: document.body });
    await waitForText("这是题库甲的题目");

    expect(isSidebarButtonActive("题库甲")).toBe(true);
    expect(isSidebarButtonActive("题库乙")).toBe(false);
    expect(liveText()).toContain("这是题库甲的题目");
    expect(liveText()).not.toContain("这是题库乙的题目");
    expect(window.location.search).toBe(`?bank=${HASH_A}`);
  });

  it("侧边栏切题库同步更新高亮、主视图与 URL 查询参数", async () => {
    seedTwoQuizBanks(HASH_A);
    window.history.replaceState(null, "", `/?bank=${HASH_A}`);

    mountedApp = mount(App as Component, { target: document.body });
    await waitForText("这是题库甲的题目");

    sidebarButton("题库乙").click();
    await waitForText("这是题库乙的题目");

    expect(isSidebarButtonActive("题库乙")).toBe(true);
    expect(isSidebarButtonActive("题库甲")).toBe(false);
    expect(window.location.search).toBe(`?bank=${HASH_B}`);

    sidebarButton("题库甲").click();
    await waitForText("这是题库甲的题目");

    expect(isSidebarButtonActive("题库甲")).toBe(true);
    expect(isSidebarButtonActive("题库乙")).toBe(false);
    expect(window.location.search).toBe(`?bank=${HASH_A}`);
  });

  it("URL 对刷题题库携带 &mode=learn 时自动剥离且不写入 uiStateStore", async () => {
    seedTwoQuizBanks(HASH_A);
    window.history.replaceState(null, "", `/?bank=${HASH_A}&mode=learn`);

    mountedApp = mount(App as Component, { target: document.body });
    await waitForText("这是题库甲的题目");

    expect(window.location.search).toBe(`?bank=${HASH_A}`);
    expect(uiStateStore.getBankState(HASH_A).routeMode).toBeUndefined();
  });
});
