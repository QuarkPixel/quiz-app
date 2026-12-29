/**
 * v10：双模式格式（记忆模式升级为 FSRS-5 DSR 模型与目标留存率）。
 *
 * 协议特征：
 *   - 刷题模式：9 元数组，沿用 v8 按库设置布局；
 *   - 记忆模式：10 元数组，`memoryPayload = [progress[][], memorySettings[], trailing]`：
 *     - `progress` 支持 6 元（基础）、7 元（含 `fuzzy`）、9 元（FSRS `stability/difficulty/lastReview`）
 *       与 10 元（FSRS + `fuzzy`）；
 *     - `memorySettings` 为 `[graduateReviews, roundTarget, lockRoundPool?, targetRetention?]`。
 */

import { decodeDualModeCompact } from "./primitives";
import type { ProgressFormatDecoder } from "./types";

export const v10MemoryFsrsDecoder = {
  version: 10,
  id: "v10-memory-fsrs",
  description:
    "双模式格式（记忆模式升级为 FSRS-5 stability/difficulty/lastReview、fuzzy 与 targetRetention）",
  decode(ctx) {
    return decodeDualModeCompact(ctx, "v10-fsrs");
  },
} as const satisfies ProgressFormatDecoder;
