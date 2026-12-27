import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import ViewHarness from "./harnesses/ViewHarness.svelte";
import { BankStore } from "@/source/bankStore";
import {
  createDefaultSettings,
  createDefaultUiPreferences,
  saveState,
} from "@/store";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import {
  addDays,
  createReviewProgress,
  studyDay,
} from "@/features/memory/algorithm";
import { FIXED_NOW } from "./helpers/fixtures";
import type { Bank } from "@/source/types";
import type { StoredState } from "@/types";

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

const mountedViews = new Set<() => void>();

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
  const destroy = () => {
    if (!mountedViews.delete(destroy)) return;
    void unmount(app);
    host.remove();
  };
  mountedViews.add(destroy);
  return { bank, destroy };
}

function buttonWithText(text: string): HTMLButtonElement {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.includes(text),
  );
  if (!button) throw new Error(`找不到按钮：${text}`);
  return button;
}

function queryButtonWithAriaLabel(label: string): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
}

function buttonWithAriaLabel(label: string): HTMLButtonElement {
  const button = queryButtonWithAriaLabel(label);
  if (!button) throw new Error(`找不到 aria-label=${label} 的按钮`);
  return button;
}

describe("MemoryQuestionActions 按钮 title 间隔预览", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const destroy of [...mountedViews]) {
      destroy();
    }
    mountedViews.clear();
    localStorage.clear();
    document.body.innerHTML = "";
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

    await mountMemoryView();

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

    // 点「知道」进入答案页：显示 忘记 / 模糊 + 下一题（不显示当前档位「知道」）
    buttonWithText("知道").click();
    flushSync();

    expect(buttonWithAriaLabel("忘记").title).toBe(
      `忘记${expectedSuffix(forgetTitle)}`,
    );
    expect(buttonWithAriaLabel("模糊").title).toBe(
      `模糊${expectedSuffix(fuzzyTitle)}`,
    );
    expect(queryButtonWithAriaLabel("知道")).toBeNull();
    expect(buttonWithText("下一题").title).toBe(
      `下一题${expectedSuffix(knowTitle)}`,
    );

    // 答案页改判「模糊」：显示 忘记 / 知道 + 下一题（不显示当前档位「模糊」）
    buttonWithAriaLabel("模糊").click();
    flushSync();

    expect(buttonWithAriaLabel("忘记").title).toBe(
      `忘记${expectedSuffix(forgetTitle)}`,
    );
    expect(buttonWithAriaLabel("知道").title).toBe(
      `知道${expectedSuffix(knowTitle)}`,
    );
    expect(queryButtonWithAriaLabel("模糊")).toBeNull();
    expect(buttonWithText("下一题").title).toBe(
      `下一题${expectedSuffix(fuzzyTitle)}`,
    );

    // 答案页改判「忘记」：显示 模糊 / 知道 + 下一题（不显示当前档位「忘记」）
    buttonWithAriaLabel("忘记").click();
    flushSync();

    expect(buttonWithAriaLabel("模糊").title).toBe(
      `模糊${expectedSuffix(fuzzyTitle)}`,
    );
    expect(buttonWithAriaLabel("知道").title).toBe(
      `知道${expectedSuffix(knowTitle)}`,
    );
    expect(queryButtonWithAriaLabel("忘记")).toBeNull();
    expect(buttonWithText("下一题").title).toBe(
      `下一题${expectedSuffix(forgetTitle)}`,
    );

    // 答案页可从「忘记」自由切回「知道」：回到 忘记 / 模糊 + 下一题
    buttonWithAriaLabel("知道").click();
    flushSync();

    expect(buttonWithAriaLabel("忘记").title).toBe(
      `忘记${expectedSuffix(forgetTitle)}`,
    );
    expect(buttonWithAriaLabel("模糊").title).toBe(
      `模糊${expectedSuffix(fuzzyTitle)}`,
    );
    expect(queryButtonWithAriaLabel("知道")).toBeNull();
    expect(buttonWithText("下一题").title).toBe(
      `下一题${expectedSuffix(knowTitle)}`,
    );
  });

  it("学习模式：答案页常显其余两档图标按钮与基础 title，下一题不显示间隔预览", async () => {
    await mountMemoryView();

    buttonWithText("学习新的题目").click();
    flushSync();

    expect(buttonWithText("知道").title).toBe("");
    buttonWithText("忘记").click();
    flushSync();

    expect(queryButtonWithAriaLabel("忘记")).toBeNull();
    expect(buttonWithAriaLabel("模糊").title).toBe("模糊");
    expect(buttonWithAriaLabel("知道").title).toBe("知道");
    expect(buttonWithText("下一题").title).toBe("");

    // 从「忘记」切回「知道」
    buttonWithAriaLabel("知道").click();
    flushSync();
    expect(buttonWithAriaLabel("忘记").title).toBe("忘记");
    expect(buttonWithAriaLabel("模糊").title).toBe("模糊");
    expect(queryButtonWithAriaLabel("知道")).toBeNull();
  });
});
