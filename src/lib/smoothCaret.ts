import type { Action } from "svelte/action";

export interface SpringConfig {
  response: number;
  damping: number;
}

export interface SpringState {
  value: number;
  velocity: number;
  target: number;
}

/** Liquid 水平弹簧参数（带约 2.8% 轻微过冲）与垂直/尺寸/弹入参数，参考 wheresryan.sh/defaults/caret。 */
export const LIQUID_X: SpringConfig = { response: 0.16, damping: 0.75 };
export const GLIDE_Y: SpringConfig = { response: 0.16, damping: 0.95 };
export const CARET_SIZE: SpringConfig = { response: 0.2, damping: 0.9 };
export const CARET_POP: SpringConfig = { response: 0.36, damping: 0.6 };

const MAX_DT = 0.05;
const VALUE_EPS = 0.05;
const VELOCITY_EPS = 0.5;
const POP_START_SCALE = 0.35;
const CARET_BASE_WIDTH = 2;
const LIQUID_TAIL_FACTOR = 0.012;
const LIQUID_TAIL_MAX = 16;
const LIQUID_TAIL_EPS = 0.1;

/** 根据水平速度计算 Liquid 模式拖尾长度（模拟 60 Hz 约 3/4 帧的动态模糊）。 */
export function computeLiquidTail(velocity: number): number {
  const tail = Math.min(
    LIQUID_TAIL_FACTOR * Math.abs(velocity),
    LIQUID_TAIL_MAX,
  );
  return tail < LIQUID_TAIL_EPS ? 0 : tail;
}

const DEFAULT_CARET_COLOR =
  "color-mix(in oklab, var(--foreground) 40%, transparent)";

const TONE_COLOR_MAP: Record<string, string> = {
  success: "var(--success)",
  warning: "var(--warning)",
  destructive: "var(--destructive)",
};

function resolveCaretTone(field: Element): string {
  return field.closest<HTMLElement>("[data-tone]")?.dataset.tone ?? "";
}

export function resolveCaretColor(
  field: Element,
  fallback = DEFAULT_CARET_COLOR,
): string {
  const tone = resolveCaretTone(field);
  return TONE_COLOR_MAP[tone] ?? fallback;
}

/**
 * 阻尼谐振子解析解：对任意 `dt` 无条件稳定，切回后台标签页也不会数值爆炸。
 */
export function stepSpring(
  state: SpringState,
  config: SpringConfig,
  rawDt: number,
): boolean {
  const dt = Math.min(Math.max(rawDt, 0), MAX_DT);
  const displacement = state.value - state.target;

  if (
    Math.abs(displacement) < VALUE_EPS &&
    Math.abs(state.velocity) < VELOCITY_EPS
  ) {
    state.value = state.target;
    state.velocity = 0;
    return true;
  }

  if (dt === 0) return false;

  const omega = (2 * Math.PI) / config.response;
  const zeta = config.damping;
  const v0 = state.velocity;

  let nextDisp: number;
  let nextVel: number;

  if (zeta < 1) {
    // 欠阻尼
    const omegaD = omega * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * omega * dt);
    const cos = Math.cos(omegaD * dt);
    const sin = Math.sin(omegaD * dt);
    const c2 = (v0 + zeta * omega * displacement) / omegaD;
    nextDisp = decay * (displacement * cos + c2 * sin);
    nextVel =
      decay *
      ((c2 * omegaD - zeta * omega * displacement) * cos -
        (displacement * omegaD + zeta * omega * c2) * sin);
  } else if (zeta === 1) {
    // 临界阻尼
    const decay = Math.exp(-omega * dt);
    const c2 = v0 + omega * displacement;
    nextDisp = decay * (displacement + c2 * dt);
    nextVel = decay * (c2 - omega * (displacement + c2 * dt));
  } else {
    // 过阻尼
    const root = Math.sqrt(zeta * zeta - 1);
    const r1 = -omega * (zeta - root);
    const r2 = -omega * (zeta + root);
    const c2 = (v0 - r1 * displacement) / (r2 - r1);
    const c1 = displacement - c2;
    const e1 = Math.exp(r1 * dt);
    const e2 = Math.exp(r2 * dt);
    nextDisp = c1 * e1 + c2 * e2;
    nextVel = c1 * r1 * e1 + c2 * r2 * e2;
  }

  state.value = state.target + nextDisp;
  state.velocity = nextVel;

  if (Math.abs(nextDisp) < VALUE_EPS && Math.abs(nextVel) < VELOCITY_EPS) {
    state.value = state.target;
    state.velocity = 0;
    return true;
  }

  return false;
}

const MIRROR_STYLE_PROPS = [
  "direction",
  "boxSizing",
  "width",
  "height",
  "overflowX",
  "overflowY",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "borderStyle",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "fontStyle",
  "fontVariant",
  "fontWeight",
  "fontStretch",
  "fontSize",
  "fontSizeAdjust",
  "lineHeight",
  "fontFamily",
  "textAlign",
  "textTransform",
  "textIndent",
  "textDecoration",
  "letterSpacing",
  "wordSpacing",
  "tabSize",
] as const;

const ELIGIBLE_INPUT_TYPES = new Set(["", "text", "search", "url", "tel"]);

export function isEligibleField(
  node: EventTarget | null,
): node is HTMLInputElement | HTMLTextAreaElement {
  if (node instanceof HTMLTextAreaElement) {
    return !node.disabled;
  }
  if (node instanceof HTMLInputElement) {
    if (node.disabled) return false;
    const type = (node.getAttribute("type") ?? "").toLowerCase();
    return ELIGIBLE_INPUT_TYPES.has(type);
  }
  return false;
}

interface CaretMetrics {
  x: number;
  y: number;
  height: number;
}

function measureCaretPosition(
  mirror: HTMLDivElement,
  field: HTMLInputElement | HTMLTextAreaElement,
  index: number,
): CaretMetrics {
  const style = getComputedStyle(field);
  const mStyle = mirror.style;

  for (const prop of MIRROR_STYLE_PROPS) {
    mStyle[prop] = style[prop];
  }

  mStyle.whiteSpace = field instanceof HTMLInputElement ? "pre" : "pre-wrap";
  mStyle.wordWrap = field instanceof HTMLInputElement ? "normal" : "break-word";
  mStyle.overflowWrap =
    field instanceof HTMLInputElement ? "normal" : "break-word";

  const marker = document.createElement("span");
  // word joiner：零宽且不会触发换行断点
  marker.textContent = "\u2060";

  const text = field.value;
  const clampedIndex = Math.max(0, Math.min(index, text.length));
  mirror.textContent = text.slice(0, clampedIndex);
  mirror.append(marker, text.slice(clampedIndex) || " ");

  const parsedLineHeight = Number.parseFloat(style.lineHeight);
  const parsedFontSize = Number.parseFloat(style.fontSize);
  const fallbackHeight = Number.isFinite(parsedLineHeight)
    ? parsedLineHeight
    : Number.isFinite(parsedFontSize)
      ? parsedFontSize * 1.2
      : 20;

  const x = marker.offsetLeft - field.scrollLeft;
  let y = marker.offsetTop - field.scrollTop;
  const height = marker.offsetHeight || fallbackHeight;

  // 单行 <input> 的内容会在 padding box 内垂直居中
  if (field instanceof HTMLInputElement) {
    const borderTop = Number.parseFloat(style.borderTopWidth) || 0;
    const borderBottom = Number.parseFloat(style.borderBottomWidth) || 0;
    const paddingTop = Number.parseFloat(style.paddingTop) || 0;
    const paddingBottom = Number.parseFloat(style.paddingBottom) || 0;
    const innerHeight =
      field.offsetHeight -
      borderTop -
      borderBottom -
      paddingTop -
      paddingBottom;
    if (innerHeight > height) {
      y += (innerHeight - height) / 2;
    }
  }

  return { x, y, height };
}

function getFieldOrigin(
  container: HTMLElement,
  field: HTMLInputElement | HTMLTextAreaElement,
): { ox: number; oy: number } {
  const cRect = container.getBoundingClientRect();
  const fRect = field.getBoundingClientRect();
  const cStyle = getComputedStyle(container);
  const borderLeft = Number.parseFloat(cStyle.borderLeftWidth) || 0;
  const borderTop = Number.parseFloat(cStyle.borderTopWidth) || 0;
  const scaleX =
    container.offsetWidth > 0 ? cRect.width / container.offsetWidth : 1;
  const scaleY =
    container.offsetHeight > 0 ? cRect.height / container.offsetHeight : 1;

  return {
    ox: (fRect.left - cRect.left) / scaleX - borderLeft + container.scrollLeft,
    oy: (fRect.top - cRect.top) / scaleY - borderTop + container.scrollTop,
  };
}

function createMediaQuery(query: string): MediaQueryList | null {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return null;
  }
  return window.matchMedia(query);
}

export interface SmoothCaretOptions {
  /** 默认光标颜色（未命中祖先 `data-tone` 时使用）；不传默认为 40% 前景色。 */
  color?: string;
}

/**
 * 在容器内为所有符合条件的 `<input>` / `<textarea>` 提供一个共享的 Liquid 光标：
 * - 隐藏原生光标，保留原生输入、选区、撤销与 IME 行为；
 * - 使用带轻微回弹的 `LIQUID_X` 弹簧与速度拖尾（模拟动态模糊）；
 * - 跨输入框切换（Tab / Enter）时平滑滑行并过渡高度；
 * - 默认使用 40% 不透明度前景色，若所在字段带 `data-tone`（如 `success` / `destructive` / `warning`）则自动跟随；
 * - 柔和闪烁，输入/点击/滚动期间重置保持常亮；
 * - 遵循 `prefers-reduced-motion: reduce` 与 `forced-colors: active`。
 */
export const smoothCaret: Action<
  HTMLElement,
  SmoothCaretOptions | undefined
> = (container, initialOptions) => {
  let options: SmoothCaretOptions = initialOptions ?? {};

  const prevContainerPosition = container.style.position;
  const computedPosition = getComputedStyle(container).position;
  if (!computedPosition || computedPosition === "static") {
    container.style.position = "relative";
  }

  const wrap = document.createElement("div");
  wrap.setAttribute("aria-hidden", "true");
  wrap.dataset.smoothCaret = "true";
  wrap.style.position = "absolute";
  wrap.style.left = "0";
  wrap.style.top = "0";
  wrap.style.width = "0";
  wrap.style.height = "0";
  wrap.style.pointerEvents = "none";
  wrap.style.opacity = "0";
  wrap.style.transition = "opacity 150ms ease";
  wrap.style.transform = "translate3d(0px, 0px, 0)";

  const bar = document.createElement("div");
  bar.style.position = "absolute";
  bar.style.left = "-1px";
  bar.style.top = "0";
  bar.style.width = "2px";
  bar.style.borderRadius = "1px";
  bar.style.willChange = "transform";
  bar.style.transformOrigin = "center center";
  wrap.append(bar);
  container.append(wrap);

  const mirror = document.createElement("div");
  mirror.setAttribute("aria-hidden", "true");
  mirror.style.position = "fixed";
  mirror.style.left = "-9999px";
  mirror.style.top = "0";
  mirror.style.visibility = "hidden";
  mirror.style.pointerEvents = "none";
  mirror.style.contain = "layout style";
  document.body.append(mirror);

  const blink =
    typeof bar.animate === "function"
      ? bar.animate(
          [
            { opacity: 1 },
            { opacity: 1, offset: 0.45, easing: "ease-in-out" },
            { opacity: 0, offset: 0.6 },
            { opacity: 0, offset: 0.9, easing: "ease-in-out" },
            { opacity: 1 },
          ],
          { duration: 1000, delay: 500, iterations: Infinity },
        )
      : null;

  const reducedMotionMq = createMediaQuery("(prefers-reduced-motion: reduce)");
  const forcedColorsMq = createMediaQuery("(forced-colors: active)");
  let reducedMotion = reducedMotionMq?.matches ?? false;
  let forcedColors = forcedColorsMq?.matches ?? false;

  let activeField: HTMLInputElement | HTMLTextAreaElement | null = null;
  let savedCaretColor: string | null = null;
  let currentColor = options.color ?? DEFAULT_CARET_COLOR;
  let lastKey = "";
  let visible = false;
  let rafId = 0;
  let lastFrameTime = 0;

  const x: SpringState = { value: 0, velocity: 0, target: 0 };
  const y: SpringState = { value: 0, velocity: 0, target: 0 };
  const h: SpringState = { value: 20, velocity: 0, target: 20 };
  const pop: SpringState = { value: 1, velocity: 0, target: 1 };

  function resetBlink(): void {
    if (blink) {
      blink.currentTime = 0;
    }
  }

  function applyPaint(tail: number, direction: number): void {
    if (tail <= 0) {
      bar.style.left = "-1px";
      bar.style.width = `${CARET_BASE_WIDTH}px`;
      bar.style.background = "";
      bar.style.backgroundColor = currentColor;
      return;
    }
    const width = CARET_BASE_WIDTH + tail;
    bar.style.left = direction >= 0 ? `${-1 - tail}px` : "-1px";
    bar.style.width = `${width}px`;
    bar.style.backgroundColor = "";
    const fadeDir = direction >= 0 ? "to right" : "to left";
    bar.style.background = `linear-gradient(${fadeDir}, transparent, ${currentColor} calc(100% - ${CARET_BASE_WIDTH}px), ${currentColor})`;
  }

  function applyTransform(velocity = 0): void {
    wrap.style.transform = `translate3d(${x.value}px, ${y.value}px, 0)`;
    bar.style.height = `${Math.max(0, h.value)}px`;
    bar.style.transform = pop.value === 1 ? "" : `scaleY(${pop.value})`;
    applyPaint(reducedMotion ? 0 : computeLiquidTail(velocity), velocity);
  }

  function hideCaret(): void {
    visible = false;
    wrap.style.opacity = "0";
  }

  function restoreNativeCaret(): void {
    if (activeField && savedCaretColor !== null) {
      activeField.style.caretColor = savedCaretColor;
    }
    savedCaretColor = null;
  }

  function applyCaretVisibilityAndNative(): void {
    if (!activeField) return;
    if (forcedColors) {
      restoreNativeCaret();
      hideCaret();
      return;
    }
    if (savedCaretColor === null) {
      savedCaretColor = activeField.style.caretColor;
    }
    activeField.style.caretColor = "transparent";
  }

  function stopLoop(): void {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function detachField(): void {
    stopLoop();
    restoreNativeCaret();
    activeField = null;
    lastKey = "";
    hideCaret();
  }

  function syncColor(field: HTMLInputElement | HTMLTextAreaElement): void {
    currentColor = resolveCaretColor(
      field,
      options.color ?? DEFAULT_CARET_COLOR,
    );
    applyPaint(reducedMotion ? 0 : computeLiquidTail(x.velocity), x.velocity);
  }

  function tick(now: number): void {
    rafId = 0;

    if (
      !activeField ||
      !activeField.isConnected ||
      activeField.disabled ||
      !container.contains(activeField) ||
      document.activeElement !== activeField
    ) {
      detachField();
      return;
    }

    if (forcedColors) {
      applyCaretVisibilityAndNative();
      return;
    }

    const start = activeField.selectionStart;
    const end = activeField.selectionEnd;

    if (start === null || end === null || start !== end) {
      hideCaret();
      lastKey = "";
      rafId = requestAnimationFrame(tick);
      return;
    }

    const { ox, oy } = getFieldOrigin(container, activeField);
    const tone = resolveCaretTone(activeField);
    const key = `${start}|${end}|${activeField.scrollLeft}|${activeField.scrollTop}|${activeField.clientWidth}|${ox}|${oy}|${activeField.value}|${tone}`;
    let springsDirty = false;

    if (key !== lastKey) {
      lastKey = key;
      syncColor(activeField);
      const metrics = measureCaretPosition(mirror, activeField, start);
      const tx = ox + metrics.x;
      const ty = oy + metrics.y;
      const th = metrics.height;

      if (!visible || reducedMotion) {
        x.value = tx;
        x.target = tx;
        x.velocity = 0;
        y.value = ty;
        y.target = ty;
        y.velocity = 0;
        h.value = th;
        h.target = th;
        h.velocity = 0;

        if (!visible && !reducedMotion) {
          pop.value = POP_START_SCALE;
          pop.velocity = 0;
          pop.target = 1;
          springsDirty = true;
        } else {
          pop.value = 1;
          pop.velocity = 0;
          pop.target = 1;
        }

        visible = true;
        wrap.style.opacity = "1";
      } else {
        x.target = tx;
        y.target = ty;
        h.target = th;
        springsDirty = true;
      }

      resetBlink();
      applyTransform();
    }

    if (lastFrameTime === 0) {
      lastFrameTime = now;
    }
    const dt = (now - lastFrameTime) / 1000;
    lastFrameTime = now;

    if (!reducedMotion && dt > 0) {
      const doneX = stepSpring(x, LIQUID_X, dt);
      const doneY = stepSpring(y, GLIDE_Y, dt);
      const doneH = stepSpring(h, CARET_SIZE, dt);
      const donePop = stepSpring(pop, CARET_POP, dt);
      if (!doneX || !doneY || !doneH || !donePop || springsDirty) {
        applyTransform(x.velocity);
      }
    }

    rafId = requestAnimationFrame(tick);
  }

  function startLoop(): void {
    if (rafId === 0 && activeField && !forcedColors) {
      lastFrameTime = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  }

  function onFocusIn(event: FocusEvent): void {
    const target = event.target;
    if (!isEligibleField(target) || !container.contains(target)) {
      return;
    }
    if (activeField && activeField !== target) {
      restoreNativeCaret();
    }
    activeField = target;
    lastKey = "";
    applyCaretVisibilityAndNative();
    syncColor(target);
    startLoop();
  }

  function onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (isEligibleField(next) && container.contains(next)) {
      // 焦点仍在容器内的另一个输入框：不中断滑行
      return;
    }
    detachField();
  }

  function onReducedMotionChange(event: MediaQueryListEvent): void {
    reducedMotion = event.matches;
    if (reducedMotion) {
      pop.value = 1;
      pop.velocity = 0;
      pop.target = 1;
      x.value = x.target;
      x.velocity = 0;
      y.value = y.target;
      y.velocity = 0;
      h.value = h.target;
      h.velocity = 0;
      applyTransform();
    }
  }

  function onForcedColorsChange(event: MediaQueryListEvent): void {
    forcedColors = event.matches;
    if (forcedColors) {
      stopLoop();
      restoreNativeCaret();
      hideCaret();
    } else if (activeField) {
      applyCaretVisibilityAndNative();
      lastKey = "";
      startLoop();
    }
  }

  container.addEventListener("focusin", onFocusIn);
  container.addEventListener("focusout", onFocusOut);
  reducedMotionMq?.addEventListener("change", onReducedMotionChange);
  forcedColorsMq?.addEventListener("change", onForcedColorsChange);

  // 挂载时如果已有输入框聚焦，立即接管
  if (
    isEligibleField(document.activeElement) &&
    container.contains(document.activeElement)
  ) {
    activeField = document.activeElement;
    applyCaretVisibilityAndNative();
    syncColor(activeField);
    startLoop();
  }

  return {
    update(nextOptions) {
      options = nextOptions ?? {};
      if (activeField) {
        syncColor(activeField);
      }
    },
    destroy() {
      detachField();
      container.removeEventListener("focusin", onFocusIn);
      container.removeEventListener("focusout", onFocusOut);
      reducedMotionMq?.removeEventListener("change", onReducedMotionChange);
      forcedColorsMq?.removeEventListener("change", onForcedColorsChange);
      blink?.cancel();
      wrap.remove();
      mirror.remove();
      if (
        container.style.position === "relative" &&
        prevContainerPosition === ""
      ) {
        container.style.position = prevContainerPosition;
      }
    },
  };
};
