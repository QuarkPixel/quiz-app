import {
  STORAGE_KEY_GENERAL,
  STORAGE_PREFIX_QUESTIONS,
  STORAGE_PREFIX_STATE,
} from "../config";
import { loadGeneralConfig, updateGeneralConfig } from "../generalConfig";
import {
  formatBankFile,
  formatProgressFile,
  parseBankFileJson,
} from "../lib/bankFile";
import { generateBankId, hashQuestionsJson } from "../lib/hash";
import { nextRev } from "../lib/rev";
import { BANK_MODES } from "../quiz/modes";
import { isUntouchedStoredState, loadStoredState } from "../store";
import { notifyStorageWrite, subscribeStorageWrite } from "../lib/storageBus";
import { devResetDays } from "../features/memory/devClock";
import { uiStateStore } from "../features/uiState/uiStateStore";
import {
  computeBankProgressPercent,
  formatExportBaseName,
} from "./bankExportMeta";
import type { Question, MemoryQuestion } from "../types";
import type {
  ApplyStateResult,
  Bank,
  BankContentMatch,
  BankExportFile,
  BankSummary,
  ExportBankOptions,
  ImportBankResult,
  QuizSource,
  UpdateBankQuestionsResult,
} from "./types";

function questionsKey(bankId: string): string {
  return STORAGE_PREFIX_QUESTIONS + bankId;
}
function stateKey(bankId: string): string {
  return STORAGE_PREFIX_STATE + bankId;
}

function isQuotaError(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  const err = e as { name?: unknown; code?: unknown };
  return (
    err.name === "QuotaExceededError" ||
    err.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    // 兜底：部分老浏览器仅有 code
    err.code === 22
  );
}

function tryQuotaStep(action: () => void, rollback?: () => void): boolean {
  try {
    action();
    return true;
  } catch (e) {
    if (rollback) {
      try {
        rollback();
      } catch {
        /* ignore rollback failure */
      }
    }
    if (isQuotaError(e)) return false;
    throw e;
  }
}

/**
 * 题库仓库：维护 general 配置里的 library 索引与 activeBank，并负责
 * 每个题库内容的读写、导入、导出。
 *
 * 这是应用唯一的 QuizSource 实现。
 */
export class BankStore implements QuizSource {
  private index: BankSummary[];
  private activeId: string | null;
  private listeners = new Set<() => void>();
  /** 存储总线的退订函数（见构造函数）。 */
  private readonly unsubscribeStorage: () => void;

  /** 已解析的题目缓存，避免每次切换都重新 JSON.parse 大字符串 */
  private questionsCache = new Map<
    string,
    Question[] | MemoryQuestion[]
  >();
  /** 按题库 ID 缓存 canonical questions 的内容哈希，避免导入匹配时重复序列化和 SHA-1 计算 */
  private contentHashCache = new Map<string, string>();

  constructor() {
    // 初次读取 general 配置里的 library 索引与 activeBank。
    const config = loadGeneralConfig();
    this.index = config.library;
    this.activeId = config.activeBank;

    // 外部写入（同步）之后重读：题库列表 / 当前题库的题目都可能被另一端改过。
    // 以前这一步是靠整页刷新做的——那会把正在答题的会话一起打断。
    this.unsubscribeStorage = subscribeStorageWrite((key) => {
      if (key === STORAGE_KEY_GENERAL) {
        this.reloadFromStorage();
      } else if (key.startsWith(STORAGE_PREFIX_QUESTIONS)) {
        const changedBankId = key.slice(STORAGE_PREFIX_QUESTIONS.length);
        this.reloadFromStorage(changedBankId);
      }
    });
  }

  /**
   * 盘上那份被外部改写（同步拉取 / 合并）→ 重读 general 与题目缓存。
   * 仅针对实际被改写的题库失效缓存（或清除已从 library 移除的题库），
   * 避免其他题库拿到新的数组引用而误触发会话写盘。
   */
  reloadFromStorage(changedBankId?: string): void {
    const config = loadGeneralConfig();
    this.index = config.library;
    this.activeId = config.activeBank;
    if (changedBankId !== undefined) {
      this.questionsCache.delete(changedBankId);
      this.contentHashCache.delete(changedBankId);
    } else {
      const aliveIds = new Set(config.library.map((b) => b.id));
      for (const id of this.questionsCache.keys()) {
        if (!aliveIds.has(id)) {
          this.questionsCache.delete(id);
          this.contentHashCache.delete(id);
        }
      }
    }
    this.emit();
  }

  /** 取消对存储总线的订阅（测试清理用；应用里活到页面结束）。 */
  dispose(): void {
    this.unsubscribeStorage();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  listBanks(): BankSummary[] {
    return [...this.index];
  }

  getActiveBank(): Bank | null {
    if (this.activeId === null) return null;
    const summary = this.index.find((b) => b.id === this.activeId);
    if (!summary) return null;

    const questions = this.readQuestions(this.activeId);
    if (!questions) return null;

    if (summary.mode === "memory") {
      return {
        id: summary.id,
        name: summary.name,
        mode: "memory",
        questions: questions as MemoryQuestion[],
      };
    }
    return {
      id: summary.id,
      name: summary.name,
      mode: "quiz",
      questions: questions as Question[],
    };
  }

  setActiveBank(bankId: string): void {
    if (!this.index.some((b) => b.id === bankId)) return;
    if (this.activeId === bankId) return;
    this.activeId = bankId;
    try {
      updateGeneralConfig({ activeBank: bankId });
    } catch (e) {
      console.warn("Failed to persist active bank:", e);
    }
    this.emit();
  }

  /** 为新题库分配唯一随机 ID（16 位小写十六进制）。 */
  private allocateBankId(): string {
    let id = generateBankId();
    while (this.index.some((b) => b.id === id)) {
      id = generateBankId();
    }
    return id;
  }

  async importBank(name: string, rawJson: string): Promise<ImportBankResult> {
    const parsed = parseBankFileJson(rawJson);
    if (!parsed.ok) return { kind: "invalid", errors: parsed.errors };

    // 统一规范化（minified），为每次导入分配独立的随机 ID，允许重复题库与原地编辑。
    const canonical = JSON.stringify(parsed.questions);
    const id = this.allocateBankId();

    // 写入顺序：先写大 blob，再写索引；前者失败直接返回 quota，后者失败回滚 blob。
    if (!tryQuotaStep(() => localStorage.setItem(questionsKey(id), canonical))) {
      return { kind: "quota" };
    }

    const newSummary: BankSummary = {
      id,
      // 优先用题库文件里的标题；没有才回退到调用方给的名称
      // （文件名 / 剪贴板题库 / 另存为新题库时传入的名称）。
      name: parsed.title ?? (name.trim() || "未命名题库"),
      mode: parsed.mode,
      count: parsed.questions.length,
      addedAt: Date.now(),
    };
    const nextIndex = [...this.index, newSummary];
    const nextActiveId = this.activeId === null ? id : this.activeId;
    if (
      !tryQuotaStep(
        () =>
          updateGeneralConfig(
            this.activeId === null
              ? { library: nextIndex, activeBank: id }
              : { library: nextIndex },
          ),
        () => localStorage.removeItem(questionsKey(id)),
      )
    ) {
      return { kind: "quota" };
    }

    this.index = nextIndex;
    this.activeId = nextActiveId;
    this.questionsCache.set(id, parsed.questions);
    this.contentHashCache.delete(id);

    // 还原进度（如有）。题库本身已经入库，state 失败用 stateError 让 UI 显式告知用户。
    let stateError: string | undefined;
    if (parsed.state !== undefined) {
      try {
        const { importProgress } = await import("../features/importExport");
        const contentHash = await hashQuestionsJson(canonical);
        this.contentHashCache.set(id, contentHash);
        const decoded = await importProgress(
          parsed.state,
          contentHash,
          parsed.questions,
          { expectedMode: parsed.mode },
        );
        try {
          localStorage.setItem(stateKey(id), JSON.stringify(decoded));
          // 导入带进度的题库时清零调试时间偏移，避免旧偏移让到期日期错位
          devResetDays();
        } catch (e) {
          stateError = e instanceof Error ? e.message : "写入失败";
        }
      } catch (e) {
        stateError = e instanceof Error ? e.message : "解码失败";
      }
    }

    this.emit();
    return stateError !== undefined
      ? { kind: "ok", id, stateError }
      : { kind: "ok", id };
  }

  async findBanksByContentHash(
    contentHash: string,
  ): Promise<BankContentMatch[]> {
    const matches: BankContentMatch[] = [];
    for (const summary of this.index) {
      let actualHash = this.contentHashCache.get(summary.id);
      if (actualHash === undefined) {
        const questions = this.readQuestions(summary.id);
        if (!questions) continue;
        actualHash = await hashQuestionsJson(JSON.stringify(questions));
        this.contentHashCache.set(summary.id, actualHash);
      }
      if (actualHash === contentHash) {
        matches.push({
          id: summary.id,
          name: summary.name,
          hasProgress: !isUntouchedStoredState(loadStoredState(summary.id)),
        });
      }
    }
    return matches;
  }

  async duplicateBank(
    bankId: string,
    name?: string,
  ): Promise<ImportBankResult> {
    const summary = this.index.find((b) => b.id === bankId);
    if (!summary) {
      return { kind: "invalid", errors: ["找不到对应的源题库。"] };
    }
    const questions = this.readQuestions(bankId);
    if (!questions) {
      return { kind: "invalid", errors: ["找不到对应的源题库内容。"] };
    }

    const nextName = name?.trim() || `${summary.name}（副本）`;
    const canonical = JSON.stringify(questions);
    const id = this.allocateBankId();

    if (!tryQuotaStep(() => localStorage.setItem(questionsKey(id), canonical))) {
      return { kind: "quota" };
    }

    const rawState = localStorage.getItem(stateKey(bankId));
    if (
      rawState !== null &&
      !tryQuotaStep(
        () => localStorage.setItem(stateKey(id), rawState),
        () => localStorage.removeItem(questionsKey(id)),
      )
    ) {
      return { kind: "quota" };
    }

    const newSummary: BankSummary = {
      id,
      name: nextName,
      mode: summary.mode,
      count: questions.length,
      addedAt: Date.now(),
    };
    const nextIndex = [...this.index, newSummary];
    if (
      !tryQuotaStep(
        () => updateGeneralConfig({ library: nextIndex }),
        () => {
          localStorage.removeItem(questionsKey(id));
          localStorage.removeItem(stateKey(id));
        },
      )
    ) {
      return { kind: "quota" };
    }

    this.index = nextIndex;
    this.questionsCache.set(
      id,
      [...questions] as Question[] | MemoryQuestion[],
    );
    const sourceHash = this.contentHashCache.get(bankId);
    if (sourceHash !== undefined) {
      this.contentHashCache.set(id, sourceHash);
    }
    this.emit();
    return { kind: "ok", id };
  }

  async duplicateBankWithState(
    sourceId: string,
    stateStr: string,
    name?: string,
  ): Promise<ImportBankResult> {
    const summary = this.index.find((b) => b.id === sourceId);
    if (!summary) {
      return { kind: "invalid", errors: ["找不到对应的源题库。"] };
    }
    const questions = this.readQuestions(sourceId);
    if (!questions) {
      return { kind: "invalid", errors: ["找不到对应的源题库内容。"] };
    }

    const nextName = name?.trim() || `${summary.name}（导入进度）`;
    const fileContent = formatBankFile({
      mode: summary.mode,
      title: nextName,
      questions,
      state: stateStr,
    });
    return this.importBank(nextName, fileContent);
  }

  async applyStateToBank(
    bankId: string,
    stateStr: string,
  ): Promise<ApplyStateResult> {
    const target = this.index.find((b) => b.id === bankId);
    if (!target) {
      return { ok: false, error: "题库不存在" };
    }
    const questions = this.readQuestions(bankId);
    if (!questions) return { ok: false, error: "题库不存在" };

    let decoded;
    try {
      const { importProgress } = await import("../features/importExport");
      const contentHash = await hashQuestionsJson(JSON.stringify(questions));
      decoded = await importProgress(stateStr, contentHash, questions, {
        verifyHash: true,
        expectedMode: target.mode,
      });
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "解码失败" };
    }
    // 覆盖导入等同于一次重置：盖上递增 resetRev 防止云同步把旧进度并回来
    const previous = loadStoredState(bankId);
    const stamped = {
      ...decoded,
      resetRev: nextRev(previous.resetRev ?? 0),
    };
    const key = stateKey(bankId);
    try {
      localStorage.setItem(key, JSON.stringify(stamped));
      devResetDays();
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "写入失败" };
    }
    notifyStorageWrite(key);
    this.emit();
    return { ok: true };
  }

  async exportBank(
    bankId: string,
    options: ExportBankOptions = {},
  ): Promise<BankExportFile | null> {
    const summary = this.index.find((b) => b.id === bankId);
    if (!summary) return null;

    const questions = this.readQuestions(bankId);
    if (!questions) return null;

    const includeQuestions = options.includeQuestions ?? true;
    const includeProgress = options.includeProgress ?? true;
    if (!includeQuestions && !includeProgress) return null;

    let stateEncoded: string | undefined;
    let warning: string | undefined;
    const ext = ".json";
    let filename = `${summary.name}${ext}`;

    if (includeProgress) {
      const storedState = loadStoredState(bankId);
      // 进度编码失败（比如盘上还留着题库里已不存在的题目 id）不该让整份题库导不出去：
      // 丢掉的只是进度备份，题目本身照常导出，并附一句说明。
      try {
        const [{ exportProgress }, { createDefaultMemorySettings }] =
          await Promise.all([
            import("../features/importExport"),
            import("../features/memory/settings"),
          ]);
        // 从未打开过的记忆题库在 localStorage 里还没有 memory 段；
        // 补上空 memory 骨架，确保导出走记忆分支而非误落刷题分支。
        const exportableState =
          summary.mode === "memory" && storedState.memory === undefined
            ? {
                ...storedState,
                memory: {
                  progress: {},
                  settings: createDefaultMemorySettings(),
                },
              }
            : storedState;
        const contentHash = await hashQuestionsJson(JSON.stringify(questions));
        stateEncoded = await exportProgress(
          exportableState,
          contentHash,
          questions,
        );
      } catch (e) {
        if (!includeQuestions) {
          throw new Error(
            `进度编码失败：${e instanceof Error ? e.message : "未知错误"}`,
          );
        }
        stateEncoded = undefined;
        warning = `进度没有一起导出：${
          e instanceof Error ? e.message : "进度编码失败"
        }题目不受影响，导入后进度会从零开始。`;
      }

      const percent = computeBankProgressPercent(
        summary.mode,
        questions,
        storedState,
      );
      filename = `${formatExportBaseName({
        name: summary.name,
        includeQuestions,
        includeProgress,
        percent,
      })}${ext}`;
    }

    if (options.filename !== undefined) {
      const trimmed = options.filename.trim();
      if (trimmed) {
        filename = trimmed.toLowerCase().endsWith(ext)
          ? trimmed
          : `${trimmed}${ext}`;
      }
    }

    if (!includeQuestions) {
      return {
        filename,
        content: formatProgressFile({
          mode: summary.mode,
          title: summary.name,
          state: stateEncoded ?? "",
        }),
      };
    }

    const fileContent = formatBankFile({
      mode: summary.mode,
      title: summary.name,
      questions,
      ...(stateEncoded === undefined ? {} : { state: stateEncoded }),
    });

    return warning === undefined
      ? { filename, content: fileContent }
      : { filename, content: fileContent, warning };
  }

  renameBank(bankId: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const idx = this.index.findIndex((b) => b.id === bankId);
    if (idx === -1) return;
    const nextIndex = this.index.map((b, i) =>
      i === idx ? { ...b, name: trimmed } : b,
    );
    if (!this.persistLibrary(nextIndex, "Failed to rename bank:")) return;
    this.index = nextIndex;
    this.emit();
  }

  updateBankQuestions(
    bankId: string,
    questions: Question[] | MemoryQuestion[],
  ): UpdateBankQuestionsResult {
    const idx = this.index.findIndex((b) => b.id === bankId);
    if (idx === -1) return { ok: false, kind: "not-found" };

    const summary = this.index[idx];
    const validated = BANK_MODES[summary.mode].validateQuestions(questions);
    if (!validated.ok) {
      return { ok: false, kind: "invalid", errors: validated.errors };
    }

    const key = questionsKey(bankId);
    const previousRaw = localStorage.getItem(key);
    const canonical = JSON.stringify(validated.questions);
    if (!tryQuotaStep(() => localStorage.setItem(key, canonical))) {
      return { ok: false, kind: "quota" };
    }

    const nextIndex = this.index.map((b, i) =>
      i === idx ? { ...b, count: validated.questions.length } : b,
    );
    if (summary.count !== validated.questions.length) {
      if (
        !tryQuotaStep(
          () => updateGeneralConfig({ library: nextIndex }),
          () => {
            if (previousRaw !== null) localStorage.setItem(key, previousRaw);
          },
        )
      ) {
        return { ok: false, kind: "quota" };
      }
      this.index = nextIndex;
    }

    this.questionsCache.set(bankId, validated.questions);
    this.contentHashCache.delete(bankId);
    this.emit();
    return { ok: true };
  }

  moveBanksToTop(bankIds: string[]): void {
    if (bankIds.length === 0) return;

    const seen = new Set<string>();
    const orderedSelection = bankIds.filter((bankId) => {
      if (seen.has(bankId)) return false;
      seen.add(bankId);
      return this.index.some((bank) => bank.id === bankId);
    });
    if (orderedSelection.length === 0) return;

    const selected = new Set(orderedSelection);
    const selectedBanks = this.index.filter((bank) => selected.has(bank.id));
    if (selectedBanks.length === 0) return;

    const remainingBanks = this.index.filter((bank) => !selected.has(bank.id));
    const nextIndex = [...selectedBanks, ...remainingBanks];
    const isUnchanged = nextIndex.every(
      (bank, index) => bank.id === this.index[index]?.id,
    );
    if (isUnchanged) return;

    if (!this.persistLibrary(nextIndex, "Failed to reorder library index:")) {
      return;
    }
    this.index = nextIndex;
    this.emit();
  }

  removeBank(bankId: string): void {
    const idx = this.index.findIndex((b) => b.id === bankId);
    if (idx === -1) return;

    const nextIndex = this.index.filter((b) => b.id !== bankId);
    const nextActiveId =
      this.activeId === bankId ? (nextIndex[0]?.id ?? null) : this.activeId;
    try {
      updateGeneralConfig(
        this.activeId === bankId
          ? { library: nextIndex, activeBank: nextActiveId }
          : { library: nextIndex },
      );
    } catch (e) {
      console.warn("Failed to update library index:", e);
      return;
    }

    // 索引更新成功后，清掉 questions/state（这些失败不影响逻辑正确性）
    try {
      localStorage.removeItem(questionsKey(bankId));
    } catch {
      /* ignore */
    }
    try {
      localStorage.removeItem(stateKey(bankId));
    } catch {
      /* ignore */
    }
    uiStateStore.removeBankState(bankId);

    this.index = nextIndex;
    this.activeId = nextActiveId;
    this.questionsCache.delete(bankId);
    this.contentHashCache.delete(bankId);
    this.emit();
  }

  /** 写入 library 索引；失败仅 warn 并返回 false（调用方据此决定是否回滚）。 */
  private persistLibrary(nextIndex: BankSummary[], warning: string): boolean {
    try {
      updateGeneralConfig({ library: nextIndex });
      return true;
    } catch (e) {
      console.warn(warning, e);
      return false;
    }
  }

  /** 读取并缓存某个题库的题目数组。 */
  private readQuestions(
    bankId: string,
  ): Question[] | MemoryQuestion[] | null {
    const cached = this.questionsCache.get(bankId);
    if (cached) return cached;

    const raw = localStorage.getItem(questionsKey(bankId));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        console.error("Stored questions payload is not an array.");
        return null;
      }
      const questions = parsed as Question[] | MemoryQuestion[];
      this.questionsCache.set(bankId, questions);
      return questions;
    } catch (e) {
      console.error("Failed to parse questions:", e);
      return null;
    }
  }
}
