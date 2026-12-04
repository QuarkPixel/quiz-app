import type { Component } from "svelte";

type LazyPhase<P extends Record<string, unknown>> =
  | { kind: "idle" }
  | { kind: "loading"; promise: Promise<void> }
  | { kind: "ready"; component: Component<P> };

/**
 * Svelte 组件按需加载器（显式三态：`idle` / `loading` / `ready`）。
 *
 * - 并发调用 `load()` 共用同一个 Promise，不会重复触发动态导入；
 * - 加载失败时自动退回 `idle`，允许用户下次点击重试；
 * - 实例可放在模块顶层缓存，同类视图 / 弹窗第二次打开时同步就绪。
 */
export class LazyComponent<P extends Record<string, unknown> = Record<string, never>> {
  private phase = $state<LazyPhase<P>>({ kind: "idle" });

  constructor(
    private readonly loader: () => Promise<{ default: Component<P> }>,
  ) {}

  get current(): Component<P> | null {
    return this.phase.kind === "ready" ? this.phase.component : null;
  }

  load(): Promise<void> {
    if (this.phase.kind === "ready") return Promise.resolve();
    if (this.phase.kind === "loading") return this.phase.promise;

    const promise = this.loader()
      .then((module) => {
        this.phase = { kind: "ready", component: module.default };
      })
      .catch((error) => {
        this.phase = { kind: "idle" };
        console.error("Failed to load lazy component:", error);
      });

    this.phase = { kind: "loading", promise };
    return promise;
  }
}
