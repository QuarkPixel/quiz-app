/**
 * v5：9 元刷题格式，新增已掌握错误位图 `masteredMistakesBitmapHex`。
 *
 * 协议特征：
 *   - 顶层扩展为 9 元数组（第 9 项记录已掌握题目在掌握前是否答错），仅支持刷题模式；
 *   - `settings` 沿用 v4–v5 旧布局（按库字段从 index 1 起）。
 */

import { decodeQuizCompact } from "./primitives";
import type { ProgressFormatDecoder } from "./types";

export const v5MasteredMistakesDecoder = {
  version: 5,
  id: "v5-mastered-mistakes",
  description: "9 元刷题格式（新增已掌握错误位图，沿用 v4–v5 旧设置布局）",
  decode(ctx) {
    return decodeQuizCompact(ctx, {
      expectedLength: 9,
      hasMasteredMistakes: true,
      settingsLayout: "v4-v5-legacy",
    });
  },
} as const satisfies ProgressFormatDecoder;
