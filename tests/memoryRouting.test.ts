/**
 * `MemoryView` 子模式查询参数的接线（`?bank=<hash>&mode=learn` / `mode=review`）。
 *
 * 这一层是「刷新之后别把我踢回首页」的落点：
 *
 *   URL `?bank=<hash>&mode=learn`  ─► 会话真的开起来了（接着学到一半的那一轮）
 *   URL `?bank=<hash>&mode=review` ─► 会话真的开起来了（今天到期的那批）
 *   会话开始 / 结束                ─► URL 跟着写回去（不留一个指向不存在会话的地址）
 *
 * 单独守它的理由：`route.test.ts` / `router.test.ts` 只证明「地址解析对了」，
 * 证不了「谁去把它变成一次会话」——中间那一跳（effect → session）没有任何类型
 * 检查兜底，写错就是「刷新回来还在首页」这个原始 bug。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount, type Component } from "svelte";

import MemoryViewHarness from "./harnesses/MemoryViewHarness.svelte";
import { BankStore } from "@/source/bankStore";
import { Router, type RouterEnv } from "@/features/routing/router.svelte";
import { uiStateStore } from "@/features/uiState/uiStateStore";
import { toastStore } from "@/features/toast.svelte";
import { appSound } from "@/sound";
import { STORAGE_KEY_GENERAL } from "@/config";
import { createDefaultSettings, createDefaultUiPreferences } from "@/store";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import { createLearningSession } from "@/features/memory/session";
import { createReviewProgress } from "@/features/memory/algorithm";
import { dueAnchor } from "@/features/memory/day";
import type { MemoryBank } from "@/source/types";
import type { StoredState } from "@/types";

const HASH = "aaaabbbbccccdddd";
const OTHER_HASH = "eeeeffff00001111";

const QUESTIONS = ["m1", "m2", "m3"].map((id) => ({
  id,
  type: "memory" as const,
  question: `题-${id}`,
  answer: `答-${id}`,
}));

/**
 * 一份记忆模式的进度。
 *
 * `pool` 非空 = 「学到一半的一轮」：活动池里还有没学完的卡，`mode=learn` 应该接着学
 * （判据见 `MemorySession.hasOngoingRound`）。
 */
function memoryState(pool: string[] = []): StoredState {
  return {
    masteredIds: [],
    masteredMistakes: {},
    activePool: pool.map((id) => ({
      id,
      consecutiveCorrect: 0,
      hasEverMistaken: false,
      hasBeenShown: true,
      lastSelectedRound: 0,
    })),
    currentRound: 1,
    filterType: "all",
    settings: { ...createDefaultSettings(), selectionMode: "sequential" },
    ui: createDefaultUiPreferences(),
    // 学到一半的一轮：这一批就是池子里那几道（轮模型的规矩见 `@/features/memory/round`）
    memory: {
      progress: Object.fromEntries(
        pool.map((id) => [
          id,
          {
            state: "learning" as const,
            level: 0,
            streak: 0,
            nextDue: 0,
            lapses: 0,
          },
        ]),
      ),
      settings: createDefaultMemorySettings(),
      ...(pool.length > 0
        ? {
            sessions: {
              learning: createLearningSession({
                day: 20250101,
                round: {
                  goal: Math.min(5, pool.length),
                  cardIds: [...pool],
                  masteredIds: [],
                  answers: 0,
                },
                queue: [...pool],
                currentId: pool[0],
              }),
            },
          }
        : {}),
    },
  };
}

interface TestEnv extends RouterEnv {
  url: { pathname: string; hash: string; search: string };
  writes: Array<{ kind: "push" | "replace"; url: string }>;
}

function createEnv(relativeUrl: string): TestEnv {
  const initial = new URL(relativeUrl, "https://quiz.test");
  const url = {
    pathname: initial.pathname,
    search: initial.search,
    hash: initial.hash,
  };
  const writes: TestEnv["writes"] = [];
  const apply = (kind: "push" | "replace", next: string) => {
    writes.push({ kind, url: next });
    const parsed = new URL(next, "https://quiz.test");
    url.pathname = parsed.pathname;
    url.search = parsed.search;
    url.hash = parsed.hash;
  };
  return {
    url,
    writes,
    history: {
      pushState: (_s, _t, next) => apply("push", String(next)),
      replaceState: (_s, _t, next) => apply("replace", String(next)),
    },
    location: url,
    window: { addEventListener: () => {}, removeEventListener: () => {} },
  };
}

/** 装一份进 localStorage：题库 ×2、进度、general 里的列表与当前题库。 */
function seed(state: StoredState): void {
  localStorage.setItem(
    STORAGE_KEY_GENERAL,
    JSON.stringify({
      activeBank: HASH,
      defaultSettings: createDefaultSettings(),
      library: [
        { id: HASH, name: "记忆题库", mode: "memory", count: 3, addedAt: 1 },
        {
          id: OTHER_HASH,
          name: "另一个题库",
          mode: "memory",
          count: 3,
          addedAt: 2,
        },
      ],
      globalSettings: {},
    }),
  );
  localStorage.setItem(`quiz_app_questions_${HASH}`, JSON.stringify(QUESTIONS));
  localStorage.setItem(`quiz_app_state_${HASH}`, JSON.stringify(state));
  localStorage.setItem(
    `quiz_app_questions_${OTHER_HASH}`,
    JSON.stringify(QUESTIONS),
  );
}

interface Mounted {
  component: ReturnType<typeof mount>;
  router: Router;
  env: TestEnv;
}

/** 从某个地址挂起来一份 `MemoryView`（相当于在那个地址上刷新一次页面）。 */
function openAt(relativeUrl: string, state = memoryState()): Mounted {
  seed(state);
  const source = new BankStore();
  const bank = source.getActiveBank() as MemoryBank;
  const router = new Router();
  const env = createEnv(relativeUrl);
  router.start(source, { env, mountPath: "/" });

  const component = mount(MemoryViewHarness as Component, {
    target: document.body,
    props: { bank, source, router },
  });
  flushSync();
  return { component, router, env };
}

let mounted: Mounted | null = null;

beforeEach(() => {
  localStorage.clear();
  uiStateStore.resetCache();
  toastStore.dismiss();
});

afterEach(() => {
  if (mounted !== null) {
    void unmount(mounted.component);
    mounted.router.stop();
    mounted = null;
  }
  localStorage.clear();
  toastStore.dismiss();
});

function questionOnScreen(): boolean {
  const live = document.body.cloneNode(true) as HTMLElement;
  for (const leaving of live.querySelectorAll("[data-swap-leaving]")) {
    leaving.remove();
  }
  return (live.textContent ?? "").includes("题-m");
}

function clickButton(text: string): void {
  const button = [...document.body.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(text),
  );
  expect(button, `找不到「${text}」按钮`).toBeTruthy();
  button?.click();
  flushSync();
}

describe("地址 → 会话", () => {
  it("mode=learn：学到一半的那一轮接着学（刷新回来直接落在答题区），不补响 session-start", () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    try {
      mounted = openAt(`/?bank=${HASH}&mode=learn`, memoryState(["m1", "m2"]));

      expect(questionOnScreen()).toBe(true);
      expect(mounted.env.url.search).toBe(`?bank=${HASH}&mode=learn`);
      expect(play).not.toHaveBeenCalledWith("session-start");
    } finally {
      play.mockRestore();
    }
  });

  it("mode=review：有到期卡片时直接恢复复习态，不补响 session-start（避免与切题库音重叠）", () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    try {
      const state = memoryState();
      state.memory!.progress = {
        m1: createReviewProgress(dueAnchor(20250101), 1),
      };
      mounted = openAt(`/?bank=${HASH}&mode=review`, state);

      expect(questionOnScreen()).toBe(true);
      expect(mounted.env.url.search).toBe(`?bank=${HASH}&mode=review`);
      expect(play).not.toHaveBeenCalledWith("session-start");
    } finally {
      play.mockRestore();
    }
  });

  it("mode=learn 但没有半轮可续：退回首页，不硬开一轮新的", () => {
    mounted = openAt(`/?bank=${HASH}&mode=learn`);

    expect(questionOnScreen()).toBe(false);
    expect(mounted.router.route).toEqual({ bank: HASH, mode: "home" });
    expect(mounted.env.url.search).toBe(`?bank=${HASH}`);
  });

  it("mode=review：今天没有到期的题 → 退回首页（不留下死地址）", () => {
    mounted = openAt(`/?bank=${HASH}&mode=review`);

    expect(questionOnScreen()).toBe(false);
    expect(mounted.router.route).toEqual({ bank: HASH, mode: "home" });
    expect(mounted.env.url.search).toBe(`?bank=${HASH}`);
  });

  it("URL 里的题库不认识：落到本地记着的那个题库的首页", () => {
    mounted = openAt("/?bank=0123456789abcdef&mode=learn");

    expect(mounted.router.route).toEqual({ bank: HASH, mode: "home" });
    expect(mounted.env.writes.at(-1)).toEqual({
      kind: "replace",
      url: `/?bank=${HASH}`,
    });
  });
});

describe("会话 → 地址", () => {
  it("首页点「学习新的题目」：地址跟着变成 mode=learn，并响 session-start", () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    try {
      mounted = openAt(`/?bank=${HASH}`);
      expect(mounted.router.route.mode).toBe("home");

      clickButton("学习新的题目");

      expect(questionOnScreen()).toBe(true);
      expect(mounted.router.route).toEqual({ bank: HASH, mode: "learn" });
      expect(mounted.env.url.search).toBe(`?bank=${HASH}&mode=learn`);
      expect(play).toHaveBeenCalledWith("session-start");
    } finally {
      play.mockRestore();
    }
  });

  it("退出本轮（Esc）：地址跟着回到题库首页", () => {
    mounted = openAt(`/?bank=${HASH}&mode=learn`, memoryState(["m1", "m2"]));
    expect(questionOnScreen()).toBe(true);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    flushSync();

    expect(questionOnScreen()).toBe(false);
    expect(mounted.router.route).toEqual({ bank: HASH, mode: "home" });
    expect(mounted.env.url.search).toBe(`?bank=${HASH}`);
  });

  it("路由直接切回 home：退出会话但不补响 session-end", () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    try {
      mounted = openAt(`/?bank=${HASH}&mode=learn`, memoryState(["m1", "m2"]));
      expect(questionOnScreen()).toBe(true);
      play.mockClear();

      mounted.router.setMode("home");
      flushSync();

      expect(questionOnScreen()).toBe(false);
      expect(play).not.toHaveBeenCalledWith("session-end");
    } finally {
      play.mockRestore();
    }
  });

  it("learn ↔ review 直接切换（popstate）：静默切到目标会话，无目标可开时回退首页", () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    try {
      const state = memoryState(["m1", "m2"]);
      // 模拟这一轮已经作答过至少 1 次，退出时不会被 dropUntouchedRound 丢弃
      state.memory!.sessions!.learning!.round.answers = 1;
      state.memory!.progress.m3 = createReviewProgress(dueAnchor(20250101), 1);

      mounted = openAt(`/?bank=${HASH}&mode=learn`, state);
      expect(questionOnScreen()).toBe(true);
      expect(
        document
          .querySelector('[role="progressbar"]')
          ?.getAttribute("aria-label"),
      ).toBe("本轮学习进度");
      play.mockClear();

      // learn → review（存在到期复习卡 m3）
      mounted.router.setMode("review");
      flushSync();
      expect(questionOnScreen()).toBe(true);
      expect(mounted.router.route).toEqual({ bank: HASH, mode: "review" });
      expect(
        document
          .querySelector('[role="progressbar"]')
          ?.getAttribute("aria-label"),
      ).toBe("本轮复习进度");
      expect(play).not.toHaveBeenCalledWith("session-start");
      expect(play).not.toHaveBeenCalledWith("session-end");

      // review → learn（仍有学到一半的学习轮 m1/m2）
      mounted.router.setMode("learn");
      flushSync();
      expect(questionOnScreen()).toBe(true);
      expect(mounted.router.route).toEqual({ bank: HASH, mode: "learn" });
      expect(
        document
          .querySelector('[role="progressbar"]')
          ?.getAttribute("aria-label"),
      ).toBe("本轮学习进度");
      expect(play).not.toHaveBeenCalledWith("session-start");
      expect(play).not.toHaveBeenCalledWith("session-end");
    } finally {
      play.mockRestore();
    }
  });

  it("learn → review 但今天没有到期复习卡：静默退出学习并回退首页", () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    try {
      mounted = openAt(`/?bank=${HASH}&mode=learn`, memoryState(["m1", "m2"]));
      expect(questionOnScreen()).toBe(true);
      play.mockClear();

      mounted.router.setMode("review");
      flushSync();

      expect(questionOnScreen()).toBe(false);
      expect(mounted.router.route).toEqual({ bank: HASH, mode: "home" });
      expect(mounted.env.url.search).toBe(`?bank=${HASH}`);
      expect(play).not.toHaveBeenCalledWith("session-end");
    } finally {
      play.mockRestore();
    }
  });

  it("review → learn 但没有半轮可续：静默退出复习并回退首页", () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    try {
      const state = memoryState();
      state.memory!.progress = {
        m1: createReviewProgress(dueAnchor(20250101), 1),
      };

      mounted = openAt(`/?bank=${HASH}&mode=review`, state);
      expect(questionOnScreen()).toBe(true);
      play.mockClear();

      mounted.router.setMode("learn");
      flushSync();

      expect(questionOnScreen()).toBe(false);
      expect(mounted.router.route).toEqual({ bank: HASH, mode: "home" });
      expect(mounted.env.url.search).toBe(`?bank=${HASH}`);
      expect(play).not.toHaveBeenCalledWith("session-end");
    } finally {
      play.mockRestore();
    }
  });
});
