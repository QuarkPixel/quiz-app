/** 跨模块共用的 UI 计时常量 */

/**
 * 「复制题目」反馈（按钮变色 / 快捷键 toast）回到 idle 的延迟（毫秒）。
 *
 * `ProgressSessionBase` 与 `QuestionCopyStatusStore` 共用这一个值。
 */
export const COPY_STATUS_RESET_MS = 1800;

/**
 * 「换一屏」的时长（毫秒）：换题、换题库、记忆模式进出学习 / 复习。
 *
 * 缓动统一走 `cubicOut`（见 `@/lib/transitions/swap`），
 * `App.svelte`、`MemoryView.svelte`、`SwapFade.svelte` 与 `swap.ts` 共用。
 */
export const SWAP_MS = 200;
