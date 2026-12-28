import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, tick, unmount } from "svelte";
import ViewHarness from "./harnesses/ViewHarness.svelte";
import { flushDialogClose } from "./helpers/dom";
import { BankStore } from "@/source/bankStore";
import {
  createDefaultSettings,
  createDefaultUiPreferences,
  saveState,
} from "@/store";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import type { Bank } from "@/source/types";
import type { StoredState } from "@/types";

const MEMORY_BANK = JSON.stringify({
  mode: "memory",
  title: "记忆活动池 UI 测试",
  questions: [
    { id: "m1", question: "题干-m1", answer: "秘密答案-m1" },
    { id: "m2", question: "题干-m2", answer: "秘密答案-m2" },
    { id: "m3", question: "题干-m3", answer: "秘密答案-m3" },
    { id: "m4", question: "题干-m4", answer: "秘密答案-m4" },
  ],
});

const QUIZ_BANK = JSON.stringify({
  mode: "quiz",
  title: "刷题活动池 UI 测试",
  questions: [
    {
      id: "q1",
      type: "single",
      question: "刷题题干-q1",
      options: [{ text: "选项A-q1" }, { text: "选项B-q1" }],
      answer: [0],
    },
    {
      id: "q2",
      type: "single",
      question: "刷题题干-q2",
      options: [{ text: "选项A-q2" }, { text: "选项B-q2" }],
      answer: [1],
    },
    {
      id: "q3",
      type: "single",
      question: "刷题题干-q3",
      options: [{ text: "选项A-q3" }, { text: "选项B-q3" }],
      answer: [0],
    },
  ],
});

function emptyMemoryState(): StoredState {
  return {
    masteredIds: [],
    masteredMistakes: {},
    activePool: [],
    currentRound: 0,
    filterType: "all",
    settings: {
      ...createDefaultSettings(),
      selectionMode: "sequential",
      correctStreakToMaster: 1,
    },
    ui: {
      ...createDefaultUiPreferences(),
      showPool: true,
    },
    memory: {
      progress: {},
      settings: {
        ...createDefaultMemorySettings(),
        roundTarget: 4,
        lockRoundPool: true,
      },
    },
  };
}

async function mountView(
  bankJson: string,
  presetState?: StoredState,
): Promise<{
  bank: Bank;
  destroy: () => void;
}> {
  const source = new BankStore();
  const result = await source.importBank("测试", bankJson);
  expect(["ok", "duplicate"]).toContain(result.kind);
  const bank = source.getActiveBank();
  if (!bank) throw new Error("导入成功但拿不到当前题库");

  if (presetState) {
    saveState(bank.id, presetState);
  }

  const host = document.createElement("div");
  document.body.appendChild(host);
  const app = mount(ViewHarness, { target: host, props: { bank, source } });
  flushSync();
  return {
    bank,
    destroy: () => {
      void unmount(app);
      host.remove();
    },
  };
}

function buttonWithText(text: string): HTMLButtonElement {
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find((candidate) => candidate.textContent?.includes(text));
  if (!button) throw new Error(`找不到按钮：${text}`);
  return button;
}

async function waitForOverviewRow(id: string): Promise<HTMLElement> {
  return vi.waitFor(
    () => {
      const row = document.querySelector<HTMLElement>(
        `[data-review-question-id="${id}"]`,
      );
      if (!row) throw new Error(`总览里未找到题目行：${id}`);
      return row;
    },
    { timeout: 5000 },
  );
}

async function closeOpenDialogs(): Promise<void> {
  const close = document.querySelector<HTMLElement>(
    '[role="dialog"] [data-slot="dialog-close"]',
  );
  if (!close) return;
  close.click();
  await flushDialogClose();
}

describe("MemoryPoolPanel 交互与总览联动", () => {
  let cleanup: (() => void) | null = null;

  afterEach(async () => {
    await closeOpenDialogs();
    cleanup?.();
    cleanup = null;
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("首页不渲染活动池；仅一侧有内容时隐藏分割线，两侧均有内容时显示分割线且不直接展示答案", async () => {
    const mounted = await mountView(MEMORY_BANK, emptyMemoryState());
    cleanup = mounted.destroy;

    // 首页（idle）不显示本轮题目内容
    expect(document.querySelector('[aria-label="本轮题目"]')).toBeNull();

    // 进入学习模式
    buttonWithText("学习新的题目").click();
    flushSync();

    const poolEl = document.querySelector<HTMLElement>(
      '[aria-label="本轮题目"]',
    );
    expect(poolEl).not.toBeNull();
    // 初始已掌握为空 → 分割线隐藏
    expect(poolEl!.querySelector('[data-pool-divider="true"]')).toBeNull();
    // 池中绝不直接展示答案文本
    expect(poolEl!.textContent).not.toContain("秘密答案-");

    // 初始池中应有 3 道（剔除当前题），且按队列顺序列在下方
    const initialLearning = [
      ...poolEl!.querySelectorAll<HTMLElement>(
        '[data-memory-pool-section="learning"]',
      ),
    ].map((el) => el.dataset.memoryPoolItem!);
    expect(initialLearning).toHaveLength(3);
    const firstId = ["m1", "m2", "m3", "m4"].find(
      (id) => !initialLearning.includes(id),
    )!;
    const secondId = initialLearning[0];
    const fourthId = initialLearning[2];

    // 第 1 题选「知道」（连对 1/1 掌握）并点「下一题」→ 移至分割线上方，分割线出现
    buttonWithText("知道").click();
    flushSync();
    buttonWithText("下一题").click();
    flushSync();
    await tick();

    expect(poolEl!.querySelector('[data-pool-divider="true"]')).not.toBeNull();

    // 第 2 题选「忘记」（未掌握）并点「下一题」→ 移至分割线下方第一位
    buttonWithText("忘记").click();
    flushSync();
    buttonWithText("下一题").click();
    flushSync();
    await tick();

    const masteredIds = [
      ...poolEl!.querySelectorAll<HTMLElement>(
        '[data-memory-pool-section="mastered"]',
      ),
    ].map((el) => el.dataset.memoryPoolItem);
    const learningIds = [
      ...poolEl!.querySelectorAll<HTMLElement>(
        '[data-memory-pool-section="learning"]',
      ),
    ].map((el) => el.dataset.memoryPoolItem);

    expect(masteredIds).toEqual([firstId]);
    // 当前题是第 3 题（已抽出），第 2 题刚未掌握排在第一位，第 4 题在后
    expect(learningIds).toEqual([secondId, fourthId]);
  });

  it("条目本身不可点击；点击未掌握题目的题干文字或题号打开总览且默认收起答案", async () => {
    const mounted = await mountView(MEMORY_BANK, emptyMemoryState());
    cleanup = mounted.destroy;

    buttonWithText("学习新的题目").click();
    flushSync();

    const firstLearningItem = document.querySelector<HTMLElement>(
      '[data-memory-pool-section="learning"]',
    )!;
    const targetId = firstLearningItem.dataset.memoryPoolItem!;

    // 点击 li 容器本身不打开总览
    firstLearningItem.click();
    flushSync();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // 点击题干文字打开总览，未掌握默认收起答案
    const stemBtn = firstLearningItem.querySelector<HTMLButtonElement>(
      `[data-pool-stem-jump="${targetId}"]`,
    );
    expect(stemBtn).not.toBeNull();
    stemBtn!.click();
    flushSync();

    const row = await waitForOverviewRow(targetId);
    expect(row.textContent).not.toContain(`秘密答案-${targetId}`);
  });

  it("点击本轮已掌握题目的题号 ID 打开总览且默认展开答案", async () => {
    const mounted = await mountView(MEMORY_BANK, emptyMemoryState());
    cleanup = mounted.destroy;

    buttonWithText("学习新的题目").click();
    flushSync();

    // 掌握第 1 题并进入下一题
    buttonWithText("知道").click();
    flushSync();
    buttonWithText("下一题").click();
    flushSync();
    await tick();

    const masteredItem = document.querySelector<HTMLElement>(
      '[data-memory-pool-section="mastered"]',
    )!;
    const masteredId = masteredItem.dataset.memoryPoolItem!;
    const idBtn = masteredItem.querySelector<HTMLButtonElement>(
      `[data-pool-id-jump="${masteredId}"]`,
    );
    expect(idBtn).not.toBeNull();
    idBtn!.click();
    flushSync();

    const row = await waitForOverviewRow(masteredId);
    expect(row.textContent).toContain(`秘密答案-${masteredId}`);
  });

  it("默认开启分割线自动居中；用户在可滚动视口手动滚轮滚动后退出自动居中", async () => {
    const mounted = await mountView(MEMORY_BANK, emptyMemoryState());
    cleanup = mounted.destroy;

    buttonWithText("学习新的题目").click();
    flushSync();

    const viewport = document.querySelector<HTMLElement>(
      '[aria-label="本轮题目"]',
    );
    expect(viewport).not.toBeNull();
    expect(viewport!.dataset.memoryPoolAutoCentered).toBe("true");

    Object.defineProperty(viewport!, "scrollHeight", {
      value: 800,
      configurable: true,
    });
    Object.defineProperty(viewport!, "clientHeight", {
      value: 400,
      configurable: true,
    });

    viewport!.dispatchEvent(new WheelEvent("wheel", { deltaY: 60 }));
    flushSync();

    expect(viewport!.dataset.memoryPoolAutoCentered).toBe("false");
  });
});

describe("刷题模式 PoolPanel 题号跳转与只读 indicator", () => {
  let cleanup: (() => void) | null = null;

  afterEach(async () => {
    await closeOpenDialogs();
    cleanup?.();
    cleanup = null;
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("题干为纯文本不可跳转；点击活动池题号打开总览且默认展开答案；池内 indicator 不可点击", async () => {
    const mounted = await mountView(QUIZ_BANK, {
      masteredIds: [],
      masteredMistakes: {},
      activePool: [],
      currentRound: 0,
      filterType: "all",
      settings: createDefaultSettings(),
      ui: {
        ...createDefaultUiPreferences(),
        showPool: true,
      },
    });
    cleanup = mounted.destroy;

    const poolEl = document.querySelector<HTMLElement>(
      '[aria-label="活动题目池"]',
    );
    expect(poolEl).not.toBeNull();

    // 池内 indicator 为只读 span[role="img"]，不存在「标记为已掌握」按钮
    expect(
      poolEl!.querySelector('button[aria-label="标记为已掌握"]'),
    ).toBeNull();
    expect(poolEl!.querySelector('[role="img"]')).not.toBeNull();

    // 刷题模式题干为纯文本，不渲染跳转按钮，点击题干不打开总览
    expect(poolEl!.querySelector("[data-pool-stem-jump]")).toBeNull();
    const stemEl = poolEl!.querySelector<HTMLParagraphElement>(
      "li.pool-item > p:not(.pool-answer)",
    );
    expect(stemEl).not.toBeNull();
    stemEl!.click();
    flushSync();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // 点击题号打开总览并默认展开答案
    const idBtn = poolEl!.querySelector<HTMLButtonElement>(
      "[data-pool-id-jump]",
    );
    expect(idBtn).not.toBeNull();
    const targetId = idBtn!.dataset.poolIdJump!;
    idBtn!.click();
    flushSync();

    const row = await waitForOverviewRow(targetId);
    expect(row.textContent).toContain(`选项A-${targetId}`);
  });
});
