import type {
  ExportBankOptions,
  ImportBankResult,
  QuizSource,
} from "../source/types";

const CLIPBOARD_DISPLAY_NAME = "剪贴板内容";
const CLIPBOARD_BANK_NAME = "剪贴板题库";
/** 兼容旧版剪贴板进度码格式：`<16位小写hex>.<base64url>` */
const LEGACY_PROGRESS_CODE_RE = /^([0-9a-f]{16})\.[A-Za-z0-9_-]+$/;

export interface BankFileMessage {
  title: string;
  text: string;
}

export type BankImportFailure =
  | { kind: "unexpected"; fileName: string; detail: string }
  | { kind: "clipboard"; fileName: string; detail: string }
  | { kind: "invalid"; fileName: string; errors: readonly string[] }
  | { kind: "duplicate"; fileName: string }
  | { kind: "quota"; fileName: string }
  | { kind: "state-restore"; fileName: string; detail: string }
  | { kind: "overwrite-declined"; fileName: string }
  | { kind: "overwrite-apply"; fileName: string; detail: string };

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
    case "duplicate":
      return "题库已存在。";
    case "quota":
      return "浏览器存储空间不足，无法导入。";
    case "state-restore":
      return `题库已导入，但进度备份还原失败：${failure.detail}`;
    case "overwrite-declined":
      return "题库已存在，已保留当前进度。";
    case "overwrite-apply":
      return `进度替换失败：${failure.detail}`;
  }
}

export type BankImportOutcome =
  | { kind: "success"; fileName: string }
  | { kind: "failure"; failure: BankImportFailure };

export interface OverwriteImportRequest {
  fileName: string;
  hash: string;
  stateStr: string;
  bankName: string;
}

/**
 * 「读一个文件」这一步的产出：要么已经有结果了，要么卡在「要不要覆盖」上。
 *
 * 它是 `openImport()` 的输入——把一串 step 摊成导入会话的初始状态。
 */
export type FileImportStep =
  | { kind: "done"; outcome: BankImportOutcome }
  | { kind: "needs-overwrite"; request: OverwriteImportRequest };

export type BankImportPrompt =
  | { kind: "overwrite"; request: OverwriteImportRequest }
  | { kind: "summary"; message: BankFileMessage };

// ── 导入会话的状态机 ────────────────────────────────────────────────────────
//
// 一次导入的进程是**两个阶段轮流**：文件一个个读，读到「题库已存在、备份里
// 还带着进度」的那种就先停下来问用户要不要覆盖，问完接着读下一个。
//
// 以前这件事由三个平行字段拼出来（`outcomes` / `overwriteRequests` /
// `overwriteIndex`）：待问清单和已出结果分在两个数组里，靠一个整数游标指
// 「问到第几个」。于是「游标指到数组外面」「清单空了游标还没归零」这类组合
// 在类型上完全合法，只能靠调用方守规矩才不出事；`currentPrompt()` 也得写
// 成「取不到就是问完了」这种靠 undefined 兜底的写法。
//
// 现在收敛成两支：要么**还有一张要问**（`pending` 是非空元组，「现在问什么」
// 就是它的头一个，不可能取不到），要么**问完了**（只剩结果可以汇总）。
// 待问清单一旦为空，类型上就只剩 `done` 这一支，游标这个概念直接消失。

export type ImportSessionPhase =
  | {
      kind: "asking";
      pending: readonly [OverwriteImportRequest, ...OverwriteImportRequest[]];
      settled: readonly BankImportOutcome[];
    }
  | { kind: "done"; settled: readonly BankImportOutcome[] };

function donePhase(settled: readonly BankImportOutcome[]): ImportSessionPhase {
  return { kind: "done", settled };
}

/** 由「头一张待问」和剩余待问拼出 `asking`；没有待问就是 `done`。 */
function askingPhase(
  settled: readonly BankImportOutcome[],
  [head, ...rest]: readonly OverwriteImportRequest[],
): ImportSessionPhase {
  if (head === undefined) return donePhase(settled);
  return { kind: "asking", pending: [head, ...rest], settled };
}

/**
 * 读完全部文件之后开一轮会话：把每一步摊成「已经出结果的」和「还要问的」。
 *
 * 顺序即用户看到的顺序：结果按文件顺序累积，覆盖询问也按文件顺序排队。
 */
export function openImport(
  steps: readonly FileImportStep[],
): ImportSessionPhase {
  const settled: BankImportOutcome[] = [];
  const pending: OverwriteImportRequest[] = [];
  for (const step of steps) {
    if (step.kind === "done") settled.push(step.outcome);
    else pending.push(step.request);
  }
  return askingPhase(settled, pending);
}

/** 此刻该问用户的那个覆盖请求；问完了就是 `null`。 */
export function pendingOverwriteOf(
  phase: ImportSessionPhase,
): OverwriteImportRequest | null {
  return phase.kind === "asking" ? phase.pending[0] : null;
}

/**
 * 把「这张覆盖询问的结果」记下来，并前进到下一张（没有了就转 `done`）。
 *
 * `done` 上再结算一次是**空操作**：多调一次不会凭空多出一条结果，
 * 也不会把已经出好的汇总弄乱。
 */
export function settleOverwrite(
  phase: ImportSessionPhase,
  outcome: BankImportOutcome,
): ImportSessionPhase {
  if (phase.kind === "done") return phase;
  const [, ...rest] = phase.pending;
  return askingPhase([...phase.settled, outcome], rest);
}

/** 当前该给用户看的提示：还有要问的就问，问完了给汇总。 */
export function promptOf(
  phase: ImportSessionPhase,
  total: number,
): BankImportPrompt {
  if (phase.kind === "asking") {
    return { kind: "overwrite", request: phase.pending[0] };
  }
  return {
    kind: "summary",
    message: createImportSummary([...phase.settled], total),
  };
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

function getBankName(source: QuizSource, hash: string): string {
  return source.listBanks().find((b) => b.hash === hash)?.name ?? "该题库";
}

function mapImportResult(
  source: QuizSource,
  fileName: string,
  result: ImportBankResult,
): FileImportStep {
  switch (result.kind) {
    case "ok":
      return {
        kind: "done",
        outcome:
          result.stateError === undefined
            ? success(fileName)
            : failure({
                kind: "state-restore",
                fileName,
                detail: result.stateError,
              }),
      };
    case "invalid":
      return {
        kind: "done",
        outcome: failure({
          kind: "invalid",
          fileName,
          errors: result.errors,
        }),
      };
    case "duplicate":
      return result.stateStr === undefined
        ? {
            kind: "done",
            outcome: failure({ kind: "duplicate", fileName }),
          }
        : {
            kind: "needs-overwrite",
            request: {
              fileName,
              hash: result.hash,
              stateStr: result.stateStr,
              bankName: getBankName(source, result.hash),
            },
          };
    case "quota":
      return {
        kind: "done",
        outcome: failure({ kind: "quota", fileName }),
      };
  }
}

async function importBankText(
  source: QuizSource,
  fileName: string,
  bankName: string,
  rawJson: string,
): Promise<FileImportStep> {
  const result = await source.importBank(bankName, rawJson);
  return mapImportResult(source, fileName, result);
}

async function importBankFile(
  source: QuizSource,
  file: File,
): Promise<FileImportStep> {
  try {
    const text = await file.text();
    const baseName = file.name.replace(/\.json$/i, "");
    return await importBankText(source, file.name, baseName, text);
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

  const trimmed = text.trim();
  if (trimmed === "") {
    return {
      kind: "done",
      outcome: failure({
        kind: "clipboard",
        fileName: CLIPBOARD_DISPLAY_NAME,
        detail: "剪贴板为空。",
      }),
    };
  }

  // 向后兼容旧版剪贴板进度码（`<hash>.<base64url>`）：自动匹配现有题库并询问覆盖
  const progressMatch = LEGACY_PROGRESS_CODE_RE.exec(trimmed);
  if (progressMatch) {
    const hash = progressMatch[1];
    const matched = source.listBanks().find((bank) => bank.hash === hash);
    if (!matched) {
      return {
        kind: "done",
        outcome: failure({
          kind: "clipboard",
          fileName: CLIPBOARD_DISPLAY_NAME,
          detail: "剪贴板中的进度备份对应的题库尚未导入。",
        }),
      };
    }
    return {
      kind: "needs-overwrite",
      request: {
        fileName: CLIPBOARD_DISPLAY_NAME,
        hash,
        stateStr: trimmed,
        bankName: matched.name,
      },
    };
  }

  try {
    return await importBankText(
      source,
      CLIPBOARD_DISPLAY_NAME,
      CLIPBOARD_BANK_NAME,
      trimmed,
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

async function resolveOverwriteImport(
  source: QuizSource,
  request: OverwriteImportRequest,
  overwrite: boolean,
): Promise<BankImportOutcome> {
  if (!overwrite) {
    return failure({ kind: "overwrite-declined", fileName: request.fileName });
  }

  try {
    const result = await source.applyStateToBank(request.hash, request.stateStr);
    return result.ok
      ? success(request.fileName)
      : failure({
          kind: "overwrite-apply",
          fileName: request.fileName,
          detail: result.error,
        });
  } catch (e) {
    return failure({
      kind: "unexpected",
      fileName: request.fileName,
      detail: `进度替换失败：${formatUnknownError(e)}`,
    });
  }
}

function createImportSummary(
  outcomes: BankImportOutcome[],
  total: number,
): BankFileMessage {
  const failures = outcomes.flatMap((outcome) =>
    outcome.kind === "failure" ? [outcome.failure] : [],
  );
  const successCount = outcomes.length - failures.length;

  if (total === 1) {
    if (failures.length === 0) {
      const fileName =
        outcomes[0]?.kind === "success" ? outcomes[0].fileName : "题库";
      return {
        title: "导入成功",
        text: `已导入「${fileName}」。`,
      };
    }

    const failure = failures[0];
    return {
      title: "导入失败",
      text: `${failure.fileName}\n\n原因：${formatImportFailureReason(failure)}`,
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
    .map((failure) => `- ${failure.fileName}：${formatImportFailureReason(failure)}`)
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

  async resolveOverwrite(overwrite: boolean): Promise<BankImportPrompt> {
    const request = pendingOverwriteOf(this.phase);
    if (request === null) return this.currentPrompt();

    const outcome = await resolveOverwriteImport(
      this.source,
      request,
      overwrite,
    );
    this.phase = settleOverwrite(this.phase, outcome);
    return this.currentPrompt();
  }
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
  hash: string,
  options?: ExportBankOptions,
): Promise<BankExportResult> {
  try {
    const result = await source.exportBank(hash, options);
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
  hashes: readonly string[],
  options?: ExportBankOptions,
): Promise<BankExportResult> {
  if (hashes.length === 1) {
    return exportBank(source, hashes[0], options);
  }
  const warnings: string[] = [];
  let exported = 0;
  for (const hash of hashes) {
    const result = await exportBank(source, hash, options);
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
