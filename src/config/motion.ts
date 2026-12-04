import { backOut, cubicIn, cubicOut } from "svelte/easing";

/**
 * 全应用统一缓动模板（与 `src/app.css` 中的 `--ease-*` 一一对应）。
 *
 *   - `EASE_OUT`    ↔ `--ease-out`    (cubic-bezier(0.215, 0.61, 0.355, 1))：常规进场 / 展开 / 换屏
 *   - `EASE_IN`     ↔ `--ease-in`     (cubic-bezier(0.55, 0.055, 0.675, 0.19))：退场 / 延迟淡出
 *   - `EASE_SPRING` ↔ `--ease-spring` (cubic-bezier(0.32, 1.3, 0.41, 1))：带过冲的弹性强调
 *
 * 布局与空间位移（`--ease-emphasized`: cubic-bezier(0.42, 0, 0, 1)）以 CSS 过渡为主，
 * 直接通过 Tailwind `ease-emphasized` 或 `var(--ease-emphasized)` 引用。
 */
export const EASE_OUT = cubicOut;
export const EASE_IN = cubicIn;
export const EASE_SPRING = backOut;
