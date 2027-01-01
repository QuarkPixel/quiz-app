import { backOut, cubicIn, cubicOut } from "svelte/easing";

/**
 * 求解与 CSS `cubic-bezier(x1, y1, x2, y2)` 完全一致的三次贝塞尔缓动函数。
 */
function cubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): (t: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;

  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const sampleX = (u: number) => ((ax * u + bx) * u + cx) * u;
  const sampleY = (u: number) => ((ay * u + by) * u + cy) * u;
  const sampleDX = (u: number) => (3 * ax * u + 2 * bx) * u + cx;

  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;

    // 牛顿迭代求解 B_x(u) = t，必要时回退二分保证收敛
    let u = t;
    for (let i = 0; i < 6; i++) {
      const err = sampleX(u) - t;
      if (Math.abs(err) < 1e-6) return sampleY(u);
      const d = sampleDX(u);
      if (Math.abs(d) < 1e-6) break;
      u -= err / d;
    }

    let lo = 0;
    let hi = 1;
    u = t;
    for (let i = 0; i < 12; i++) {
      const x = sampleX(u);
      if (Math.abs(x - t) < 1e-6) break;
      if (x < t) lo = u;
      else hi = u;
      u = (lo + hi) * 0.5;
    }
    return sampleY(u);
  };
}

/**
 * 全应用统一缓动模板（与 `src/app.css` 中的 `--ease-*` 一一对应）。
 *
 *   - `EASE_EMPHASIZED` ↔ `--ease-emphasized` (cubic-bezier(0.42, 0, 0, 1))：布局位移 / 空间滚动
 *   - `EASE_OUT`        ↔ `--ease-out`        (cubic-bezier(0.215, 0.61, 0.355, 1))：常规进场 / 展开 / 换屏
 *   - `EASE_IN`         ↔ `--ease-in`         (cubic-bezier(0.55, 0.055, 0.675, 0.19))：退场 / 延迟淡出
 *   - `EASE_SPRING`     ↔ `--ease-spring`     (cubic-bezier(0.32, 1.3, 0.41, 1))：带过冲的弹性强调
 */
export const EASE_EMPHASIZED = cubicBezier(0.42, 0, 0, 1);
/** 与 `EASE_EMPHASIZED` / `src/app.css` `--ease-emphasized` 对应的 CSS 曲线字符串（供 WAAPI `element.animate` 使用）。 */
export const EASE_EMPHASIZED_CSS = "cubic-bezier(0.42, 0, 0, 1)";
export const EASE_OUT = cubicOut;
export const EASE_IN = cubicIn;
export const EASE_SPRING = backOut;

/** 活动池 / 本轮题目列表项的 flip / in 动画时长（毫秒）。 */
export const POOL_ITEM_FLIP_DURATION_MS = 420;

/** 活动池 / 本轮题目列表项的 out 动画时长（毫秒）。 */
export const POOL_ITEM_OUT_DURATION_MS = 260;
