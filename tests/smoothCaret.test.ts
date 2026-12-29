import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CARET_POP,
  GLIDE_Y,
  LIQUID_X,
  computeLiquidTail,
  isEligibleField,
  resolveCaretColor,
  smoothCaret,
  stepSpring,
  type SpringState,
} from "@/lib/smoothCaret";

function mockMatchMedia(matchesMap: Record<string, boolean>) {
  const listeners = new Map<string, Set<(e: MediaQueryListEvent) => void>>();

  const impl = vi.fn((query: string) => {
    let matches = matchesMap[query] ?? false;
    return {
      media: query,
      get matches() {
        return matches;
      },
      onchange: null,
      addEventListener: (
        _type: string,
        cb: (e: MediaQueryListEvent) => void,
      ) => {
        if (!listeners.has(query)) listeners.set(query, new Set());
        listeners.get(query)!.add(cb);
      },
      removeEventListener: (
        _type: string,
        cb: (e: MediaQueryListEvent) => void,
      ) => {
        listeners.get(query)?.delete(cb);
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    } as MediaQueryList;
  });

  const orig = window.matchMedia;
  window.matchMedia = impl;

  return {
    emit(query: string, matches: boolean) {
      matchesMap[query] = matches;
      for (const cb of listeners.get(query) ?? []) {
        cb({ matches, media: query } as MediaQueryListEvent);
      }
    },
    restore() {
      window.matchMedia = orig;
    },
  };
}

function withManualRaf(run: (step: (deltaMs?: number) => void) => void) {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  let queued: FrameRequestCallback | null = null;
  let now = performance.now();
  globalThis.requestAnimationFrame = (cb) => {
    queued = cb;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {
    queued = null;
  };
  try {
    run((deltaMs = 16) => {
      now += deltaMs;
      const cb = queued;
      queued = null;
      cb?.(now);
    });
  } finally {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
  }
}

describe("stepSpring", () => {
  it("LIQUID_X 弹簧存在轻微回弹过冲并稳定收敛到目标", () => {
    const state: SpringState = { value: 0, velocity: 0, target: 100 };
    let maxVal = 0;
    let settled = false;
    for (let i = 0; i < 90; i++) {
      settled = stepSpring(state, LIQUID_X, 1 / 60);
      if (state.value > maxVal) maxVal = state.value;
      if (settled) break;
    }
    expect(maxVal).toBeGreaterThan(100);
    expect(maxVal).toBeLessThan(105);
    expect(settled).toBe(true);
    expect(state.value).toBe(100);
    expect(state.velocity).toBe(0);
  });

  it("computeLiquidTail 按速度计算拖尾并在 16px 封顶", () => {
    expect(computeLiquidTail(0)).toBe(0);
    expect(computeLiquidTail(5)).toBe(0);
    expect(computeLiquidTail(500)).toBeCloseTo(6, 5);
    expect(computeLiquidTail(-500)).toBeCloseTo(6, 5);
    expect(computeLiquidTail(5000)).toBe(16);
    expect(computeLiquidTail(-5000)).toBe(16);
  });

  it("中途切换目标时保留当前速度（连续衔接）", () => {
    const state: SpringState = { value: 0, velocity: 0, target: 50 };
    stepSpring(state, GLIDE_Y, 1 / 60);
    expect(state.velocity).toBeGreaterThan(0);

    const prevVel = state.velocity;
    state.target = 100;
    stepSpring(state, GLIDE_Y, 1 / 60);
    expect(state.velocity).toBeGreaterThan(prevVel * 0.5);
    expect(state.value).toBeGreaterThan(0);
    expect(state.value).toBeLessThan(100);
  });

  it("临界阻尼与过阻尼分支均能稳定收敛", () => {
    const critical: SpringState = { value: 0, velocity: 0, target: 80 };
    for (let i = 0; i < 60; i++) {
      if (stepSpring(critical, { response: 0.15, damping: 1 }, 1 / 60)) break;
    }
    expect(critical.value).toBe(80);

    const overdamped: SpringState = { value: 0, velocity: 0, target: 80 };
    for (let i = 0; i < 120; i++) {
      if (stepSpring(overdamped, { response: 0.15, damping: 1.5 }, 1 / 60)) {
        break;
      }
    }
    expect(overdamped.value).toBe(80);
  });

  it("极大 dt（后台标签页恢复）被安全钳制且 CARET_POP 收敛到 1", () => {
    const pop: SpringState = { value: 0.35, velocity: 0, target: 1 };
    const settled = stepSpring(pop, CARET_POP, 5);
    expect(settled).toBe(false);
    expect(Number.isFinite(pop.value)).toBe(true);
    expect(pop.value).toBeGreaterThan(0.35);
    expect(pop.value).toBeLessThan(1.5);
  });
});

describe("isEligibleField", () => {
  it("接受 text / 缺省 type / search / url / tel 与 textarea", () => {
    const input = document.createElement("input");
    expect(isEligibleField(input)).toBe(true);

    for (const type of ["text", "search", "url", "tel"]) {
      const el = document.createElement("input");
      el.type = type;
      expect(isEligibleField(el)).toBe(true);
    }

    expect(isEligibleField(document.createElement("textarea"))).toBe(true);
  });

  it("拒绝 email / number / password / checkbox 与禁用控件", () => {
    for (const type of ["email", "number", "password", "checkbox"]) {
      const el = document.createElement("input");
      el.type = type;
      expect(isEligibleField(el)).toBe(false);
    }

    const disabledInput = document.createElement("input");
    disabledInput.disabled = true;
    expect(isEligibleField(disabledInput)).toBe(false);

    const disabledTextarea = document.createElement("textarea");
    disabledTextarea.disabled = true;
    expect(isEligibleField(disabledTextarea)).toBe(false);
  });
});

describe("smoothCaret action", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  function setup(matchesMap: Record<string, boolean> = {}) {
    const mq = mockMatchMedia(matchesMap);
    const container = document.createElement("div");
    const first = document.createElement("input");
    const second = document.createElement("input");
    first.value = "hello";
    second.value = "world";
    container.append(first, second);
    document.body.appendChild(container);

    const action = smoothCaret(container, undefined);
    const cleanup = () => {
      action?.destroy?.();
      container.remove();
      mq.restore();
    };
    cleanups.push(cleanup);

    return {
      container,
      first,
      second,
      mq,
      caret: () =>
        container.querySelector<HTMLElement>('[data-smooth-caret="true"]'),
      destroy: () => action?.destroy?.(),
    };
  }

  it("挂载光标覆盖层并标记 aria-hidden，销毁时完整清理", () => {
    const { container, caret, destroy } = setup();
    const el = caret();
    expect(el).not.toBeNull();
    expect(el?.getAttribute("aria-hidden")).toBe("true");
    expect(el?.style.pointerEvents).toBe("none");
    expect(el?.style.opacity).toBe("0");
    expect(container.style.position).toBe("relative");

    destroy();
    expect(caret()).toBeNull();
    expect(container.style.position).toBe("");
  });

  it("聚焦隐藏原生光标，失焦恢复并隐藏自定义光标", () => {
    const { first, caret } = setup();
    withManualRaf((step) => {
      first.focus();
      expect(first.style.caretColor).toBe("transparent");
      first.setSelectionRange(2, 2);
      step();
      expect(caret()?.style.opacity).toBe("1");

      first.blur();
      expect(first.style.caretColor).toBe("");
      expect(caret()?.style.opacity).toBe("0");
    });
  });

  it("跨输入框切换时共享同一光标元素，且前一个恢复原生 caretColor", () => {
    const { container, first, second } = setup();
    first.focus();
    expect(first.style.caretColor).toBe("transparent");

    first.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: second }),
    );
    second.focus();

    expect(
      container.querySelectorAll('[data-smooth-caret="true"]').length,
    ).toBe(1);
    expect(first.style.caretColor).toBe("");
    expect(second.style.caretColor).toBe("transparent");
  });

  it("forced-colors: active 下退回原生光标并隐藏自定义光标", () => {
    const { first, caret, mq } = setup({ "(forced-colors: active)": true });
    first.focus();
    expect(first.style.caretColor).toBe("");
    expect(caret()?.style.opacity).toBe("0");

    mq.emit("(forced-colors: active)", false);
    expect(first.style.caretColor).toBe("transparent");
  });

  it("focused 输入框变为 disabled（提交判题）时立即恢复并隐藏", () => {
    const { first, caret } = setup();
    withManualRaf((step) => {
      first.focus();
      first.setSelectionRange(1, 1);
      step();
      expect(caret()?.style.opacity).toBe("1");

      first.disabled = true;
      step();
      expect(first.style.caretColor).toBe("");
      expect(caret()?.style.opacity).toBe("0");
    });
  });

  it("默认光标色为 40% 前景色，并跟随祖先 data-tone 切换为绿色/红色/黄色", () => {
    const { first, caret } = setup();
    expect(resolveCaretColor(first)).toBe(
      "color-mix(in oklab, var(--foreground) 40%, transparent)",
    );

    withManualRaf((step) => {
      first.focus();
      first.setSelectionRange(0, 0);
      step();
      const bar = caret()?.firstElementChild as HTMLElement | null;

      first.dataset.tone = "destructive";
      expect(resolveCaretColor(first)).toBe("var(--destructive)");
      step();
      expect(bar?.style.backgroundColor).toBe("var(--destructive)");

      first.dataset.tone = "warning";
      expect(resolveCaretColor(first)).toBe("var(--warning)");
      step();
      expect(bar?.style.backgroundColor).toBe("var(--warning)");

      first.dataset.tone = "success";
      expect(resolveCaretColor(first)).toBe("var(--success)");
      step();
      expect(bar?.style.backgroundColor).toBe("var(--success)");

      delete first.dataset.tone;
      expect(resolveCaretColor(first)).toBe(
        "color-mix(in oklab, var(--foreground) 40%, transparent)",
      );
    });
  });

  it("prefers-reduced-motion: reduce 下直接跳位、无拖尾且不缩放弹入", () => {
    const { first, caret } = setup({
      "(prefers-reduced-motion: reduce)": true,
    });
    withManualRaf((step) => {
      first.focus();
      first.setSelectionRange(0, 0);
      step();
      const bar = caret()?.firstElementChild as HTMLElement | null;
      expect(bar?.style.transform).toBe("");
      expect(bar?.style.width).toBe("2px");
      expect(caret()?.style.opacity).toBe("1");
    });
  });
});
