import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STORAGE_KEY_UI_STATE } from "@/config/storage";
import {
  deserializeMemoryFilter,
  deserializeQuizFilter,
  serializeMemoryFilter,
  serializeQuizFilter,
  uiStateStore,
} from "@/features/uiState/uiStateStore";
import { isSyncableKey } from "@/features/sync/storage";
import { Router, type RouterEnv } from "@/features/routing/router.svelte";
import { ViewModalController } from "@/features/viewModal.svelte";
import { globalSettingsDialog } from "@/features/globalSettingsDialog.svelte";
import type { Bank, BankSummary, QuizSource } from "@/source/types";

const HASH_A = "aaaabbbbccccdddd";
const HASH_B = "eeeeffff00001111";

class FakeSource implements QuizSource {
  private active: string | null;

  constructor(
    private banks: string[],
    active: string | null = null,
  ) {
    this.active = active;
  }

  subscribe(): () => void {
    return () => {};
  }

  async importBank() {
    return { kind: "invalid" as const, errors: [] };
  }

  renameBank(): void {}

  updateBankQuestions() {
    return { ok: true as const };
  }

  removeBank(): void {}

  moveBanksToTop(): void {}

  async findBanksByContentHash() {
    return [];
  }

  async duplicateBank() {
    return { kind: "invalid" as const, errors: [] };
  }

  async duplicateBankWithState() {
    return { kind: "invalid" as const, errors: [] };
  }

  async applyStateToBank() {
    return { ok: false as const, error: "not implemented" };
  }

  async exportBank() {
    return null;
  }

  listBanks(): BankSummary[] {
    return this.banks.map((id) => ({
      id,
      name: id,
      mode: "memory",
      count: 1,
      addedAt: 0,
    }));
  }

  getActiveBank(): Bank | null {
    if (this.active === null) return null;
    return {
      id: this.active,
      name: this.active,
      mode: "memory",
      questions: [],
    } as unknown as Bank;
  }

  setActiveBank(hash: string): void {
    this.active = hash;
  }
}

function createEnv(search = "") {
  const url = { pathname: "/", search, hash: "" };
  const writes: Array<{ kind: "push" | "replace"; url: string }> = [];
  const listeners = new Set<() => void>();
  const apply = (kind: "push" | "replace", next: string) => {
    writes.push({ kind, url: next });
    const parsed = new URL(next, "https://quiz.test");
    url.pathname = parsed.pathname;
    url.search = parsed.search;
    url.hash = parsed.hash;
  };
  const env: RouterEnv = {
    history: {
      pushState: (_s, _t, next) => apply("push", String(next)),
      replaceState: (_s, _t, next) => apply("replace", String(next)),
    },
    location: url,
    window: {
      addEventListener: (
        type: string,
        cb: EventListenerOrEventListenerObject,
      ) => {
        if (type === "popstate") listeners.add(cb as () => void);
      },
      removeEventListener: (
        type: string,
        cb: EventListenerOrEventListenerObject,
      ) => {
        if (type === "popstate") listeners.delete(cb as () => void);
      },
    },
  };
  return { env, url, writes };
}

beforeEach(() => {
  localStorage.clear();
  uiStateStore.resetCache();
  globalSettingsDialog.close();
  localStorage.clear();
  uiStateStore.resetCache();
});

afterEach(() => {
  localStorage.clear();
  uiStateStore.resetCache();
  globalSettingsDialog.close();
});

describe("uiStateStore", () => {
  it("按题库与全局持久化页面状态并支持模拟刷新后恢复", () => {
    uiStateStore.updateBankState(HASH_A, {
      routeMode: "review",
      modal: "overview",
      overviewSearch: "算法",
      overviewFilterOpen: true,
      memoryOverviewFilter: serializeMemoryFilter({
        learning: new Set(["learning", "reviewing"]),
      }),
      memoryOverviewSort: { key: "nextDue", direction: "desc" },
    });
    uiStateStore.updateBankState(HASH_B, {
      modal: "settings",
      quizOverviewFilter: serializeQuizFilter({
        learning: new Set(["mastered"]),
        correctness: new Set(["incorrect"]),
        types: new Set(["single", "blank"]),
      }),
    });
    uiStateStore.updateGlobalState({
      sidebarOpen: true,
      sidebarSearch: "考研",
      sidebarModeFilter: "memory",
    });

    uiStateStore.resetCache();

    const bankA = uiStateStore.getBankState(HASH_A);
    expect(bankA.routeMode).toBe("review");
    expect(bankA.modal).toBe("overview");
    expect(bankA.overviewSearch).toBe("算法");
    expect(bankA.overviewFilterOpen).toBe(true);
    expect([
      ...deserializeMemoryFilter(bankA.memoryOverviewFilter).learning,
    ]).toEqual(["learning", "reviewing"]);
    expect(bankA.memoryOverviewSort).toEqual({
      key: "nextDue",
      direction: "desc",
    });

    const bankB = uiStateStore.getBankState(HASH_B);
    expect(bankB.modal).toBe("settings");
    const quizFilter = deserializeQuizFilter(bankB.quizOverviewFilter);
    expect([...quizFilter.learning]).toEqual(["mastered"]);
    expect([...quizFilter.correctness]).toEqual(["incorrect"]);
    expect([...quizFilter.types]).toEqual(["single", "blank"]);

    expect(uiStateStore.getGlobalState()).toEqual({
      sidebarOpen: true,
      sidebarSearch: "考研",
      sidebarModeFilter: "memory",
    });
  });

  it("JSON 损坏或非法枚举值时静默降级", () => {
    localStorage.setItem(STORAGE_KEY_UI_STATE, "{invalid json");
    expect(uiStateStore.getBankState(HASH_A)).toEqual({});
    expect(uiStateStore.getGlobalState()).toEqual({});

    uiStateStore.resetCache();
    localStorage.setItem(
      STORAGE_KEY_UI_STATE,
      JSON.stringify({
        banks: {
          [HASH_A]: {
            routeMode: "unknown",
            modal: "invalid",
            memoryOverviewFilter: { learning: ["learning", "bogus"] },
          },
        },
        global: { sidebarModeFilter: "bogus", sidebarOpen: "yes" },
      }),
    );
    const bankA = uiStateStore.getBankState(HASH_A);
    expect(bankA.routeMode).toBeUndefined();
    expect(bankA.modal).toBeUndefined();
    expect(bankA.memoryOverviewFilter?.learning).toEqual(["learning"]);
    expect(uiStateStore.getGlobalState()).toEqual({});
  });

  it("删除题库时清理对应 UI 状态", () => {
    uiStateStore.updateBankState(HASH_A, {
      routeMode: "learn",
      modal: "overview",
    });
    uiStateStore.updateBankState(HASH_B, { routeMode: "review" });

    uiStateStore.removeBankState(HASH_A);
    expect(uiStateStore.getBankState(HASH_A)).toEqual({});
    expect(uiStateStore.getBankState(HASH_B).routeMode).toBe("review");
  });

  it("纯本地 UI 状态键不会被云同步追踪", () => {
    expect(isSyncableKey(STORAGE_KEY_UI_STATE)).toBe(false);
  });

  it("不持久化全局设置与关于弹窗开关，且忽略旧存储中残留字段", () => {
    localStorage.setItem(
      STORAGE_KEY_UI_STATE,
      JSON.stringify({
        banks: {},
        global: {
          globalSettingsOpen: true,
          aboutOpen: true,
          sidebarOpen: true,
        },
      }),
    );
    uiStateStore.resetCache();
    expect(uiStateStore.getGlobalState()).toEqual({ sidebarOpen: true });

    localStorage.clear();
    uiStateStore.resetCache();
    globalSettingsDialog.show();
    expect(globalSettingsDialog.open).toBe(true);
    globalSettingsDialog.close();
    expect(localStorage.getItem(STORAGE_KEY_UI_STATE)).toBeNull();
  });
});

describe("Router 按题库持久化子模式", () => {
  it("从 A(review) 切到 B 再切回 A，保留 A 的 review 子模式", () => {
    const source = new FakeSource([HASH_A, HASH_B], HASH_A);
    const { env, writes } = createEnv(`?bank=${HASH_A}`);
    const router = new Router();
    router.start(source, { env, mountPath: "/" });

    router.setMode("review");
    expect(router.route).toEqual({ bank: HASH_A, mode: "review" });

    router.setActiveBank(HASH_B);
    expect(router.route).toEqual({ bank: HASH_B, mode: "home" });

    writes.length = 0;
    router.setActiveBank(HASH_A);
    expect(router.route).toEqual({ bank: HASH_A, mode: "review" });
    expect(writes).toEqual([
      { kind: "push", url: `/?bank=${HASH_A}&mode=review` },
    ]);
  });

  it("无查询参数打开根路径时，恢复上次激活题库的持久化子模式", () => {
    uiStateStore.updateBankState(HASH_A, { routeMode: "learn" });
    const source = new FakeSource([HASH_A, HASH_B], HASH_A);
    const { env, url } = createEnv("");
    const router = new Router();
    router.start(source, { env, mountPath: "/" });

    expect(router.route).toEqual({ bank: HASH_A, mode: "learn" });
    expect(url.search).toBe(`?bank=${HASH_A}&mode=learn`);
  });
});

describe("ViewModalController 按题库持久化弹层", () => {
  it("设置 / 总览 / overview-jump 按题库独立保存并恢复", () => {
    const a1 = new ViewModalController(HASH_A);
    a1.openOverviewAt("q1");

    const b1 = new ViewModalController(HASH_B);
    expect(b1.showOverview).toBe(false);
    expect(b1.showSettings).toBe(false);
    b1.setSettingsOpen(true);

    // 模拟切换回来 / 刷新重建
    const a2 = new ViewModalController(HASH_A);
    expect(a2.showOverview).toBe(true);
    expect(a2.overviewFocusId).toBeNull();

    const b2 = new ViewModalController(HASH_B);
    expect(b2.showSettings).toBe(true);
  });
});
