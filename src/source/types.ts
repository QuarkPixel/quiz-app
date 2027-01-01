import type {
  BankMode,
  BankQuestion,
  ExamQuestion,
  Question,
  MemoryQuestion,
} from "../types";

/** 刷题模式的激活题库 */
export interface QuizBank {
  id: string;
  name: string;
  mode: "quiz";
  questions: Question[];
}

/** 记忆模式的激活题库 */
export interface MemoryBank {
  id: string;
  name: string;
  mode: "memory";
  questions: MemoryQuestion[];
}

/** 考试模式的激活题库 */
export interface ExamBank {
  id: string;
  name: string;
  mode: "exam";
  questions: ExamQuestion[];
}

/** 一份激活的题库（含题目数据 + 元信息），按 mode 区分题目结构。 */
export type Bank = QuizBank | MemoryBank | ExamBank;

/** 题库列表项（不含 questions，UI 渲染列表用） */
export interface BankSummary {
  id: string;
  name: string;
  /** 题库模式；旧数据缺失时按 "quiz" 处理 */
  mode: BankMode;
  count: number;
  addedAt: number;
}

/** 导入题库的结果 */
export type ImportBankResult =
  | {
      kind: "ok";
      id: string;
      /** 题库导入成功，但文件里附带的进度备份解码/写入失败 */
      stateError?: string;
    }
  | { kind: "invalid"; errors: string[] }
  | { kind: "quota" };

/** 更新题库题目列表的结果 */
export type UpdateBankQuestionsResult =
  | { ok: true }
  | { ok: false; kind: "not-found" }
  | { ok: false; kind: "invalid"; errors: string[] }
  | { ok: false; kind: "quota" };

/** 按题目内容哈希匹配到的既有题库信息 */
export interface BankContentMatch {
  id: string;
  name: string;
  /** 该题库是否已有学习进度（非初始空态） */
  hasProgress: boolean;
}

/** 进度覆盖结果 */
export type ApplyStateResult = { ok: true } | { ok: false; error: string };

/** 导出题库的可选项 */
export interface ExportBankOptions {
  /** 是否导出题库内容（默认 true；为 false 且 includeProgress 为 true 时仅导出进度备份 JSON） */
  includeQuestions?: boolean;
  /** 是否在导出文件中附带学习进度（默认 true） */
  includeProgress?: boolean;
  /** 自定义导出文件名（单题库导出时使用；缺少 `.json` 扩展名会自动补全） */
  filename?: string;
}

/** 导出题库的结果：文件名 + 文件内容（`{ mode, title?, state?, questions? }` JSON 对象） */
export interface BankExportFile {
  filename: string;
  content: string;
  /**
   * 导出成功但有需要告知用户的问题（目前只有一种：进度编码失败，
   * 于是只导出了题库内容）。没有问题时不存在。
   */
  warning?: string;
}

/**
 * 题库源抽象。应用只有一个实现（`BankStore`），接口保留是为了在测试里
 * 注入轻量 mock。
 *
 * onChange：订阅者会在 import / remove / rename / setActive 后被调用，
 * UI 据此重新读取 getActiveBank / listBanks。
 */
export interface QuizSource {
  /** 当前激活的 bank。可能为 null（空库或未选）。 */
  getActiveBank(): Bank | null;

  subscribe(listener: () => void): () => void;

  listBanks(): BankSummary[];
  setActiveBank(bankId: string): void;
  importBank(name: string, rawJson: string): Promise<ImportBankResult>;
  renameBank(bankId: string, name: string): void;
  updateBankQuestions(
    bankId: string,
    questions: readonly BankQuestion[],
  ): UpdateBankQuestionsResult;
  removeBank(bankId: string): void;
  moveBanksToTop(bankIds: string[]): void;

  /**
   * 查找与指定题目内容哈希（SHA-1 前 16 位）匹配的全部既有题库。
   */
  findBanksByContentHash(contentHash: string): Promise<BankContentMatch[]>;

  /**
   * 复制指定既有题库的题目和当前学习进度为一份新题库（分配新随机 ID）。
   */
  duplicateBank(bankId: string, name?: string): Promise<ImportBankResult>;

  /**
   * 复制指定既有题库的题目为一份新题库（分配新随机 ID），并将给定进度写入新题库。
   */
  duplicateBankWithState(
    sourceId: string,
    stateStr: string,
    name?: string,
  ): Promise<ImportBankResult>;

  /**
   * 把进度备份字符串解码后覆盖到指定 bank 的 state（严格校验内容哈希一致）。
   */
  applyStateToBank(bankId: string, stateStr: string): Promise<ApplyStateResult>;

  /**
   * 导出一份题库为可下载内容。
   * 返回 null 表示该题库 ID 找不到。文件内容是 `{ mode, title?, state?, questions }`，
   * 当 `includeProgress !== false` 时附带 `state` 紧凑字符串。
   */
  exportBank(
    bankId: string,
    options?: ExportBankOptions,
  ): Promise<BankExportFile | null>;
}
