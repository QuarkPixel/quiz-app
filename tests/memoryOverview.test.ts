import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import MemoryOverviewHarness from "./harnesses/MemoryOverviewHarness.svelte";
import { BankStore } from "@/source/bankStore";
import { MemorySession } from "@/features/memory/MemorySession.svelte";
import { globalSettingsStore } from "@/features/globalSettings.svelte";
import { studyDay } from "@/features/memory/algorithm";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import {
  createDefaultSettings,
  createDefaultUiPreferences,
  loadStoredState,
  saveState,
} from "@/store";
import { STORAGE_PREFIX_QUESTIONS } from "@/config/storage";
import { uiStateStore } from "@/features/uiState/uiStateStore";
import { appSound } from "@/sound";
import type { MemoryBank } from "@/source/types";
import type { MemoryProgress, MemoryProgressMap, StoredState } from "@/types";

/**
 * 记忆模式总览（`MemoryOverview.svelte`）的组件测试。
 *
 * 这个文件只守这轮改动过的三件事，别的不重复：
 *   - 「导出为新题库」：筛选后的结果能另存成一份新题库，名字带筛选描述、
 *     内容就是筛出来的那批卡。它是**唯一**能把筛选结果带出应用的出口，
 *     坏了用户只能一张张抄。
 *   - 关闭总览会重置搜索与筛选：关掉再打开要是还留着上次的条件，用户看到的是一份
 *     「少了半题库」的列表，而搜索框 / 勾选项都在看不见的地方，根本找不出原因。
 *   - 列表是真的按筛选结果渲染的（这轮换成了虚拟滚动）：只断言数字的话，
 *     「数字对了但列表还画着全部卡片」这种回归能溜过去。
 *
 * 时间全部固定（`BASE_TIME` + 传 `now` 给 session），不依赖系统时钟与动画帧：
 * 之前踩过「题库选项会打乱 → 按 a 一定答对」那种看运气的断言。
 */

const BASE_TIME = new Date(2025, 0, 1, 10, 30, 0).getTime();

/**
 * 6 张卡：两张已掌握（m1 / m2）、一张学习中（m3）、两张今天到期（m4 / m5）、
 * 一张没学过（m6）。
 *
 * 断言用「今天复习」而不是「已掌握 / 未学习」收窄：`matchesMemoryFilter` 里
 * 复习中的卡片**不参与**「学习进度」筛选（它们归复习进度管），所以点「已掌握」
 * 会连 m4 / m5 一起留下，数出来的不是「已掌握的张数」。到期筛选没有这个歧义，
 * 数和名字都一眼可读。
 */
const MEMORY_BANK_JSON = JSON.stringify({
  mode: "memory",
  title: "记忆题库",
  questions: ["m1", "m2", "m3", "m4", "m5", "m6"].map((id) => ({
    id,
    type: "memory",
    question: `题-${id}`,
    answer: `答-${id}`,
  })),
});

function mastered(): MemoryProgress {
  return { state: "mastered", level: 0, streak: 0, nextDue: 0, lapses: 0 };
}

function dueToday(): MemoryProgress {
  return {
    state: "reviewing",
    level: 1,
    streak: 0,
    nextDue: studyDay(BASE_TIME),
    lapses: 0,
  };
}

const PROGRESS: MemoryProgressMap = {
  m1: mastered(),
  m2: mastered(),
  m3: { state: "learning", level: 0, streak: 1, nextDue: 0, lapses: 0 },
  m4: dueToday(),
  m5: dueToday(),
};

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

interface Mounted {
  source: BankStore;
  session: MemorySession;
  bank: MemoryBank;
  /** 开关总览：真实应用里是底部工具栏那颗「总览」按钮 */
  setOpen: (value: boolean) => void;
  destroy: () => void;
}

async function mountOverview(
  progress: MemoryProgressMap,
  options: {
    focusId?: string | null;
    onFocusHandled?: () => void;
    openedByJump?: boolean;
  } = {},
): Promise<Mounted> {
  localStorage.clear();
  const source = new BankStore();
  const result = await source.importBank("记忆题库", MEMORY_BANK_JSON);
  expect(result.kind, "题库没导进去，后面的断言没意义").toBe("ok");

  const bank = source.getActiveBank();
  if (!bank || bank.mode !== "memory") {
    throw new Error("导入成功但拿不到记忆题库");
  }

  // 进度必须先落盘：MemorySession 是在构造函数里读 localStorage 的
  saveState(bank.id, {
    ...emptyState(),
    memory: { progress, settings: createDefaultMemorySettings() },
  });

  const session = new MemorySession(
    bank,
    { flash: () => {}, toast: () => {} },
    globalSettingsStore,
    { now: () => BASE_TIME },
  );
  const unsubscribe = source.subscribe(() => {
    const next = source.getActiveBank();
    if (next && next.mode === "memory" && next.id === bank.id) {
      session.updateBank(next);
    }
  });

  const host = document.createElement("div");
  document.body.appendChild(host);
  const app = mount(MemoryOverviewHarness, {
    target: host,
    props: {
      session,
      source,
      focusId: options.focusId ?? null,
      onFocusHandled: options.onFocusHandled,
      openedByJump: options.openedByJump ?? false,
    },
  });
  flushSync();

  return {
    source,
    session,
    bank,
    setOpen: (value) => {
      app.setOpen(value);
      flushSync();
    },
    destroy: () => {
      unsubscribe();
      void unmount(app);
      host.remove();
    },
  };
}

// ── DOM 查询：总览走 portal 挂在 body 上，一律在整页里找 ────────────────────

function findExportButton(): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.includes("另存为新题库"),
  );
}

function exportButton(): HTMLButtonElement {
  const button = findExportButton();
  if (!button) throw new Error("总览里找不到「另存为新题库」按钮");
  return button;
}

/** 未勾选卡片时，「另存为新题库」按钮处于禁用态。 */
function exportDisabled(): boolean {
  return exportButton().disabled;
}

function selectAllButton(): HTMLButtonElement {
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find(
    (candidate) =>
      candidate.textContent?.trim() === "全选" ||
      candidate.textContent?.trim() === "取消全选",
  );
  if (!button) throw new Error("总览里找不到「全选」按钮");
  return button;
}

/** 「N 道」或「N 道 · 已选 M 道」里的总数部分 */
function resultCountText(): string {
  const span = [...document.querySelectorAll<HTMLElement>("span")].find(
    (candidate) =>
      /^\d+ 道(\s*·\s*已选 \d+ 道)?$/.test(candidate.textContent?.trim() ?? ""),
  );
  if (!span) throw new Error("找不到结果数");
  return span.textContent!.trim().match(/^\d+ 道/)![0];
}

/** 虚拟列表真正渲染出来的行（`data-review-question-id` 由自定义行自己打上） */
function renderedRowIds(): string[] {
  return [
    ...document.querySelectorAll<HTMLElement>("[data-review-question-id]"),
  ]
    .map((node) => node.dataset.reviewQuestionId ?? "")
    .sort();
}

function searchInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="搜索卡片"]',
  );
  if (!input) throw new Error("总览里找不到搜索框");
  return input;
}

function setSearch(value: string): void {
  const input = searchInput();
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

function openFilterPanel(): void {
  const button = document.querySelector<HTMLButtonElement>(
    'button[aria-label="筛选与排序"]',
  );
  if (!button) throw new Error("总览里找不到筛选按钮");
  button.click();
  flushSync();
}

function openManagePanel(): void {
  const button = document.querySelector<HTMLButtonElement>(
    'button[aria-label="管理卡片"]',
  );
  if (!button) throw new Error("总览里找不到管理按钮");
  button.click();
  flushSync();
}

/** 筛选面板里的一个多选项（aria-label 就是它的中文标签） */
function toggleButton(label: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
  if (!button) throw new Error(`找不到筛选项：${label}`);
  return button;
}

/** 弹窗右上角的关闭按钮（走的是 Dialog → onOpenChange 这条真实关闭路径） */
function closeButton(): HTMLButtonElement {
  const button =
    document.querySelector<HTMLButtonElement>(
      'button[data-slot="dialog-close"]',
    ) ??
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.trim() === "Close",
    );
  if (!button) throw new Error("总览里找不到关闭按钮");
  return button;
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

/** 卡片右侧那段状态文字——它本身就是「标熟」按钮（`data-slot` 由 ConfirmActionButton 打上） */
function masteryButton(): HTMLButtonElement | null {
  return (
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        'button[data-slot="confirm-action-button"]',
      ),
    ].find((candidate) =>
      /未学习|学习中|复习|已掌握|标熟|逾期/.test(candidate.textContent ?? ""),
    ) ?? null
  );
}

function mustMasteryButton(): HTMLButtonElement {
  const button = masteryButton();
  if (!button) throw new Error("总览里找不到状态 / 「标熟」按钮");
  return button;
}

/** 某一行渲染出来的文字（虚拟列表的行自己带着 data-review-question-id） */
function rowText(id: string): string {
  return rowEl(id).textContent ?? "";
}

function rowEl(id: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-review-question-id="${id}"]`,
  );
  if (!row) throw new Error(`列表里没有第 ${id} 行`);
  return row;
}

function storedQuestionIds(hash: string): string[] {
  const raw = localStorage.getItem(STORAGE_PREFIX_QUESTIONS + hash);
  if (raw === null) throw new Error(`题库内容没落盘：${hash}`);
  return (JSON.parse(raw) as { id: string }[]).map((q) => q.id).sort();
}

describe("记忆模式：总览导出为新题库", () => {
  let view: Mounted | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    localStorage.clear();
    // Dialog 的 portal 挂在 body 上：不清干净会污染后面的用例
    document.body.innerHTML = "";
  });

  it("收窄筛选并勾选后导出：多出一份题库，名字带筛选描述、题目数就是勾选结果数", async () => {
    const mounted = await mountOverview(PROGRESS);
    view = mounted;

    // 先通过筛选面板收窄到「复习中」
    openFilterPanel();
    toggleButton("复习中").click();
    flushSync();

    expect(resultCountText()).toBe("2 道");

    // 切换到管理模式（互斥关闭筛选面板），未勾选时「另存为新题库」按钮禁用
    openManagePanel();
    expect(exportDisabled()).toBe(true);

    // 点「全选」后「另存为新题库」按钮可用
    selectAllButton().click();
    flushSync();
    expect(exportDisabled()).toBe(false);

    exportButton().click();
    await vi.waitFor(() =>
      expect(mounted.source.listBanks(), "导出没有新增题库").toHaveLength(2),
    );

    const exported = mounted.source
      .listBanks()
      .find((summary) => summary.id !== mounted.bank.id);
    expect(exported).toBeDefined();
    // 题库名 = 原题库名 + 筛选描述（描述口径见 memoryFilters.test.ts）
    expect(exported!.name).toBe("记忆题库 复习中");
    expect(exported!.mode).toBe("memory");
    expect(exported!.count).toBe(2);
    // 内容确实只是筛出来的那两张复习中卡片，不是整库 6 张
    expect(storedQuestionIds(exported!.id)).toEqual(["m4", "m5"]);
  });
});

describe("记忆模式：总览关闭后保留上一次的搜索与筛选（uiStateStore 持久化）", () => {
  let view: Mounted | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    localStorage.clear();
    uiStateStore.resetCache();
    document.body.innerHTML = "";
  });

  it("关掉再打开：搜索框、筛选与排序状态保持一致，排序仍为必选单选", async () => {
    const mounted = await mountOverview(PROGRESS);
    view = mounted;

    expect(resultCountText()).toBe("6 道");
    await vi.waitFor(() => expect(renderedRowIds()).toContain("m1"));

    // 收窄：勾「复习中」（m4 / m5）+ 切换排序为「下次复习」+ 输入搜索词 m4
    openFilterPanel();
    toggleButton("复习中").click();
    toggleButton("下次复习").click();
    flushSync();
    expect(resultCountText()).toBe("2 道");

    setSearch("m4");
    expect(resultCountText()).toBe("1 道");
    await vi.waitFor(() => expect(renderedRowIds()).toEqual(["m4"]));

    // 走真实的关闭路径：点弹窗右上角的关闭按钮
    closeButton().click();
    flushSync();
    await vi.waitFor(() => expect(dialog(), "总览没关掉").toBeNull());

    // 再打开（对应工具栏那颗「总览」）
    mounted.setOpen(true);
    await vi.waitFor(() => expect(dialog()).not.toBeNull());

    // 筛选与搜索态通过 uiStateStore 保留下来
    expect(searchInput().value).toBe("m4");
    expect(resultCountText()).toBe("1 道");

    expect(toggleButton("复习中").getAttribute("data-state")).toBe("on");
    expect(toggleButton("已掌握").getAttribute("data-state")).toBe("off");
    expect(toggleButton("下次复习").getAttribute("data-state")).toBe("on");

    // 排序为必选单选：重复点击当前已选项「下次复习」不会取消选中
    toggleButton("下次复习").click();
    flushSync();
    expect(toggleButton("下次复习").getAttribute("data-state")).toBe("on");
  });
});

describe("记忆模式：总览里点两下「标熟」", () => {
  let view: Mounted | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("第一下只是确认态（绿底、白字「标熟」），第二下才写进进度", async () => {
    const mounted = await mountOverview(PROGRESS);
    view = mounted;

    // 收窄到一张没学过的卡：虚拟列表渲染哪几行才是确定的
    setSearch("m6");
    await vi.waitFor(() => expect(renderedRowIds()).toEqual(["m6"]));

    const button = mustMasteryButton();
    expect(button.textContent?.trim()).toBe("未学习");
    // 没点之前只是个状态：盘上、内存里都不该有 m6 的进度
    expect(mounted.session.progress.m6).toBeUndefined();

    button.click();
    flushSync();

    // 第一下：确认态——绿底、白字「标熟」，但一个字都还没写
    expect(mounted.session.progress.m6).toBeUndefined();
    const confirming = mustMasteryButton();
    expect(confirming.textContent).toContain("标熟");
    expect(confirming.classList.contains("bg-success")).toBe(true);
    expect(confirming.classList.contains("text-success-foreground")).toBe(true);
    // 原来的灰色状态字色必须被顶掉：绿底 + 灰字等于看不见
    expect(confirming.classList.contains("text-foreground/40")).toBe(false);

    confirming.click();
    flushSync();

    // 第二下才真的标熟，并且立刻落盘
    expect(mounted.session.progress.m6?.state).toBe("mastered");
    expect(loadStoredState(mounted.bank.id).memory?.progress.m6?.state).toBe(
      "mastered",
    );
    // 这一行换回「已掌握」按钮，点两下可取消掌握并重新学习
    expect(rowText("m6")).toContain("已掌握");
    const unmasterBtn = mustMasteryButton();
    expect(unmasterBtn.getAttribute("title")).toBe("取消掌握并重新学习");
  });

  it("已掌握的卡点两下「重学」可取消掌握并重置为未学习", async () => {
    const mounted = await mountOverview(PROGRESS);
    view = mounted;

    setSearch("m1");
    await vi.waitFor(() => expect(renderedRowIds()).toEqual(["m1"]));

    expect(rowText("m1")).toContain("已掌握");
    const button = mustMasteryButton();
    expect(button.getAttribute("title")).toBe("取消掌握并重新学习");

    // 第一下：进入确认态「重学」，尚未修改进度
    button.click();
    flushSync();
    expect(mounted.session.progress.m1?.state).toBe("mastered");
    const confirming = mustMasteryButton();
    expect(confirming.textContent).toContain("重学");

    // 第二下：取消掌握并回到未学习
    confirming.click();
    flushSync();
    expect(mounted.session.progress.m1).toBeUndefined();
    expect(
      loadStoredState(mounted.bank.id).memory?.progress.m1,
    ).toBeUndefined();
    expect(rowText("m1")).toContain("未学习");
  });
});

describe("记忆总览：首页热力图跳转", () => {
  let view: Mounted | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    localStorage.clear();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("带 focusId 打开：对应行高亮，并通知父层已处理", async () => {
    const onFocusHandled = vi.fn();
    const mounted = await mountOverview(PROGRESS, {
      focusId: "m4",
      onFocusHandled,
    });
    view = mounted;

    await vi.waitFor(() => expect(rowEl("m4")).toBeTruthy());
    expect(rowEl("m4").className, "目标行要高亮一下").toContain("ring-2");
    expect(onFocusHandled, "父层的 focusId 要被清掉").toHaveBeenCalled();
  });

  it("openedByJump：窗口打开不再叠一声 dialog-open（swipe 已经响过）", async () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    const mounted = await mountOverview(PROGRESS, {
      focusId: "m4",
      openedByJump: true,
    });
    view = mounted;

    await vi.waitFor(() => expect(rowEl("m4")).toBeTruthy());
    expect(play).not.toHaveBeenCalledWith("dialog-open");
  });
});

describe("记忆总览：近 7 日预计待复习日历条", () => {
  let view: Mounted | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("按今天星期顺延渲染 7 天列头与对应数量", async () => {
    // BASE_TIME = 2025-01-01 10:30（周三 WED）
    const mounted = await mountOverview(PROGRESS);
    view = mounted;

    const list = document.querySelector('[aria-label="近 7 日预计待复习量"]');
    expect(list).toBeTruthy();
    const items = [...(list?.querySelectorAll('[role="listitem"]') ?? [])];
    expect(items).toHaveLength(7);

    // 2025-01-01 是周三：WED THU FRI SAT SUN MON TUE
    // m4 今天（WED）待复习，按「知道」顺延 4 天后在 SUN 再次出现；m5 明天（THU）待复习
    expect(
      items.map((el) => el.textContent?.replace(/\s+/g, " ").trim()),
    ).toEqual(["WED 1", "THU 1", "FRI 0", "SAT 0", "SUN 1", "MON 0", "TUE 0"]);
  });
});

describe("记忆总览：学习模式进行中的「学习中」筛选与状态", () => {
  let view: Mounted | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    localStorage.clear();
    document.body.innerHTML = "";
  });

  it("开启学习轮后，本轮尚未学会的卡片即使未作答也命中「学习中」并显示学习中状态", async () => {
    const mounted = await mountOverview({});
    view = mounted;

    mounted.session.updateBankSettings({ selectionMode: "sequential" });
    mounted.session.updateMemorySettings({ roundTarget: 3 });
    mounted.session.startLearning({ silent: true });
    flushSync();

    expect(mounted.session.learningCount).toBe(3);
    expect(mounted.session.newCount).toBe(3);

    // 顶部统计卡按四态分别展示「未学习 / 学习中 / 复习中 / 已掌握」
    const statusCardTitle = [
      ...document.querySelectorAll<HTMLElement>("span"),
    ].find(
      (el) => el.textContent?.trim() === "未学习 / 学习中 / 复习中 / 已掌握",
    );
    expect(statusCardTitle).toBeTruthy();
    const statusCardText = statusCardTitle
      ?.closest('[data-slot="card"]')
      ?.textContent?.replace(/[\s\u2009]+/g, " ")
      .trim();
    expect(statusCardText).toContain("3 / 3 / 0 / 0");

    openFilterPanel();
    toggleButton("学习中").click();
    flushSync();

    expect(resultCountText()).toBe("3 道");
    expect(renderedRowIds()).toEqual(["m1", "m2", "m3"]);
    expect(rowText("m1")).toContain("学习中");

    // 一道未答就退出：本轮被丢弃，全部恢复未学习
    mounted.session.exitSession({ silent: true });
    flushSync();

    expect(mounted.session.learningCount).toBe(0);
    expect(mounted.session.newCount).toBe(6);
    expect(resultCountText()).toBe("0 道");
    expect(renderedRowIds()).toEqual([]);
  });
});

describe("记忆总览：管理模式多选同步", () => {
  let view: Mounted | null = null;

  afterEach(() => {
    view?.destroy();
    view = null;
    localStorage.clear();
    uiStateStore.resetCache();
    document.body.innerHTML = "";
  });

  function selectionSummaryText(): string {
    return dialog()?.textContent ?? "";
  }

  it("搜索收窄自动裁掉隐藏的已勾选卡片，清空搜索后不再复活", async () => {
    const mounted = await mountOverview(PROGRESS);
    view = mounted;

    openManagePanel();
    selectAllButton().click();
    flushSync();
    expect(selectionSummaryText()).toContain("已选 6 / 6 道");

    setSearch("m4");
    expect(selectionSummaryText()).toContain("已选 1 / 1 道");

    setSearch("");
    expect(selectionSummaryText()).toContain("已选 1 / 6 道");
  });

  it("单行删除与编辑改号同步清理/迁移勾选态", async () => {
    const mounted = await mountOverview(PROGRESS);
    view = mounted;

    openManagePanel();
    await vi.waitFor(() => expect(renderedRowIds()).toContain("m1"));

    // 勾选 m1 后单行删除
    const m1Row = rowEl("m1");
    m1Row
      .querySelector<HTMLButtonElement>('button[aria-label="选择题目 m1"]')!
      .click();
    flushSync();
    expect(selectionSummaryText()).toContain("已选 1 / 6 道");

    m1Row
      .querySelector<HTMLButtonElement>('button[aria-label="删除卡片"]')!
      .click();
    flushSync();
    m1Row
      .querySelector<HTMLButtonElement>(
        'button[aria-label="再次点击确认删除卡片"]',
      )!
      .click();
    flushSync();
    expect(selectionSummaryText()).not.toContain("已选 1 /");

    // 勾选 m2 并编辑改号为 m99，勾选态应迁移至 m99
    const m2Row = rowEl("m2");
    m2Row
      .querySelector<HTMLButtonElement>('button[aria-label="选择题目 m2"]')!
      .click();
    flushSync();
    expect(selectionSummaryText()).toContain("已选 1 / 5 道");

    m2Row
      .querySelector<HTMLButtonElement>('button[aria-label="编辑卡片"]')!
      .click();
    flushSync();

    const idInput = document.querySelector<HTMLInputElement>(
      'input[placeholder="例如 m1"]',
    )!;
    idInput.value = "m99";
    idInput.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    const saveBtn = [
      ...document.querySelectorAll<HTMLButtonElement>("button"),
    ].find((b) => b.textContent?.trim() === "保存修改")!;
    saveBtn.click();
    flushSync();

    expect(selectionSummaryText()).toContain("已选 1 / 5 道");
    await vi.waitFor(() => expect(renderedRowIds()).toContain("m99"));
    rowEl("m99")
      .querySelector<HTMLButtonElement>('button[aria-label="选择题目 m99"]')!
      .click();
    flushSync();
    expect(selectionSummaryText()).not.toContain("已选 1 /");
  });
});
