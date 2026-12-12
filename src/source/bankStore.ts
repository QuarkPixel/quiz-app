import {
  STORAGE_KEY_GENERAL,
  STORAGE_PREFIX_QUESTIONS,
  STORAGE_PREFIX_STATE,
} from "../config";
import { loadGeneralConfig, updateGeneralConfig } from "../generalConfig";
import { formatBankFile, parseBankFileJson } from "../lib/bankFile";
import { generateBankId, hashQuestionsJson } from "../lib/hash";
import { nextRev } from "../lib/rev";
import { BANK_MODES } from "../quiz/modes";
import { isUntouchedStoredState, loadStoredState } from "../store";
import { notifyStorageWrite, subscribeStorageWrite } from "../lib/storageBus";
import { devResetDays } from "../features/memory/devClock";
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

function questionsKey(hash: string): string {
  return STORAGE_PREFIX_QUESTIONS + hash;
}
function stateKey(hash: string): string {
  return STORAGE_PREFIX_STATE + hash;
}

function isQuotaError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return (
    e.name === "QuotaExceededError" ||
    e.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    // 兜底：部分老浏览器仅有 code
    (e as { code?: number }).code === 22
  );
}

/**
 * 题库仓库：维护 general 配置里的 library 索引与 activeBank，并负责
 * 每个题库内容的读写、导入、导出。
 *
 * 这是应用唯一的 QuizSource 实现。
 */
export class BankStore implements QuizSource {
  private index: BankSummary[];
  private activeHash: string | null;
  private listeners = new Set<() => void>();
  /** 存储总线的退订函数（见构造函数）。 */
  private readonly unsubscribeStorage: () => void;

  /** 已解析的题目缓存，避免每次切换都重新 JSON.parse 大字符串 */
  private questionsCache = new Map<
    string,
    Question[] | MemoryQuestion[]
  >();

  constructor() {
    // 初次读取 general 配置里的 library 索引与 activeBank。
    const config = loadGeneralConfig();
    this.index = config.library;
    this.activeHash = config.activeBank;

    // 外部写入（同步）之后重读：题库列表 / 当前题库的题目都可能被另一端改过。
    // 以前这一步是靠整页刷新做的——那会把正在答题的会话一起打断。
    this.unsubscribeStorage = subscribeStorageWrite((key) => {
      if (
        key === STORAGE_KEY_GENERAL ||
        key.startsWith(STORAGE_PREFIX_QUESTIONS)
      ) {
        this.reloadFromStorage();
      }
    });
  }

  /** 盘上那份被外部改写（同步拉取 / 合并）→ 重读 general 与题目缓存。 */
  reloadFromStorage(): void {
    const config = loadGeneralConfig();
    this.index = config.library;
    this.activeHash = config.activeBank;
    // 题目内容可能被另一端替换过：缓存不清的话 `getActiveBank()` 还拿旧数组。
    // （内容变了题库 hash 也会变，外层 `viewKey` 跟着换，会话自然重建。）
    this.questionsCache.clear();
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
    if (this.activeHash === null) return null;
    const summary = this.index.find((b) => b.hash === this.activeHash);
    if (!summary) return null;

    let questions = this.questionsCache.get(this.activeHash);
    if (!questions) {
      const raw = localStorage.getItem(questionsKey(this.activeHash));
      if (!raw) return null;
      try {
        questions = JSON.parse(raw) as Question[] | MemoryQuestion[];
      } catch (e) {
        console.error("Failed to parse cached questions:", e);
        return null;
      }
      this.questionsCache.set(this.activeHash, questions);
    }

    if (summary.mode === "memory") {
      return {
        hash: summary.hash,
        name: summary.name,
        mode: "memory",
        questions: questions as MemoryQuestion[],
      };
    }
    return {
      hash: summary.hash,
      name: summary.name,
      mode: "quiz",
      questions: questions as Question[],
    };
  }

  setActiveBank(hash: string): void {
    if (!this.index.some((b) => b.hash === hash)) return;
    if (this.activeHash === hash) return;
    this.activeHash = hash;
    try {
      updateGeneralConfig({ activeBank: hash });
    } catch (e) {
      console.warn("Failed to persist active bank:", e);
    }
    this.emit();
  }

  /** 为新题库分配唯一随机 ID（16 位小写十六进制）。 */
  private allocateBankId(): string {
    let id = generateBankId();
    while (this.index.some((b) => b.hash === id)) {
      id = generateBankId();
    }
    return id;
  }

  async importBank(name: string, rawJson: string): Promise<ImportBankResult> {
    const parsed = parseBankFileJson(rawJson);
    if (!parsed.ok) return { kind: "invalid", errors: parsed.errors };

    // 统一规范化（minified），为每次导入分配独立的随机 ID，允许重复题库与原地编辑。
    const canonical = JSON.stringify(parsed.questions);
    const hash = this.allocateBankId();

    // 写入顺序：先写大 blob，再写索引；前者失败直接返回 quota，后者失败回滚 blob。
    try {
      localStorage.setItem(questionsKey(hash), canonical);
    } catch (e) {
      if (isQuotaError(e)) return { kind: "quota" };
      throw e;
    }

    const newSummary: BankSummary = {
      hash,
      // 优先用题库文件里的标题；没有才回退到调用方给的名称
      // （文件名 / 剪贴板题库 / 另存为新题库时传入的名称）。
      name: parsed.title ?? (name.trim() || "未命名题库"),
      mode: parsed.mode,
      count: parsed.questions.length,
      addedAt: Date.now(),
    };
    const nextIndex = [...this.index, newSummary];
    const nextActiveHash = this.activeHash === null ? hash : this.activeHash;
    try {
      updateGeneralConfig(
        this.activeHash === null
          ? { library: nextIndex, activeBank: hash }
          : { library: nextIndex },
      );
    } catch (e) {
      // 回滚 questions blob，保持原子性
      try {
        localStorage.removeItem(questionsKey(hash));
      } catch {
        /* ignore */
      }
      if (isQuotaError(e)) return { kind: "quota" };
      throw e;
    }

    this.index = nextIndex;
    this.activeHash = nextActiveHash;
    this.questionsCache.set(hash, parsed.questions);

    // 还原进度（如有）。题库本身已经入库，state 失败用 stateError 让 UI 显式告知用户。
    let stateError: string | undefined;
    if (parsed.state !== undefined) {
      try {
        const { importProgress } = await import("../features/importExport");
        const decoded = await importProgress(
          parsed.state,
          hash,
          parsed.questions,
        );
        try {
          localStorage.setItem(stateKey(hash), JSON.stringify(decoded));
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
      ? { kind: "ok", hash, stateError }
      : { kind: "ok", hash };
  }

  async findBanksByContentHash(
    contentHash: string,
  ): Promise<BankContentMatch[]> {
    const matches: BankContentMatch[] = [];
    for (const summary of this.index) {
      const questions = this.readQuestions(summary.hash);
      if (!questions) continue;
      const hash = await hashQuestionsJson(JSON.stringify(questions));
      if (hash === contentHash) {
        matches.push({
          hash: summary.hash,
          name: summary.name,
          hasProgress: !isUntouchedStoredState(loadStoredState(summary.hash)),
        });
      }
    }
    return matches;
  }

  async duplicateBankWithState(
    sourceHash: string,
    stateStr: string,
    name?: string,
  ): Promise<ImportBankResult> {
    const summary = this.index.find((b) => b.hash === sourceHash);
    if (!summary) {
      return { kind: "invalid", errors: ["找不到对应的源题库。"] };
    }
    const questions = this.readQuestions(sourceHash);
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
    hash: string,
    stateStr: string,
  ): Promise<ApplyStateResult> {
    if (!this.index.some((b) => b.hash === hash)) {
      return { ok: false, error: "题库不存在" };
    }
    const questions = this.readQuestions(hash);
    if (!questions) return { ok: false, error: "题库不存在" };

    let decoded;
    try {
      const { importProgress } = await import("../features/importExport");
      const contentHash = await hashQuestionsJson(JSON.stringify(questions));
      decoded = await importProgress(stateStr, contentHash, questions, {
        verifyHash: true,
      });
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "解码失败" };
    }
    // 覆盖导入等同于一次重置：盖上递增 resetRev 防止云同步把旧进度并回来
    const previous = loadStoredState(hash);
    const stamped = {
      ...decoded,
      resetRev: nextRev(previous.resetRev ?? 0),
    };
    const key = stateKey(hash);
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
    hash: string,
    options: ExportBankOptions = {},
  ): Promise<BankExportFile | null> {
    const summary = this.index.find((b) => b.hash === hash);
    if (!summary) return null;

    const questions = this.readQuestions(hash);
    if (!questions) return null;

    const includeQuestions = options.includeQuestions ?? true;
    const includeProgress = options.includeProgress ?? true;
    if (!includeQuestions && !includeProgress) return null;

    let stateEncoded: string | undefined;
    let warning: string | undefined;
    let filename = `${summary.name}.json`;

    if (includeProgress) {
      const storedState = loadStoredState(hash);
      // 进度编码失败（比如盘上还留着题库里已不存在的题目 id）不该让整份题库导不出去：
      // 丢掉的只是进度备份，题目本身照常导出，并附一句说明。
      try {
        const { exportProgress } = await import("../features/importExport");
        const contentHash = await hashQuestionsJson(JSON.stringify(questions));
        stateEncoded = await exportProgress(storedState, contentHash, questions);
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

      const questionIds = new Set(questions.map((q) => q.id));
      const mastered =
        summary.mode === "memory"
          ? Object.entries(storedState.memory?.progress ?? {}).filter(
              ([id, item]) =>
                questionIds.has(id) && item.state === "mastered",
            ).length
          : storedState.masteredIds.filter((id) => questionIds.has(id)).length;
      const total = questions.length;
      filename = includeQuestions
        ? `${summary.name} (${mastered} of ${total}).json`
        : `${summary.name} 进度 (${mastered} of ${total}).txt`;
    }

    if (!includeQuestions) {
      return { filename, content: stateEncoded ?? "" };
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

  renameBank(hash: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const idx = this.index.findIndex((b) => b.hash === hash);
    if (idx === -1) return;
    const nextIndex = this.index.map((b, i) =>
      i === idx ? { ...b, name: trimmed } : b,
    );
    if (!this.persistLibrary(nextIndex, "Failed to rename bank:")) return;
    this.index = nextIndex;
    this.emit();
  }

  updateBankQuestions(
    hash: string,
    questions: Question[] | MemoryQuestion[],
  ): UpdateBankQuestionsResult {
    const idx = this.index.findIndex((b) => b.hash === hash);
    if (idx === -1) return { ok: false, kind: "not-found" };

    const summary = this.index[idx];
    const validated = BANK_MODES[summary.mode].validateQuestions(questions);
    if (!validated.ok) {
      return { ok: false, kind: "invalid", errors: validated.errors };
    }

    const key = questionsKey(hash);
    const previousRaw = localStorage.getItem(key);
    const canonical = JSON.stringify(validated.questions);
    try {
      localStorage.setItem(key, canonical);
    } catch (e) {
      if (isQuotaError(e)) return { ok: false, kind: "quota" };
      throw e;
    }

    const nextIndex = this.index.map((b, i) =>
      i === idx ? { ...b, count: validated.questions.length } : b,
    );
    if (summary.count !== validated.questions.length) {
      try {
        updateGeneralConfig({ library: nextIndex });
      } catch (e) {
        try {
          if (previousRaw !== null) localStorage.setItem(key, previousRaw);
        } catch {
          /* ignore */
        }
        if (isQuotaError(e)) return { ok: false, kind: "quota" };
        throw e;
      }
      this.index = nextIndex;
    }

    this.questionsCache.set(hash, validated.questions);
    this.emit();
    return { ok: true };
  }

  moveBanksToTop(hashes: string[]): void {
    if (hashes.length === 0) return;

    const seen = new Set<string>();
    const orderedSelection = hashes.filter((hash) => {
      if (seen.has(hash)) return false;
      seen.add(hash);
      return this.index.some((bank) => bank.hash === hash);
    });
    if (orderedSelection.length === 0) return;

    const selected = new Set(orderedSelection);
    const selectedBanks = this.index.filter((bank) => selected.has(bank.hash));
    if (selectedBanks.length === 0) return;

    const remainingBanks = this.index.filter((bank) => !selected.has(bank.hash));
    const nextIndex = [...selectedBanks, ...remainingBanks];
    const isUnchanged = nextIndex.every(
      (bank, index) => bank.hash === this.index[index]?.hash,
    );
    if (isUnchanged) return;

    if (!this.persistLibrary(nextIndex, "Failed to reorder library index:")) {
      return;
    }
    this.index = nextIndex;
    this.emit();
  }

  removeBank(hash: string): void {
    const idx = this.index.findIndex((b) => b.hash === hash);
    if (idx === -1) return;

    const nextIndex = this.index.filter((b) => b.hash !== hash);
    const nextActiveHash =
      this.activeHash === hash ? (nextIndex[0]?.hash ?? null) : this.activeHash;
    try {
      updateGeneralConfig(
        this.activeHash === hash
          ? { library: nextIndex, activeBank: nextActiveHash }
          : { library: nextIndex },
      );
    } catch (e) {
      console.warn("Failed to update library index:", e);
      return;
    }

    // 索引更新成功后，清掉 questions/state（这些失败不影响逻辑正确性）
    try {
      localStorage.removeItem(questionsKey(hash));
    } catch {
      /* ignore */
    }
    try {
      localStorage.removeItem(stateKey(hash));
    } catch {
      /* ignore */
    }

    this.index = nextIndex;
    this.activeHash = nextActiveHash;
    this.questionsCache.delete(hash);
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
    hash: string,
  ): Question[] | MemoryQuestion[] | null {
    const cached = this.questionsCache.get(hash);
    if (cached) return cached;

    const raw = localStorage.getItem(questionsKey(hash));
    if (!raw) return null;
    try {
      const questions = JSON.parse(raw) as Question[] | MemoryQuestion[];
      this.questionsCache.set(hash, questions);
      return questions;
    } catch (e) {
      console.error("Failed to parse questions:", e);
      return null;
    }
  }
}
