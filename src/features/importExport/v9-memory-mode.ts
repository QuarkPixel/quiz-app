/**
 * v9：双模式格式（9 元刷题 / 10 元记忆阶梯模式）。
 *
 * 协议特征：
 *   - 刷题模式：9 元数组，沿用 v8 按库设置布局；
 *   - 记忆模式：10 元数组，第 10 项为 `memoryPayload = [progress[][], memorySettings[], trailing]`：
 *     - `progress` 每项为 6 元 `[index, stateCode, level, streak, nextDue, lapses]`；
 *     - `memorySettings` 为 `[graduateLevel, roundTarget, lockRoundPool?]`，解码时无损迁移至 `graduateReviews` 与默认 `targetRetention`。
 */

import { decodeDualModeCompact } from "./primitives";
import type { ProgressFormatDecoder } from "./types";

export const v9MemoryModeDecoder = {
  version: 9,
  id: "v9-memory-mode",
  description: "双模式格式（新增 10 元记忆模式阶梯进度与 graduateLevel 设置）",
  decode(ctx) {
    return decodeDualModeCompact(ctx, "v9-ladder");
  },
} as const satisfies ProgressFormatDecoder;
