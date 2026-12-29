/**
 * 进度导入/导出版本化编解码注册表与入口。
 *
 * ── 架构边界 ────────────────────────────────────────────────────────────────
 *
 * - **导出（`exportProgress`）**：始终按 `LATEST_PROGRESS_FORMAT_VERSION` 编码为
 *   `{16字符hash}.{Base64url(deflate-raw(JSON))}`，仅包含长期学习进度（不含短周期屏上会话）。
 * - **导入（`importProgress`）**：解包后按顶层版本号分发到 `PROGRESS_FORMAT_DECODERS`
 *   中对应的历史解码器（最低支持 `MIN_SUPPORTED_PROGRESS_FORMAT_VERSION`）。
 *
 * ── 新增格式版本 ────────────────────────────────────────────────────────────
 *
 * 1. 新增 `src/features/importExport/v<N>-<slug>.ts`，导出 `version: N` 的 `ProgressFormatDecoder`；
 * 2. 追加到下方 `PROGRESS_FORMAT_DECODERS` 末尾（编译期护栏强制从最低支持版本起严格连续递增）；
 * 3. 更新 `encode.ts` 按最新版本写出；
 * 4. 在 `tests/importExport.test.ts` / `tests/memoryImportExport.test.ts` 中补充该版本编解码与兼容测试。
 */

import { fromBase64url, inflateRaw } from "@/lib/compression";
import type { StoredState } from "@/types";
import { encodeProgress } from "./encode";
import { buildQuestionIndex } from "./primitives";
import type {
  ImportProgressOptions,
  ProgressFormatDecoder,
  ProgressQuestion,
} from "./types";
import { v4QuizBaseDecoder } from "./v4-quiz-base";
import { v5MasteredMistakesDecoder } from "./v5-mastered-mistakes";
import { v6SettingsOffsetDecoder } from "./v6-settings-offset";
import { v7NotifyNewQuestionDecoder } from "./v7-notify-new-question";
import { v8BankOnlySettingsDecoder } from "./v8-bank-only-settings";
import { v9MemoryModeDecoder } from "./v9-memory-mode";
import { v10MemoryFsrsDecoder } from "./v10-memory-fsrs";

export type {
  ImportProgressOptions,
  ProgressDecodeContext,
  ProgressFormatDecoder,
  ProgressQuestion,
} from "./types";

/** 最低支持的进度格式版本号。 */
export const MIN_SUPPORTED_PROGRESS_FORMAT_VERSION = 4;

/** 全部进度格式解码器的有序清单（版本号从最低支持版本起严格连续递增）。 */
export const PROGRESS_FORMAT_DECODERS = [
  v4QuizBaseDecoder,
  v5MasteredMistakesDecoder,
  v6SettingsOffsetDecoder,
  v7NotifyNewQuestionDecoder,
  v8BankOnlySettingsDecoder,
  v9MemoryModeDecoder,
  v10MemoryFsrsDecoder,
] as const satisfies readonly ProgressFormatDecoder[];

type TupleOfLength<
  N extends number,
  Acc extends readonly unknown[] = [],
> = Acc["length"] extends N ? Acc : TupleOfLength<N, [...Acc, unknown]>;

/**
 * 编译期护栏：强制 `PROGRESS_FORMAT_DECODERS` 的 `version` 从
 * `MIN_SUPPORTED_PROGRESS_FORMAT_VERSION` 起严格连续递增，杜绝跳号、倒序或重复。
 */
type AssertSequentialDecoderVersions<
  T extends readonly ProgressFormatDecoder[],
  Expected extends readonly unknown[],
> = T extends readonly [
  infer Head extends ProgressFormatDecoder,
  ...infer Tail extends readonly ProgressFormatDecoder[],
]
  ? Head["version"] extends Expected["length"]
    ? Tail extends readonly []
      ? true
      : AssertSequentialDecoderVersions<Tail, [...Expected, unknown]>
    : never
  : never;

export const PROGRESS_FORMAT_VERSION_ORDER_OK: AssertSequentialDecoderVersions<
  typeof PROGRESS_FORMAT_DECODERS,
  TupleOfLength<typeof MIN_SUPPORTED_PROGRESS_FORMAT_VERSION>
> = true;

/** 当前代码导出的最新进度格式版本号。 */
export const LATEST_PROGRESS_FORMAT_VERSION =
  PROGRESS_FORMAT_DECODERS[PROGRESS_FORMAT_DECODERS.length - 1].version;

const DECODER_BY_VERSION = new Map<number, ProgressFormatDecoder>(
  PROGRESS_FORMAT_DECODERS.map((decoder) => [decoder.version, decoder]),
);

/** 运行期校验（兜底单元测试中传入自定义 `decoders` 列表的场景）。 */
export function validateProgressFormatDecoders(
  decoders: readonly ProgressFormatDecoder[],
  minVersion: number = MIN_SUPPORTED_PROGRESS_FORMAT_VERSION,
): void {
  if (!Number.isInteger(minVersion) || minVersion <= 0) {
    throw new Error(`Invalid minimum progress format version: ${minVersion}`);
  }
  if (decoders.length === 0) {
    throw new Error("Progress format decoders list must not be empty");
  }

  let expectedVersion = minVersion;
  for (const decoder of decoders) {
    if (!Number.isInteger(decoder.version) || decoder.version <= 0) {
      throw new Error(
        `Invalid progress format version: ${String(decoder.version)} (${decoder.id})`,
      );
    }
    if (decoder.version !== expectedVersion) {
      throw new Error(
        `Progress format decoder versions must be strictly consecutive starting at v${minVersion}: expected v${expectedVersion}, got v${decoder.version} (${decoder.id})`,
      );
    }
    expectedVersion += 1;
  }
}

/**
 * 将学习进度导出为紧凑编码字符串（异步，因为压缩是异步的）。
 * 返回格式：`{16字符hash}.{Base64url压缩数据}`。
 */
export async function exportProgress(
  state: StoredState,
  hash: string,
  questions: readonly ProgressQuestion[],
): Promise<string> {
  return encodeProgress(LATEST_PROGRESS_FORMAT_VERSION, state, hash, questions);
}

/**
 * 从编码字符串导入学习进度（异步）。
 * 成功返回 `StoredState`，失败抛出 `Error`（message 为中文，可直接展示给用户）。
 */
export async function importProgress(
  encoded: string,
  hash: string,
  questions: readonly ProgressQuestion[],
  options: ImportProgressOptions = {},
): Promise<StoredState> {
  const { ids } = buildQuestionIndex(questions);
  const dotIndex = encoded.indexOf(".");
  if (dotIndex === -1) {
    throw new Error("格式无效：找不到版本分隔符，请检查导入内容是否完整。");
  }

  const importedHash = encoded.slice(0, dotIndex);
  const base64urlPart = encoded.slice(dotIndex + 1);

  if (options.verifyHash && importedHash !== hash) {
    throw new Error(
      `题库内容不匹配，无法导入进度。\n当前题库哈希：${hash}\n进度文件哈希：${importedHash}\n请确认该进度文件是由相同题库导出的。`,
    );
  }

  // Base64url 解码
  let compressed: Uint8Array<ArrayBuffer>;
  try {
    compressed = fromBase64url(base64urlPart) as Uint8Array<ArrayBuffer>;
  } catch {
    throw new Error("内容已损坏，无法解码。");
  }

  // deflate-raw 解压
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await inflateRaw(compressed);
  } catch {
    throw new Error("解压失败，导入内容可能已损坏。");
  }

  // JSON 解析
  let compact: unknown;
  try {
    const json = new TextDecoder().decode(bytes);
    compact = JSON.parse(json);
  } catch {
    throw new Error("内容已损坏，无法解析。");
  }

  if (!Array.isArray(compact) || compact.length === 0) {
    throw new Error("数据格式无效：结构不符合预期。");
  }

  const version = compact[0];
  if (typeof version !== "number" || !Number.isInteger(version)) {
    throw new Error("数据格式无效：进度格式版本格式错误。");
  }

  const decoder = DECODER_BY_VERSION.get(version);
  if (!decoder) {
    throw new Error("数据格式无效：进度格式版本不支持。");
  }

  return decoder.decode({
    compact,
    questionIds: ids,
    expectedMode: options.expectedMode,
  });
}
