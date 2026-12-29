import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, tick, unmount, type Component } from "svelte";
import { LazyComponent } from "@/lib/lazyComponent.svelte";
import { appSound } from "@/sound";
import LazyDialogHarness from "./harnesses/LazyDialogHarness.svelte";
import LazyDialogChild from "./harnesses/LazyDialogChild.svelte";

type Harness = {
  setOpen: (next: boolean) => void;
};

let app: ReturnType<typeof mount> | null = null;
let target: HTMLElement | null = null;

function render(props: {
  loader: LazyComponent<{ label?: string }>;
  title?: string;
  variant?: "panel" | "wide" | "compact";
  initialOpen?: boolean;
  childLabel?: string;
  skipOpenSound?: () => boolean;
}): Harness {
  target = document.createElement("div");
  document.body.appendChild(target);
  app = mount(LazyDialogHarness, { target, props });
  flushSync();
  return app as unknown as Harness;
}

async function settle(): Promise<void> {
  flushSync();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await tick();
  flushSync();
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

afterEach(async () => {
  if (app) await unmount(app);
  app = null;
  flushSync();
  target?.remove();
  target = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("LazyDialog 常驻外壳与按需内容加载", () => {
  it("远程模块尚未加载完时，点击打开立即弹出窗口、播放音效并显示「正在加载内容」", async () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    let resolveChunk!: (mod: {
      default: Component<{ label?: string }>;
    }) => void;
    const loader = new LazyComponent<{ label?: string }>(
      () =>
        new Promise((resolve) => {
          resolveChunk = resolve;
        }),
    );

    const harness = render({
      loader,
      title: "全局设置",
      childLabel: "全局设置正文",
    });
    expect(dialog()).toBeNull();

    harness.setOpen(true);
    flushSync();

    // 1. 模块还在加载中：弹窗、标题、加载提示与打开音效均已同步到位
    const el = dialog();
    expect(el).not.toBeNull();
    expect(el?.textContent).toContain("全局设置");
    expect(el?.textContent).toContain("正在加载内容");
    expect(el?.querySelector("[data-dialog-child]")).toBeNull();
    expect(play).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledWith("dialog-open");

    // 2. 模块到达后替换为真实内容，不再重复播放 dialog-open
    resolveChunk({ default: LazyDialogChild });
    await tick();
    flushSync();

    expect(el?.textContent).not.toContain("正在加载内容");
    expect(el?.querySelector("[data-dialog-child]")?.textContent).toBe(
      "全局设置正文",
    );
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("模块加载失败时框内展示错误与重试按钮，点击重试后正常呈现内容", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(appSound, "play").mockReturnValue(false);

    let attempts = 0;
    const loader = new LazyComponent<{ label?: string }>(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("network down");
      return { default: LazyDialogChild };
    });

    const harness = render({ loader, title: "总览", variant: "wide" });
    harness.setOpen(true);
    flushSync();

    await vi.waitFor(() => {
      expect(dialog()?.querySelector('[role="alert"]')).not.toBeNull();
    });
    expect(dialog()?.textContent).toContain("重试");

    const retryBtn = Array.from(
      dialog()?.querySelectorAll("button") ?? [],
    ).find((btn) => btn.textContent?.includes("重试"));
    expect(retryBtn).toBeDefined();
    retryBtn!.click();

    await vi.waitFor(() => {
      expect(dialog()?.querySelector("[data-dialog-child]")).not.toBeNull();
    });
    expect(dialog()?.textContent).toContain("已加载内容");
  });

  it("二次打开已缓存模块时首帧直接渲染内容，且 skipOpenSound 正常生效", async () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    const loader = new LazyComponent<{ label?: string }>(async () => ({
      default: LazyDialogChild,
    }));
    await loader.load();

    let skip = true;
    const harness = render({
      loader,
      title: "总览",
      variant: "wide",
      skipOpenSound: () => skip,
    });

    harness.setOpen(true);
    flushSync();

    expect(dialog()?.textContent).not.toContain("正在加载内容");
    expect(dialog()?.querySelector("[data-dialog-child]")).not.toBeNull();
    expect(play).not.toHaveBeenCalledWith("dialog-open");

    harness.setOpen(false);
    await settle();
    expect(play).toHaveBeenCalledWith("dialog-close");
  });

  it("compact 形态的内容容器保留 gap-4 以维持正文与 Dialog.Footer 的间距", async () => {
    vi.spyOn(appSound, "play").mockReturnValue(false);
    const loader = new LazyComponent<{ label?: string }>(async () => ({
      default: LazyDialogChild,
    }));
    await loader.load();

    const harness = render({
      loader,
      title: "题库冲突",
      variant: "compact",
    });

    harness.setOpen(true);
    flushSync();

    const child = dialog()?.querySelector("[data-dialog-child]");
    expect(child?.parentElement?.classList.contains("gap-4")).toBe(true);
  });
});
