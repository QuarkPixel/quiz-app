/**
 * v6：9 元刷题格式，设置数组插入前置全局字段导致按库设置偏移 +1。
 *
 * 协议特征：
 *   - 顶层 9 元数组，仅支持刷题模式；
 *   - `settings` 为 v6 旧布局（按库字段从 index 2 起，忽略前置全局字段）。
 */

import { decodeQuizCompact } from "./primitives";
import type { ProgressFormatDecoder } from "./types";

export const v6SettingsOffsetDecoder = {
  version: 6,
  id: "v6-settings-offset",
  description: "9 元刷题格式（v6 旧设置布局，按库设置索引从 index 2 起）",
  decode(ctx) {
    return decodeQuizCompact(ctx, {
      expectedLength: 9,
      hasMasteredMistakes: true,
      settingsLayout: "v6-legacy",
    });
  },
} as const satisfies ProgressFormatDecoder;
