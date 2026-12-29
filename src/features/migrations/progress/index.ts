/**
 * 进度备份历史格式版本化解码注册表与分发器（v4–v10）。
 *
 * 与 `src/features/migrations/storage/`（本机 `localStorage` 启动迁移）平行：
 * - `storage/` 负责演化本机 `localStorage` 结构（v1–v3），在应用启动时同步运行；
 * - `progress/` 负责解码各历史版本的进度备份 payload（v4–v10），仅由
 *   `src/features/importExport.ts` 按需懒加载（避免将 `bitset` 引入首屏主包）。
 *
 * ── 新增格式版本 ────────────────────────────────────────────────────────────
 *
 * 1. 新增 `src/features/migrations/progress/v<N>-<slug>.ts`，导出 `version: N` 的 `ProgressFormatDecoder`；
 * 2. 追加到下方 `PROGRESS_FORMAT_DECODERS` 末尾（编译期护栏强制从最低支持版本起严格连续递增）；
 * 3. 更新 `src/features/importExport.ts` 按最新版本写出；
 * 4. 在 `tests/importExport.test.ts` / `tests/memoryImportExport.test.ts` 中补充该版本编解码与兼容测试。
 */

import type { BankMode, StoredState } from "@/types";
import type { ProgressFormatDecoder } from "./types";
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

/** 按紧凑数组头部版本号分发至对应历史格式解码器，还原为现行 `StoredState`。 */
export function decodeProgressCompact(
  compact: unknown,
  questionIds: readonly string[],
  expectedMode?: BankMode,
): StoredState {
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
    questionIds,
    expectedMode,
  });
}
