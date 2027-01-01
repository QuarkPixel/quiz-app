/**
 * 题库文件（bank file）的统一解析 / 序列化。
 *
 * 统一后的结构（不再支持裸数组）：
 *
 *   {
 *     "mode": "quiz" | "memory",   // 可选，默认 "quiz"
 *     "title": "……",               // 可选，题库标题；省略时用文件名 / 剪贴板名
 *     "state": "……",               // 可选，进度压缩信封（兼容历史进度码）；LLM 生成的题库省略
 *     "questions": [ ... ]         // 必需
 *   }
 *
 * 解析时按 mode 分发到 `src/quiz/modes/` 里对应的 BankModeDef。
 * 新增模式只需在该注册表里登记，本文件不用加分支。
 */

import { isRecord } from "./utils";
import {
  examModeDef,
  isBankMode,
  memoryModeDef,
  quizModeDef,
} from "@/quiz/modes";
import type { BankMode, ExamQuestion, Question, MemoryQuestion } from "@/types";

export type ParseBankFileResult =
  | {
      ok: true;
      mode: "quiz";
      questions: Question[];
      title?: string;
      state?: string;
    }
  | {
      ok: true;
      mode: "memory";
      questions: MemoryQuestion[];
      title?: string;
      state?: string;
    }
  | {
      ok: true;
      mode: "exam";
      questions: ExamQuestion[];
      title?: string;
      state?: string;
    }
  | { ok: false; errors: string[] };

export type ParseProgressFileResult =
  | {
      ok: true;
      mode: BankMode;
      title?: string;
      state: string;
    }
  | { ok: false; errors: string[] };

type ParseJsonResult =
  { ok: true; value: unknown } | { ok: false; error: string };

/**
 * 从文本中提取可能包含题库对象的 JSON 候选串（按优先级去重）：
 * 1. 外层 Markdown 代码块（如 ```json ... ``` 或 ``` ... ```）；
 * 2. 最外层 `{ ... }` 子串（容忍 AI 输出的前后说明文字）。
 */
function extractJsonCandidates(trimmed: string): string[] {
  const candidates: string[] = [];
  const fence = /```(?:[a-zA-Z0-9_-]*)?[ \t]*\r?\n([\s\S]*?)```/.exec(trimmed);
  if (fence) {
    const inner = fence[1].trim();
    if (inner && inner !== trimmed) candidates.push(inner);
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start !== -1 && end > start) {
    const sliced = trimmed.slice(start, end + 1);
    if (sliced !== trimmed && !candidates.includes(sliced)) {
      candidates.push(sliced);
    }
  }
  return candidates;
}

function parseJsonWithCandidates(rawJson: string): ParseJsonResult {
  const trimmed = rawJson.trim();
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch (firstError) {
    for (const candidate of extractJsonCandidates(trimmed)) {
      try {
        return { ok: true, value: JSON.parse(candidate) };
      } catch {
        // 继续尝试下一个候选提取方式
      }
    }
    return {
      ok: false,
      error: `JSON 解析失败：${(firstError as Error).message}`,
    };
  }
}

/** 解析 JSON 文本形式的题库文件；原文直接解析失败时尝试解包 Markdown 代码块或外层说明文字。 */
export function parseBankFileJson(rawJson: string): ParseBankFileResult {
  const parsed = parseJsonWithCandidates(rawJson);
  if (!parsed.ok) {
    return { ok: false, errors: [parsed.error] };
  }
  return parseBankFile(parsed.value);
}

/**
 * 尝试将 JSON 文本识别为「仅进度备份」对象（不含 `questions`、含 `state`）。
 * 非此类对象（如非 JSON、普通题库文件或缺少 `state`）返回 `null`，交由调用方走常规题库解析。
 */
export function tryParseProgressFileJson(
  rawJson: string,
): ParseProgressFileResult | null {
  const parsed = parseJsonWithCandidates(rawJson);
  if (!parsed.ok) return null;
  if (!isRecord(parsed.value)) return null;
  if ("questions" in parsed.value || !("state" in parsed.value)) return null;

  const modeResult = readMode(parsed.value.mode);
  if (!modeResult.ok) return { ok: false, errors: [modeResult.error] };

  const titleResult = readTitle(parsed.value.title);
  if (!titleResult.ok) return { ok: false, errors: [titleResult.error] };

  const stateResult = readState(parsed.value.state);
  if (!stateResult.ok) return { ok: false, errors: [stateResult.error] };
  const state = stateResult.state?.trim();
  if (!state) {
    return { ok: false, errors: ["state 不能为空。"] };
  }

  return {
    ok: true,
    mode: modeResult.mode,
    ...(titleResult.title === undefined ? {} : { title: titleResult.title }),
    state,
  };
}

/** 解析已 JSON.parse 过的题库对象。 */
export function parseBankFile(raw: unknown): ParseBankFileResult {
  if (Array.isArray(raw)) {
    return {
      ok: false,
      errors: ["题库必须是对象（{ questions: [...] }），不再支持裸数组。"],
    };
  }
  if (!isRecord(raw)) {
    return { ok: false, errors: ["题库必须是对象。"] };
  }
  if (!("questions" in raw)) {
    return { ok: false, errors: ["缺少 questions 字段。"] };
  }

  const modeResult = readMode(raw.mode);
  if (!modeResult.ok) return { ok: false, errors: [modeResult.error] };

  const titleResult = readTitle(raw.title);
  if (!titleResult.ok) return { ok: false, errors: [titleResult.error] };
  const { title } = titleResult;

  const stateResult = readState(raw.state);
  if (!stateResult.ok) return { ok: false, errors: [stateResult.error] };
  const { state } = stateResult;

  if (modeResult.mode === "quiz") {
    const validation = quizModeDef.validateQuestions(raw.questions);
    if (!validation.ok) return { ok: false, errors: validation.errors };
    return {
      ok: true,
      mode: "quiz",
      questions: validation.questions,
      ...(title === undefined ? {} : { title }),
      ...(state === undefined ? {} : { state }),
    };
  }

  if (modeResult.mode === "memory") {
    const validation = memoryModeDef.validateQuestions(raw.questions);
    if (!validation.ok) return { ok: false, errors: validation.errors };
    return {
      ok: true,
      mode: "memory",
      questions: validation.questions,
      ...(title === undefined ? {} : { title }),
      ...(state === undefined ? {} : { state }),
    };
  }

  const validation = examModeDef.validateQuestions(raw.questions);
  if (!validation.ok) return { ok: false, errors: validation.errors };
  return {
    ok: true,
    mode: "exam",
    questions: validation.questions,
    ...(title === undefined ? {} : { title }),
    ...(state === undefined ? {} : { state }),
  };
}

/** 序列化题库文件（导出用）。 */
export function formatBankFile(options: {
  mode: BankMode;
  questions: readonly unknown[];
  title?: string;
  state?: string;
}): string {
  const payload: Record<string, unknown> = { mode: options.mode };
  const title = options.title?.trim();
  if (title) {
    payload.title = title;
  }
  if (options.state !== undefined) {
    payload.state = options.state;
  }
  payload.questions = options.questions;
  return JSON.stringify(payload, null, 2);
}

/** 序列化仅进度备份 JSON 文件（不含 `questions`，仅包含 `mode`、`title?` 与 `state`）。 */
export function formatProgressFile(options: {
  mode: BankMode;
  title?: string;
  state: string;
}): string {
  const payload: Record<string, unknown> = { mode: options.mode };
  const title = options.title?.trim();
  if (title) {
    payload.title = title;
  }
  payload.state = options.state;
  return JSON.stringify(payload, null, 2);
}

type ReadModeResult =
  { ok: true; mode: BankMode } | { ok: false; error: string };

function readMode(value: unknown): ReadModeResult {
  if (value === undefined) return { ok: true, mode: "quiz" };
  if (isBankMode(value)) {
    return { ok: true, mode: value };
  }
  return {
    ok: false,
    error: 'mode 只能是 "quiz"、"memory" 或 "exam"。',
  };
}

type ReadStateResult =
  { ok: true; state: string | undefined } | { ok: false; error: string };

function readState(value: unknown): ReadStateResult {
  if (value === undefined) return { ok: true, state: undefined };
  if (typeof value === "string") return { ok: true, state: value };
  return { ok: false, error: "state 必须是字符串。" };
}

type ReadTitleResult =
  { ok: true; title: string | undefined } | { ok: false; error: string };

/**
 * 读取可选的题库标题。缺失 / null 视为没有；空串按没有处理，
 * 这样导入端可以回退到文件名 / 剪贴板名。
 */
function readTitle(value: unknown): ReadTitleResult {
  if (value === undefined || value === null)
    return { ok: true, title: undefined };
  if (typeof value !== "string") {
    return { ok: false, error: "title 必须是字符串。" };
  }
  const trimmed = value.trim();
  return { ok: true, title: trimmed === "" ? undefined : trimmed };
}
