// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BankStore } from "@/source/bankStore";
import { BankImportSession } from "@/features/bankFiles";
import {
  createLocalBackup,
  getPreSyncBackupMeta,
  LOCAL_BACKUP_KIND,
  LOCAL_BACKUP_VERSION,
  parseLocalBackup,
  restoreLocalBackup,
  restorePreSyncBackup,
  savePreSyncBackup,
} from "@/features/sync/localBackup";
import { exportProgress } from "@/features/importExport";
import { hashQuestionsJson } from "@/lib/hash";
import {
  STORAGE_KEY_GENERAL,
  STORAGE_KEY_UI_STATE,
  STORAGE_PREFIX_QUESTIONS,
  STORAGE_PREFIX_STATE,
} from "@/config";
import { loadStoredState } from "@/store";
import { uiStateStore } from "@/features/uiState/uiStateStore";
import { subscribeStorageWrite } from "@/lib/storageBus";
import { makeQuotaError } from "./helpers/fixtures";
import type { Question, StoredState } from "@/types";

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
    uiStateStore.resetCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    uiStateStore.resetCache();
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

    const summary = restoreLocalBackup(parsed.data);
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

  it("覆盖恢复移除备份中不存在的本地题库并替换已有题库进度", async () => {
    const store = new BankStore();
    const resA = await store.importBank(
      "题库A",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_A }),
    );
    expect(resA.kind).toBe("ok");
    if (resA.kind !== "ok") return;

    const stateA = loadStoredState(resA.id);
    stateA.masteredIds = ["q1"];
    writeState(resA.id, stateA);

    const backup = createLocalBackup();
    const parsed = parseLocalBackup(backup.content);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    // 本地修改了 A 的进度并新增了 B
    const localStateA = loadStoredState(resA.id);
    localStateA.masteredIds = ["q2"];
    writeState(resA.id, localStateA);
    const resB = await store.importBank(
      "题库B",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_B }),
    );
    expect(resB.kind).toBe("ok");

    const summary = restoreLocalBackup(parsed.data);
    expect(summary.removedBanks).toBe(1);
    expect(summary.totalBanks).toBe(1);
    expect(store.listBanks().map((b) => b.id)).toEqual([resA.id]);
    expect(loadStoredState(resA.id).masteredIds).toEqual(["q1"]);
  });

  it("同步前自动备份：有题库时经压缩信封保存并一键恢复，空库时不写入", async () => {
    const { COMPRESSED_ENVELOPE_VERSION, decodeEnvelope } =
      await import("@/lib/compressedEnvelope");
    expect(await getPreSyncBackupMeta()).toBeNull();
    expect(await savePreSyncBackup(new Date(1_700_000_000_000))).toBe(false);
    expect(await getPreSyncBackupMeta()).toBeNull();

    const store = new BankStore();
    const resA = await store.importBank(
      "题库A",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_A }),
    );
    expect(resA.kind).toBe("ok");
    if (resA.kind !== "ok") return;

    const beforeState = loadStoredState(resA.id);
    beforeState.masteredIds = ["q1"];
    writeState(resA.id, beforeState);

    expect(await savePreSyncBackup(new Date(1_700_000_000_000))).toBe(true);
    const storedRaw = sessionStorage.getItem("quiz_app_sync_pre_backup");
    expect(storedRaw).not.toBeNull();
    expect(localStorage.getItem("quiz_app_sync_pre_backup")).toBeNull();

    // 验证存入 sessionStorage 的是统一压缩信封 { v: COMPRESSED_ENVELOPE_VERSION, d: "..." } 而非明文 JSON
    const envelope = JSON.parse(storedRaw!) as { v?: unknown; d?: unknown };
    expect(envelope.v).toBe(COMPRESSED_ENVELOPE_VERSION);
    expect(typeof envelope.d).toBe("string");
    const decoded = await decodeEnvelope(storedRaw!);
    expect(decoded).not.toBeNull();
    expect(JSON.parse(decoded!)).toMatchObject({ kind: "quiz-app-backup" });

    expect(await getPreSyncBackupMeta()).toEqual({
      savedAt: 1_700_000_000_000,
      bankCount: 1,
    });

    // 模拟被云端改写
    const afterState = loadStoredState(resA.id);
    afterState.masteredIds = ["q2"];
    writeState(resA.id, afterState);

    const summary = await restorePreSyncBackup();
    expect(summary).toEqual({ totalBanks: 1, addedBanks: 0, removedBanks: 0 });
    expect(loadStoredState(resA.id).masteredIds).toEqual(["q1"]);

    // 会话结束后（sessionStorage 清空）备份消失
    sessionStorage.clear();
    expect(await getPreSyncBackupMeta()).toBeNull();
  });

  it("覆盖恢复清理被移除题库的 uiStateStore 条目，并保留仍在备份中的题库 UI 状态", async () => {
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

    const resB = await store.importBank(
      "题库B",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_B }),
    );
    expect(resB.kind).toBe("ok");
    if (resB.kind !== "ok") return;

    uiStateStore.updateBankState(resA.id, { overviewSearch: "keep-a" });
    uiStateStore.updateBankState(resB.id, { overviewSearch: "drop-b" });

    restoreLocalBackup(parsed.data);

    expect(uiStateStore.getBankState(resA.id).overviewSearch).toBe("keep-a");
    expect(uiStateStore.getBankState(resB.id).overviewSearch).toBeUndefined();
    const rawUi = JSON.parse(
      localStorage.getItem(STORAGE_KEY_UI_STATE) ?? "{}",
    ) as { banks?: Record<string, unknown> };
    expect(rawUi.banks?.[resA.id]).toBeDefined();
    expect(rawUi.banks?.[resB.id]).toBeUndefined();
  });

  it("恢复中途遇到 QuotaExceededError 时原子回滚 localStorage、uiStateStore 并广播 storageBus", async () => {
    const store = new BankStore();
    // 准备一份包含 B 的备份
    const resB = await store.importBank(
      "题库B",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_B }),
    );
    expect(resB.kind).toBe("ok");
    if (resB.kind !== "ok") return;

    const backupWithB = createLocalBackup();
    const parsedBackup = parseLocalBackup(backupWithB.content);
    expect(parsedBackup.ok).toBe(true);
    if (!parsedBackup.ok) return;

    // 重置本地：只保留题库 A 与自定义进度及 UI 状态
    localStorage.clear();
    uiStateStore.resetCache();
    const storeAfter = new BankStore();
    const resA = await storeAfter.importBank(
      "题库A",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_A }),
    );
    expect(resA.kind).toBe("ok");
    if (resA.kind !== "ok") return;

    const stateA = loadStoredState(resA.id);
    stateA.masteredIds = ["q1"];
    writeState(resA.id, stateA);
    uiStateStore.updateBankState(resA.id, { overviewSearch: "stay-a" });

    const preGeneral = localStorage.getItem(STORAGE_KEY_GENERAL);
    const preQuestionsA = localStorage.getItem(
      STORAGE_PREFIX_QUESTIONS + resA.id,
    );
    const preStateA = localStorage.getItem(STORAGE_PREFIX_STATE + resA.id);
    const preUiState = localStorage.getItem(STORAGE_KEY_UI_STATE);

    // 模拟写入 general 时配额满（此时已删除 A 并写入了 B）
    const origSet = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === STORAGE_KEY_GENERAL) {
        // 仅拦截恢复阶段写入 nextGeneral，不拦截回滚阶段的还原
        const parsedVal = JSON.parse(value) as {
          library?: Array<{ id: string }>;
        };
        if (parsedVal.library?.some((b) => b.id === resB.id)) {
          throw makeQuotaError();
        }
      }
      return origSet.call(this, key, value);
    });

    const notified: string[] = [];
    const unsubscribe = subscribeStorageWrite((key) => notified.push(key));
    try {
      expect(() => restoreLocalBackup(parsedBackup.data)).toThrow();
    } finally {
      unsubscribe();
    }

    // localStorage 精确回到恢复前快照：A 完整还原，B 不残留
    expect(localStorage.getItem(STORAGE_KEY_GENERAL)).toBe(preGeneral);
    expect(localStorage.getItem(STORAGE_PREFIX_QUESTIONS + resA.id)).toBe(
      preQuestionsA,
    );
    expect(localStorage.getItem(STORAGE_PREFIX_STATE + resA.id)).toBe(
      preStateA,
    );
    expect(localStorage.getItem(STORAGE_KEY_UI_STATE)).toBe(preUiState);
    expect(localStorage.getItem(STORAGE_PREFIX_QUESTIONS + resB.id)).toBeNull();
    expect(localStorage.getItem(STORAGE_PREFIX_STATE + resB.id)).toBeNull();

    // uiStateStore 与 BankStore 状态完好，storageBus 也收到了回滚广播
    expect(uiStateStore.getBankState(resA.id).overviewSearch).toBe("stay-a");
    expect(storeAfter.listBanks().map((b) => b.id)).toEqual([resA.id]);
    expect(notified).toContain(STORAGE_PREFIX_QUESTIONS + resA.id);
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

  it("侧边栏从剪贴板导入可识别 JSON 仅进度文件（包裹新格式压缩信封）", async () => {
    const store = new BankStore();
    const res = await store.importBank(
      "新进度文件测试",
      JSON.stringify({ mode: "quiz", questions: QUIZ_QUESTIONS_A }),
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;

    const incoming = loadStoredState(res.id);
    incoming.masteredIds = ["q1"];
    const contentHash = await hashQuestionsJson(
      JSON.stringify(QUIZ_QUESTIONS_A),
    );
    const state = await exportProgress(incoming, contentHash, QUIZ_QUESTIONS_A);
    const progressFileJson = JSON.stringify({
      mode: "quiz",
      title: "新进度文件测试",
      state,
    });

    const session = await BankImportSession.createFromClipboard(
      store,
      async () => progressFileJson,
    );
    const prompt = session.currentPrompt();
    expect(prompt.kind).toBe("summary");
    if (prompt.kind !== "summary") return;
    expect(prompt.message.title).toBe("导入成功");
    expect(loadStoredState(res.id).masteredIds).toEqual(["q1"]);
  });

  it("拒绝题目结构非法的备份，并在 overwrite 恢复时递增 resetRev", async () => {
    const badBackup = JSON.stringify({
      kind: LOCAL_BACKUP_KIND,
      version: LOCAL_BACKUP_VERSION,
      exportedAt: 1700000000000,
      general: {
        activeBank: null,
        library: [],
        defaultSettings: {},
        globalSettings: {},
      },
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

    restoreLocalBackup(parsed.data);
    expect(loadStoredState(res.id).resetRev).toBeGreaterThan(3);
  });
});
