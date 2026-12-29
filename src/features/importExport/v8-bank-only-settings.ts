/**
 * v8：9 元刷题格式，设置数组剥离全局偏好，改为纯「按题库」设置布局。
 *
 * 协议特征：
 *   - 顶层 9 元数组，仅支持刷题模式；
 *   - `settings` 为 v8+ 按库布局：`[activePoolSize, correctStreakToMaster,
 *     correctStreakAfterMistake, selectionMode, notifyNewQuestionInPool,
 *     retryBlankOnWrong?, autoSubmitOnSelection?, autoNextOnCorrect?]`。
 */

import { decodeQuizCompact } from "./primitives";
import type { ProgressFormatDecoder } from "./types";

export const v8BankOnlySettingsDecoder = {
  version: 8,
  id: "v8-bank-only-settings",
  description: "9 元刷题格式（设置段剥离全局偏好，改为纯按库设置布局）",
  decode(ctx) {
    return decodeQuizCompact(ctx, {
      expectedLength: 9,
      hasMasteredMistakes: true,
      settingsLayout: "v8-bank-only",
    });
  },
} as const satisfies ProgressFormatDecoder;
