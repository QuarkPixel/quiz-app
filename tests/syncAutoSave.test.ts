import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  STORAGE_KEY_GENERAL,
  STORAGE_PREFIX_QUESTIONS,
  STORAGE_PREFIX_STATE,
} from "@/config";
import { addDayKeys, dayKeyOf, dueAnchor } from "@/features/memory/day";
import { MemorySession } from "@/features/memory/MemorySession.svelte";
import { activeWork } from "@/features/sync/activeWork.svelte";
import { SyncConfigStore } from "@/features/sync/config.svelte";
import { SyncEngine, syncEngine } from "@/features/sync/engine.svelte";
import { FETCH_KEEPALIVE_MAX_BYTES, GiteeClient } from "@/features/sync/gitee";
import { installStorageHook } from "@/features/sync/storage";
import { createDefaultBankSettings } from "@/bankSettings";
import { createDefaultMemorySettings } from "@/features/memory/settings";
import { GlobalSettingsStore } from "@/features/globalSettings.svelte";
import { ExamSession } from "@/features/exam/ExamSession.svelte";
import { exportProgress } from "@/features/importExport";
import { hashQuestionsJson } from "@/lib/hash";
import { QuizSession } from "@/quiz/session/QuizSession.svelte";
import { BankStore } from "@/source/bankStore";
import type { MemoryBank, QuizBank } from "@/source/types";
import type { ExamQuestion, MemoryQuestion, Question } from "@/types";
import {
  FAKE_GITEE_BASE,
  FakeGitee,
  resetSyncSingletons,
} from "./helpers/syncSupport";

const BANK_ID = "0123456789abcdef";

function mockFlush() {
  return vi.spyOn(syncEngine, "flush").mockResolvedValue({
    pushed: 0,
    pulled: 0,
    newOnCloud: 0,
    newLocally: 0,
    removed: 0,
    settingsChanged: false,
    conflicts: [],
    awaiting: [],
  });
}

function makeMemoryBank(count = 2): MemoryBank {
  const questions: MemoryQuestion[] = Array.from({ length: count }, (_, i) => ({
    id: `m-${i + 1}`,
    type: "memory",
    question: `题干 ${i + 1}`,
    answer: `答案 ${i + 1}`,
  }));
  return {
    id: BANK_ID,
    name: "测试记忆库",
    mode: "memory",
    questions,
  };
}

function seedLocalBank(bank: MemoryBank): void {
  localStorage.setItem(
    STORAGE_PREFIX_QUESTIONS + bank.id,
    JSON.stringify(bank.questions),
  );
  localStorage.setItem(
    STORAGE_KEY_GENERAL,
    JSON.stringify({
      activeBank: bank.id,
      defaultSettings: {},
      globalSettings: {},
      library: [
        {
          id: bank.id,
          name: bank.name,
          mode: "memory",
          count: bank.questions.length,
          addedAt: 1,
        },
      ],
    }),
  );
}

function createMemorySession(
  bank: MemoryBank,
  nowMs = Date.UTC(2026, 9, 10, 12, 0, 0),
): MemorySession {
  const deps = {
    toast: vi.fn(),
    flash: vi.fn(),
  };
  return new MemorySession(bank, deps, new GlobalSettingsStore(), {
    now: () => nowMs,
  });
}

describe("GiteeClient keepalive 载荷守卫", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("keepalive: true 时 GET 与 ≤ 60 KiB 请求体携带 keepalive: true", async () => {
    const inits: Array<{ method: string; keepalive: boolean | undefined }> = [];
    vi.stubGlobal(
      "fetch",
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        inits.push({
          method: (init?.method ?? "GET").toUpperCase(),
          keepalive: init?.keepalive,
        });
        return new Response(
          JSON.stringify({
            id: "g1",
            html_url: "https://gitee.com/u/codes/g1",
            description: "quiz-app sync",
            updated_at: "2026-10-10T04:00:00Z",
            files: {},
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    );

    const client = new GiteeClient(
      {
        apiBase: FAKE_GITEE_BASE,
        enabled: true,
        token: "tok",
        gistId: "g1",
        gistUrl: "",
        autoSync: true,
      },
      { keepalive: true },
    );

    await client.getGist();
    await client.patchFiles({ "_general.json": "small" });

    expect(inits).toEqual([
      { method: "GET", keepalive: true },
      { method: "PATCH", keepalive: true },
    ]);
  });

  test("请求体超过 60 KiB 时平滑回退（省略 keepalive，不抛错）", async () => {
    const inits: Array<{ method: string; keepalive: boolean | undefined }> = [];
    vi.stubGlobal(
      "fetch",
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        inits.push({
          method: (init?.method ?? "GET").toUpperCase(),
          keepalive: init?.keepalive,
        });
        return new Response(
          JSON.stringify({
            id: "g1",
            html_url: "https://gitee.com/u/codes/g1",
            description: "quiz-app sync",
            updated_at: "2026-10-10T04:00:00Z",
            files: {},
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    );

    const client = new GiteeClient(
      {
        apiBase: FAKE_GITEE_BASE,
        enabled: true,
        token: "tok",
        gistId: "g1",
        gistUrl: "",
        autoSync: true,
      },
      { keepalive: true },
    );

    const largeContent = "a".repeat(FETCH_KEEPALIVE_MAX_BYTES + 1024);
    await client.patchFiles({ "_general.json": largeContent });

    expect(inits).toHaveLength(1);
    expect(inits[0]?.method).toBe("PATCH");
    expect(inits[0]?.keepalive).toBeUndefined();
  });
});

describe("SyncEngine.flush 与窗口退出自动保存", () => {
  let fake: FakeGitee;
  let store: SyncConfigStore;
  let engine: SyncEngine;

  beforeEach(() => {
    vi.useFakeTimers();
    resetSyncSingletons();
    fake = new FakeGitee();
    vi.stubGlobal("fetch", fake.fetch);
    store = new SyncConfigStore();
    engine = new SyncEngine(store, FAKE_GITEE_BASE);
    installStorageHook();
  });

  afterEach(() => {
    engine.dispose();
    resetSyncSingletons();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("flush() 跳过 20 秒防抖立即上传，并取消已排队的定时器", async () => {
    const bank = makeMemoryBank(1);
    seedLocalBank(bank);
    store.update({ enabled: true, token: "tok", autoSync: true });
    engine.init();
    await engine.sync();

    expect(engine.inSync).toBe(true);
    const baselineRequests = fake.requests.length;

    // 模拟一次本地改动（应排队 20 秒防抖，不立刻发请求）
    localStorage.setItem(
      STORAGE_PREFIX_STATE + bank.id,
      JSON.stringify({ masteredIds: ["m-1"] }),
    );
    expect(fake.requests.length).toBe(baselineRequests);

    // 立即 flush
    await engine.flush();
    expect(fake.requests.length).toBeGreaterThan(baselineRequests);
    expect(fake.requests.some((req) => req.startsWith("PATCH /gists/"))).toBe(
      true,
    );

    // 推进 25 秒，不应再重复触发先前排队的防抖请求
    const afterFlushRequests = fake.requests.length;
    await vi.advanceTimersByTimeAsync(25_000);
    expect(fake.requests.length).toBe(afterFlushRequests);
  });

  test("flush() 在关闭/手动同步/无令牌/冲突/无改动时不发网络请求", async () => {
    const bank = makeMemoryBank(1);
    seedLocalBank(bank);

    // 未启用
    store.update({ enabled: false, token: "tok", autoSync: true });
    await engine.flush();
    expect(fake.requests).toEqual([]);

    // autoSync 关闭
    store.update({ enabled: true, token: "tok", autoSync: false });
    await engine.flush();
    expect(fake.requests).toEqual([]);

    // 无令牌
    store.update({ enabled: true, token: "", autoSync: true });
    await engine.flush();
    expect(fake.requests).toEqual([]);

    // 正常启用并先同步到干净状态
    store.update({ enabled: true, token: "tok", autoSync: true });
    engine.init();
    await engine.sync();
    const cleanRequests = fake.requests.length;

    // 无本地改动 → 不发请求
    await engine.flush();
    expect(fake.requests.length).toBe(cleanRequests);

    // 冲突状态 → 不发请求
    localStorage.setItem(
      STORAGE_PREFIX_STATE + bank.id,
      JSON.stringify({ masteredIds: ["m-1"] }),
    );
    engine.status = { ...engine.status, phase: "conflict" };
    await engine.flush();
    expect(fake.requests.length).toBe(cleanRequests);
  });

  test("pagehide 与 visibilitychange(hidden) 触发 keepalive 立即上传", async () => {
    const bank = makeMemoryBank(1);
    seedLocalBank(bank);

    const keepaliveFlags: Array<{
      method: string;
      keepalive: boolean | undefined;
    }> = [];
    const baseFetch = fake.fetch;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        keepaliveFlags.push({
          method: (init?.method ?? "GET").toUpperCase(),
          keepalive: init?.keepalive,
        });
        return baseFetch(input, init);
      },
    );

    store.update({ enabled: true, token: "tok", autoSync: true });
    engine.init();
    await engine.sync();

    // 第一次改动 → pagehide
    keepaliveFlags.length = 0;
    localStorage.setItem(
      STORAGE_PREFIX_STATE + bank.id,
      JSON.stringify({ masteredIds: ["m-1"] }),
    );
    window.dispatchEvent(new Event("pagehide"));
    await vi.waitFor(() => {
      expect(
        keepaliveFlags.some(
          (f) => f.method === "PATCH" && f.keepalive === true,
        ),
      ).toBe(true);
    });
    await vi.waitFor(() => {
      expect(engine.status.phase).toBe("idle");
    });

    // 第二次改动 → visibilitychange -> hidden
    keepaliveFlags.length = 0;
    localStorage.setItem(
      STORAGE_PREFIX_STATE + bank.id,
      JSON.stringify({ masteredIds: [] }),
    );
    const originalVisibility = Object.getOwnPropertyDescriptor(
      document,
      "visibilityState",
    );
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    try {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.waitFor(() => {
        expect(
          keepaliveFlags.some(
            (f) => f.method === "PATCH" && f.keepalive === true,
          ),
        ).toBe(true);
      });
      await vi.waitFor(() => {
        expect(engine.status.phase).toBe("idle");
      });
    } finally {
      if (originalVisibility) {
        Object.defineProperty(document, "visibilityState", originalVisibility);
      } else {
        delete (document as { visibilityState?: unknown }).visibilityState;
      }
    }
  });
});

describe("MemorySession 退出与完成任务触发同步 flush", () => {
  beforeEach(() => {
    resetSyncSingletons();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetSyncSingletons();
  });

  test("exitSession() 在进行中学习时释放 activeWork 并触发 flush", () => {
    const bank = makeMemoryBank(2);
    seedLocalBank(bank);
    const leave = activeWork.enter(bank.id);
    const session = createMemorySession(bank);
    session.startLearning({ silent: true });
    activeWork.setBusy(bank.id, true);

    const flushSpy = mockFlush();

    session.exitSession({ silent: true });
    expect(activeWork.isBusy(bank.id)).toBe(false);
    expect(flushSpy).toHaveBeenCalledTimes(1);

    // 已处于 idle 时再次 exitSession 不重复触发
    session.exitSession({ silent: true });
    expect(flushSpy).toHaveBeenCalledTimes(1);
    leave();
  });

  test("endRound() 释放 activeWork 并触发 flush", () => {
    const bank = makeMemoryBank(2);
    seedLocalBank(bank);
    const leave = activeWork.enter(bank.id);
    const session = createMemorySession(bank);
    session.startLearning({ silent: true });
    activeWork.setBusy(bank.id, true);

    const flushSpy = mockFlush();

    session.endRound();
    expect(activeWork.isBusy(bank.id)).toBe(false);
    expect(flushSpy).toHaveBeenCalledTimes(1);
    leave();
  });

  test("完成学习轮触发 flush 并释放 activeWork", () => {
    const bank = makeMemoryBank(1);
    seedLocalBank(bank);
    const leave = activeWork.enter(bank.id);
    const session = createMemorySession(bank);
    session.updateBankSettings({ correctStreakToMaster: 1 });
    session.startLearning({ silent: true });
    activeWork.setBusy(bank.id, true);

    const flushSpy = mockFlush();

    session.pick("know");
    session.advanceQuestionFlow();

    expect(session.run).toBe("idle");
    expect(activeWork.isBusy(bank.id)).toBe(false);
    expect(flushSpy).toHaveBeenCalledTimes(1);
    leave();
  });

  test("退出复习与完成复习均释放 activeWork 并触发 flush", () => {
    const bank = makeMemoryBank(1);
    const nowMs = Date.UTC(2026, 9, 10, 12, 0, 0);
    const todayKey = dayKeyOf(nowMs);
    const yesterdayKey = addDayKeys(todayKey, -1);
    seedLocalBank(bank);
    localStorage.setItem(
      STORAGE_PREFIX_STATE + bank.id,
      JSON.stringify({
        memory: {
          progress: {
            "m-1": {
              state: "reviewing",
              level: 1,
              streak: 0,
              lapses: 0,
              lastReview: dueAnchor(yesterdayKey),
              nextDue: dueAnchor(yesterdayKey),
            },
          },
        },
      }),
    );

    const leave = activeWork.enter(bank.id);
    const session = createMemorySession(bank, nowMs);
    const flushSpy = mockFlush();

    // 退出复习
    session.startReview({ silent: true });
    activeWork.setBusy(bank.id, true);
    session.exitSession({ silent: true });
    expect(activeWork.isBusy(bank.id)).toBe(false);
    expect(flushSpy).toHaveBeenCalledTimes(1);

    // 重新进入并完成复习
    session.startReview({ silent: true });
    activeWork.setBusy(bank.id, true);
    session.pick("know");
    session.advanceQuestionFlow();
    expect(session.run).toBe("idle");
    expect(activeWork.isBusy(bank.id)).toBe(false);
    expect(flushSpy).toHaveBeenCalledTimes(2);
    leave();
  });

  test("reset() 释放 activeWork 并触发 flush", () => {
    const bank = makeMemoryBank(2);
    seedLocalBank(bank);
    const leave = activeWork.enter(bank.id);
    const session = createMemorySession(bank);
    session.startLearning({ silent: true });
    activeWork.setBusy(bank.id, true);

    const flushSpy = mockFlush();

    session.reset();
    expect(activeWork.isBusy(bank.id)).toBe(false);
    expect(flushSpy).toHaveBeenCalledTimes(1);
    leave();
  });
});

describe("BankStore 导入与进度覆盖触发同步 flush", () => {
  beforeEach(() => {
    resetSyncSingletons();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetSyncSingletons();
  });

  test("importBank 成功后触发 flush；非法 JSON 不触发", async () => {
    const store = new BankStore();
    const flushSpy = mockFlush();

    const invalid = await store.importBank("坏题库", "{bad json");
    expect(invalid.kind).toBe("invalid");
    expect(flushSpy).not.toHaveBeenCalled();

    const raw = JSON.stringify({
      mode: "memory",
      title: "新记忆库",
      questions: [{ id: "m1", type: "memory", question: "Q1", answer: "A1" }],
    });
    const ok = await store.importBank("新记忆库", raw);
    expect(ok.kind).toBe("ok");
    expect(flushSpy).toHaveBeenCalledTimes(1);
    store.dispose();
  });

  test("duplicateBank 成功后触发 flush；源题库不存在时不触发", async () => {
    const store = new BankStore();
    const raw = JSON.stringify({
      mode: "memory",
      title: "源记忆库",
      questions: [{ id: "m1", type: "memory", question: "Q1", answer: "A1" }],
    });
    const imported = await store.importBank("源记忆库", raw);
    expect(imported.kind).toBe("ok");
    if (imported.kind !== "ok") return;

    const flushSpy = mockFlush();
    const missing = await store.duplicateBank("nonexistent");
    expect(missing.kind).toBe("invalid");
    expect(flushSpy).not.toHaveBeenCalled();

    const duplicated = await store.duplicateBank(imported.id, "副本");
    expect(duplicated.kind).toBe("ok");
    expect(flushSpy).toHaveBeenCalledTimes(1);
    store.dispose();
  });

  test("applyStateToBank 成功后触发 flush", async () => {
    const questions: MemoryQuestion[] = [
      { id: "m1", type: "memory", question: "Q1", answer: "A1" },
    ];
    const store = new BankStore();
    const imported = await store.importBank(
      "目标库",
      JSON.stringify({ mode: "memory", title: "目标库", questions }),
    );
    expect(imported.kind).toBe("ok");
    if (imported.kind !== "ok") return;

    const contentHash = await hashQuestionsJson(JSON.stringify(questions));
    const encoded = await exportProgress(
      {
        masteredIds: [],
        masteredMistakes: {},
        activePool: [],
        currentRound: 0,
        filterType: "all",
        settings: createDefaultBankSettings(),
        ui: { progressFocused: false, showPool: false },
        memory: { progress: {}, settings: createDefaultMemorySettings() },
      },
      contentHash,
      questions,
    );

    const flushSpy = mockFlush();
    const res = await store.applyStateToBank(imported.id, encoded);
    expect(res).toEqual({ ok: true });
    expect(flushSpy).toHaveBeenCalledTimes(1);
    store.dispose();
  });
});

describe("QuizSession 与 ExamSession 关键节点触发同步 flush", () => {
  beforeEach(() => {
    resetSyncSingletons();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetSyncSingletons();
  });

  test("QuizSession.reset() 触发 flush", () => {
    const questions: Question[] = [
      {
        id: "q1",
        type: "judgment",
        question: "1+1=2",
        answer: true,
      },
    ];
    const bank: QuizBank = {
      id: "aaaa1111bbbb2222",
      name: "刷题库",
      mode: "quiz",
      questions,
    };
    const session = new QuizSession(
      bank,
      {
        toast: vi.fn(),
        flash: vi.fn(),
      },
      new GlobalSettingsStore(),
    );
    const flushSpy = mockFlush();

    session.reset();
    expect(flushSpy).toHaveBeenCalledTimes(1);
  });

  test("ExamSession submit / applyGradesBatch / clearRecords 释放 activeWork 并触发 flush", () => {
    const questions: ExamQuestion[] = [
      {
        id: "e1",
        type: "single",
        question: "Q1",
        options: [{ text: "A" }, { text: "B" }],
        answer: [0],
        score: 10,
      },
    ];
    const bankId = "cccc3333dddd4444";
    const leave = activeWork.enter(bankId);
    const session = new ExamSession(bankId, questions);
    const flushSpy = mockFlush();

    session.startExam({ targetMaxScore: 10 });
    activeWork.setBusy(bankId, true);
    const recordId = session.submit();
    expect(recordId).toBeTruthy();
    expect(activeWork.isBusy(bankId)).toBe(false);
    expect(flushSpy).toHaveBeenCalledTimes(1);

    const updated = session.applyGradesBatch({ e1: 10 }, recordId!);
    expect(updated).toBe(1);
    expect(flushSpy).toHaveBeenCalledTimes(2);

    session.clearRecords();
    expect(flushSpy).toHaveBeenCalledTimes(3);

    session.destroy();
    leave();
  });
});
