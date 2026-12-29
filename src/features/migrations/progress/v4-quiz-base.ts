/**
 * v4：8 元刷题基础格式。
 *
 * 协议特征：
 *   - 顶层 8 元数组（不含 `masteredMistakesBitmapHex`），仅支持刷题模式；
 *   - `settings` 为 v4–v5 旧布局（index 0 为历史全局字段，按库字段从 index 1 起）。
 */

import { decodeQuizCompact } from "./primitives";
import type { ProgressFormatDecoder } from "./types";

export const v4QuizBaseDecoder = {
  version: 4,
  id: "v4-quiz-base",
  description: "8 元刷题基础格式（无已掌握错误位图，v4–v5 旧设置布局）",
  decode(ctx) {
    return decodeQuizCompact(ctx, {
      expectedLength: 8,
      hasMasteredMistakes: false,
      settingsLayout: "v4-v5-legacy",
    });
  },
} as const satisfies ProgressFormatDecoder;
