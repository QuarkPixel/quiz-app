import type { Component } from "svelte";

export type LazyPhase<P extends Record<string, unknown>> =
  | { kind: "idle" }
  | { kind: "loading"; promise: Promise<void>; slow: boolean }
  | { kind: "ready"; component: Component<P> }
  | { kind: "error"; message: string };

export interface LazyComponentOptions {
  /** 超过该时长仍在加载才置 `isSlowLoading = true`，避免快网/本地缓存闪屏。 */
  slowDelayMs?: number;
  /** 动态导入失败时的回调（如弹窗类懒加载触发全局 Toast）。 */
  onError?: (message: string, error: unknown) => void;
}

const DEFAULT_SLOW_DELAY_MS = 180;
const DEFAULT_ERROR_MESSAGE = "界面模块加载失败，请检查网络后重试。";

/**
 * Svelte 组件按需加载器（显式四态：`idle` / `loading` / `ready` / `error`）。
 *
 * - 并发调用 `load()` 共用同一个 Promise，不会重复触发动态导入；
 * - 慢网加载超过 `slowDelayMs` 后 `isSlowLoading` 变真，视图可渲染轻量加载态；
 * - 加载失败时进入 `error` 态并回调 `onError`，再次调用 `load()` 可重试；
 * - 实例可放在模块顶层缓存，同类视图 / 弹窗第二次打开时同步就绪。
 */
export class LazyComponent<
  P extends Record<string, unknown> = Record<string, never>,
> {
  private phase = $state<LazyPhase<P>>({ kind: "idle" });
  private readonly slowDelayMs: number;
  private readonly onError?: (message: string, error: unknown) => void;

  constructor(
    private readonly loader: () => Promise<{ default: Component<P> }>,
    options: LazyComponentOptions = {},
  ) {
    this.slowDelayMs = options.slowDelayMs ?? DEFAULT_SLOW_DELAY_MS;
    this.onError = options.onError;
  }

  get current(): Component<P> | null {
    return this.phase.kind === "ready" ? this.phase.component : null;
  }

  get status(): LazyPhase<P>["kind"] {
    return this.phase.kind;
  }

  get isSlowLoading(): boolean {
    return this.phase.kind === "loading" && this.phase.slow;
  }

  get error(): string | null {
    return this.phase.kind === "error" ? this.phase.message : null;
  }

  load(): Promise<void> {
    if (this.phase.kind === "ready") return Promise.resolve();
    if (this.phase.kind === "loading") return this.phase.promise;

    let slowTimer: ReturnType<typeof setTimeout> | null = null;
    const clearTimer = () => {
      if (slowTimer !== null) {
        clearTimeout(slowTimer);
        slowTimer = null;
      }
    };

    const handleError = (error: unknown) => {
      clearTimer();
      const message = DEFAULT_ERROR_MESSAGE;
      this.phase = { kind: "error", message };
      console.error("Failed to load lazy component:", error);
      this.onError?.(message, error);
    };

    let loaderPromise: Promise<{ default: Component<P> }>;
    try {
      loaderPromise = this.loader();
    } catch (error) {
      handleError(error);
      return Promise.resolve();
    }

    if (this.slowDelayMs > 0) {
      slowTimer = setTimeout(() => {
        if (this.phase.kind === "loading" && !this.phase.slow) {
          this.phase = { ...this.phase, slow: true };
        }
      }, this.slowDelayMs);
    }

    const promise = loaderPromise
      .then((module) => {
        clearTimer();
        this.phase = { kind: "ready", component: module.default };
      })
      .catch(handleError);

    this.phase = {
      kind: "loading",
      promise,
      slow: this.slowDelayMs <= 0,
    };
    return promise;
  }
}
