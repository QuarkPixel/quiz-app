import { sanitizeBankSettings } from "../bankSettings";
import { parseBankFileJson, tryParseProgressFileJson } from "../lib/bankFile";
import { hashQuestionsJson } from "../lib/hash";
import { graduateDaysForSettings } from "./memory/algorithm";
import { sanitizeMemorySettings } from "./memory/settings";
import {
  MEMORY_PROGRESS_MAX_LEVEL,
  memoryCardProgressLevel,
} from "./memory/sessionQueries";
import {
  getMaxLearningLevel,
  getRemainingCorrectLevel,
} from "./quiz/learningProgress";
import type {
  BankContentMatch,
  ExportBankOptions,
  ImportBankResult,
  QuizSource,
} from "../source/types";
import type { BankMode, RuntimeState, StoredState } from "../types";

const CLIPBOARD_DISPLAY_NAME = "剪贴板内容";
const CLIPBOARD_BANK_NAME = "剪贴板题库";
/** 进度备份码格式：`<16位小写hex内容哈希>.<base64url>` */
const PROGRESS_CODE_RE = /^([0-9a-f]{16})\.[A-Za-z0-9_-]+$/;

export interface BankFileMessage {
  title: string;
  text: string;
}

export type BankImportFailure =
  | { kind: "unexpected"; fileName: string; detail: string }
  | { kind: "clipboard"; fileName: string; detail: string }
  | { kind: "invalid"; fileName: string; errors: readonly string[] }
  | { kind: "quota"; fileName: string }
  | { kind: "state-restore"; fileName: string; detail: string }
  | { kind: "overwrite-declined"; fileName: string }
  | { kind: "overwrite-apply"; fileName: string; detail: string }
  | { kind: "progress-no-match"; fileName: string };

export function formatImportFailureReason(failure: BankImportFailure): string {
  switch (failure.kind) {
    case "unexpected":
    case "clipboard":
      return failure.detail;
    case "invalid": {
      const head = failure.errors.slice(0, 3).join("；");
      const rest =
        failure.errors.length > 3
          ? `；还有 ${failure.errors.length - 3} 条问题`
          : "";
      return head + rest;
    }
    case "quota":
      return "浏览器存储空间不足，无法导入。";
    case "state-restore":
      return `题库已导入，但进度备份还原失败：${failure.detail}`;
    case "overwrite-declined":
      return "已取消覆盖，保留原有进度。";
    case "overwrite-apply":
      return `进度导入失败：${failure.detail}`;
    case "progress-no-match":
      return "找不到与该进度匹配的题库，请先导入对应题库。";
  }
}

export type BankImportOutcome =
  | { kind: "success"; fileName: string }
  | { kind: "cancelled"; fileName: string }
  | { kind: "failure"; failure: BankImportFailure };

export type ImportResolveRequest =
  | {
      kind: "progress-only";
      fileName: string;
      stateStr: string;
      matches: readonly BankContentMatch[];
    }
  | {
      kind: "bank-with-progress";
      fileName: string;
      bankName: string;
      rawJson: string;
      stateStr: string;
      matches: readonly BankContentMatch[];
    };

export type ImportResolveChoice =
  | { kind: "cancel" }
  | { kind: "overwrite"; targetId: string }
  | { kind: "create-new" };

export type FileImportStep =
  | { kind: "done"; outcome: BankImportOutcome }
  | { kind: "needs-overwrite"; request: ImportResolveRequest };

export type BankImportPrompt =
  | { kind: "overwrite"; request: ImportResolveRequest }
  | { kind: "summary"; message: BankFileMessage }
  | { kind: "dismiss" };

export type ImportSessionPhase =
  | {
      kind: "asking";
      pending: readonly [ImportResolveRequest, ...ImportResolveRequest[]];
      settled: readonly BankImportOutcome[];
    }
  | { kind: "done"; settled: readonly BankImportOutcome[] };

function donePhase(settled: readonly BankImportOutcome[]): ImportSessionPhase {
  return { kind: "done", settled };
}

function askingPhase(
  settled: readonly BankImportOutcome[],
  [head, ...rest]: readonly ImportResolveRequest[],
): ImportSessionPhase {
  if (head === undefined) return donePhase(settled);
  return { kind: "asking", pending: [head, ...rest], settled };
}

export function openImport(
  steps: readonly FileImportStep[],
): ImportSessionPhase {
  const settled: BankImportOutcome[] = [];
  const pending: ImportResolveRequest[] = [];
  for (const step of steps) {
    if (step.kind === "done") settled.push(step.outcome);
    else pending.push(step.request);
  }
  return askingPhase(settled, pending);
}

export function pendingOverwriteOf(
  phase: ImportSessionPhase,
): ImportResolveRequest | null {
  return phase.kind === "asking" ? phase.pending[0] : null;
}

export function settleOverwrite(
  phase: ImportSessionPhase,
  outcome: BankImportOutcome,
): ImportSessionPhase {
  if (phase.kind === "done") return phase;
  const [, ...rest] = phase.pending;
  return askingPhase([...phase.settled, outcome], rest);
}

export function promptOf(
  phase: ImportSessionPhase,
  total: number,
): BankImportPrompt {
  if (phase.kind === "asking") {
    return { kind: "overwrite", request: phase.pending[0] };
  }
  const message = createImportSummary([...phase.settled], total);
  if (message === null) return { kind: "dismiss" };
  return { kind: "summary", message };
}

export type BankExportResult =
  | { ok: true; warning?: string }
  | { ok: false; message: BankFileMessage };

function success(fileName: string): BankImportOutcome {
  return { kind: "success", fileName };
}

function failure(failure: BankImportFailure): BankImportOutcome {
  return { kind: "failure", failure };
}

function formatUnknownError(e: unknown): string {
  return e instanceof Error ? e.message : "未知错误";
}

function mapImportResult(
  source: QuizSource,
  fileName: string,
  result: ImportBankResult,
): BankImportOutcome {
  switch (result.kind) {
    case "ok": {
      const importedName =
        source.listBanks().find((b) => b.id === result.id)?.name ??
        fileName;
      return result.stateError === undefined
        ? success(importedName)
        : failure({
            kind: "state-restore",
            fileName: importedName,
            detail: result.stateError,
          });
    }
    case "invalid":
      return failure({
        kind: "invalid",
        fileName,
        errors: result.errors,
      });
    case "quota":
      return failure({ kind: "quota", fileName });
  }
}

async function applyDirectlyToMatch(
  source: QuizSource,
  match: BankContentMatch,
  stateStr: string,
  fileName: string,
): Promise<FileImportStep> {
  const applied = await source.applyStateToBank(match.id, stateStr);
  return {
    kind: "done",
    outcome: applied.ok
      ? success(match.name)
      : failure({
          kind: "overwrite-apply",
          fileName,
          detail: applied.error,
        }),
  };
}

async function importProgressCode(
  source: QuizSource,
  fileName: string,
  stateStr: string,
  contentHash: string,
): Promise<FileImportStep> {
  const matches = await source.findBanksByContentHash(contentHash);
  if (matches.length === 0) {
    return {
      kind: "done",
      outcome: failure({ kind: "progress-no-match", fileName }),
    };
  }
  if (matches.length === 1 && !matches[0].hasProgress) {
    return applyDirectlyToMatch(source, matches[0], stateStr, fileName);
  }
  return {
    kind: "needs-overwrite",
    request: {
      kind: "progress-only",
      fileName,
      stateStr,
      matches,
    },
  };
}

/**
 * 统一解析导入内容（文件与剪贴板共用）：
 *   1. 纯进度备份（JSON `{ mode?, title?, state }` 或旧版纯文本 `<contentHash>.<base64url>`）：按内容哈希查找匹配题库
 *      - 0 匹配 → 报错
 *      - 1 匹配且无进度 → 直接导入成功
 *      - 1 匹配且有进度 / ≥2 匹配 → 弹窗由用户决定覆盖或新建题库副本
 *   2. 题库 + 进度（JSON 含 `questions` 与 `state`）：同上，但 0 匹配时直接导入为新题库
 *   3. 纯题库（JSON 仅含 `questions`）：直接导入为新题库
 */
async function importRawContent(
  source: QuizSource,
  fileName: string,
  fallbackBankName: string,
  rawText: string,
): Promise<FileImportStep> {
  const trimmed = rawText.trim();

  // 情况 1a：旧版纯文本进度备份码
  const progressMatch = PROGRESS_CODE_RE.exec(trimmed);
  if (progressMatch) {
    return importProgressCode(source, fileName, trimmed, progressMatch[1]);
  }

  // 情况 1b：JSON 仅进度备份（无 questions，含 state）
  const progressFile = tryParseProgressFileJson(trimmed);
  if (progressFile !== null) {
    if (!progressFile.ok) {
      return {
        kind: "done",
        outcome: failure({
          kind: "invalid",
          fileName,
          errors: progressFile.errors,
        }),
      };
    }
    const jsonProgressMatch = PROGRESS_CODE_RE.exec(progressFile.state);
    if (!jsonProgressMatch) {
      return {
        kind: "done",
        outcome: failure({
          kind: "invalid",
          fileName,
          errors: ["进度备份格式无效。"],
        }),
      };
    }
    return importProgressCode(
      source,
      fileName,
      progressFile.state,
      jsonProgressMatch[1],
    );
  }

  // 解析 JSON 题库
  const parsed = parseBankFileJson(trimmed);
  if (!parsed.ok) {
    return {
      kind: "done",
      outcome: failure({ kind: "invalid", fileName, errors: parsed.errors }),
    };
  }

  // 情况 3：只有题目没有进度 → 直接导入新题库
  if (parsed.state === undefined) {
    const result = await source.importBank(fallbackBankName, trimmed);
    return { kind: "done", outcome: mapImportResult(source, fileName, result) };
  }

  // 情况 2：有题目且带进度
  const contentHash = await hashQuestionsJson(JSON.stringify(parsed.questions));
  const matches = await source.findBanksByContentHash(contentHash);
  if (matches.length === 0) {
    const result = await source.importBank(fallbackBankName, trimmed);
    return { kind: "done", outcome: mapImportResult(source, fileName, result) };
  }
  if (matches.length === 1 && !matches[0].hasProgress) {
    return applyDirectlyToMatch(source, matches[0], parsed.state, fileName);
  }
  return {
    kind: "needs-overwrite",
    request: {
      kind: "bank-with-progress",
      fileName,
      bankName: parsed.title ?? fallbackBankName,
      rawJson: trimmed,
      stateStr: parsed.state,
      matches,
    },
  };
}

async function importBankFile(
  source: QuizSource,
  file: File,
): Promise<FileImportStep> {
  try {
    const text = await file.text();
    const baseName = file.name.replace(/\.(json|txt)$/i, "");
    return await importRawContent(source, file.name, baseName, text);
  } catch (e) {
    return {
      kind: "done",
      outcome: failure({
        kind: "unexpected",
        fileName: file.name,
        detail: `读取或导入失败：${formatUnknownError(e)}`,
      }),
    };
  }
}

async function importBankClipboard(
  source: QuizSource,
  readText_?: () => Promise<string>,
): Promise<FileImportStep> {
  const reader =
    readText_ ??
    (async () => {
      const { readText } = await import("clipboard-polyfill");
      return readText();
    });

  let text: string;
  try {
    text = await reader();
  } catch (e) {
    return {
      kind: "done",
      outcome: failure({
        kind: "clipboard",
        fileName: CLIPBOARD_DISPLAY_NAME,
        detail: `读取剪贴板失败：${formatUnknownError(e)}`,
      }),
    };
  }

  if (text.trim() === "") {
    return {
      kind: "done",
      outcome: failure({
        kind: "clipboard",
        fileName: CLIPBOARD_DISPLAY_NAME,
        detail: "剪贴板为空。",
      }),
    };
  }

  try {
    return await importRawContent(
      source,
      CLIPBOARD_DISPLAY_NAME,
      CLIPBOARD_BANK_NAME,
      text,
    );
  } catch (e) {
    return {
      kind: "done",
      outcome: failure({
        kind: "unexpected",
        fileName: CLIPBOARD_DISPLAY_NAME,
        detail: `导入失败：${formatUnknownError(e)}`,
      }),
    };
  }
}

async function resolveImportChoice(
  source: QuizSource,
  request: ImportResolveRequest,
  choice: ImportResolveChoice,
): Promise<BankImportOutcome> {
  switch (choice.kind) {
    case "cancel":
      return { kind: "cancelled", fileName: request.fileName };

    case "overwrite": {
      const matched = request.matches.find((m) => m.id === choice.targetId);
      try {
        const result = await source.applyStateToBank(
          choice.targetId,
          request.stateStr,
        );
        return result.ok
          ? success(matched?.name ?? request.fileName)
          : failure({
              kind: "overwrite-apply",
              fileName: request.fileName,
              detail: result.error,
            });
      } catch (e) {
        return failure({
          kind: "unexpected",
          fileName: request.fileName,
          detail: `进度导入失败：${formatUnknownError(e)}`,
        });
      }
    }

    case "create-new": {
      try {
        const result =
          request.kind === "bank-with-progress"
            ? await source.importBank(request.bankName, request.rawJson)
            : await source.duplicateBankWithState(
                request.matches[0].id,
                request.stateStr,
              );
        return mapImportResult(source, request.fileName, result);
      } catch (e) {
        return failure({
          kind: "unexpected",
          fileName: request.fileName,
          detail: `新建题库失败：${formatUnknownError(e)}`,
        });
      }
    }
  }
}

function createImportSummary(
  outcomes: BankImportOutcome[],
  total: number,
): BankFileMessage | null {
  const active = outcomes.filter((outcome) => outcome.kind !== "cancelled");
  // 用户主动取消导入（单文件取消，或批量全部取消）：直接静默收起，不弹「导入失败」
  if (active.length === 0) return null;

  const failures = active.flatMap((outcome) =>
    outcome.kind === "failure" ? [outcome.failure] : [],
  );
  const successCount = active.length - failures.length;

  if (total === 1 || active.length === 1) {
    if (failures.length === 0) {
      const fileName =
        active[0]?.kind === "success" ? active[0].fileName : "题库";
      return {
        title: "导入成功",
        text: `已导入「${fileName}」。`,
      };
    }

    const fail = failures[0];
    return {
      title: "导入失败",
      text: `${fail.fileName}\n\n原因：${formatImportFailureReason(fail)}`,
    };
  }

  if (failures.length === 0) {
    return {
      title: "导入成功",
      text: `共导入 ${successCount} 个题库，全部成功。`,
    };
  }

  const title = successCount === 0 ? "导入失败" : "批量导入完成";
  const headline =
    successCount === 0
      ? "全部失败。"
      : `${successCount} 个成功，${failures.length} 个失败。`;
  const details = failures
    .map((fail) => `- ${fail.fileName}：${formatImportFailureReason(fail)}`)
    .join("\n");

  return {
    title,
    text: `${headline}\n\n失败详情：\n${details}`,
  };
}

/** 一次（可能包含多文件 / 剪贴板）导入会话，逐步产出 UI 需要的提示。 */
export class BankImportSession {
  private phase: ImportSessionPhase = donePhase([]);

  private constructor(
    private readonly source: QuizSource,
    private readonly total: number,
  ) {}

  static async create(
    source: QuizSource,
    files: File[],
  ): Promise<BankImportSession> {
    const session = new BankImportSession(source, files.length);
    const steps: FileImportStep[] = [];
    for (const file of files) {
      steps.push(await importBankFile(source, file));
    }
    session.phase = openImport(steps);
    return session;
  }

  static async createFromClipboard(
    source: QuizSource,
    readText_?: () => Promise<string>,
  ): Promise<BankImportSession> {
    const session = new BankImportSession(source, 1);
    session.phase = openImport([
      await importBankClipboard(source, readText_),
    ]);
    return session;
  }

  currentPrompt(): BankImportPrompt {
    return promptOf(this.phase, this.total);
  }

  async resolveOverwrite(
    choice: ImportResolveChoice,
  ): Promise<BankImportPrompt> {
    const request = pendingOverwriteOf(this.phase);
    if (request === null) return this.currentPrompt();

    const outcome = await resolveImportChoice(this.source, request, choice);
    this.phase = settleOverwrite(this.phase, outcome);
    return this.currentPrompt();
  }
}

/**
 * 计算题库的加权学习进度百分比（0–100，四舍五入）。
 *
 * 与两个模式的进度条共用同一套层级权重公式 `(maxLevel - level) / maxLevel`：
 * - 已掌握计 1；
 * - 刷题模式：`activePool` 中的题目按剩余连对层级计权；
 * - 记忆模式：`reviewing` 卡片按对数稳定进度所属色阶计权（刚进复习也有基础权重，越接近毕业越接近 1），
 *   `learning` 处于最暖层级权重为 0。
 */
export function computeBankProgressPercent(
  mode: BankMode,
  questions: readonly { id: string }[],
  storedState: StoredState,
): number {
  const total = questions.length;
  if (total === 0) return 0;

  const questionIds = new Set(questions.map((q) => q.id));

  if (mode === "memory") {
    const progress = storedState.memory?.progress ?? {};
    const memSettings = sanitizeMemorySettings(storedState.memory?.settings);
    const graduateDays = graduateDaysForSettings(
      memSettings.graduateReviews,
      memSettings.targetRetention,
    );
    let weighted = 0;
    for (const question of questions) {
      const item = progress[question.id];
      if (!item) continue;
      if (item.state === "mastered") {
        weighted += 1;
      } else {
        const level = memoryCardProgressLevel(item, graduateDays);
        weighted +=
          (MEMORY_PROGRESS_MAX_LEVEL - level) / MEMORY_PROGRESS_MAX_LEVEL;
      }
    }
    return Math.round((weighted / total) * 100);
  }

  const masteredSet = new Set(
    storedState.masteredIds.filter((id) => questionIds.has(id)),
  );
  const runtimeLike = {
    settings: sanitizeBankSettings(storedState.settings),
  } as RuntimeState;
  const maxLevel = Math.max(1, getMaxLearningLevel(runtimeLike));

  let weighted = masteredSet.size;
  for (const item of storedState.activePool) {
    if (!questionIds.has(item.id) || masteredSet.has(item.id)) continue;
    const level = getRemainingCorrectLevel(item, runtimeLike);
    weighted += (maxLevel - level) / maxLevel;
  }
  return Math.round((weighted / total) * 100);
}

export function formatExportBaseName(params: {
  name: string;
  includeQuestions: boolean;
  includeProgress: boolean;
  percent?: number;
}): string {
  const { name, includeQuestions, includeProgress, percent = 0 } = params;
  if (!includeProgress) return name;
  return includeQuestions
    ? `${name} (${percent}%)`
    : `${name} 进度 (${percent}%)`;
}

export function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function exportBank(
  source: QuizSource,
  bankId: string,
  options?: ExportBankOptions,
): Promise<BankExportResult> {
  try {
    const result = await source.exportBank(bankId, options);
    if (result === null) {
      return {
        ok: false,
        message: {
          title: "导出失败",
          text: "找不到这份题库。",
        },
      };
    }

    downloadTextFile(result.filename, result.content);
    return result.warning === undefined
      ? { ok: true }
      : { ok: true, warning: result.warning };
  } catch (e) {
    return {
      ok: false,
      message: {
        title: "导出失败",
        text: formatUnknownError(e),
      },
    };
  }
}

export async function exportBanks(
  source: QuizSource,
  bankIds: readonly string[],
  options?: ExportBankOptions,
): Promise<BankExportResult> {
  if (bankIds.length === 1) {
    return exportBank(source, bankIds[0], options);
  }
  const warnings: string[] = [];
  let exported = 0;
  for (const bankId of bankIds) {
    const result = await exportBank(source, bankId, options);
    if (result.ok) {
      exported += 1;
      if (result.warning) warnings.push(result.warning);
    }
  }
  if (exported === 0) {
    return {
      ok: false,
      message: {
        title: "导出失败",
        text: "未能导出所选题库。",
      },
    };
  }
  if (warnings.length > 0) {
    return { ok: true, warning: warnings.join("\n") };
  }
  return { ok: true };
}
