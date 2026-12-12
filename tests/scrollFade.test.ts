import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import ScrollFade from "../src/components/shared/ScrollFade.svelte";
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
});
