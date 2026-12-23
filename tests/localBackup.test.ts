// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { BankStore } from "../src/source/bankStore";
import { BankImportSession } from "../src/features/bankFiles";
import {
  createLocalBackup,
  LOCAL_BACKUP_KIND,
  LOCAL_BACKUP_VERSION,
  parseLocalBackup,
  restoreLocalBackup,
} from "../src/features/sync/localBackup";
import { exportProgress } from "../src/features/importExport";
import { hashQuestionsJson } from "../src/lib/hash";
import { STORAGE_PREFIX_STATE } from "../src/config";
import { loadStoredState } from "../src/store";
import type { Question, StoredState } from "../src/types";

function writeState(hash: string, state: StoredState): void {
  localStorage.setItem(STORAGE_PREFIX_STATE + hash, JSON.stringify(state));
}

const QUIZ_QUESTIONS_A: Question[] = [
  { id: "q1", type: "judgment", question: "1+1=2", answer: true },
  { id: "q2", type: "judgment", question: "2+2=4", answer: true },
];

const QUIZ_QUESTIONS_B: Question[] = [
  { id: "b1", type: "judgment", question: "3+3=6", answer: true },
];

describe("本地完整备份与恢复（localBackup）", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("导出再解析往返一致，包含全部题库与进度", async () => {
    const store = new BankStore();
    const res = await store.importBank(
      "测试题库A",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_A }),
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;

    const state = loadStoredState(res.id);
    state.masteredIds = ["q1"];
    writeState(res.id, state);

    const exported = createLocalBackup(new Date("2026-12-05T08:30:00"));
    expect(exported.filename).toBe("quiz-backup-20261205-0830.json");
    expect(exported.bankCount).toBe(1);

    const parsed = parseLocalBackup(exported.content);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.kind).toBe(LOCAL_BACKUP_KIND);
    expect(parsed.data.version).toBe(LOCAL_BACKUP_VERSION);
    expect(parsed.bankCount).toBe(1);
    expect(parsed.data.banks[res.id]?.name).toBe("测试题库A");
  });

  it("兼容导入 v1 旧版备份（library 使用 hash 字段）并归一化为 id", () => {
    const legacyV1 = JSON.stringify({
      kind: LOCAL_BACKUP_KIND,
      version: 1,
      exportedAt: 1700000000000,
      general: {
        activeBank: "0123456789abcdef",
        library: [
          {
            hash: "0123456789abcdef",
            name: "旧版题库",
            mode: "quiz",
            count: 2,
            addedAt: 100,
          },
        ],
        defaultSettings: {},
        globalSettings: {},
      },
      banks: {
        "0123456789abcdef": {
          mode: "quiz",
          name: "旧版题库",
          questions: QUIZ_QUESTIONS_A,
        },
      },
    });

    const parsed = parseLocalBackup(legacyV1);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.general.library[0]?.id).toBe("0123456789abcdef");
    expect("hash" in (parsed.data.general.library[0] ?? {})).toBe(false);

    const summary = restoreLocalBackup(parsed.data, "overwrite");
    expect(summary.totalBanks).toBe(1);
    const store = new BankStore();
    expect(store.listBanks().map((b) => b.id)).toEqual(["0123456789abcdef"]);
  });

  it("拒绝单题库 JSON 或非法格式", () => {
    const singleBank = JSON.stringify({
      mode: "quiz",
      questions: QUIZ_QUESTIONS_A,
    });
    const parsed = parseLocalBackup(singleBank);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain("侧边栏");

    const invalid = parseLocalBackup("{not json");
    expect(invalid.ok).toBe(false);
  });

  it("智能合并（merge）保留双方已掌握进度并补齐缺失题库", async () => {
    const store = new BankStore();
    const resA = await store.importBank(
      "题库A",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_A }),
    );
    const resB = await store.importBank(
      "题库B",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_B }),
    );
    expect(resA.kind).toBe("ok");
    expect(resB.kind).toBe("ok");
    if (resA.kind !== "ok" || resB.kind !== "ok") return;

    // 备份快照里：A 掌握了 q1，且包含 B
    const stateA = loadStoredState(resA.id);
    stateA.masteredIds = ["q1"];
    writeState(resA.id, stateA);
    const backup = createLocalBackup();
    const parsed = parseLocalBackup(backup.content);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    // 模拟另一台设备：拥有同一个题库 A（同一随机 ID），但掌握了 q2，没有 B
    localStorage.clear();
    restoreLocalBackup(parsed.data, "overwrite");
    const localStore = new BankStore();
    localStore.removeBank(resB.id);
    const localStateA = loadStoredState(resA.id);
    localStateA.masteredIds = ["q2"];
    delete localStateA.resetRev;
    writeState(resA.id, localStateA);

    const summary = restoreLocalBackup(parsed.data, "merge");
    expect(summary.addedBanks).toBe(1);
    expect(summary.mergedBanks).toBe(1);
    expect(summary.removedBanks).toBe(0);

    const mergedA = loadStoredState(resA.id);
    expect(mergedA.masteredIds.sort()).toEqual(["q1", "q2"]);
    expect(localStore.listBanks().map((b) => b.id).sort()).toEqual(
      [resA.id, resB.id].sort(),
    );
  });

  it("覆盖恢复（overwrite）移除备份中不存在的本地题库", async () => {
    const store = new BankStore();
    const resA = await store.importBank(
      "题库A",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_A }),
    );
    expect(resA.kind).toBe("ok");
    if (resA.kind !== "ok") return;

    const backup = createLocalBackup();
    const parsed = parseLocalBackup(backup.content);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    // 本地新增了 B
    const resB = await store.importBank(
      "题库B",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_B }),
    );
    expect(resB.kind).toBe("ok");

    const summary = restoreLocalBackup(parsed.data, "overwrite");
    expect(summary.removedBanks).toBe(1);
    expect(summary.totalBanks).toBe(1);
    expect(store.listBanks().map((b) => b.id)).toEqual([resA.id]);
  });
});

describe("题库导出选项与旧版进度码剪贴板兼容", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("exportBank({ includeProgress: false }) 不包含 state 且文件名不带进度后缀", async () => {
    const store = new BankStore();
    const res = await store.importBank(
      "分享题库",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_A }),
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;

    const state = loadStoredState(res.id);
    state.masteredIds = ["q1"];
    writeState(res.id, state);

    const pure = await store.exportBank(res.id, { includeProgress: false });
    expect(pure).not.toBeNull();
    expect(pure!.filename).toBe("分享题库.json");
    const pureJson = JSON.parse(pure!.content) as Record<string, unknown>;
    expect(pureJson.state).toBeUndefined();

    const withProgress = await store.exportBank(res.id, {
      includeProgress: true,
    });
    expect(withProgress).not.toBeNull();
    expect(withProgress!.filename).toBe("分享题库 (50%).json");
    const withProgressJson = JSON.parse(withProgress!.content) as Record<
      string,
      unknown
    >;
    expect(typeof withProgressJson.state).toBe("string");

    const customName = await store.exportBank(res.id, {
      includeProgress: true,
      filename: "自定义名称",
    });
    expect(customName!.filename).toBe("自定义名称.json");
  });

  it("侧边栏从剪贴板导入可自动识别旧版进度码并提示替换对应题库进度", async () => {
    const store = new BankStore();
    const res = await store.importBank(
      "旧进度测试",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_A }),
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;

    const existing = loadStoredState(res.id);
    existing.masteredIds = ["q2"];
    writeState(res.id, existing);

    const incoming = loadStoredState(res.id);
    incoming.masteredIds = ["q1"];
    const contentHash = await hashQuestionsJson(
      JSON.stringify(QUIZ_QUESTIONS_A),
    );
    const code = await exportProgress(incoming, contentHash, QUIZ_QUESTIONS_A);

    const session = await BankImportSession.createFromClipboard(
      store,
      async () => code,
    );
    const prompt = session.currentPrompt();
    expect(prompt.kind).toBe("overwrite");
    if (prompt.kind !== "overwrite") return;
    expect(prompt.request.kind).toBe("progress-only");
    expect(prompt.request.matches).toEqual([
      { id: res.id, name: "旧进度测试", hasProgress: true },
    ]);

    const done = await session.resolveOverwrite({
      kind: "overwrite",
      targetId: res.id,
    });
    expect(done.kind).toBe("summary");
    expect(loadStoredState(res.id).masteredIds).toEqual(["q1"]);
  });

  it("剪贴板进度码对应的题库未导入时给出清晰提示", async () => {
    const store = new BankStore();
    const fakeCode = "0123456789abcdef.eJxLzs8DAAIUAQ0";
    const session = await BankImportSession.createFromClipboard(
      store,
      async () => fakeCode,
    );
    const prompt = session.currentPrompt();
    expect(prompt.kind).toBe("summary");
    if (prompt.kind !== "summary") return;
    expect(prompt.message.title).toBe("导入失败");
    expect(prompt.message.text).toContain("找不到与该进度匹配的题库");
  });

  it("拒绝题目结构非法的备份，并在 overwrite 恢复时递增 resetRev", async () => {
    const badBackup = JSON.stringify({
      kind: LOCAL_BACKUP_KIND,
      version: LOCAL_BACKUP_VERSION,
      exportedAt: 1700000000000,
      general: { activeBank: null, library: [], defaultSettings: {}, globalSettings: {} },
      banks: {
        badhash: {
          mode: "quiz",
          name: "坏题库",
          questions: [{ id: "q1", type: "unknown", question: "bad" }],
        },
      },
    });
    const badParsed = parseLocalBackup(badBackup);
    expect(badParsed.ok).toBe(false);

    const store = new BankStore();
    const res = await store.importBank(
      "覆盖测试",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_A }),
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;

    const state = loadStoredState(res.id);
    state.masteredIds = ["q1"];
    state.resetRev = 3;
    writeState(res.id, state);

    const exported = createLocalBackup();
    const parsed = parseLocalBackup(exported.content);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    restoreLocalBackup(parsed.data, "overwrite");
    expect(loadStoredState(res.id).resetRev).toBeGreaterThan(3);
  });
});
