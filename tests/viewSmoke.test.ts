import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, tick, unmount } from "svelte";
import ViewHarness from "./harnesses/ViewHarness.svelte";
import { BankStore } from "@/source/bankStore";
import {
  createActivePoolItem,
  createDefaultSettings,
  createDefaultUiPreferences,
  loadStoredState,
  saveState,
} from "@/store";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import { studyDay } from "@/features/memory/algorithm";
import { FIXED_NOW } from "./helpers/fixtures";
import type { Bank } from "@/source/types";
import type { MemoryProgress, StoredState } from "@/types";

/**
 * 视图级冒烟测试：**真的把 `QuizView` / `MemoryView` 挂起来点一遍**。
 *
 * 为什么需要它：`svelte-check` 只看类型，单测只看纯函数，构建只看能不能打包——
 * 三者都发现不了「模板在运行期抛异常」。教训是真实的：`ShortcutHelp` 里两行
 * 快捷键同名，`{#each … (row.label)}` 撞 key，Svelte 抛 `each_key_duplicate`，
 * 整个设置弹窗渲染不出来，表现成「刷题模式的设置打不开」，而上面三道关卡全绿。
 *
 * 覆盖的都是「重构成共享组件」之后最容易悄悄坏掉的路：
 *   底部工具栏三颗按钮 → 设置 / 总览 / 活动池
 *   总览里的筛选面板（共享 `FilterBar`）
 *   两个模式的底部渐变遮罩（共享 `ViewShell`；记忆模式曾经漏了它）
 *   答题主路径（共享键盘分发 + 共享 `ProgressBar`）
 */

/**
 * 用**判断题**而不是单选题：选择题的选项会被打乱（`shuffledOptions`），
 * 按 `a` 选到的是「显示出来的第一个」，答对答错随机——那样的断言会看运气。
 * 判断题的 `a` / `1` 恒等于「正确」，答对是确定的。
 */
const QUIZ_BANK = JSON.stringify({
  mode: "quiz",
  title: "测试题库",
  questions: [
    {
      id: "j1",
      type: "judgment",
      question: "判断题",
      answer: true,
    },
  ],
});

/**
 * 一张今天到期的复习卡（进「复习」的门槛）。
 *
 * 用 `studyDay` 而不是 `startOfDay`：记忆模式的「今天」是按凌晨 5 点切换的
 * （`MEMORY_DAY_START_HOUR`），凌晨 0~5 点跑这套用例时 `startOfDay(now)` 落在
 * **还没到来的那个学习日**上，`isDue` 判成「没到期」——用例会莫名其妙地红。
 */
function dueToday(): MemoryProgress {
  return {
    state: "reviewing",
    level: 1,
    streak: 0,
    nextDue: studyDay(FIXED_NOW),
    lapses: 0,
  };
}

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

/** 三个空的填空题：焦点必须落在第 1 空（曾经落在最后一空） */
const MULTI_BLANK_BANK = JSON.stringify({
  mode: "quiz",
  title: "多空题库",
  questions: [
    {
      id: "b1",
      type: "blank",
      question: "默写：______ / ______ / ______",
      answer: ["一", "二", "三"],
    },
  ],
});

const MEMORY_BANK = JSON.stringify({
  mode: "memory",
  title: "记忆题库",
  questions: [{ id: "m1", question: "取得进步", answer: "make progress" }],
});

const EXAM_BANK = JSON.stringify({
  mode: "exam",
  title: "模拟试卷",
  questions: [
    {
      id: "e1",
      type: "judgment",
      question: "考试判断题一",
      answer: true,
      score: 10,
    },
    {
      id: "e2",
      type: "single",
      question: "考试单选题二",
      options: [
        { text: "选项 A", isCorrect: true },
        { text: "选项 B", isCorrect: false },
      ],
      score: 10,
    },
  ],
});

async function mountView(
  json: string,
  /** 挂载前先往 localStorage 里铺一份进度（比如造一张今天到期的复习卡） */
  seed?: (hash: string) => void,
): Promise<{
  bank: Bank;
  host: HTMLElement;
  destroy: () => void;
}> {
  localStorage.clear();
  const source = new BankStore();
  const result = await source.importBank("测试", json);
  expect(result.kind, "题库没导进去，后面的断言没意义").toBe("ok");

  const bank = source.getActiveBank();
  if (!bank) throw new Error("导入成功但拿不到当前题库");
  seed?.(bank.id);

  const host = document.createElement("div");
  document.body.appendChild(host);
  const app = mount(ViewHarness, { target: host, props: { bank, source } });
  flushSync();

  return {
    bank,
    host,
    destroy: () => {
      void unmount(app);
      host.remove();
    },
  };
}

/** 对话框走 portal 挂在 body 上，所以要按 aria-label 在整页里找那颗按钮 */
function toolbarButton(label: string): HTMLElement {
  const button = document.querySelector<HTMLElement>(
    `button[aria-label="${label}"]`,
  );
  if (!button) throw new Error(`找不到工具栏按钮：${label}`);
  return button;
}

function dialogTitles(): string[] {
  return [...document.querySelectorAll('[role="dialog"]')].map(
    (dialog) =>
      dialog.textContent?.replace(/\s+/g, " ").trim().slice(0, 20) ?? "",
  );
}

/**
 * 关掉当前打开的弹窗。
 *
 * 两个作用：一是真的验一遍「打得开也关得上」；二是**别让弹窗开着被卸载**——
 * bits-ui 的 portal 在那种拆毁路径上会打一堆 `derived_inert` dev 警告，
 * 把测试输出淹掉（关掉再卸载就干净了）。
 */
async function closeDialogs(): Promise<void> {
  const close = document.querySelector<HTMLElement>(
    '[role="dialog"] [data-slot="dialog-close"]',
  );
  if (!close) return;
  close.click();
  flushSync();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await tick();
  flushSync();
}

/** 记忆模式的轮内连对次数（落盘的那一份） */
function storedStreak(hash: string, id: string): number | undefined {
  return loadStoredState(hash).memory?.progress[id]?.streak;
}

/** 按一个不带修饰键的键（走窗口级的统一分发） */
function pressKey(key: string, code: string): void {
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      code,
      bubbles: true,
      cancelable: true,
    }),
  );
  flushSync();
}

/** 答题区那一行（`data-revealed` 就是「点亮 / 未点亮」那个开关） */
function roundActionsRow(): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    '[data-slot="memory-round-actions"]',
  );
  if (!row) throw new Error("找不到答题区那一行");
  return row;
}

/** 箭头那颗按钮（悬停触发区就是它，测试里也按「指针落在它上面」来模拟） */
function roundActionsTrigger(): HTMLElement {
  const trigger = roundActionsRow().querySelector<HTMLElement>(
    'button[aria-label="返回"]',
  );
  if (!trigger) throw new Error("找不到悬停触发区（返回那颗箭头）");
  return trigger;
}

/**
 * 把指针移到触发区上：平时两颗按钮都在（CSS 压到 60% 不透明度）、只有
 * 「返回」两个字藏着；指到箭头上才点亮（`data-revealed="true"`）。
 * 触屏是常亮，测试环境按鼠标算。
 */
function hoverRoundActions(): void {
  roundActionsTrigger().dispatchEvent(new MouseEvent("mouseenter"));
  flushSync();
}

/** 按文字找一颗按钮（首页的「学习新的题目」这类没有 aria-label 的入口） */
function buttonWithText(text: string): HTMLButtonElement {
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find((candidate) => candidate.textContent?.includes(text));
  if (!button) throw new Error(`找不到按钮：${text}`);
  return button;
}

/**
 * bits-ui 的 Tooltip 在 hover / focus 后打开，内容走 portal 挂到 body 上
 * （同 ToolbarIconButton 的测法）。断言写成「屏幕上出现了这句提示」：
 * 关掉的那一份 content 还会在 DOM 里待一会儿，认节点容易认错。
 */
async function expectTooltip(
  button: HTMLElement,
  expected: string,
): Promise<void> {
  button.dispatchEvent(
    new PointerEvent("pointerenter", { bubbles: true, pointerType: "mouse" }),
  );
  button.dispatchEvent(
    new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }),
  );
  button.focus();
  flushSync();

  await vi.waitFor(() => {
    const texts = [
      ...document.querySelectorAll('[data-slot="tooltip-content"]'),
    ].map((node) => node.textContent?.replace(/\s+/g, " ").trim() ?? "");
    expect(texts, "tooltip 没出现").toContain(expected);
  });
}

const LAZY_IMPORT_TIMEOUT = { timeout: 5000 };

function pressModKey(key: string): void {
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      metaKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  flushSync();
}

describe("刷题模式：设置面板", () => {
  let view: Awaited<ReturnType<typeof mountView>> | null = null;

  afterEach(async () => {
    await closeDialogs();
    view?.destroy();
    view = null;
    localStorage.clear();
  });

  it("点底部齿轮 → 打开「当前题库设置」", async () => {
    view = await mountView(QUIZ_BANK);
    expect(dialogTitles(), "一开始不该有对话框").toEqual([]);

    toolbarButton("当前题库设置").click();
    await vi.waitFor(() => {
      expect(dialogTitles().join()).toContain("当前题库设置 题库 名称");
    }, LAZY_IMPORT_TIMEOUT);
  });

  it("⌘I 也能打开", async () => {
    view = await mountView(QUIZ_BANK);

    pressModKey("i");

    await vi.waitFor(() => {
      expect(dialogTitles().join()).toContain("当前题库设置 题库 名称");
    }, LAZY_IMPORT_TIMEOUT);
  });

  it("弹窗里自带的关闭按钮能把它关掉", async () => {
    view = await mountView(QUIZ_BANK);

    toolbarButton("当前题库设置").click();
    await vi.waitFor(() => {
      expect(dialogTitles().join()).toContain("当前题库设置 题库 名称");
    }, LAZY_IMPORT_TIMEOUT);

    await closeDialogs();

    expect(dialogTitles(), "关闭按钮应当把弹窗收掉").toEqual([]);
  });

  it("弹窗打开时 ⌘I 不再切换（模态框里的按键归模态框）", async () => {
    view = await mountView(QUIZ_BANK);

    toolbarButton("当前题库设置").click();
    await vi.waitFor(() => {
      expect(dialogTitles().join()).toContain("当前题库设置 题库 名称");
    }, LAZY_IMPORT_TIMEOUT);

    // 键盘层在对话内整体早退，这是刻意的：否则「⌘I 打开 → 同一次按键又关掉」
    // 这类自相矛盾的回归会重新冒出来
    pressModKey("i");

    // 断言的是「还是那一个弹窗」：整串文案钉死过（题型筛选那行删掉之后
    // 这个用例一直红着），所以只认标题 + 题库名，别把面板内容再抄一遍
    const titles = dialogTitles();
    expect(titles, "弹窗内的 ⌘I 不该再切一次").toHaveLength(1);
    expect(titles[0]).toContain("当前题库设置 题库 名称");
  });

  it("设置弹窗打开且焦点不在弹窗内时，答题字母键不穿透到底层题库", async () => {
    view = await mountView(QUIZ_BANK);

    toolbarButton("当前题库设置").click();
    await vi.waitFor(() => {
      expect(dialogTitles().join()).toContain("当前题库设置 题库 名称");
    }, LAZY_IMPORT_TIMEOUT);

    // 模拟非 compact LazyDialog 阻止自动聚焦后焦点仍在 body
    pressKey("a", "KeyA");
    expect(document.body.textContent).not.toContain("回答正确");
  });

  it("设置面板题库名称输入框在 IME 组词期间按 Enter 不提前提交", async () => {
    view = await mountView(QUIZ_BANK);

    toolbarButton("当前题库设置").click();
    await vi.waitFor(() => {
      expect(document.querySelector("#bank-name")).not.toBeNull();
    }, LAZY_IMPORT_TIMEOUT);

    const input = document.querySelector<HTMLInputElement>("#bank-name")!;
    input.focus();
    input.value = "新名字";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    const composingEv = new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(composingEv);
    flushSync();

    expect(composingEv.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
  });
});

describe("记忆模式：设置面板", () => {
  let view: Awaited<ReturnType<typeof mountView>> | null = null;

  afterEach(async () => {
    await closeDialogs();
    view?.destroy();
    view = null;
    localStorage.clear();
  });

  it("点底部齿轮 → 打开「当前题库设置」", async () => {
    view = await mountView(MEMORY_BANK);
    expect(dialogTitles()).toEqual([]);

    toolbarButton("当前题库设置").click();
    await vi.waitFor(() => {
      expect(dialogTitles().join()).toContain("当前题库设置 题库 名称");
    }, LAZY_IMPORT_TIMEOUT);
  });

  it("⌘I 也能打开", async () => {
    view = await mountView(MEMORY_BANK);

    pressModKey("i");

    await vi.waitFor(() => {
      expect(dialogTitles().join()).toContain("当前题库设置 题库 名称");
    }, LAZY_IMPORT_TIMEOUT);
  });
});

// ---------------------------------------------------------------------------
// 同一批重排还动过这些地方：总览、筛选面板、活动池、底部遮罩。
// 它们都靠共享组件拼出来，所以一并冒烟——静态检查与单测都看不出「打不开」。
// ---------------------------------------------------------------------------

describe("两个模式的其它工具栏入口", () => {
  let view: Awaited<ReturnType<typeof mountView>> | null = null;

  afterEach(async () => {
    await closeDialogs();
    view?.destroy();
    view = null;
    localStorage.clear();
  });

  it("刷题模式：总览能打开，筛选面板能展开", async () => {
    view = await mountView(QUIZ_BANK);

    toolbarButton("总览").click();
    await vi.waitFor(() => {
      expect(dialogTitles().join()).toContain("总览");
      expect(
        document.querySelector('button[aria-label="筛选"]'),
        "总览里应当有筛选按钮",
      ).not.toBeNull();
    }, LAZY_IMPORT_TIMEOUT);

    // 筛选面板在总览里：展开它就等于渲染了共享 FilterBar 的全部分组
    const filterButton = document.querySelector<HTMLElement>(
      'button[aria-label="筛选"]',
    );
    filterButton!.click();
    flushSync();
    expect(document.body.textContent).toContain("学习进度");
    expect(document.body.textContent).toContain("答题正误");
  });

  it("记忆模式：总览能打开，筛选面板能展开", async () => {
    view = await mountView(MEMORY_BANK);

    toolbarButton("总览").click();
    await vi.waitFor(() => {
      expect(dialogTitles().join()).toContain("总览");
      expect(
        document.querySelector('button[aria-label="筛选与排序"]'),
        "记忆总览里应当有筛选按钮",
      ).not.toBeNull();
    }, LAZY_IMPORT_TIMEOUT);

    const filterButton = document.querySelector<HTMLElement>(
      'button[aria-label="筛选与排序"]',
    );
    expect(filterButton, "总览里应当有筛选按钮").not.toBeNull();
    filterButton!.click();
    flushSync();
    expect(document.body.textContent).toContain("排序方式");
  });

  it("刷题模式：活动池开关能展开", async () => {
    view = await mountView(QUIZ_BANK);

    toolbarButton("查看活动池").click();
    flushSync();

    expect(document.body.textContent).toContain("池中暂无其它题目");
  });

  it("两个模式都有滚动边缘渐变遮罩（曾经记忆模式漏了它）", async () => {
    view = await mountView(QUIZ_BANK);
    expect(
      view.host.querySelector('[data-scroll-fade-axis="y"]'),
      "刷题模式缺滚动边缘遮罩",
    ).not.toBeNull();
    view.destroy();

    view = await mountView(MEMORY_BANK);
    expect(
      view.host.querySelector('[data-scroll-fade-axis="y"]'),
      "记忆模式缺滚动边缘遮罩",
    ).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 答题主路径：进度条被泛化成共享组件、键盘层被合成一份，都要真的走一遍
// ---------------------------------------------------------------------------

describe("答题主路径", () => {
  let view: Awaited<ReturnType<typeof mountView>> | null = null;

  afterEach(async () => {
    await closeDialogs();
    view?.destroy();
    view = null;
    localStorage.clear();
  });

  it("刷题模式：按字母键选项 → 自动提交 → 出对错反馈", async () => {
    view = await mountView(QUIZ_BANK);

    // 走键盘（`autoSubmitOnSelection` 默认开）：顺带把统一后的键盘分发也走一遍
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "a",
        code: "KeyA",
        bubbles: true,
        cancelable: true,
      }),
    );
    flushSync();

    expect(document.body.textContent).toContain("回答正确");
    // 进度条（共享 ProgressBar）在答题区下面，答对一张应当被记进去
    expect(
      document.querySelector(
        '[role="progressbar"], button[aria-label*="进度"]',
      ),
      "进度条没渲染出来",
    ).not.toBeNull();
  });

  it("多空填空题：出题后焦点落在第 1 空", async () => {
    view = await mountView(MULTI_BLANK_BANK);

    // 焦点是 `tick()` 之后补的，所以用 waitFor 等它落定
    await vi.waitFor(() => {
      const inputs = [
        ...document.querySelectorAll<HTMLInputElement>(".blank-input"),
      ];
      expect(inputs.length, "三个空都该渲染出来").toBe(3);
      expect(document.activeElement, "焦点应当落在第 1 空").toBe(inputs[0]);
    });
  });

  it("多空填空题：恢复会话时焦点落在第一个还没填的空", async () => {
    view = await mountView(MULTI_BLANK_BANK, (hash) => {
      // 前两空填过、第三空还空着：刷新回来该接着填第三空
      saveState(hash, {
        ...emptyState(),
        activePool: [createActivePoolItem("b1", 1)],
        quizSession: {
          currentId: "b1",
          phase: "asking",
          selectedAnswers: [],
          blankAnswerInputs: ["一", "二", ""],
          optionOrder: [],
          rev: 1,
        },
      });
    });

    await vi.waitFor(() => {
      const inputs = [
        ...document.querySelectorAll<HTMLInputElement>(".blank-input"),
      ];
      expect(inputs.length, "三个空都该渲染出来").toBe(3);
      expect(inputs[1]?.value, "填过的内容要恢复出来").toBe("二");
      expect(document.activeElement, "焦点应当落在第一个还空着的空").toBe(
        inputs[2],
      );
    });
  });

  it("记忆模式：开始一轮 → 出现本轮进度条 → 自评「知道」出答案", async () => {
    view = await mountView(MEMORY_BANK);

    const start = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("学习新的题目"),
    );
    expect(start, "首页应当有「学习新的题目」").not.toBeUndefined();
    start!.click();
    flushSync();

    // 记忆模式的进度条是 ProgressBar 的适配器：非交互形态（不是按钮）
    const bar = document.querySelector<HTMLElement>('[role="progressbar"]');
    expect(bar, "本轮进度条没渲染出来").not.toBeNull();
    // 这份题库只有 1 道卡，所以本轮目标收敛成 1（不是设置里的 5）：
    // 「目标 ≤ 这一批能学出来的数量」是轮模型的不变式，见 `@/features/memory/round`
    expect(bar!.getAttribute("aria-valuemax")).toBe("1");

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: " ",
        code: "Space",
        bubbles: true,
        cancelable: true,
      }),
    );
    flushSync();

    expect(document.body.textContent).toContain("make progress");
  });
});

// ---------------------------------------------------------------------------
// 记忆模式答题区那一行：「返回」（保留本轮与进度）与「结束本轮」（保留单题进度并结束本轮）
// ---------------------------------------------------------------------------

describe("记忆模式：返回 / 结束本轮", () => {
  let view: Awaited<ReturnType<typeof mountView>> | null = null;

  afterEach(async () => {
    await closeDialogs();
    view?.destroy();
    view = null;
    localStorage.clear();
  });

  it("「结束本轮」点两下确认 → 结束本轮并返回首页，保留单题进度", async () => {
    view = await mountView(MEMORY_BANK);
    buttonWithText("学习新的题目").click();
    flushSync();

    // 自评一次「知道」：这一轮的轮内连对变成 1
    pressKey(" ", "Space");
    expect(storedStreak(view.bank.id, "m1")).toBe(1);

    // 未点亮：三部分各占着自己的壳（位置不变），只是被样式压成 opacity 0，
    // 唯一露着的是箭头；「返回」的文案要悬停后才长出来
    expect(roundActionsRow().dataset.revealed).toBe("false");
    expect(
      roundActionsRow().querySelectorAll("[data-reveal-part]"),
    ).toHaveLength(3);
    expect(toolbarButton("返回").textContent?.trim()).toBe("");

    hoverRoundActions();

    expect(roundActionsRow().dataset.revealed).toBe("true");
    expect(toolbarButton("返回").textContent).toContain("返回");

    const stop = toolbarButton("结束本轮");
    expect(stop.textContent?.trim()).toBe("结束本轮");

    // 第一下只是确认态：文本换成「确认结束」（不带问号），一个字都不改
    stop.click();
    flushSync();
    expect(stop.textContent).toContain("确认结束");
    expect(stop.textContent).not.toContain("？");
    expect(storedStreak(view.bank.id, "m1"), "第一下不该动进度").toBe(1);

    // 第二下才真的结束：本轮结束，保留单题进度并回首页
    stop.click();
    flushSync();
    expect(storedStreak(view.bank.id, "m1")).toBe(1);
    expect(
      () => buttonWithText("学习新的题目"),
      "结束本轮之后应当回到首页",
    ).not.toThrow();
    expect(document.querySelector('[role="progressbar"]')).toBeNull();
    // 本轮的池子与轮模型一起清了：下次点「学习新的题目」是**新的一轮**
    const stored = loadStoredState(view.bank.id);
    expect(stored.activePool).toEqual([]);
    expect(stored.memory?.sessions?.learning).toBeUndefined();
  });

  it("触发区只有箭头那一块：指针扫过这一行的别处不会点亮", async () => {
    view = await mountView(MEMORY_BANK);
    buttonWithText("学习新的题目").click();
    flushSync();

    // 行本身不再是触发区
    roundActionsRow().dispatchEvent(new MouseEvent("mouseenter"));
    flushSync();
    expect(roundActionsRow().dataset.revealed).toBe("false");

    hoverRoundActions();
    expect(roundActionsRow().dataset.revealed).toBe("true");
  });

  it("复习轮没有「结束本轮」：整行只剩返回那一颗", async () => {
    view = await mountView(MEMORY_BANK, (hash) => {
      // 造一张今天到期的复习卡，才进得了复习轮
      saveState(hash, {
        ...emptyState(),
        memory: {
          progress: { m1: dueToday() },
          settings: createDefaultMemorySettings(),
        },
      });
    });
    buttonWithText("复习").click();
    flushSync();

    expect(
      document.querySelector('button[aria-label="结束本轮"]'),
      "复习轮不该有「结束本轮」",
    ).toBeNull();
    expect(
      roundActionsRow().querySelectorAll("[data-reveal-part]"),
      "复习轮只剩返回那一部分",
    ).toHaveLength(1);

    // 返回那颗照常：悬停长文案、点了回首页
    hoverRoundActions();
    expect(toolbarButton("返回").textContent).toContain("返回");
    toolbarButton("返回").click();
    flushSync();
    expect(() => buttonWithText("复习")).not.toThrow();
  });

  it("「返回」的文案同样要悬停才出来；它只返回，这一轮还留着", async () => {
    view = await mountView(MEMORY_BANK);
    buttonWithText("学习新的题目").click();
    flushSync();
    pressKey(" ", "Space");
    expect(storedStreak(view.bank.id, "m1")).toBe(1);

    // 平时按钮里只有那颗箭头，没有文字
    expect(toolbarButton("返回").textContent?.trim()).toBe("");

    hoverRoundActions();
    expect(toolbarButton("返回").textContent).toContain("返回");

    toolbarButton("返回").click();
    flushSync();

    // 回首页了（「学习新的题目」又在），而这一轮的成绩没被清掉
    expect(() => buttonWithText("学习新的题目")).not.toThrow();
    expect(storedStreak(view.bank.id, "m1")).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 两颗按钮各带一句说明：返回与结束的区别就写在 tooltip 里
// ---------------------------------------------------------------------------

describe("记忆模式：本轮两颗按钮的 tooltip", () => {
  let view: Awaited<ReturnType<typeof mountView>> | null = null;

  afterEach(async () => {
    await closeDialogs();
    view?.destroy();
    view = null;
    localStorage.clear();
    document.body.innerHTML = "";
  });

  // 两颗各用一个挂载：同一时刻只开一份 tooltip，前一份还开着时后一个 trigger
  // 不会变成 active（bits-ui 的行为），挤在一起测只会互相干扰
  it("返回 = 返回 / 保留本轮与进度", async () => {
    view = await mountView(MEMORY_BANK);
    buttonWithText("学习新的题目").click();
    flushSync();
    hoverRoundActions();

    // 提示里那个 `Esc` 是 Kbd，textContent 会把键帽文字连在一起
    await expectTooltip(toolbarButton("返回"), "返回Esc 保留本轮与进度");
  });

  it("结束本轮 = 保留进度 / 下次开启新一轮", async () => {
    view = await mountView(MEMORY_BANK);
    buttonWithText("学习新的题目").click();
    flushSync();
    hoverRoundActions();

    await expectTooltip(toolbarButton("结束本轮"), "保留进度 下次开启新一轮");
  });
});

// ---------------------------------------------------------------------------
// 刷题模式：填空答错重写页的「跳过当前重写」按钮与 Cmd + Enter 快捷键
// ---------------------------------------------------------------------------

describe("刷题模式：填空重写页支持跳过当前重写", () => {
  const RETRY_BLANK_BANK = JSON.stringify({
    mode: "quiz",
    title: "填空重写测试",
    questions: [
      { id: "b1", type: "blank", question: "题目一", answer: "apple" },
      { id: "b2", type: "blank", question: "题目二", answer: "banana" },
    ],
  });

  let view: Awaited<ReturnType<typeof mountView>> | null = null;

  afterEach(async () => {
    await closeDialogs();
    view?.destroy();
    view = null;
    localStorage.clear();
    document.body.innerHTML = "";
  });

  function querySkipRetryButton(): HTMLButtonElement | null {
    return document.querySelector<HTMLButtonElement>(
      'button[aria-label="跳过当前重写"]',
    );
  }

  async function enterRetryPage(): Promise<void> {
    view = await mountView(RETRY_BLANK_BANK, (bankId) => {
      const state = emptyState();
      state.settings.selectionMode = "sequential";
      state.settings.retryBlankOnWrong = true;
      saveState(bankId, state);
    });

    // 首次作答页不显示「跳过当前重写」
    expect(querySkipRetryButton()).toBeNull();

    const input = document.querySelector<HTMLInputElement>(".blank-input");
    expect(input).not.toBeNull();
    input!.value = "wrong";
    input!.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    // 等冷却期过后再点提交或直接按 Enter（通过时间推进绕过 500ms 防误触）
    vi.useFakeTimers();
    vi.advanceTimersByTime(600);
    buttonWithText("提交答案").click();
    flushSync();
    vi.useRealTimers();

    // 判错页点击「继续」进入重写页
    buttonWithText("继续").click();
    flushSync();
  }

  it("点击「跳过当前重写」按钮直接进入下一题", async () => {
    await enterRetryPage();

    const skipBtn = querySkipRetryButton();
    expect(skipBtn).not.toBeNull();
    const beforeQuestion = document.body.textContent;
    expect(beforeQuestion).toContain("题目一");

    skipBtn!.click();
    flushSync();

    expect(querySkipRetryButton()).toBeNull();
    expect(document.body.textContent).toContain("题目二");
  });

  it("在重写页按 Command + Enter 快捷键跳过当前重写", async () => {
    await enterRetryPage();

    expect(querySkipRetryButton()).not.toBeNull();
    const input = document.querySelector<HTMLInputElement>(".blank-input");
    expect(input).not.toBeNull();

    input!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    flushSync();

    expect(querySkipRetryButton()).toBeNull();
    expect(document.body.textContent).toContain("题目二");
  });

  it("重填再次答错后的判分页也替换为「跳过当前重写」（不再显示「视作正确」），点击可直接下一题", async () => {
    await enterRetryPage();

    const input = document.querySelector<HTMLInputElement>(".blank-input");
    expect(input).not.toBeNull();
    input!.value = "still_wrong";
    input!.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    vi.useFakeTimers();
    vi.advanceTimersByTime(600);
    buttonWithText("提交答案").click();
    flushSync();
    vi.useRealTimers();

    // 重填再错判分页：无「视作正确」，只显示「跳过当前重写」
    expect(document.querySelector('button[aria-label="视作正确"]')).toBeNull();
    const skipBtn = querySkipRetryButton();
    expect(skipBtn).not.toBeNull();

    skipBtn!.click();
    flushSync();

    expect(querySkipRetryButton()).toBeNull();
    expect(document.body.textContent).toContain("题目二");
  });
});

// ---------------------------------------------------------------------------
// 考试模式：挂载 ExamHome → 开始考试 → 作答 → 交卷，验证主路径无运行期模板错误
// ---------------------------------------------------------------------------

describe("考试模式：主路径", () => {
  let view: Awaited<ReturnType<typeof mountView>> | null = null;

  afterEach(async () => {
    await closeDialogs();
    view?.destroy();
    view = null;
    localStorage.clear();
  });

  it("挂载 ExamHome → 开始考试 → 键盘作答 → 二次确认交卷并打开历史答卷总览", async () => {
    view = await mountView(EXAM_BANK);

    // 首页正常渲染
    expect(document.body.textContent).toContain("模拟试卷");
    expect(document.body.textContent).toContain("共 2 题");
    buttonWithText("开始新考试").click();
    flushSync();

    // 进入答题态：展示第 1 题与计时器、进度条
    expect(document.body.textContent).toContain("考试判断题一");
    expect(document.querySelector('[role="timer"]')).not.toBeNull();
    expect(document.querySelector('[role="progressbar"]')).not.toBeNull();

    // 键盘作答第 1 题（判断题按 a 选「正确」）
    pressKey("a", "KeyA");
    expect(loadStoredState(view.bank.id).exam?.activeAttempt?.answers.e1).toBe(
      true,
    );

    // 点击「交卷」两次确认（ConfirmActionButton）
    const submitBtn = buttonWithText("交卷");
    submitBtn.click();
    flushSync();
    expect(submitBtn.textContent).toContain("确认交卷");

    submitBtn.click();
    flushSync();

    // 交卷后已归档为一条历史记录，activeAttempt 清空，并弹出历史答卷总览
    const storedExam = loadStoredState(view.bank.id).exam;
    expect(storedExam?.activeAttempt).toBeUndefined();
    expect(storedExam?.records).toHaveLength(1);
    expect(storedExam?.records[0]?.grades.e1?.score).toBe(10);

    await vi.waitFor(() => {
      expect(dialogTitles().join()).toContain("历史答卷");
      const dialog = document.querySelector('[role="dialog"]');
      expect(dialog?.textContent).toContain("考试判断题一");
    }, LAZY_IMPORT_TIMEOUT);
  });

  it("点底部齿轮 → 打开考试模式「当前题库设置」", async () => {
    view = await mountView(EXAM_BANK);
    expect(dialogTitles()).toEqual([]);

    toolbarButton("当前题库设置").click();
    await vi.waitFor(() => {
      expect(dialogTitles().join()).toContain("当前题库设置");
      expect(document.querySelector("#exam-settings-untimed")).not.toBeNull();
    }, LAZY_IMPORT_TIMEOUT);
  });
});
