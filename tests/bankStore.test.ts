import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STORAGE_KEY_GENERAL, STORAGE_PREFIX_STATE } from "../src/config";
import { BankStore } from "../src/source/bankStore";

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
      questions: [
        { id: "j1", type: "judgment", question: "q", answer: true },
      ],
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
      questions: [
        { id: "j1", type: "judgment", question: "q", answer: true },
      ],
    });

    await source.importBank("文件名", raw);

    expect(source.listBanks()[0].name).toBe("文件里的标题");
  });

  it("没有 title 时回退到传入的名称（文件名 / 剪贴板名）", async () => {
    const source = new BankStore();
    const raw = JSON.stringify({
      questions: [
        { id: "j1", type: "judgment", question: "q", answer: true },
      ],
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
    const { subscribeStorageWrite } = await import("../src/lib/storageBus");
    const source = new BankStore();
    await source.importBank(
      "记忆题库",
      JSON.stringify({ mode: "memory", questions: memoryQuestions }),
    );
    const bankId = source.listBanks()[0].id;
    const exported = await source.exportBank(bankId);
    const stateStr = JSON.parse(exported!.content).state as string;

    const stateKey = STORAGE_PREFIX_STATE + bankId;
    localStorage.setItem(stateKey, JSON.stringify({ masteredIds: [], resetRev: 50 }));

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

    // 同内容不同随机 ID：校验通过
    const okResult = await source.applyStateToBank(
      res2.id,
      exported!.content,
    );
    expect(okResult).toEqual({ ok: true });

    // 不同内容：内容哈希不匹配，拒绝导入
    const badResult = await source.applyStateToBank(
      resOther.id,
      exported!.content,
    );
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
});
