import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import ScrollFade from "@/components/shared/ScrollFade.svelte";
import { createRawSnippet } from "svelte";

const mounted: Array<() => void> = [];

function stubScrollMetrics(metrics: {
  scrollTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
  scrollLeft?: number;
  scrollWidth?: number;
  clientWidth?: number;
}) {
  const spies = [
    vi
      .spyOn(Element.prototype, "scrollTop", "get")
      .mockReturnValue(metrics.scrollTop ?? 0),
    vi
      .spyOn(Element.prototype, "scrollHeight", "get")
      .mockReturnValue(metrics.scrollHeight ?? 0),
    vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(metrics.clientHeight ?? 0),
    vi
      .spyOn(Element.prototype, "scrollLeft", "get")
      .mockReturnValue(metrics.scrollLeft ?? 0),
    vi
      .spyOn(Element.prototype, "scrollWidth", "get")
      .mockReturnValue(metrics.scrollWidth ?? 0),
    vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(metrics.clientWidth ?? 0),
  ];
  return () => spies.forEach((spy) => spy.mockRestore());
}

function renderScrollFade(props: {
  axis?: "x" | "y";
  fadeSize?: number;
  enabled?: boolean;
  fadeStart?: boolean;
  fadeEnd?: boolean;
  style?: string;
}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const children = createRawSnippet(() => ({
    render: () => "<div data-testid='inner'>content</div>",
  }));
  const app = mount(ScrollFade, {
    target: host,
    props: {
      ...props,
      children,
    },
  });
  flushSync();
  mounted.push(() => {
    void unmount(app);
    host.remove();
  });
  return host.querySelector<HTMLElement>("[data-scroll-fade-axis]")!;
}

afterEach(() => {
  while (mounted.length > 0) mounted.pop()?.();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("ScrollFade", () => {
  it("纵向溢出且在顶部时仅开启底部遮罩", () => {
    const restore = stubScrollMetrics({
      scrollTop: 0,
      clientHeight: 300,
      scrollHeight: 600,
    });
    try {
      const el = renderScrollFade({ axis: "y", fadeSize: 24 });
      expect(el.style.getPropertyValue("--scroll-fade-start")).toBe("0px");
      expect(el.style.getPropertyValue("--scroll-fade-end")).toBe("24px");
    } finally {
      restore();
    }
  });

  it("横向滚动到中间时两端遮罩都开启", () => {
    const restore = stubScrollMetrics({
      scrollLeft: 100,
      clientWidth: 300,
      scrollWidth: 800,
    });
    try {
      const el = renderScrollFade({ axis: "x", fadeSize: 28 });
      expect(el.style.getPropertyValue("--scroll-fade-start")).toBe("28px");
      expect(el.style.getPropertyValue("--scroll-fade-end")).toBe("28px");
    } finally {
      restore();
    }
  });

  it("enabled=false 时强制关闭两端遮罩", () => {
    const restore = stubScrollMetrics({
      scrollTop: 100,
      clientHeight: 300,
      scrollHeight: 800,
    });
    try {
      const el = renderScrollFade({ axis: "y", fadeSize: 24, enabled: false });
      expect(el.style.getPropertyValue("--scroll-fade-start")).toBe("0px");
      expect(el.style.getPropertyValue("--scroll-fade-end")).toBe("0px");
    } finally {
      restore();
    }
  });

  it("外层 style 与遮罩变量共存", () => {
    const restore = stubScrollMetrics({
      scrollLeft: 0,
      clientWidth: 300,
      scrollWidth: 800,
    });
    try {
      const el = renderScrollFade({
        axis: "x",
        fadeSize: 28,
        style: "height: 128px",
      });
      expect(el.style.height).toBe("128px");
      expect(el.style.getPropertyValue("--scroll-fade-start")).toBe("0px");
      expect(el.style.getPropertyValue("--scroll-fade-end")).toBe("28px");
    } finally {
      restore();
    }
  });

  it("fadeStart / fadeEnd 可独立关闭单侧遮罩", () => {
    const restore = stubScrollMetrics({
      scrollTop: 100,
      clientHeight: 300,
      scrollHeight: 800,
    });
    try {
      const el = renderScrollFade({
        axis: "y",
        fadeSize: 24,
        fadeStart: false,
      });
      expect(el.style.getPropertyValue("--scroll-fade-start")).toBe("0px");
      expect(el.style.getPropertyValue("--scroll-fade-end")).toBe("24px");
    } finally {
      restore();
    }
  });

  it("退场绝对定位子节点移除导致 scrollHeight 回落后，自动清除残留底部遮罩", async () => {
    let scrollHeight = 600;
    const spies = [
      vi.spyOn(Element.prototype, "scrollTop", "get").mockReturnValue(0),
      vi
        .spyOn(Element.prototype, "scrollHeight", "get")
        .mockImplementation(() => scrollHeight),
      vi
        .spyOn(HTMLElement.prototype, "clientHeight", "get")
        .mockReturnValue(300),
    ];
    try {
      const el = renderScrollFade({ axis: "y", fadeSize: 32 });
      expect(el.style.getPropertyValue("--scroll-fade-end")).toBe("32px");

      const inner = el.querySelector<HTMLElement>("[data-testid='inner']")!;
      const leaving = document.createElement("div");
      inner.appendChild(leaving);

      // 模拟 SwapFade 退场节点移除、scrollHeight 回落到不再溢出
      scrollHeight = 300;
      leaving.remove();

      // MutationObserver 在微任务里触发 scheduleSync，随后在下一帧执行 sync()
      await Promise.resolve();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      flushSync();

      expect(el.style.getPropertyValue("--scroll-fade-end")).toBe("0px");
      const viewport = el.firstElementChild as HTMLElement;
      expect(viewport.className).toContain("overscroll-y-none");
      expect(viewport.className).not.toContain("overscroll-y-contain");
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it("纵向容器始终锁定 overflow-x-hidden，并按是否可滚动切换 overscroll-y", () => {
    const restoreIdle = stubScrollMetrics({
      scrollTop: 0,
      clientHeight: 300,
      scrollHeight: 300,
    });
    try {
      const el = renderScrollFade({ axis: "y" });
      const viewport = el.firstElementChild as HTMLElement;
      expect(viewport.className).toContain("overflow-y-auto");
      expect(viewport.className).toContain("overflow-x-hidden");
      expect(viewport.className).toContain("overscroll-y-none");
      expect(viewport.className).not.toContain("overscroll-y-contain");
    } finally {
      restoreIdle();
    }

    const restoreScrollable = stubScrollMetrics({
      scrollTop: 0,
      clientHeight: 300,
      scrollHeight: 500,
    });
    try {
      const el = renderScrollFade({ axis: "y" });
      const viewport = el.firstElementChild as HTMLElement;
      expect(viewport.className).toContain("overflow-x-hidden");
      expect(viewport.className).toContain("overscroll-y-contain");
      expect(viewport.className).not.toContain("overscroll-y-none");
    } finally {
      restoreScrollable();
    }
  });

  it("横向容器始终锁定 overflow-y-hidden，并按是否可滚动切换 overscroll-x", () => {
    const restoreIdle = stubScrollMetrics({
      scrollLeft: 0,
      clientWidth: 300,
      scrollWidth: 300,
    });
    try {
      const el = renderScrollFade({ axis: "x" });
      const viewport = el.firstElementChild as HTMLElement;
      expect(viewport.className).toContain("overflow-x-auto");
      expect(viewport.className).toContain("overflow-y-hidden");
      expect(viewport.className).toContain("overscroll-x-none");
      expect(viewport.className).not.toContain("overscroll-x-contain");
    } finally {
      restoreIdle();
    }

    const restoreScrollable = stubScrollMetrics({
      scrollLeft: 0,
      clientWidth: 300,
      scrollWidth: 500,
    });
    try {
      const el = renderScrollFade({ axis: "x" });
      const viewport = el.firstElementChild as HTMLElement;
      expect(viewport.className).toContain("overflow-y-hidden");
      expect(viewport.className).toContain("overscroll-x-contain");
      expect(viewport.className).not.toContain("overscroll-x-none");
    } finally {
      restoreScrollable();
    }
  });
});
