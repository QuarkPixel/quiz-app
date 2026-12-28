import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SvelteSet } from "svelte/reactivity";
import { VirtualScroll } from "@/components/overview/list/useVirtualScroll.svelte";
import {
  COLLAPSED_ITEM_HEIGHT,
  estimateExpandedQuestionHeight,
  findQuestionTop,
  getVisibleRange,
} from "@/components/overview/list/layout";
import { OverviewFocusController } from "@/components/overview/useOverviewFocus.svelte";
import { OVERVIEW_CARD_HIGHLIGHT_MS } from "@/components/overview/constants";
import { EASE_EMPHASIZED } from "@/config/motion";
import type { QuestionGroup } from "@/components/overview/list/types";
import type { Question } from "@/types";

/**
 * 可控 ResizeObserver 桩：记录被观察的元素与回调，支持按节点精准触发尺寸变更。
 */
class MockResizeObserver {
  static instances = new Set<MockResizeObserver>();
  readonly targets = new Set<Element>();
  private readonly cb: ResizeObserverCallback;

  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
    MockResizeObserver.instances.add(this);
  }

  observe(target: Element): void {
    this.targets.add(target);
  }

  unobserve(target: Element): void {
    this.targets.delete(target);
  }

  disconnect(): void {
    this.targets.clear();
    MockResizeObserver.instances.delete(this);
  }

  static notify(target: Element, blockSize?: number): void {
    const entry = (blockSize !== undefined
      ? {
          target,
          borderBoxSize: [{ blockSize, inlineSize: 600 }],
        }
      : {
          target,
          borderBoxSize: [],
        }) as unknown as ResizeObserverEntry;
    const entries = [entry];
    for (const inst of MockResizeObserver.instances) {
      if (inst.targets.has(target)) {
        inst.cb(entries, inst as unknown as ResizeObserver);
      }
    }
  }
}

function makeQuestions(count: number): Question[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `q${i}`,
    type: "single",
    question: `第 ${i} 题`,
    options: [{ text: "A" }, { text: "B" }, { text: "C" }, { text: "D" }],
    answer: [0],
  }));
}

function makeGroups(questions: Question[]): QuestionGroup[] {
  return [
    { type: "single", items: questions.map((question) => ({ question })) },
  ];
}

function setElementBox(
  el: HTMLElement,
  dims: {
    offsetHeight?: number;
    clientWidth?: number;
    clientHeight?: number;
    scrollHeight?: number;
    rectTop?: number;
  },
): void {
  if (dims.offsetHeight !== undefined) {
    Object.defineProperty(el, "offsetHeight", {
      configurable: true,
      get: () => dims.offsetHeight!,
    });
  }
  if (dims.clientWidth !== undefined) {
    Object.defineProperty(el, "clientWidth", {
      configurable: true,
      get: () => dims.clientWidth!,
    });
  }
  if (dims.clientHeight !== undefined) {
    Object.defineProperty(el, "clientHeight", {
      configurable: true,
      get: () => dims.clientHeight!,
    });
  }
  if (dims.scrollHeight !== undefined) {
    Object.defineProperty(el, "scrollHeight", {
      configurable: true,
      get: () => dims.scrollHeight!,
    });
  }
  if (dims.rectTop !== undefined) {
    el.getBoundingClientRect = () =>
      ({
        top: dims.rectTop!,
        bottom: dims.rectTop! + (dims.offsetHeight ?? dims.clientHeight ?? 0),
        left: 0,
        right: dims.clientWidth ?? 600,
        width: dims.clientWidth ?? 600,
        height: dims.offsetHeight ?? dims.clientHeight ?? 0,
        x: 0,
        y: dims.rectTop!,
        toJSON: () => ({}),
      }) as DOMRect;
  }
}

function createScrollContainer(opts: {
  width?: number;
  height?: number;
  scrollHeight: () => number;
}) {
  const el = document.createElement("div");
  const scrollHistory: number[] = [];
  let scrollTopVal = 0;

  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => scrollTopVal,
    set: (v: number) => {
      scrollTopVal = v;
      scrollHistory.push(v);
    },
  });
  Object.defineProperty(el, "clientWidth", {
    configurable: true,
    get: () => opts.width ?? 640,
  });
  Object.defineProperty(el, "clientHeight", {
    configurable: true,
    get: () => opts.height ?? 400,
  });
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    get: () => opts.scrollHeight(),
  });
  el.getBoundingClientRect = () =>
    ({
      top: 0,
      bottom: opts.height ?? 400,
      left: 0,
      right: opts.width ?? 640,
      width: opts.width ?? 640,
      height: opts.height ?? 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;

  return { el, scrollHistory };
}

describe("VirtualScroll 控制器：定高收起 + 稀疏展开实时追踪 + 连续缓动跳转", () => {
  const originalRO = globalThis.ResizeObserver;
  const originalRAF = globalThis.requestAnimationFrame;
  let syntheticNow = 0;

  beforeEach(() => {
    syntheticNow = 0;
    MockResizeObserver.instances.clear();
    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver;
    // 每帧推进 40ms 合成时钟，既能完整跑完连续缓动插值又保持测试毫秒级完成
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
      setTimeout(() => {
        syntheticNow += 40;
        cb(syntheticNow);
      }, 0) as unknown as number) as typeof requestAnimationFrame;
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalRO;
    globalThis.requestAnimationFrame = originalRAF;
    vi.restoreAllMocks();
  });

  it("用首张挂载收起卡自动校准全局固定收起高度，所有未挂载收起卡精确等高", () => {
    const questions = makeQuestions(50);
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
    });

    expect(vs.layouts[0].questionHeights[0]).toBe(COLLAPSED_ITEM_HEIGHT);
    expect(vs.layouts[0].questionHeights[49]).toBe(COLLAPSED_ITEM_HEIGHT);

    const node = document.createElement("div");
    setElementBox(node, { offsetHeight: 104 });
    const action = vs.measureHeight(node, "q0");

    expect(vs.layouts[0].questionHeights[0]).toBe(104);
    expect(vs.layouts[0].questionHeights[49]).toBe(104);
    expect(vs.layouts[0].questionOffsets[10]).toBe(1040);

    action.destroy();
    vs.destroy();
  });

  it("展开卡片实时追踪 ResizeObserver 高度，卸载后保留展开高度，收起退场期间不提前塌陷且落定后归回定高", () => {
    const questions = makeQuestions(10);
    const expandedIds = new SvelteSet<string>();
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
      getExpandedIds: () => expandedIds,
    });

    const q1Node = document.createElement("div");
    let q1Height = 98;
    Object.defineProperty(q1Node, "offsetHeight", {
      configurable: true,
      get: () => q1Height,
    });
    const action = vs.measureHeight(q1Node, "q1");
    expect(vs.layouts[0].questionHeights[1]).toBe(98);
    expect(vs.layouts[0].questionOffsets[2]).toBe(196);

    // 1. 展开 q1，模拟 slide-in 动画逐帧长高：98 → 180 → 280
    expandedIds.add("q1");
    const body = document.createElement("div");
    body.setAttribute("data-preview-body", "");
    let bodyHeight = 82;
    Object.defineProperty(body, "offsetHeight", {
      configurable: true,
      get: () => bodyHeight,
    });
    q1Node.appendChild(body);

    q1Height = 180;
    MockResizeObserver.notify(q1Node);
    expect(vs.layouts[0].questionHeights[1]).toBe(180);
    expect(vs.layouts[0].questionOffsets[2]).toBe(98 + 180);

    q1Height = 280;
    bodyHeight = 182;
    MockResizeObserver.notify(q1Node);
    expect(vs.layouts[0].questionHeights[1]).toBe(280);
    expect(vs.layouts[0].questionOffsets[2]).toBe(98 + 280);

    // 2. 滚走导致 q1 卸载：仍在 expandedIds 中，布局无缝保留 280px
    action.destroy();
    expect(vs.layouts[0].questionHeights[1]).toBe(280);

    // 3. 重新挂载 q1 后触发收起（out:slide 正在播放，body 仍在 DOM 中）
    const action2 = vs.measureHeight(q1Node, "q1");
    expandedIds.delete("q1");
    expect(vs.layouts[0].questionHeights[1]).toBe(280);

    q1Height = 190;
    bodyHeight = 92;
    MockResizeObserver.notify(q1Node);
    expect(vs.layouts[0].questionHeights[1]).toBe(190);

    action2.destroy();
    expect(vs.layouts[0].questionHeights[1]).toBe(98);

    vs.destroy();
  });

  it("远距离跳转采用单段连续缓动滚动（无瞬移闪跳），目标进入缓冲挂载后实时收敛到精准居中位", async () => {
    const questions = makeQuestions(80);
    const expandedIds = new SvelteSet<string>();
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
      getExpandedIds: () => expandedIds,
    });

    const container = createScrollContainer({
      height: 400,
      scrollHeight: () => vs.layouts[0]?.questionsTotalHeight ?? 0,
    });
    vs.listEl = container.el;
    vs.viewportHeight = 400;

    const mountedActions = new Map<
      string,
      { destroy: () => void; node: HTMLElement }
    >();
    const syncVirtualWindow = () => {
      const range = getVisibleRange(
        vs.layouts[0],
        vs.scrollTop,
        vs.viewportHeight,
      );
      const keep = new Set<string>();
      if (range) {
        for (let i = range.start; i <= range.end; i++) {
          const id = `q${i}`;
          keep.add(id);
          if (!mountedActions.has(id)) {
            const node = document.createElement("div");
            const h = expandedIds.has(id) ? 280 : 100;
            setElementBox(node, { offsetHeight: h });
            const act = vs.measureHeight(node, id);
            mountedActions.set(id, { destroy: act.destroy, node });
          }
        }
      }
      for (const [id, entry] of mountedActions) {
        if (!keep.has(id)) {
          entry.destroy();
          mountedActions.delete(id);
        }
      }
    };

    // 顶部校准收起定高 100px，且预先展开 q2（实测 280px）
    syncVirtualWindow();
    expandedIds.add("q2");
    const q2Entry = mountedActions.get("q2")!;
    setElementBox(q2Entry.node, { offsetHeight: 280 });
    MockResizeObserver.notify(q2Entry.node);

    // 跳转 q50（自动展开）
    expandedIds.add("q50");
    expect(vs.layouts[0].questionHeights[50]).toBe(
      estimateExpandedQuestionHeight(questions[50], 100),
    );

    const baseRAF = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
      baseRAF((ts) => {
        syncVirtualWindow();
        cb(ts);
        syncVirtualWindow();
      })) as typeof requestAnimationFrame;

    await vs.performJump("q50", () => true);

    // 前面 50 道：49 道收起（49*100）+ 1 道展开 q2（280）= 5180
    // q50 实测展开高 280 → 居中 scrollTop = 5180 - 400/2 + 280/2 = 5120
    expect(findQuestionTop(vs.layouts, "q50", 400)).toBe(5120);
    expect(container.el.scrollTop).toBe(5120);
    expect(mountedActions.has("q50")).toBe(true);

    // 验证是单调递增的连续动画（不存在先瞬移再回跳 launchTop 的反向跳变）
    expect(container.scrollHistory.length).toBeGreaterThan(5);
    for (let i = 1; i < container.scrollHistory.length; i++) {
      expect(container.scrollHistory[i]).toBeGreaterThanOrEqual(
        container.scrollHistory[i - 1],
      );
    }

    for (const entry of mountedActions.values()) entry.destroy();
    vs.destroy();
  });

  it("曾以展开态缓存过的卡片，切回收起（如当前未作答题目）立即退回固定收起高度", () => {
    const questions = makeQuestions(10);
    const expandedIds = new SvelteSet<string>(["q3"]);
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
      getExpandedIds: () => expandedIds,
    });

    const q3Node = document.createElement("div");
    setElementBox(q3Node, { offsetHeight: 300 });
    const act = vs.measureHeight(q3Node, "q3");
    act.destroy();
    expect(vs.layouts[0].questionHeights[3]).toBe(300);

    expandedIds.delete("q3");
    expect(vs.layouts[0].questionHeights[3]).toBe(COLLAPSED_ITEM_HEIGHT);

    vs.destroy();
  });

  it("近距离已挂载卡片正在播放展开动画时，动画途中实时追踪展开后高度并同步落定居中", async () => {
    const questions = makeQuestions(10);
    const expandedIds = new SvelteSet<string>();
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
      getExpandedIds: () => expandedIds,
    });

    const container = createScrollContainer({
      height: 400,
      scrollHeight: () => vs.layouts[0]?.questionsTotalHeight ?? 0,
    });
    vs.listEl = container.el;
    vs.viewportHeight = 400;

    const nodes = new Map<string, HTMLElement>();
    const cleanups: Array<() => void> = [];
    for (let i = 0; i < 6; i++) {
      const node = document.createElement("div");
      setElementBox(node, { offsetHeight: 100 });
      cleanups.push(vs.measureHeight(node, `q${i}`).destroy);
      nodes.set(`q${i}`, node);
    }

    expandedIds.add("q3");
    const q3Node = nodes.get("q3")!;
    let q3H = 140;
    Object.defineProperty(q3Node, "offsetHeight", {
      configurable: true,
      get: () => q3H,
    });
    const body = document.createElement("div");
    body.setAttribute("data-preview-body", "");
    let animating = true;
    body.getAnimations = () => [
      { playState: animating ? "running" : "finished" } as Animation,
    ];
    q3Node.appendChild(body);
    MockResizeObserver.notify(q3Node);

    let frame = 0;
    const baseRAF = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
      baseRAF((ts) => {
        frame++;
        if (frame === 3) {
          q3H = 260;
          animating = false;
          MockResizeObserver.notify(q3Node);
        }
        cb(ts);
      })) as typeof requestAnimationFrame;

    await vs.performJump("q3", () => true);

    // q3: offset=300, 展开后 height=260 → centered = 300 - 200 + 130 = 230
    expect(container.el.scrollTop).toBe(230);

    cleanups.forEach((fn) => fn());
    vs.destroy();
  });

  it("动画进行中用户触发滚轮/触控操作时立即让出控制权，不与用户争抢 scrollTop", async () => {
    const questions = makeQuestions(80);
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
    });

    const container = createScrollContainer({
      height: 400,
      scrollHeight: () => vs.layouts[0]?.questionsTotalHeight ?? 0,
    });
    vs.listEl = container.el;
    vs.viewportHeight = 400;

    let frame = 0;
    const baseRAF = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
      baseRAF((ts) => {
        frame++;
        if (frame === 3) {
          container.el.dispatchEvent(new Event("wheel"));
        }
        cb(ts);
      })) as typeof requestAnimationFrame;

    await vs.performJump("q60", () => true);

    // 被用户提前打断，不会继续强行滚到终点（~5680）
    expect(container.el.scrollTop).toBeLessThan(5000);

    vs.destroy();
  });

  it("容器宽度变化或题目对象替换时自动使旧展开态缓存失效", () => {
    let questions = makeQuestions(5);
    const expandedIds = new SvelteSet<string>(["q1", "q2"]);
    const vs = new VirtualScroll({
      withHeaders: false,
      getExpandedIds: () => expandedIds,
    });
    vs.grouped = makeGroups(questions);

    let width = 640;
    const viewport = document.createElement("div");
    Object.defineProperty(viewport, "clientWidth", {
      configurable: true,
      get: () => width,
    });
    Object.defineProperty(viewport, "clientHeight", {
      configurable: true,
      get: () => 400,
    });
    const vpAct = vs.observeViewport(viewport);

    const q1Node = document.createElement("div");
    setElementBox(q1Node, { offsetHeight: 260 });
    vs.measureHeight(q1Node, "q1").destroy();

    const q2Node = document.createElement("div");
    setElementBox(q2Node, { offsetHeight: 310 });
    vs.measureHeight(q2Node, "q2").destroy();

    expect(vs.layouts[0].questionHeights[1]).toBe(260);
    expect(vs.layouts[0].questionHeights[2]).toBe(310);

    questions = questions.map((item) =>
      item.id === "q2" ? { ...item, question: "修改后的题干" } : item,
    );
    vs.grouped = makeGroups(questions);
    expect(vs.layouts[0].questionHeights[1]).toBe(260);
    expect(vs.layouts[0].questionHeights[2]).toBe(
      estimateExpandedQuestionHeight(questions[2]),
    );

    width = 360;
    MockResizeObserver.notify(viewport);
    expect(vs.layouts[0].questionHeights[1]).toBe(
      estimateExpandedQuestionHeight(questions[1]),
    );

    vpAct.destroy();
    vs.destroy();
  });

  it("正常滚动时上方展开卡变高会补偿 scrollTop，跳转动画期间暂停补偿以免互相干扰", async () => {
    const questions = makeQuestions(10);
    const expandedIds = new SvelteSet<string>(["q0"]);
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
      getExpandedIds: () => expandedIds,
    });

    const container = createScrollContainer({
      height: 400,
      scrollHeight: () => 2000,
    });
    vs.listEl = container.el;
    container.el.scrollTop = 300;
    vs.scrollTop = 300;

    const estimatedQ0 = estimateExpandedQuestionHeight(questions[0]);
    const aboveNode = document.createElement("div");
    let aboveH = estimatedQ0 + 50;
    Object.defineProperty(aboveNode, "offsetHeight", {
      configurable: true,
      get: () => aboveH,
    });
    setElementBox(aboveNode, { rectTop: -120 });

    const act = vs.measureHeight(aboveNode, "q0");
    expect(container.el.scrollTop).toBe(350);
    expect(vs.scrollTop).toBe(350);

    // 跳转动画期间（jumping = true）上方高度变化不触发额外锚点改写
    let frame = 0;
    const baseRAF = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
      baseRAF((ts) => {
        frame++;
        if (frame === 2) {
          aboveH = estimatedQ0 + 100;
          MockResizeObserver.notify(aboveNode);
        }
        cb(ts);
      })) as typeof requestAnimationFrame;

    await vs.performJump("q6", () => true);

    // 跳转结束后恢复正常上方锚点补偿
    container.el.scrollTop = 300;
    aboveH = estimatedQ0 + 140;
    MockResizeObserver.notify(aboveNode);
    expect(container.el.scrollTop).toBe(340);

    act.destroy();
    vs.destroy();
  });

  it("reducedMotion 开启时跳过缓动动画，直接即时到位", async () => {
    const questions = makeQuestions(60);
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
      reducedMotion: true,
    });

    const container = createScrollContainer({
      height: 400,
      scrollHeight: () => vs.layouts[0]?.questionsTotalHeight ?? 0,
    });
    vs.listEl = container.el;
    vs.viewportHeight = 400;

    const q40Node = document.createElement("div");
    setElementBox(q40Node, { offsetHeight: 100 });
    const act = vs.measureHeight(q40Node, "q40");

    await vs.performJump("q40", () => true);

    expect(container.scrollHistory.length).toBeLessThanOrEqual(2);
    expect(container.el.scrollTop).toBe(
      findQuestionTop(vs.layouts, "q40", 400),
    );

    act.destroy();
    vs.destroy();
  });

  it("优先采用 ResizeObserverEntry.borderBoxSize 亚像素高度，避免长列表累积整数舍入偏移", () => {
    const questions = makeQuestions(500);
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
    });

    const node = document.createElement("div");
    setElementBox(node, { offsetHeight: 99 });
    const act = vs.measureHeight(node, "q0");
    expect(vs.layouts[0].questionHeights[0]).toBe(99);

    MockResizeObserver.notify(node, 98.5);
    expect(vs.layouts[0].questionHeights[0]).toBe(98.5);
    expect(vs.layouts[0].questionHeights[499]).toBe(98.5);

    act.destroy();
    vs.destroy();
  });

  it("跳转落地按已挂载 DOM 几何反算真实坐标，并对弹窗缩放动画（scale）做归一化", async () => {
    const questions = makeQuestions(40);
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
      reducedMotion: true,
    });

    const container = createScrollContainer({
      height: 1000,
      scrollHeight: () => 5000,
    });
    const scale = 0.96;
    container.el.getBoundingClientRect = () =>
      ({
        top: 100,
        bottom: 100 + 1000 * scale,
        left: 0,
        right: 768 * scale,
        width: 768 * scale,
        height: 1000 * scale,
        x: 0,
        y: 100,
        toJSON: () => ({}),
      }) as DOMRect;
    vs.listEl = container.el;
    vs.viewportHeight = 1000;

    const q20Node = document.createElement("div");
    setElementBox(q20Node, { offsetHeight: 140 });
    q20Node.getBoundingClientRect = () =>
      ({
        top: 100 + (2200 - container.el.scrollTop) * scale,
        bottom: 100 + (2200 + 140 - container.el.scrollTop) * scale,
        left: 0,
        right: 700 * scale,
        width: 700 * scale,
        height: 140 * scale,
        x: 0,
        y: 100 + (2200 - container.el.scrollTop) * scale,
        toJSON: () => ({}),
      }) as DOMRect;

    const act = vs.measureHeight(q20Node, "q20");
    await vs.performJump("q20", () => true);

    expect(container.el.scrollTop).toBeCloseTo(1770, 5);

    act.destroy();
    vs.destroy();
  });

  it("嵌入统一滚动容器时：折算 effectiveScrollTop / effectiveViewportHeight 并扣减吸顶工具栏跳转", async () => {
    const questions = makeQuestions(60);
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
      reducedMotion: true,
    });

    vs.viewportHeight = 700;
    vs.listOffsetTop = 200; // 140px rail + 60px toolbar
    vs.stickyTopInset = 60;

    // 顶部未滚时：列表占视口下方 500px，局部滚动偏移为 0
    vs.scrollTop = 0;
    expect(vs.effectiveScrollTop).toBe(0);
    expect(vs.effectiveViewportHeight).toBe(500);

    // 滚至 140px（看板刚好收起、工具栏吸顶）：列表可见高扩至 640px，局部偏移仍为 0
    vs.scrollTop = 140;
    expect(vs.effectiveScrollTop).toBe(0);
    expect(vs.effectiveViewportHeight).toBe(640);

    // 继续下滚到 500px：局部偏移为 360px，可见高保持 640px
    vs.scrollTop = 500;
    expect(vs.effectiveScrollTop).toBe(360);
    expect(vs.effectiveViewportHeight).toBe(640);

    // 跳转目标按吸顶工具栏下方视口居中
    const container = createScrollContainer({
      height: 700,
      scrollHeight: () => 200 + 60 * COLLAPSED_ITEM_HEIGHT,
    });
    vs.listEl = container.el;

    await vs.performJump("q30", () => true);
    const expected = findQuestionTop(vs.layouts, "q30", 700, {
      listOffsetTop: 200,
      stickyTopInset: 60,
    });
    expect(expected).not.toBeNull();
    expect(container.el.scrollTop).toBe(expected);

    vs.destroy();
  });
});

describe("OverviewFocusController：双模式共享展开、跳转防剧透与高亮控制", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("普通题目跳转自动展开并短时高亮；当前未作答题目保持收起防剧透", async () => {
    vi.useFakeTimers();
    const onBeforeJump = vi.fn();
    const currentUnanswered = "q2";
    const focus = new OverviewFocusController({
      onBeforeJump,
      isCurrentUnanswered: (id) => id === currentUnanswered,
    });

    await focus.jumpTo("q1");
    expect(onBeforeJump).toHaveBeenCalledTimes(1);
    expect(focus.expandedIds.has("q1")).toBe(true);
    expect(focus.highlightedId).toBe("q1");
    expect(focus.jumpTargetId).toBe("q1");
    focus.onJumpHandled();
    expect(focus.jumpTargetId).toBeNull();

    focus.toggleExpand("q2");
    expect(focus.expandedIds.has("q2")).toBe(true);
    await focus.jumpTo("q2");
    expect(focus.expandedIds.has("q2")).toBe(false);
    expect(focus.highlightedId).toBe("q2");
    expect(focus.jumpTargetId).toBe("q2");

    vi.advanceTimersByTime(OVERVIEW_CARD_HIGHLIGHT_MS);
    expect(focus.highlightedId).toBeNull();

    focus.prune(["q1"]);
    expect(focus.expandedIds.has("q1")).toBe(false);

    focus.toggleExpand("q3");
    focus.reset();
    expect(focus.expandedIds.size).toBe(0);
    expect(focus.jumpTargetId).toBeNull();

    focus.destroy();
  });

  it("连续快速跳转时旧跳转被取消，不会覆盖最新 jumpTargetId", async () => {
    const focus = new OverviewFocusController({
      onBeforeJump: () => {},
      isCurrentUnanswered: () => false,
    });

    const p1 = focus.jumpTo("q1");
    const p2 = focus.jumpTo("q2");
    await Promise.all([p1, p2]);

    expect(focus.jumpTargetId).toBe("q2");
    expect(focus.highlightedId).toBe("q2");

    focus.destroy();
  });
});

describe("VirtualScroll 共享 ResizeObserver 与单一版本号优化", () => {
  const originalRO = globalThis.ResizeObserver;

  beforeEach(() => {
    MockResizeObserver.instances.clear();
    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalRO;
    MockResizeObserver.instances.clear();
  });

  it("所有已挂载行节点共用单一 ResizeObserver 实例，destroy 后彻底断开释放", () => {
    const questions = makeQuestions(12);
    const expandedIds = new SvelteSet<string>();
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
      getExpandedIds: () => expandedIds,
    });

    const nodes = questions.map((q) => {
      const el = document.createElement("div");
      setElementBox(el, { offsetHeight: 98 });
      return { id: q.id, el, action: vs.measureHeight(el, q.id) };
    });

    expect(MockResizeObserver.instances.size).toBe(1);
    const [ro] = [...MockResizeObserver.instances];
    expect(ro.targets.size).toBe(12);

    // 卸载单行只 unobserve 该节点，不销毁共用观察器
    nodes[0].action.destroy();
    expect(MockResizeObserver.instances.size).toBe(1);
    expect(ro.targets.size).toBe(11);

    // 展开 q1 后通过共用观察器精准更新目标行高度
    expandedIds.add("q1");
    setElementBox(nodes[1].el, { offsetHeight: 240 });
    MockResizeObserver.notify(nodes[1].el, 240);
    expect(vs.layouts[0].questionHeights[1]).toBe(240);
    expect(vs.layouts[0].questionOffsets[2]).toBe(98 + 240);

    // destroy 断开共用观察器并清空引用
    vs.destroy();
    expect(MockResizeObserver.instances.size).toBe(0);

    for (let i = 1; i < nodes.length; i++) nodes[i].action.destroy();
  });

  it("非跳转态的折叠/展开动画进行中跳过中间帧高度写入，落停后一次性更新最终高度", async () => {
    const questions = makeQuestions(6);
    const expandedIds = new SvelteSet<string>();
    const vs = new VirtualScroll({
      withHeaders: false,
      getGrouped: () => makeGroups(questions),
      getExpandedIds: () => expandedIds,
    });

    const node = document.createElement("div");
    let currentH = 98;
    Object.defineProperty(node, "offsetHeight", {
      configurable: true,
      get: () => currentH,
    });
    const act = vs.measureHeight(node, "q0");
    expect(vs.layouts[0].questionHeights[0]).toBe(98);

    expandedIds.add("q0");
    const initialExpandedEstimate = vs.layouts[0].questionHeights[0];

    let resolveAnim!: () => void;
    const finished = new Promise<void>((resolve) => {
      resolveAnim = resolve;
    });
    let running = true;
    const body = document.createElement("div");
    body.setAttribute("data-preview-body", "");
    body.getAnimations = () => [
      {
        get playState() {
          return running ? "running" : "finished";
        },
        finished,
      } as unknown as Animation,
    ];
    node.appendChild(body);

    // 动画中间帧：即使 ResizeObserver 连续回调，layouts 也不会被中间帧改写
    currentH = 140;
    MockResizeObserver.notify(node, 140);
    currentH = 180;
    MockResizeObserver.notify(node, 180);
    expect(vs.layouts[0].questionHeights[0]).toBe(initialExpandedEstimate);

    // 动画落停：一次性写入最终实测高度
    currentH = 260;
    running = false;
    resolveAnim();
    await Promise.resolve();
    await Promise.resolve();
    expect(vs.layouts[0].questionHeights[0]).toBe(260);
    expect(vs.layouts[0].questionOffsets[1]).toBe(260);

    act.destroy();
    vs.destroy();
  });
});

describe("EASE_EMPHASIZED 缓动曲线（cubic-bezier(0.42, 0, 0, 1)）", () => {
  it("端点精确为 0 / 1，起步柔和加速、中后段顺滑减速且全程严格单调递增", () => {
    expect(EASE_EMPHASIZED(0)).toBe(0);
    expect(EASE_EMPHASIZED(1)).toBe(1);
    // 起步有缓入，不突兀冲出
    expect(EASE_EMPHASIZED(0.1)).toBeGreaterThan(0);
    expect(EASE_EMPHASIZED(0.1)).toBeLessThan(0.05);
    // 中段迅速推进、后半程长减速尾段
    expect(EASE_EMPHASIZED(0.5)).toBeGreaterThan(0.75);
    expect(EASE_EMPHASIZED(0.8)).toBeGreaterThan(0.95);

    let prev = 0;
    for (let i = 1; i <= 20; i++) {
      const curr = EASE_EMPHASIZED(i / 20);
      expect(curr).toBeGreaterThan(prev);
      prev = curr;
    }
  });
});
