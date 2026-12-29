/**
 * v7：9 元刷题格式，在旧设置数组末尾新增 `notifyNewQuestionInPool`。
 *
 * 协议特征：
 *   - 顶层 9 元数组，仅支持刷题模式；
 *   - `settings` 为 v7 旧布局（按库字段从 index 2 起，index 7 为 `notifyNewQuestionInPool`，忽略其余全局字段）。
 */

import { decodeQuizCompact } from "./primitives";
import type { ProgressFormatDecoder } from "./types";

export const v7NotifyNewQuestionDecoder = {
  version: 7,
  id: "v7-notify-new-question",
  description: "9 元刷题格式（v7 旧设置布局，新增 notifyNewQuestionInPool）",
  decode(ctx) {
    return decodeQuizCompact(ctx, {
      expectedLength: 9,
      hasMasteredMistakes: true,
      settingsLayout: "v7-legacy",
    });
  },
} as const satisfies ProgressFormatDecoder;
