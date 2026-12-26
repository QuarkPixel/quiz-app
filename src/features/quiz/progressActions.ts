import type { ProgressQuestion } from "../importExport";
import type { BankMode, RuntimeState, StoredState } from "@/types";

export type CopyResult = { ok: true } | { ok: false; error: string };

export async function copyProgressToClipboard(
  state: RuntimeState,
  contentHash: string,
  questions: readonly ProgressQuestion[],
): Promise<CopyResult> {
  try {
    const [{ exportProgress }, { writeText }] = await Promise.all([
      import("../importExport"),
      import("clipboard-polyfill"),
    ]);
    const encoded = await exportProgress(state, contentHash, questions);
    await writeText(encoded);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "导出失败" };
  }
}

export type ReadClipboardResult =
  | { ok: true; text: string }
  | { ok: false; error: string };

export async function readProgressFromClipboard(): Promise<ReadClipboardResult> {
  let text: string;
  try {
    const { readText } = await import("clipboard-polyfill");
    text = await readText();
  } catch {
    return { ok: false, error: "剪贴板不可用，请检查权限。" };
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: false, error: "剪贴板为空。" };
  }
  return { ok: true, text: trimmed };
}

export type ParseResult =
  | { ok: true; state: StoredState }
  | { ok: false; error: string };

export async function parseImportedProgress(
  text: string,
  contentHash: string,
  questions: readonly ProgressQuestion[],
  expectedMode?: BankMode,
): Promise<ParseResult> {
  try {
    const { importProgress } = await import("../importExport");
    const state = await importProgress(text, contentHash, questions);
    if (expectedMode === "memory" && !state.memory) {
      return {
        ok: false,
        error: "该进度备份属于刷题模式，无法导入到记忆模式题库。",
      };
    }
    if (expectedMode === "quiz" && state.memory !== undefined) {
      return {
        ok: false,
        error: "该进度备份属于记忆模式，无法导入到刷题模式题库。",
      };
    }
    return { ok: true, state };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "未知错误" };
  }
}
