// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STORAGE_KEY_GENERAL,
  STORAGE_PREFIX_QUESTIONS,
  STORAGE_PREFIX_STATE,
} from "@/config";
import { BankStore } from "@/source/bankStore";
import { uiStateStore } from "@/features/uiState/uiStateStore";
import { makeQuotaError } from "./helpers/fixtures";

function seedGeneral(raw: unknown): void {
  localStorage.setItem(STORAGE_KEY_GENERAL, JSON.stringify(raw));
}

function readGeneral(): {
  activeBank: string | null;
  library: { id: string }[];
} {
  return JSON.parse(localStorage.getItem(STORAGE_KEY_GENERAL) ?? "{}");
}

describe("BankStore", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    uiStateStore.resetCache();
    localStorage.clear();
  });

  it("ignores malformed library index instead of crashing on startup", () => {
    seedGeneral({ library: { not: "an array" }, activeBank: "c" });

    const source = new BankStore();

    expect(source.listBanks()).toEqual([]);
    expect(source.getActiveBank()).toBeNull();
  });

  it("keeps only valid unique bank summaries from a corrupted index (including legacy hash entries)", () => {
    seedGeneral({
      library: [
        { hash: "a", name: "A", count: 1, addedAt: 1 },
        { id: "a", name: "Duplicate A", count: 1, addedAt: 2 },
        { id: "", name: "Missing id", count: 1, addedAt: 3 },
        { id: "b", name: "B", count: 2, addedAt: 4 },
        null,
      ],
    });

    const source = new BankStore();

    expect(source.listBanks()).toEqual([
      { id: "a", name: "A", mode: "quiz", count: 1, addedAt: 1 },
      { id: "b", name: "B", mode: "quiz", count: 2, addedAt: 4 },
    ]);
  });

  it("moves selected banks to the top while preserving their relative order", () => {
    seedGeneral({
      activeBank: "c",
      library: [
        { id: "a", name: "A", count: 1, addedAt: 1 },
        { id: "b", name: "B", count: 1, addedAt: 2 },
        { id: "c", name: "C", count: 1, addedAt: 3 },
        { id: "d", name: "D", count: 1, addedAt: 4 },
      ],
    });

    const source = new BankStore();
    source.moveBanksToTop(["d", "b", "missing", "d"]);

    expect(source.listBanks().map((bank) => bank.id)).toEqual([
      "b",
      "d",
      "a",
      "c",
    ]);

    const general = readGeneral();
    expect(general.activeBank).toBe("c");
    expect(general.library.map((bank) => bank.id)).toEqual([
      "b",
      "d",
      "a",
      "c",
    ]);
  });

  it("imports a unified bank file and records its mode", async () => {
    const source = new BankStore();
    const raw = JSON.stringify({
      questions: [{ id: "j1", type: "judgment", question: "q", answer: true }],
    });

    const result = await source.importBank("测试题库", raw);

    expect(result.kind).toBe("ok");
    expect(source.listBanks()).toHaveLength(1);
    expect(source.listBanks()[0].mode).toBe("quiz");
    expect(source.listBanks()[0].count).toBe(1);
    expect(source.getActiveBank()?.mode).toBe("quiz");
  });

  it("题库文件里的 title 优先于传入的名称", async () => {
    const source = new BankStore();
    const raw = JSON.stringify({
      title: "文件里的标题",
      questions: [{ id: "j1", type: "judgment", question: "q", answer: true }],
    });

    await source.importBank("文件名", raw);

    expect(source.listBanks()[0].name).toBe("文件里的标题");
  });

  it("没有 title 时回退到传入的名称（文件名 / 剪贴板名）", async () => {
    const source = new BankStore();
    const raw = JSON.stringify({
      questions: [{ id: "j1", type: "judgment", question: "q", answer: true }],
    });

    await source.importBank("文件名", raw);

    expect(source.listBanks()[0].name).toBe("文件名");
  });

  it("导出的题库带 title，重新解析后能取回名称", async () => {
    const source = new BankStore();
    await source.importBank(
      "导出用题库",
      JSON.stringify({
        questions: [
          { id: "j1", type: "judgment", question: "q", answer: true },
        ],
      }),
    );
    const bankId = source.listBanks()[0].id;

    const exported = await source.exportBank(bankId);
    expect(exported).not.toBeNull();
    const parsed = JSON.parse(exported!.content);
    expect(parsed.title).toBe("导出用题库");

    const fresh = new BankStore();
    await fresh.importBank("别的名字", exported!.content);
    expect(fresh.listBanks()[0].name).toBe("导出用题库");
  });

  it("rejects a bare array bank file", async () => {
    const source = new BankStore();
    const raw = JSON.stringify([
      { id: "j1", type: "judgment", question: "q", answer: true },
    ]);

    const result = await source.importBank("旧格式", raw);

    expect(result.kind).toBe("invalid");
    expect(source.listBanks()).toHaveLength(0);
  });
});

describe("BankStore 导出：进度编不出来也要把题库导出去", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    uiStateStore.resetCache();
    localStorage.clear();
  });

  const memoryQuestions = Array.from({ length: 3 }, (_, i) => ({
    id: `m${i + 1}`,
    type: "memory",
    question: `题 ${i + 1}`,
    answer: `答 ${i + 1}`,
  }));

  it("盘上留着题库里已不存在的进度 id 时：导出成功并说明进度没带上", async () => {
    const source = new BankStore();
    await source.importBank(
      "记忆题库",
      JSON.stringify({ mode: "memory", questions: memoryQuestions }),
    );
    const bankId = source.listBanks()[0].id;

    // 直接往盘上塞一份带脏 id 的状态（绕过 buildRuntimeState 的清理），
    // 模拟「改过题库之后留下的旧进度」
    const stateKey = STORAGE_PREFIX_STATE + bankId;
    const stored = JSON.parse(localStorage.getItem(stateKey) ?? "{}");
    localStorage.setItem(
      stateKey,
      JSON.stringify({
        ...stored,
        memory: {
          progress: {
            gone: {
              state: "reviewing",
              level: 1,
              streak: 0,
              nextDue: 1789315200000,
              lapses: 0,
            },
          },
          settings: { graduateLevel: 6, roundTarget: 5 },
        },
      }),
    );

    const exported = await source.exportBank(bankId);

    expect(exported).not.toBeNull();
    expect(exported!.warning).toMatch(/进度没有一起导出/);
    // 题目照常导出；只是没有 state（进度）字段
    const parsed = JSON.parse(exported!.content);
    expect(parsed.state).toBeUndefined();
    expect(parsed.mode).toBe("memory");
    expect(parsed.questions).toHaveLength(memoryQuestions.length);
  });

  it("进度正常时导出带 state，没有 warning", async () => {
    const source = new BankStore();
    await source.importBank(
      "记忆题库",
      JSON.stringify({ mode: "memory", questions: memoryQuestions }),
    );
    const bankId = source.listBanks()[0].id;

    const stateKey = STORAGE_PREFIX_STATE + bankId;
    const stored = JSON.parse(localStorage.getItem(stateKey) ?? "{}");
    localStorage.setItem(
      stateKey,
      JSON.stringify({
        ...stored,
        memory: {
          progress: {
            m1: {
              state: "reviewing",
              level: 2,
              streak: 0,
              nextDue: 1789315200000,
              lapses: 0,
            },
          },
          settings: { graduateLevel: 6, roundTarget: 5 },
        },
      }),
    );

    const exported = await source.exportBank(bankId);

    expect(exported!.warning).toBeUndefined();
    expect(typeof JSON.parse(exported!.content).state).toBe("string");
  });

  it("applyStateToBank 覆盖进度时递增 resetRev 并通过 storageBus 广播", async () => {
    const { subscribeStorageWrite } = await import("@/lib/storageBus");
    const source = new BankStore();
    await source.importBank(
      "记忆题库",
      JSON.stringify({ mode: "memory", questions: memoryQuestions }),
    );
    const bankId = source.listBanks()[0].id;
    const exported = await source.exportBank(bankId);
    const stateStr = JSON.parse(exported!.content).state as string;

    const stateKey = STORAGE_PREFIX_STATE + bankId;
    localStorage.setItem(
      stateKey,
      JSON.stringify({ masteredIds: [], resetRev: 50 }),
    );

    const notified: string[] = [];
    const unsubscribe = subscribeStorageWrite((key) => notified.push(key));
    try {
      const result = await source.applyStateToBank(bankId, stateStr);
      expect(result).toEqual({ ok: true });
      const written = JSON.parse(localStorage.getItem(stateKey) ?? "{}") as {
        resetRev?: number;
      };
      expect(written.resetRev).toBeGreaterThan(50);
      expect(notified).toContain(stateKey);
    } finally {
      unsubscribe();
    }
  });

  it("applyStateToBank 严格校验内容哈希：不同题库拒绝，同内容不同随机 ID 允许", async () => {
    const source = new BankStore();
    const res1 = await source.importBank(
      "库 A",
      JSON.stringify({ mode: "memory", questions: memoryQuestions }),
    );
    const res2 = await source.importBank(
      "库 A 副本",
      JSON.stringify({ mode: "memory", questions: memoryQuestions }),
    );
    const resOther = await source.importBank(
      "库 B",
      JSON.stringify({
        mode: "memory",
        questions: [{ id: "m1", question: "完全不同的题干", answer: "答案" }],
      }),
    );
    if (res1.kind !== "ok" || res2.kind !== "ok" || resOther.kind !== "ok") {
      throw new Error("expected imports to succeed");
    }

    const exported = await source.exportBank(res1.id, {
      includeQuestions: false,
      includeProgress: true,
    });
    expect(exported).not.toBeNull();
    expect(exported!.filename).toMatch(/\.json$/);
    const exportedJson = JSON.parse(exported!.content) as Record<
      string,
      unknown
    >;
    expect(exportedJson.mode).toBe("memory");
    expect(exportedJson.title).toBe("库 A");
    expect(exportedJson.questions).toBeUndefined();
    expect(typeof exportedJson.state).toBe("string");
    const exportedState = exportedJson.state as string;

    // 同内容不同随机 ID：校验通过
    const okResult = await source.applyStateToBank(res2.id, exportedState);
    expect(okResult).toEqual({ ok: true });

    // 不同内容：内容哈希不匹配，拒绝导入
    const badResult = await source.applyStateToBank(resOther.id, exportedState);
    expect(badResult.ok).toBe(false);
    if (!badResult.ok) {
      expect(badResult.error).toContain("题库内容不匹配");
    }
  });

  it("duplicateBank copies questions and progress with （副本） suffix", async () => {
    const source = new BankStore();
    const res = await source.importBank(
      "原题库",
      JSON.stringify({
        mode: "quiz",
        questions: [
          { id: "j1", type: "judgment", question: "q1", answer: true },
          { id: "j2", type: "judgment", question: "q2", answer: false },
        ],
      }),
    );
    if (res.kind !== "ok") throw new Error("expected import to succeed");

    localStorage.setItem(
      STORAGE_PREFIX_STATE + res.id,
      JSON.stringify({
        activePool: [],
        masteredIds: ["j1"],
        masteredMistakes: {},
      }),
    );

    const dup = await source.duplicateBank(res.id);
    expect(dup.kind).toBe("ok");
    if (dup.kind !== "ok") return;
    expect(dup.id).not.toBe(res.id);

    const banks = source.listBanks();
    expect(banks).toHaveLength(2);
    expect(banks[1].name).toBe("原题库（副本）");
    expect(banks[1].mode).toBe("quiz");
    expect(banks[1].count).toBe(2);

    const copiedState = JSON.parse(
      localStorage.getItem(STORAGE_PREFIX_STATE + dup.id) ?? "{}",
    ) as { masteredIds?: string[] };
    expect(copiedState.masteredIds).toEqual(["j1"]);
  });

  it("importBank：题目写入配额满返回 quota；索引写入失败时原子回滚已写题目", async () => {
    const source = new BankStore();
    const rawJson = JSON.stringify({
      mode: "quiz",
      title: "大题库",
      questions: [{ id: "j1", type: "judgment", question: "q1", answer: true }],
    });

    // 1. 题目写入阶段配额满
    const origSet = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key.startsWith(STORAGE_PREFIX_QUESTIONS)) throw makeQuotaError();
      return origSet.call(this, key, value);
    });
    expect(await source.importBank("大题库", rawJson)).toEqual({
      kind: "quota",
    });
    expect(source.listBanks()).toHaveLength(0);

    // 2. 题目写成功但 general 索引写入配额满 → 原子回滚题目键
    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === STORAGE_KEY_GENERAL) throw makeQuotaError();
      return origSet.call(this, key, value);
    });
    expect(await source.importBank("大题库", rawJson)).toEqual({
      kind: "quota",
    });
    expect(source.listBanks()).toHaveLength(0);
    const leftoverKeys = Array.from({ length: localStorage.length }, (_, i) =>
      localStorage.key(i),
    ).filter((k) => k?.startsWith(STORAGE_PREFIX_QUESTIONS));
    expect(leftoverKeys).toEqual([]);
  });

  it("importBank：内嵌跨模式 state 时拒绝写入进度并通过 stateError 显式回报", async () => {
    const { exportProgress } = await import("@/features/importExport");
    const { hashQuestionsJson } = await import("@/lib/hash");
    const { createDefaultBankSettings } = await import("@/bankSettings");
    const { createDefaultMemorySettings } =
      await import("@/features/memory/settings");

    const source = new BankStore();

    // 1. 刷题题库携带记忆模式进度 → 拒绝写入 state
    const quizQuestions = [
      { id: "q1", type: "judgment" as const, question: "1+1=2", answer: true },
    ];
    const quizHash = await hashQuestionsJson(JSON.stringify(quizQuestions));
    const memoryStateCode = await exportProgress(
      {
        masteredIds: [],
        masteredMistakes: {},
        activePool: [],
        currentRound: 1,
        filterType: "all",
        settings: createDefaultBankSettings(),
        ui: { progressFocused: false, showPool: false },
        memory: {
          progress: {},
          settings: createDefaultMemorySettings(),
        },
      },
      quizHash,
      quizQuestions,
    );

    const quizRes = await source.importBank(
      "刷题库",
      JSON.stringify({
        mode: "quiz",
        questions: quizQuestions,
        state: memoryStateCode,
      }),
    );
    expect(quizRes.kind).toBe("ok");
    if (quizRes.kind !== "ok") return;
    expect(quizRes.stateError).toMatch(/属于记忆模式，无法导入到刷题模式题库/);
    expect(localStorage.getItem(STORAGE_PREFIX_STATE + quizRes.id)).toBeNull();

    // 2. 记忆题库携带刷题模式进度 → 拒绝写入 state
    const memHash = await hashQuestionsJson(JSON.stringify(memoryQuestions));
    const quizStateCode = await exportProgress(
      {
        masteredIds: ["m1"],
        masteredMistakes: {},
        activePool: [],
        currentRound: 2,
        filterType: "all",
        settings: createDefaultBankSettings(),
        ui: { progressFocused: false, showPool: false },
      },
      memHash,
      memoryQuestions,
    );

    const memRes = await source.importBank(
      "记忆库",
      JSON.stringify({
        mode: "memory",
        questions: memoryQuestions,
        state: quizStateCode,
      }),
    );
    expect(memRes.kind).toBe("ok");
    if (memRes.kind !== "ok") return;
    expect(memRes.stateError).toMatch(/属于刷题模式，无法导入到记忆模式题库/);
    expect(localStorage.getItem(STORAGE_PREFIX_STATE + memRes.id)).toBeNull();

    // 3. applyStateToBank 也拦截跨模式进度（即使内容哈希匹配）
    const applyRes = await source.applyStateToBank(memRes.id, quizStateCode);
    expect(applyRes.ok).toBe(false);
    if (!applyRes.ok) {
      expect(applyRes.error).toMatch(/属于刷题模式，无法导入到记忆模式题库/);
    }
    expect(localStorage.getItem(STORAGE_PREFIX_STATE + memRes.id)).toBeNull();
  });

  it("importBank：内嵌损坏 state 时题库仍入库并通过 stateError 显式回报", async () => {
    const source = new BankStore();
    const res = await source.importBank(
      "带坏进度",
      JSON.stringify({
        mode: "quiz",
        title: "带坏进度",
        questions: [
          { id: "j1", type: "judgment", question: "q1", answer: true },
        ],
        state: "invalid-progress-payload",
      }),
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.stateError).toBeTruthy();
    expect(source.listBanks()).toHaveLength(1);
  });

  it("duplicateBank：复制 state 或索引遇到配额满时回滚全部新键", async () => {
    const source = new BankStore();
    const imported = await source.importBank(
      "源库",
      JSON.stringify({
        mode: "quiz",
        questions: [
          { id: "j1", type: "judgment", question: "q1", answer: true },
        ],
      }),
    );
    if (imported.kind !== "ok") throw new Error("import failed");
    localStorage.setItem(
      STORAGE_PREFIX_STATE + imported.id,
      JSON.stringify({ masteredIds: ["j1"] }),
    );

    const origSet = Storage.prototype.setItem;
    // 复制 state 失败 → 回滚新 questions 键
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (
        key.startsWith(STORAGE_PREFIX_STATE) &&
        key !== STORAGE_PREFIX_STATE + imported.id
      ) {
        throw makeQuotaError();
      }
      return origSet.call(this, key, value);
    });
    expect(await source.duplicateBank(imported.id)).toEqual({ kind: "quota" });
    expect(source.listBanks()).toHaveLength(1);

    // 复制 general 失败 → 回滚新 questions 与新 state 键
    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === STORAGE_KEY_GENERAL) throw makeQuotaError();
      return origSet.call(this, key, value);
    });
    expect(await source.duplicateBank(imported.id)).toEqual({ kind: "quota" });
    expect(source.listBanks()).toHaveLength(1);
    const allKeys = Array.from({ length: localStorage.length }, (_, i) =>
      localStorage.key(i),
    );
    expect(
      allKeys.filter((k) => k?.startsWith(STORAGE_PREFIX_QUESTIONS)),
    ).toEqual([STORAGE_PREFIX_QUESTIONS + imported.id]);
    expect(allKeys.filter((k) => k?.startsWith(STORAGE_PREFIX_STATE))).toEqual([
      STORAGE_PREFIX_STATE + imported.id,
    ]);
  });

  it("updateBankQuestions：覆盖 not-found / invalid / quota 与索引写入失败回滚旧题目", async () => {
    const source = new BankStore();
    expect(source.updateBankQuestions("missing", [])).toEqual({
      ok: false,
      kind: "not-found",
    });

    const imported = await source.importBank(
      "可编辑库",
      JSON.stringify({
        mode: "quiz",
        questions: [
          { id: "j1", type: "judgment", question: "旧题干", answer: true },
        ],
      }),
    );
    if (imported.kind !== "ok") throw new Error("import failed");

    // 校验不通过
    const invalidRes = source.updateBankQuestions(imported.id, []);
    expect(invalidRes.ok).toBe(false);
    if (!invalidRes.ok) expect(invalidRes.kind).toBe("invalid");

    // 题量变化触发索引写盘配额满 → 回滚旧题目
    const origSet = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === STORAGE_KEY_GENERAL) throw makeQuotaError();
      return origSet.call(this, key, value);
    });
    const res = source.updateBankQuestions(imported.id, [
      { id: "j1", type: "judgment", question: "新题干", answer: true },
      { id: "j2", type: "judgment", question: "新增题", answer: false },
    ]);
    expect(res).toEqual({ ok: false, kind: "quota" });
    const rolledBack = JSON.parse(
      localStorage.getItem(STORAGE_PREFIX_QUESTIONS + imported.id) ?? "[]",
    ) as Array<{ question: string }>;
    expect(rolledBack).toHaveLength(1);
    expect(rolledBack[0].question).toBe("旧题干");
  });

  it("removeBank：删除激活库自动切到下一个库并清理 questions/state/uiState；写索引失败则不删数据", async () => {
    const source = new BankStore();
    const b1 = await source.importBank(
      "库一",
      JSON.stringify({
        mode: "quiz",
        questions: [
          { id: "j1", type: "judgment", question: "q1", answer: true },
        ],
      }),
    );
    const b2 = await source.importBank(
      "库二",
      JSON.stringify({
        mode: "quiz",
        questions: [
          { id: "j2", type: "judgment", question: "q2", answer: false },
        ],
      }),
    );
    if (b1.kind !== "ok" || b2.kind !== "ok") throw new Error("import failed");
    uiStateStore.updateBankState(b1.id, { overviewSearch: "keep" });

    // 索引写失败时不删题目键
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const origSet = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === STORAGE_KEY_GENERAL) throw makeQuotaError();
      return origSet.call(this, key, value);
    });
    source.removeBank(b1.id);
    expect(source.listBanks()).toHaveLength(2);
    expect(
      localStorage.getItem(STORAGE_PREFIX_QUESTIONS + b1.id),
    ).not.toBeNull();
    expect(warnSpy).toHaveBeenCalled();

    // 正常删除当前激活库 b1 → activeBank 切到 b2，相关键全清
    vi.restoreAllMocks();
    source.removeBank(b1.id);
    expect(source.listBanks().map((b) => b.id)).toEqual([b2.id]);
    expect(source.getActiveBank()?.id).toBe(b2.id);
    expect(localStorage.getItem(STORAGE_PREFIX_QUESTIONS + b1.id)).toBeNull();
    expect(localStorage.getItem(STORAGE_PREFIX_STATE + b1.id)).toBeNull();
    expect(uiStateStore.getBankState(b1.id).overviewSearch).toBeUndefined();
  });

  it("exportBank：支持自定义文件名后缀补齐与双关返回 null；损坏题目 JSON 返回 null", async () => {
    const source = new BankStore();
    const imported = await source.importBank(
      "导出库",
      JSON.stringify({
        mode: "quiz",
        questions: [
          { id: "j1", type: "judgment", question: "q1", answer: true },
        ],
      }),
    );
    if (imported.kind !== "ok") throw new Error("import failed");

    expect(
      await source.exportBank(imported.id, {
        includeQuestions: false,
        includeProgress: false,
      }),
    ).toBeNull();

    const progressOnlyJson = await source.exportBank(imported.id, {
      includeQuestions: false,
      includeProgress: true,
      filename: "my-backup",
    });
    expect(progressOnlyJson?.filename).toBe("my-backup.json");
    const parsedProgressOnly = JSON.parse(progressOnlyJson!.content) as Record<
      string,
      unknown
    >;
    expect(parsedProgressOnly.mode).toBe("quiz");
    expect(parsedProgressOnly.title).toBe("导出库");
    expect(parsedProgressOnly.questions).toBeUndefined();
    expect(typeof parsedProgressOnly.state).toBe("string");

    const customJson = await source.exportBank(imported.id, {
      includeQuestions: true,
      includeProgress: false,
      filename: "custom.json",
    });
    expect(customJson?.filename).toBe("custom.json");

    // 损坏题目 JSON 或合法但非数组的 JSON（如 "{}" / "null"）均返回 null 不崩
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    localStorage.setItem(STORAGE_PREFIX_QUESTIONS + imported.id, "{broken");
    expect(new BankStore().getActiveBank()).toBeNull();

    localStorage.setItem(STORAGE_PREFIX_QUESTIONS + imported.id, "{}");
    expect(new BankStore().getActiveBank()).toBeNull();

    localStorage.setItem(STORAGE_PREFIX_QUESTIONS + imported.id, "null");
    expect(new BankStore().getActiveBank()).toBeNull();
    expect(errSpy).toHaveBeenCalled();
  });
});
