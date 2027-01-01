/**
 * 刷题模式总览（`QuizOverview.svelte`）组件集成测试：
 *   - 渲染题目列表、按学习进度/题型/搜索词筛选
 *   - 筛选与搜索态通过 `uiStateStore` 持久化
 *   - 筛选结果导出为新题库
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import QuizOverviewHarness from "./harnesses/QuizOverviewHarness.svelte";
import { BankStore } from "@/source/bankStore";
import { QuizSession } from "@/quiz/session/QuizSession.svelte";
import { globalSettingsStore } from "@/features/globalSettings.svelte";
import { uiStateStore } from "@/features/uiState/uiStateStore";
import { STORAGE_PREFIX_QUESTIONS } from "@/config/storage";
import { OVERVIEW_RAIL_COLLAPSE_DISTANCE } from "@/components/overview/constants";
import { createActivePoolItem, saveState } from "@/store";
import {
  makeJudgmentQuestion,
  makeMultipleQuestion,
  makeSingleQuestion,
  makeStoredState,
} from "./helpers/fixtures";
import type { QuizBank } from "@/source/types";

const QUESTIONS = [
  makeJudgmentQuestion("q1", true, { question: "第一题：操作系统判断" }),
  makeSingleQuestion("q2", { question: "第二题：网络协议单选" }),
  makeMultipleQuestion("q3", { question: "第三题：数据库多选" }),
  makeJudgmentQuestion("q4", false, { question: "第四题：编译原理判断" }),
];

async function mountQuizOverview() {
  const source = new BankStore();
  const res = await source.importBank(
    "刷题库",
    JSON.stringify({ mode: "quiz", title: "刷题库", questions: QUESTIONS }),
  );
  if (res.kind !== "ok") throw new Error("importBank failed");

  saveState(
    res.id,
    makeStoredState({
      masteredIds: ["q1"],
      activePool: [
        {
          ...createActivePoolItem("q2"),
          hasBeenShown: true,
          hasEverMistaken: true,
          consecutiveCorrect: 0,
        },
        {
          ...createActivePoolItem("q3"),
          hasBeenShown: true,
          consecutiveCorrect: 1,
        },
      ],
    }),
  );

  const bank = source.getActiveBank() as QuizBank;
  const session = new QuizSession(
    bank,
    { flash: () => {}, toast: () => {} },
    globalSettingsStore,
  );
  const unsubscribe = source.subscribe(() => {
    const next = source.getActiveBank();
    if (next && next.mode === "quiz" && next.id === bank.id) {
      session.updateBank(next);
    }
  });

  const host = document.createElement("div");
  document.body.appendChild(host);
  const instance = mount(QuizOverviewHarness, {
    target: host,
    props: { session, source },
  });
  flushSync();

  await vi.waitFor(() => {
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.querySelector('button[aria-label="筛选"]')).not.toBeNull();
  });

  return {
    source,
    bank,
    setOpen: (v: boolean) => {
      (instance as unknown as { setOpen: (v: boolean) => void }).setOpen(v);
      flushSync();
    },
    destroy: () => {
      unsubscribe();
      void unmount(instance);
      host.remove();
    },
  };
}

function dialog(): HTMLElement {
  return document.querySelector<HTMLElement>('[role="dialog"]')!;
}

function resultCountText(): string {
  const el = dialog().querySelector('[data-slot="overview-result-count"]');
  return el?.textContent?.trim() ?? dialog().textContent ?? "";
}

function toggleButton(label: string): HTMLButtonElement {
  const btn = [...dialog().querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!btn) throw new Error(`找不到按钮：${label}`);
  return btn;
}

describe("QuizOverview 组件交互", () => {
  let mounted: Awaited<ReturnType<typeof mountQuizOverview>> | null = null;

  afterEach(() => {
    mounted?.destroy();
    mounted = null;
    uiStateStore.resetCache();
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("按学习进度、题型与搜索词组合筛选，并将筛选结果导出为新题库", async () => {
    mounted = await mountQuizOverview();
    expect(resultCountText()).toContain("4 道");

    // 展开筛选面板
    dialog()
      .querySelector<HTMLButtonElement>('button[aria-label="筛选"]')!
      .click();
    flushSync();

    // 筛选「已掌握」→ 只有 q1
    toggleButton("已掌握").click();
    flushSync();
    expect(resultCountText()).toContain("1 道");

    // 取消「已掌握」，改筛「判断」→ q1, q4
    toggleButton("已掌握").click();
    toggleButton("判断").click();
    flushSync();
    expect(resultCountText()).toContain("2 道");

    // 打开管理面板并点「全选」后启用「另存为新题库」按钮
    dialog()
      .querySelector<HTMLButtonElement>('button[aria-label="管理题目"]')!
      .click();
    flushSync();
    toggleButton("全选").click();
    flushSync();

    const exportBtn = [
      ...dialog().querySelectorAll<HTMLButtonElement>("button"),
    ].find((b) => b.textContent?.includes("另存为新题库"));
    expect(exportBtn).toBeDefined();
    expect(exportBtn!.disabled).toBe(false);
    exportBtn!.click();
    await vi.waitFor(() => {
      expect(mounted!.source.listBanks()).toHaveLength(2);
    });

    const exported = mounted.source
      .listBanks()
      .find((b) => b.id !== mounted!.bank.id)!;
    expect(exported.count).toBe(2);
    const stored = JSON.parse(
      localStorage.getItem(STORAGE_PREFIX_QUESTIONS + exported.id) ?? "[]",
    ) as Array<{ id: string }>;
    expect(stored.map((q) => q.id)).toEqual(["q1", "q4"]);
  });

  it("搜索筛选生效且同步持久化到 uiStateStore", async () => {
    mounted = await mountQuizOverview();
    const input = dialog().querySelector<HTMLInputElement>(
      'input[type="search"], input[placeholder*="搜索"]',
    )!;
    input.value = "编译原理";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    expect(resultCountText()).toContain("1 道");
    expect(uiStateStore.getBankState(mounted.bank.id).overviewSearch).toBe(
      "编译原理",
    );
  });

  it("向下滚动越过看板高度时隐藏顶部看板并吸顶工具栏，支持原地展开/收起看板且滚回顶部自动还原", async () => {
    mounted = await mountQuizOverview();
    const viewport = dialog().querySelector<HTMLElement>(
      ".overview-scroll-viewport",
    )!;
    const railSticky = dialog().querySelector<HTMLElement>(
      '[data-slot="overview-rail-sticky"]',
    )!;
    const toolbarSticky = dialog().querySelector<HTMLElement>(
      '[data-slot="overview-toolbar-sticky"]',
    )!;
    const topFeather = dialog().querySelector<HTMLElement>(
      '[data-slot="overview-toolbar-top-feather"]',
    )!;

    expect(viewport).not.toBeNull();
    expect(railSticky.dataset.collapsed).toBe("false");
    expect(railSticky.dataset.pinned).toBe("false");
    expect(toolbarSticky.dataset.stuck).toBe("false");
    expect(topFeather.dataset.active).toBe("false");

    Object.defineProperty(viewport, "clientHeight", {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(viewport, "scrollHeight", {
      configurable: true,
      value: 1600,
    });

    // 轻微滚动使看板显示不完整时，顶部柔边羽化立即切为激活态（布尔开关 + CSS 过渡）
    viewport.scrollTop = 4;
    viewport.dispatchEvent(new Event("scroll"));
    flushSync();
    expect(topFeather.dataset.active).toBe("true");
    expect(railSticky.dataset.collapsed).toBe("false");

    viewport.scrollTop = OVERVIEW_RAIL_COLLAPSE_DISTANCE + 200;
    viewport.dispatchEvent(new Event("scroll"));
    flushSync();

    expect(railSticky.dataset.collapsed).toBe("true");
    expect(railSticky.getAttribute("aria-hidden")).toBe("true");
    expect(toolbarSticky.dataset.stuck).toBe("true");

    // 列表滚动至中间时，点击「展开统计看板」在当前位置原地显示看板，不改变 scrollTop
    const toggleBtn = dialog().querySelector<HTMLButtonElement>(
      'button[aria-label="展开统计看板"]',
    )!;
    expect(toggleBtn).not.toBeNull();
    toggleBtn.click();
    flushSync();

    expect(viewport.scrollTop).toBe(OVERVIEW_RAIL_COLLAPSE_DISTANCE + 200);
    expect(railSticky.dataset.pinned).toBe("true");
    expect(railSticky.dataset.collapsed).toBe("false");
    expect(railSticky.getAttribute("aria-hidden")).toBeNull();
    expect(toolbarSticky.style.top).toBe(
      `${OVERVIEW_RAIL_COLLAPSE_DISTANCE}px`,
    );

    // 再次点击收起看板
    dialog()
      .querySelector<HTMLButtonElement>('button[aria-label="收起统计看板"]')!
      .click();
    flushSync();

    expect(railSticky.dataset.pinned).toBe("false");
    expect(railSticky.dataset.collapsed).toBe("true");
    expect(toolbarSticky.style.top).toBe("0px");

    // 展开状态下滚回最顶部，自动解除手动钉住
    dialog()
      .querySelector<HTMLButtonElement>('button[aria-label="展开统计看板"]')!
      .click();
    flushSync();
    expect(railSticky.dataset.pinned).toBe("true");

    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event("scroll"));
    flushSync();

    expect(railSticky.dataset.pinned).toBe("false");
    expect(railSticky.dataset.collapsed).toBe("false");
    expect(railSticky.getAttribute("aria-hidden")).toBeNull();
    expect(toolbarSticky.dataset.stuck).toBe("false");
  });

  it("管理模式下搜索收窄自动裁掉隐藏的已勾选题，清空搜索后不再复活", async () => {
    mounted = await mountQuizOverview();
    dialog()
      .querySelector<HTMLButtonElement>('button[aria-label="管理题目"]')!
      .click();
    flushSync();

    toggleButton("全选").click();
    flushSync();
    expect(dialog().textContent).toContain("已选 4 / 4 道");

    const input = dialog().querySelector<HTMLInputElement>(
      'input[type="search"], input[placeholder*="搜索"]',
    )!;
    input.value = "编译原理";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(dialog().textContent).toContain("已选 1 / 1 道");

    // 清空搜索恢复全部 4 题：此前被隐藏的 q1~q3 已被裁掉，仅剩 q4 保持勾选
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
    expect(dialog().textContent).toContain("已选 1 / 4 道");
  });

  it("非管理模式下仅展开的题目显示编辑按钮", async () => {
    mounted = await mountQuizOverview();
    const q1Row = dialog().querySelector<HTMLElement>(
      '[data-review-question-id="q1"]',
    )!;
    const editBtn = () =>
      q1Row.querySelector('button[aria-label="编辑题目"]');
    expect(editBtn()).toBeNull();

    q1Row
      .querySelector<HTMLButtonElement>('button[aria-label="展开答案"]')!
      .click();
    flushSync();
    expect(editBtn()).not.toBeNull();

    q1Row
      .querySelector<HTMLButtonElement>('button[aria-label="收起答案"]')!
      .click();
    flushSync();
    expect(editBtn()).toBeNull();
  });

  it("管理模式下单行删除与编辑改号同步清理/迁移勾选态", async () => {
    mounted = await mountQuizOverview();
    dialog()
      .querySelector<HTMLButtonElement>('button[aria-label="管理题目"]')!
      .click();
    flushSync();

    // 勾选 q1 后单行删除 q1
    const q1Row = dialog().querySelector<HTMLElement>(
      '[data-review-question-id="q1"]',
    )!;
    q1Row
      .querySelector<HTMLButtonElement>('button[aria-label="选择题目 q1"]')!
      .click();
    flushSync();
    expect(dialog().textContent).toContain("已选 1 / 4 道");

    q1Row
      .querySelector<HTMLButtonElement>('button[aria-label="删除题目"]')!
      .click();
    flushSync();
    q1Row
      .querySelector<HTMLButtonElement>(
        'button[aria-label="再次点击确认删除题目"]',
      )!
      .click();
    flushSync();
    expect(dialog().textContent).not.toContain("已选 1 /");

    // 勾选 q2 并编辑将编号从 q2 改为 q99，勾选态应迁移至 q99 且不残留旧编号 q2
    const q2Row = dialog().querySelector<HTMLElement>(
      '[data-review-question-id="q2"]',
    )!;
    q2Row
      .querySelector<HTMLButtonElement>('button[aria-label="选择题目 q2"]')!
      .click();
    flushSync();
    expect(dialog().textContent).toContain("已选 1 / 3 道");

    q2Row
      .querySelector<HTMLButtonElement>('button[aria-label="编辑题目"]')!
      .click();
    flushSync();

    const idInput = document.querySelector<HTMLInputElement>(
      'input[placeholder="例如 q1"]',
    )!;
    idInput.value = "q99";
    idInput.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    const saveBtn = [
      ...document.querySelectorAll<HTMLButtonElement>("button"),
    ].find((b) => b.textContent?.trim() === "保存修改")!;
    saveBtn.click();
    flushSync();

    expect(dialog().textContent).toContain("已选 1 / 3 道");
    expect(
      dialog().querySelector('[data-review-question-id="q99"]'),
    ).not.toBeNull();
    // 确认真正勾选的是 q99（点击反选后已选清零）
    dialog()
      .querySelector<HTMLButtonElement>('button[aria-label="选择题目 q99"]')!
      .click();
    flushSync();
    expect(dialog().textContent).not.toContain("已选 1 /");
  });
});
