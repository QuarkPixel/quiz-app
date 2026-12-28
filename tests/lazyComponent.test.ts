import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Component } from "svelte";
import { LazyComponent } from "@/lib/lazyComponent.svelte";

const FakeComponent = (() => null) as unknown as Component<
  Record<string, never>
>;

describe("LazyComponent 状态机", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("慢网超过 slowDelayMs 才暴露 isSlowLoading，完成后归零并缓存组件", async () => {
    let resolveLoad!: (mod: {
      default: Component<Record<string, never>>;
    }) => void;
    const loader = new LazyComponent<Record<string, never>>(
      () =>
        new Promise<{ default: Component<Record<string, never>> }>(
          (resolve) => {
            resolveLoad = resolve;
          },
        ),
      { slowDelayMs: 180 },
    );

    expect(loader.status).toBe("idle");
    expect(loader.isSlowLoading).toBe(false);

    const promise = loader.load();
    expect(loader.status).toBe("loading");
    expect(loader.isSlowLoading).toBe(false);

    vi.advanceTimersByTime(179);
    expect(loader.isSlowLoading).toBe(false);

    vi.advanceTimersByTime(1);
    expect(loader.isSlowLoading).toBe(true);

    resolveLoad({ default: FakeComponent });
    await promise;

    expect(loader.status).toBe("ready");
    expect(loader.isSlowLoading).toBe(false);
    expect(loader.current).toBe(FakeComponent);
    expect(loader.error).toBeNull();
  });

  it("加载失败进入 error 态并触发 onError，再次调用 load() 可重试成功", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onError = vi.fn();
    let attempt = 0;

    const loader = new LazyComponent(
      async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("network down");
        return { default: FakeComponent };
      },
      { slowDelayMs: 180, onError },
    );

    await loader.load();
    expect(loader.status).toBe("error");
    expect(loader.error).toBeTruthy();
    expect(onError).toHaveBeenCalledOnce();

    await loader.load();
    expect(loader.status).toBe("ready");
    expect(loader.current).toBe(FakeComponent);
    expect(loader.error).toBeNull();
  });

  it("loader 同步抛错时不泄漏 slowTimer，进入 error 态且再次调用 load() 可重试", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onError = vi.fn();
    let attempt = 0;

    const loader = new LazyComponent(
      () => {
        attempt += 1;
        if (attempt === 1) throw new Error("sync boom");
        return Promise.resolve({ default: FakeComponent });
      },
      { slowDelayMs: 180, onError },
    );

    await loader.load();
    expect(loader.status).toBe("error");
    expect(loader.isSlowLoading).toBe(false);
    expect(loader.error).toBeTruthy();
    expect(onError).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(500);
    expect(loader.status).toBe("error");
    expect(loader.isSlowLoading).toBe(false);

    await loader.load();
    expect(loader.status).toBe("ready");
    expect(loader.current).toBe(FakeComponent);
    expect(loader.error).toBeNull();
  });
});
