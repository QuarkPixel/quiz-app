import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import ViewHarness from "./harnesses/ViewHarness.svelte";
import { BankStore } from "../src/source/bankStore";
import {
  createDefaultSettings,
  createDefaultUiPreferences,
  saveState,
} from "../src/store";
import { createDefaultMemorySettings } from "../src/features/memory/settings";
import {
  addDays,
  createReviewProgress,
  studyDay,
} from "@/features/memory/algorithm";
import { FIXED_NOW } from "./helpers/fixtures";
import type { Bank } from "../src/source/types";
import type { StoredState } from "../src/types";

const MEMORY_BANK = JSON.stringify({
  mode: "memory",
  title: "记忆预览测试",
  questions: [
    { id: "a", question: "题-a", answer: "答-a" },
    { id: "b", question: "题-b", answer: "答-b" },
  ],
});

function emptyState(): StoredState {
  return {
    masteredIds: [],
    masteredMistakes: {},
    activePool: [],
    currentRound: 0,
    filterType: "all",
    settings: createDefaultSettings(),
    ui: createDefaultUiPreferences(),
  };
}

async function mountMemoryView(): Promise<{
  bank: Bank;
  destroy: () => void;
}> {
  const source = new BankStore();
  const result = await source.importBank("测试", MEMORY_BANK);
  expect(["ok", "duplicate"]).toContain(result.kind);
  const bank = source.getActiveBank();
  if (!bank) throw new Error("导入成功但拿不到当前题库");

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
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.includes(text),
  );
  if (!button) throw new Error(`找不到按钮：${text}`);
  return button;
}

function buttonWithAriaLabel(label: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
  if (!button) throw new Error(`找不到 aria-label=${label} 的按钮`);
  return button;
}

describe("MemoryQuestionActions 按钮 title 间隔预览", () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    vi.useRealTimers();
    cleanup?.();
    cleanup = null;
  });

  it("复习模式：题干页与答案页的所有操作按钮均展示预计间隔 title", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FIXED_NOW);

    const first = await mountMemoryView();
    const bankId = first.bank.id;
    first.destroy();

    const today = studyDay(FIXED_NOW);
    const tenDaysAgo = addDays(today, -10);
    saveState(bankId, {
      ...emptyState(),
      memory: {
        progress: {
          a: {
            ...createReviewProgress(tenDaysAgo),
            level: 3,
            stability: 10,
            difficulty: 5,
            reps: 3,
            lastReview: tenDaysAgo,
            nextDue: today,
          },
        },
        settings: createDefaultMemorySettings(),
      },
    });

    const mounted = await mountMemoryView();
    cleanup = mounted.destroy;

    buttonWithText("复习").click();
    flushSync();

    // 题干页：三颗按钮都有预计间隔 title
    const forgetTitle = buttonWithText("忘记").title;
    const fuzzyTitle = buttonWithText("模糊").title;
    const knowTitle = buttonWithText("知道").title;
    expect(forgetTitle).toMatch(/^忘记：预计 \d+ 天后复习$/);
    expect(fuzzyTitle).toMatch(/^模糊：预计 \d+ 天后复习$/);
    expect(knowTitle).toMatch(/^知道：预计( \d+ 天后复习|直接毕业)$/);

    const expectedSuffix = (title: string) => title.slice(title.indexOf("："));

    // 点「知道」进入答案页：记错了 / 模糊 / 下一题 均有对应间隔 title
    buttonWithText("知道").click();
    flushSync();

    expect(buttonWithAriaLabel("记错了").title).toBe(
      `记错了${expectedSuffix(forgetTitle)}`,
    );
    expect(buttonWithAriaLabel("模糊").title).toBe(
      `模糊${expectedSuffix(fuzzyTitle)}`,
    );
    expect(buttonWithText("下一题").title).toBe(
      `下一题${expectedSuffix(knowTitle)}`,
    );

    // 答案页改判「模糊」：下一题的 title 切换为模糊对应的间隔，记错了仍保持忘记间隔
    buttonWithAriaLabel("模糊").click();
    flushSync();

    expect(buttonWithAriaLabel("记错了").title).toBe(
      `记错了${expectedSuffix(forgetTitle)}`,
    );
    expect(buttonWithText("下一题").title).toBe(
      `下一题${expectedSuffix(fuzzyTitle)}`,
    );

    // 答案页再改判「记错了」：下一题的 title 切换为忘记对应的间隔
    buttonWithAriaLabel("记错了").click();
    flushSync();

    expect(buttonWithText("下一题").title).toBe(
      `下一题${expectedSuffix(forgetTitle)}`,
    );
  });

  it("学习模式：答案页图标按钮保留基础 title，下一题不显示间隔预览", async () => {
    const mounted = await mountMemoryView();
    cleanup = mounted.destroy;

    buttonWithText("学习新的题目").click();
    flushSync();

    expect(buttonWithText("知道").title).toBe("");
    buttonWithText("知道").click();
    flushSync();

    expect(buttonWithAriaLabel("记错了").title).toBe("记错了");
    expect(buttonWithAriaLabel("模糊").title).toBe("模糊");
    expect(buttonWithText("下一题").title).toBe("");
  });
});
