/**
 * 进度导入/导出版本化解码框架的类型定义。
 *
 * 每个历史格式版本独立成一个文件（`v<N>-<slug>.ts`），在
 * `src/features/migrations/progress/index.ts` 中按版本号严格连续递增登记，
 * 由 `decodeProgressCompact()` 根据 payload 头部版本号分发到对应解码器。
 */

import type { BankMode, StoredState } from "@/types";

/**
 * 进度编解码只依赖题目的 id，因此刷题模式（Question）与记忆模式
 * （MemoryQuestion）的题目都可以直接传入。
 */
export interface ProgressQuestion {
  id: string;
}

export interface ImportProgressOptions {
  /** 是否严格校验前缀内容哈希（右键「导入进度」时开启，防止把其他题库的进度导错库） */
  verifyHash?: boolean;
  /** 期望的题库模式；不匹配时直接拒绝，防止跨模式导入进度 */
  expectedMode?: BankMode;
}

/** 传给各版本解码器的已解压紧凑数组与校验上下文。 */
export interface ProgressDecodeContext {
  /** 已解压并完成 JSON 解析的顶层紧凑数组（`compact[0]` 为版本号）。 */
  readonly compact: readonly unknown[];
  /** 当前题库按顺序排列的题目 id 列表。 */
  readonly questionIds: readonly string[];
  /** 期望的题库模式；不匹配时抛出中文错误阻止跨模式导入。 */
  readonly expectedMode?: BankMode;
}

/** 单个历史进度格式版本的解码器契约。 */
export interface ProgressFormatDecoder {
  /** 严格连续递增的正整数格式版本号（4, 5, ..., N），不可跳过或重复。 */
  readonly version: number;
  /** 机器可读的稳定标识（用于日志与诊断）。 */
  readonly id: string;
  /** 简短说明该格式版本相对上一版本的协议差异。 */
  readonly description: string;
  /** 将该版本的紧凑数组解码并校验为 `StoredState`。 */
  decode(ctx: ProgressDecodeContext): StoredState;
}
