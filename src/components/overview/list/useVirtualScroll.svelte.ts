import { prefersReducedMotion } from "$lib/utils";
import { EASE_EMPHASIZED } from "@/config/motion";
import type { Question } from "@/types";
import {
  buildFlatItems,
  buildSectionLayouts,
  buildSections,
  COLLAPSED_ITEM_HEIGHT,
  ESTIMATED_HEADER_HEIGHT,
  estimateExpandedQuestionHeight,
  findQuestionTop,
  STICKY_HEADER_TOP_PX,
  type ResolveHeight,
} from "./layout";
import type { FlatItem, QuestionGroup, Section, SectionLayout } from "./types";

const MIN_SCROLL_DURATION_MS = 320;
const MAX_SCROLL_DURATION_MS = 680;
const SETTLE_EXTRA_TIMEOUT_MS = 300;

const EMPTY_SET: ReadonlySet<string> = new Set();

function nextFrame(): Promise<number> {
  return new Promise((resolve) => requestAnimationFrame((ts) => resolve(ts)));
}

/** 按滚动距离对数映射动画时长：配合 `EASE_EMPHASIZED` 呈现柔和起步与细腻减速尾段。 */
function computeScrollDuration(distance: number): number {
  if (distance <= 0) return MIN_SCROLL_DURATION_MS;
  const ms = MIN_SCROLL_DURATION_MS + Math.log1p(distance / 180) * 70;
  return Math.min(MAX_SCROLL_DURATION_MS, Math.max(MIN_SCROLL_DURATION_MS, ms));
}

/**
 * 读取未受祖先 `scale` 缩放影响的精确布局高度：
 * 优先取 `ResizeObserverEntry.borderBoxSize`（保留亚像素精度），回退到 `offsetHeight`。
 */
function readLayoutHeight(
  node: HTMLElement,
  entry?: ResizeObserverEntry,
): number {
  const blockSize = entry?.borderBoxSize?.[0]?.blockSize;
  if (typeof blockSize === "number" && blockSize > 0) return blockSize;
  return node.offsetHeight;
}

function getSlideAnimations(node: HTMLElement): Animation[] {
  const body = node.querySelector<HTMLElement>("[data-preview-body]");
  if (!body || typeof body.getAnimations !== "function") return [];
  return body.getAnimations().filter((anim) => anim.playState === "running");
}

function isSlideAnimating(node: HTMLElement): boolean {
  return getSlideAnimations(node).length > 0;
}

function isClosingSlide(node: HTMLElement): boolean {
  const body = node.querySelector<HTMLElement>("[data-preview-body]");
  return body !== null && body.offsetHeight > 0;
}

export interface VirtualScrollOptions {
  /**
   * 是否给列表插题型分组头（默认 true，刷题模式）。
   * 记忆模式只有一种题型，传 false。构造时定死。
   */
  withHeaders?: boolean;
  /** 可选：直接响应式读取分组数据，避免经过 `$effect` 造成首帧空渲染。 */
  getGrouped?: () => QuestionGroup[];
  /** 可选：直接响应式读取已展开卡片集合，使布局与展开态同帧联动。 */
  getExpandedIds?: () => ReadonlySet<string>;
  /** 可选：覆写「减少动效」开关（主要供测试注入，默认取系统偏好）。 */
  reducedMotion?: boolean;
}

/**
 * 虚拟滚动控制器（定高收起态 + 稀疏展开增量 + 流式窗口 + 连续缓动跳转）。
 *
 * 高度模型：
 *   - **收起态卡片**：全列表统一为严格常量 `collapsedHeight`（由首张挂载收起卡实测校准，
 *     支持从整数粗校准升级为亚像素精校准），正常滚动收起卡片时零缓存写入、零布局重算；
 *   - **已展开 / 正在收起过渡的卡片**：仅对这些稀疏条目追踪 `ResizeObserver` 实时高度
 *     （`liveHeights` 覆盖动画期间的每一帧，`expandedHeights` 在卸载后保留展开态高度，
 *     按题目对象引用自动失效，容器宽度变化时清空重测）。
 *
 * 跳转定位：
 *   - 因为收起卡片严格等高且已展开卡片高度实时已知，起点到目标的坐标在出发前即高度精准；
 *   - 直接通过单段连续 `requestAnimationFrame` 缓出动画滚向目标，目标进入缓冲窗口挂载后
 *     在动画余程中实时按 DOM 几何平滑收敛到最终居中位，全程无闪跳、无二次停顿。
 */
export class VirtualScroll {
  grouped = $state.raw<QuestionGroup[]>([]);
  expandedIds = $state.raw<ReadonlySet<string>>(EMPTY_SET);
  listEl: HTMLElement | null = $state(null);
  scrollTop = $state(0);
  viewportHeight = $state(400);
  /** 列表区顶边在滚动容器内容坐标中的偏移量（嵌入统一滚动容器时为上方看板 + 工具栏高度）。 */
  listOffsetTop = $state(0);
  /** 滚动视口顶部吸顶工具栏的高度（用于计算可见区与跳转居中位）。 */
  stickyTopInset = $state(0);

  private readonly withHeaders: boolean;
  private readonly getGroupedProp?: () => QuestionGroup[];
  private readonly getExpandedIdsProp?: () => ReadonlySet<string>;
  private readonly reducedMotion: boolean;

  /** 当前已挂载包装节点（O(1) 查找）。 */
  private readonly mountedNodes = new Map<string, HTMLElement>();
  /** 仅记录高度不同于 `collapsedHeight` 的已挂载节点（展开态或 `out:slide` 退场中）。 */
  private readonly liveHeights = new Map<string, number>();
  /** 已测得的分组头真实高度。 */
  private readonly headerHeights = new Map<string, number>();
  /** 稀疏的已展开卡片真实高度缓存（卸载后仍可精确累加位置，题目对象替换时自动失效）。 */
  private readonly expandedHeights = new Map<
    string,
    { height: number; question: Question }
  >();
  /** 单一高度版本号：将 `layouts` 对高度表的 Svelte 依赖从 O(N) 按 key 订阅收敛为 O(1)。 */
  private heightVersion = $state(0);
  /** 所有已挂载行节点共用的单一 ResizeObserver 实例（避免每行创建/销毁独立观察器）。 */
  private nodeRo: ResizeObserver | null = null;
  private readonly observedNodeIds = new Map<Element, string>();
  /** 正在执行折叠动画且等待落停后统一补测的节点（避免每帧递增 heightVersion 引发二次重排与视口切片抖动）。 */
  private readonly pendingSettleNodes = new Set<HTMLElement>();
  /** 收起态统一固定高度（由首张收起卡实测校准，支持从整数粗校准升级为亚像素精校准）。 */
  private collapsedHeight = $state(COLLAPSED_ITEM_HEIGHT);
  private collapsedCalibration: "none" | "coarse" | "exact" = "none";

  private lastContainerWidth = 0;
  private jumping = false;

  readonly currentGrouped: QuestionGroup[];
  readonly currentExpandedIds: ReadonlySet<string>;
  private readonly expandedIdSnapshot: ReadonlySet<string>;
  readonly flatItems: FlatItem[];
  readonly questionById: Map<string, Question>;
  readonly sections: Section[];
  readonly layouts: SectionLayout[];
  /** 折算到列表局部坐标系后的可见顶部滚动偏移（供 `getVisibleRange` 使用）。 */
  readonly effectiveScrollTop: number;
  /** 折算到列表局部坐标系后的可见视口高度（扣除上方未滚出区域与吸顶工具栏）。 */
  readonly effectiveViewportHeight: number;

  /** 高度解析：稀疏实时高度 → 展开态缓存 → 定高收起常量/展开兜底估算（纯 Map/Set，零按 key 订阅）。 */
  resolveHeight: ResolveHeight = (id, fallback) => {
    const live = this.liveHeights.get(id);
    if (live !== undefined) return live;

    const q = this.questionById.get(id);
    if (!q) {
      return this.headerHeights.get(id) ?? fallback;
    }

    if (this.expandedIdSnapshot.has(id)) {
      const cached = this.expandedHeights.get(id);
      if (cached && cached.question === q) return cached.height;
      return fallback;
    }

    return this.collapsedHeight;
  };

  constructor(options: VirtualScrollOptions = {}) {
    this.withHeaders = options.withHeaders ?? true;
    this.getGroupedProp = options.getGrouped;
    this.getExpandedIdsProp = options.getExpandedIds;
    this.reducedMotion = options.reducedMotion ?? prefersReducedMotion;

    this.currentGrouped = $derived(
      this.getGroupedProp ? this.getGroupedProp() : this.grouped,
    );
    this.currentExpandedIds = $derived(
      this.getExpandedIdsProp ? this.getExpandedIdsProp() : this.expandedIds,
    );
    this.expandedIdSnapshot = $derived.by(() => {
      const ids = this.currentExpandedIds;
      // 一次迭代生成普通 Set 快照，避免在 buildSectionLayouts 内产生 O(N) 个按 key 信号订阅。
      return ids.size === 0 ? EMPTY_SET : new Set(ids);
    });
    this.flatItems = $derived<FlatItem[]>(
      buildFlatItems(this.currentGrouped, { withHeaders: this.withHeaders }),
    );
    this.questionById = $derived.by(() => {
      const map = new Map<string, Question>();
      for (const item of this.flatItems) {
        if (item.type === "question") map.set(item.id, item.question);
      }
      return map;
    });
    this.sections = $derived(buildSections(this.flatItems));
    this.layouts = $derived.by<SectionLayout[]>(() => {
      // 仅依赖单一 heightVersion + 普通快照集合，高度变化时 O(1) 触发重算。
      void this.heightVersion;
      const expanded = this.expandedIdSnapshot;
      return buildSectionLayouts(this.sections, this.resolveHeight, {
        expandedIds: expanded,
        collapsedHeight: this.collapsedHeight,
      });
    });
    this.effectiveScrollTop = $derived(
      Math.max(0, this.scrollTop + this.stickyTopInset - this.listOffsetTop),
    );
    this.effectiveViewportHeight = $derived(
      Math.max(
        0,
        this.viewportHeight -
          Math.max(this.stickyTopInset, this.listOffsetTop - this.scrollTop),
      ),
    );
  }

  private currentResolvedHeight(id: string): number {
    const q = this.questionById.get(id);
    const fallback = q
      ? this.currentExpandedIds.has(id)
        ? estimateExpandedQuestionHeight(q, this.collapsedHeight)
        : this.collapsedHeight
      : ESTIMATED_HEADER_HEIGHT;
    return this.resolveHeight(id, fallback);
  }

  /** 应用单个节点的实测高度（供挂载、ResizeObserver 与容器宽度重置共用）。 */
  private applyMeasuredHeight(
    id: string,
    h: number,
    node: HTMLElement,
    allowAnchor: boolean,
    exact = false,
    bumpVersion = true,
  ): boolean {
    const q = this.questionById.get(id);
    if (!q) {
      const prevH = this.headerHeights.get(id) ?? ESTIMATED_HEADER_HEIGHT;
      if (prevH !== h) {
        this.maybeAnchor(node, h - prevH, allowAnchor);
        this.headerHeights.set(id, h);
        if (bumpVersion) this.heightVersion++;
        return true;
      }
      return false;
    }

    const expanded = this.currentExpandedIds.has(id);
    const closing = !expanded && isClosingSlide(node);
    let changed = false;

    // 稳态收起卡：仅在顶部或跳转态校准全局收起定高（允许首帧 ResizeObserver 亚像素值覆写挂载时的整数粗值）
    if (!expanded && !closing) {
      const canCalibrate =
        this.collapsedCalibration === "none" ||
        (exact && this.collapsedCalibration === "coarse");
      if (
        canCalibrate &&
        ((this.listEl?.scrollTop ?? 0) === 0 || this.jumping)
      ) {
        this.collapsedCalibration = exact ? "exact" : "coarse";
        if (this.collapsedHeight !== h) {
          this.collapsedHeight = h;
          changed = true;
        }
      }

      const prevH = this.currentResolvedHeight(id);
      if (h === this.collapsedHeight) {
        if (this.liveHeights.delete(id)) {
          this.maybeAnchor(node, h - prevH, allowAnchor);
          changed = true;
        }
      } else if (this.liveHeights.get(id) !== h) {
        this.maybeAnchor(node, h - prevH, allowAnchor);
        this.liveHeights.set(id, h);
        changed = true;
      }
      if (changed && bumpVersion) this.heightVersion++;
      return changed;
    }

    // 展开态或正在收起过渡中：实时跟踪高度，保持后续分段总高同步平滑变化
    const prevH = this.currentResolvedHeight(id);
    if (this.liveHeights.get(id) !== h) {
      this.maybeAnchor(node, h - prevH, allowAnchor);
      this.liveHeights.set(id, h);
      changed = true;
    }

    if (expanded) {
      const prev = this.expandedHeights.get(id);
      if (!prev || prev.height !== h || prev.question !== q) {
        this.expandedHeights.set(id, { height: h, question: q });
      }
    }

    if (changed && bumpVersion) this.heightVersion++;
    return changed;
  }

  private maybeAnchor(
    node: HTMLElement,
    delta: number,
    allowAnchor: boolean,
  ): void {
    if (
      !allowAnchor ||
      this.jumping ||
      delta === 0 ||
      this.listEl === null ||
      this.listEl.scrollTop <= 0
    ) {
      return;
    }
    if (
      node.getBoundingClientRect().top <
      this.listEl.getBoundingClientRect().top + this.stickyTopInset
    ) {
      const nextTop = Math.max(0, this.listEl.scrollTop + delta);
      this.listEl.scrollTop = nextTop;
      this.scrollTop = nextTop;
    }
  }

  /** 容器宽度变化时清空与折行相关的展开态缓存，并立即用当前挂载节点补测（合并为单次版本递增）。 */
  private invalidateMeasuredCaches(): void {
    let changed =
      this.headerHeights.size > 0 ||
      this.expandedHeights.size > 0 ||
      this.liveHeights.size > 0 ||
      this.collapsedHeight !== COLLAPSED_ITEM_HEIGHT;

    this.headerHeights.clear();
    this.expandedHeights.clear();
    this.liveHeights.clear();
    this.collapsedCalibration = "none";
    this.collapsedHeight = COLLAPSED_ITEM_HEIGHT;

    for (const [id, node] of this.mountedNodes) {
      const h = node.offsetHeight;
      if (h > 0) {
        if (this.applyMeasuredHeight(id, h, node, false, false, false)) {
          changed = true;
        }
      }
    }

    if (changed) this.heightVersion++;
  }

  private scheduleSettleMeasure(
    id: string,
    node: HTMLElement,
    anims: Animation[],
  ): void {
    if (this.pendingSettleNodes.has(node)) return;
    this.pendingSettleNodes.add(node);
    void Promise.allSettled(anims.map((anim) => anim.finished)).then(() => {
      this.pendingSettleNodes.delete(node);
      if (this.mountedNodes.get(id) !== node) return;
      const remaining = getSlideAnimations(node);
      if (remaining.length > 0 && !this.jumping) {
        this.scheduleSettleMeasure(id, node, remaining);
        return;
      }
      const h = readLayoutHeight(node);
      if (h > 0) {
        this.applyMeasuredHeight(id, h, node, true, false);
      }
    });
  }

  private getNodeObserver(): ResizeObserver {
    if (this.nodeRo) return this.nodeRo;
    this.nodeRo = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        const id = this.observedNodeIds.get(node);
        if (!id) continue;
        // 非跳转态的折叠/展开动画期间：跳过中间帧的 heightVersion 递增，
        // 避免每帧重算 120+ 项布局及改写 sliceBottom 引发二次排版与缓冲卡片闪烁；
        // 改为在动画落停后一次性写入最终实测高度。
        if (!this.jumping) {
          const anims = getSlideAnimations(node);
          if (anims.length > 0) {
            this.scheduleSettleMeasure(id, node, anims);
            continue;
          }
        }
        const exact =
          typeof entry.borderBoxSize?.[0]?.blockSize === "number" &&
          entry.borderBoxSize[0].blockSize > 0;
        const h = readLayoutHeight(node, entry);
        if (h <= 0) continue;
        if (this.applyMeasuredHeight(id, h, node, true, exact, false)) {
          changed = true;
        }
      }
      if (changed) this.heightVersion++;
    });
    return this.nodeRo;
  }

  /** Svelte Action（挂在滚动视口上）：监听容器宽高变化，宽度变化时使展开态缓存失效。 */
  observeViewport = (node: HTMLElement) => {
    this.lastContainerWidth = node.clientWidth;
    if (node.clientHeight > 0) this.viewportHeight = node.clientHeight;

    const ro = new ResizeObserver(() => {
      const width = node.clientWidth;
      const height = node.clientHeight;
      if (height > 0 && this.viewportHeight !== height) {
        this.viewportHeight = height;
      }
      if (
        width > 0 &&
        this.lastContainerWidth > 0 &&
        Math.abs(width - this.lastContainerWidth) >= 1
      ) {
        this.lastContainerWidth = width;
        this.invalidateMeasuredCaches();
      } else if (width > 0) {
        this.lastContainerWidth = width;
      }
    });
    ro.observe(node);

    return {
      destroy: () => {
        ro.disconnect();
      },
    };
  };

  /** Svelte Action：通过共用 ResizeObserver 实时测量已挂载节点高度，并在非跳转状态下做上方锚点补偿。 */
  measureHeight = (node: HTMLElement, id: string) => {
    let currentId = id;
    this.mountedNodes.set(currentId, node);
    this.observedNodeIds.set(node, currentId);

    const h = readLayoutHeight(node);
    if (h > 0) {
      this.applyMeasuredHeight(currentId, h, node, true, false);
    }

    this.getNodeObserver().observe(node);

    return {
      update: (nextId: string) => {
        if (nextId === currentId) return;
        if (this.mountedNodes.get(currentId) === node) {
          this.mountedNodes.delete(currentId);
          if (this.liveHeights.delete(currentId)) {
            this.heightVersion++;
          }
        }
        currentId = nextId;
        this.mountedNodes.set(currentId, node);
        this.observedNodeIds.set(node, currentId);
        const nextH = readLayoutHeight(node);
        if (nextH > 0) {
          this.applyMeasuredHeight(currentId, nextH, node, true, false);
        }
      },
      destroy: () => {
        this.nodeRo?.unobserve(node);
        this.observedNodeIds.delete(node);
        this.pendingSettleNodes.delete(node);
        if (this.mountedNodes.get(currentId) === node) {
          this.mountedNodes.delete(currentId);
          // 仅展开/过渡中节点才在 liveHeights 中；普通收起卡片卸载时零响应式写入
          if (this.liveHeights.delete(currentId)) {
            this.heightVersion++;
          }
        }
      },
    };
  };

  /** 清理控制器生命周期资源。 */
  destroy(): void {
    this.jumping = false;
    this.nodeRo?.disconnect();
    this.nodeRo = null;
    this.observedNodeIds.clear();
    this.pendingSettleNodes.clear();
  }

  private syncViewportFromDom(): void {
    if (!this.listEl) return;
    if (this.listEl.clientHeight > 0) {
      this.viewportHeight = this.listEl.clientHeight;
    }
    this.scrollTop = this.listEl.scrollTop;
  }

  private clampScroll(top: number): number {
    if (!this.listEl) return 0;
    const max = Math.max(
      0,
      this.listEl.scrollHeight - this.listEl.clientHeight,
    );
    return Math.max(0, Math.min(top, max));
  }

  private setScrollTop(top: number): void {
    if (!this.listEl) return;
    this.listEl.scrollTop = top;
    // 立即同步响应式 scrollTop，使虚拟窗口在同一帧跟上滚动位置
    this.scrollTop = top;
  }

  /**
   * 优先直接从已挂载节点的真实 DOM 几何反算目标 `scrollTop`（免疫任何外边距、
   * 吸顶遮罩条或亚像素误差，并对弹窗打开动画期间的祖先 `scale` 做归一化）；
   * 目标尚未挂载或处于无真实布局引擎的测试环境中时，自动回退到 `findQuestionTop`。
   */
  private resolveTargetTop(id: string): number | null {
    const layoutTop = findQuestionTop(this.layouts, id, this.viewportHeight, {
      listOffsetTop: this.listOffsetTop,
      stickyTopInset: this.stickyTopInset,
    });
    const listEl = this.listEl;
    const node = this.mountedNodes.get(id);
    if (!listEl || !node) return layoutTop;

    const listRect = listEl.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    if (listRect.height <= 0 || nodeRect.height <= 0) {
      return layoutTop;
    }

    const viewportH =
      listEl.clientHeight > 0 ? listEl.clientHeight : this.viewportHeight;
    const scale = viewportH > 0 ? listRect.height / viewportH : 1;
    const nodeRelTop = (nodeRect.top - listRect.top) / scale;
    const nodeLayoutH = nodeRect.height / scale;
    const nodeAbsY = nodeRelTop + listEl.scrollTop;
    const centered =
      nodeAbsY - (viewportH + this.stickyTopInset) / 2 + nodeLayoutH / 2;

    const section = this.layouts.find((s) =>
      s.questionItems.some((q) => q.id === id),
    );
    const topInset =
      this.stickyTopInset +
      (section?.header ? section.headerHeight + STICKY_HEADER_TOP_PX : 0);
    return Math.min(centered, nodeAbsY - topInset);
  }

  /** 连续平滑滚动到指定题目（支持实时目标收敛与用户手势即时打断）。 */
  async performJump(id: string, isCurrent: () => boolean): Promise<void> {
    if (!this.listEl) return;
    this.jumping = true;
    try {
      await this.runJump(id, isCurrent);
    } finally {
      this.jumping = false;
    }
  }

  private async runJump(id: string, isCurrent: () => boolean): Promise<void> {
    if (!this.listEl) return;
    this.syncViewportFromDom();

    const startScroll = this.listEl.scrollTop;
    const initialRaw = this.resolveTargetTop(id);
    if (initialRaw == null) return;
    const initialTarget = this.clampScroll(initialRaw);

    // 减少动效：跳过滚动动画直接到位，并在目标挂载实测后做一次微调对齐
    if (this.reducedMotion) {
      this.setScrollTop(initialTarget);
      await nextFrame();
      if (!isCurrent() || !this.listEl) return;
      const settled = this.resolveTargetTop(id);
      if (settled != null) {
        this.setScrollTop(this.clampScroll(settled));
      }
      return;
    }

    const initialNode = this.mountedNodes.get(id);
    const initialDist = Math.abs(initialTarget - startScroll);
    if (initialDist < 1 && (!initialNode || !isSlideAnimating(initialNode))) {
      return;
    }

    const duration = computeScrollDuration(initialDist);
    let interrupted = false;
    const onUserInterrupt = () => {
      interrupted = true;
    };

    const el = this.listEl;
    el.addEventListener("wheel", onUserInterrupt, {
      once: true,
      passive: true,
    });
    el.addEventListener("pointerdown", onUserInterrupt, {
      once: true,
      passive: true,
    });
    el.addEventListener("touchstart", onUserInterrupt, {
      once: true,
      passive: true,
    });

    try {
      let startTime: number | null = null;
      let settledFrames = 0;

      while (true) {
        const now = await nextFrame();
        if (!isCurrent() || interrupted || !this.listEl) return;

        if (startTime === null) startTime = now;
        const elapsed = Math.max(0, now - startTime);
        const progress = Math.min(1, elapsed / duration);

        const rawTarget = this.resolveTargetTop(id);
        if (rawTarget == null) return;
        const target = this.clampScroll(rawTarget);

        if (progress < 1) {
          const eased = EASE_EMPHASIZED(progress);
          this.setScrollTop(startScroll + (target - startScroll) * eased);
          continue;
        }

        this.setScrollTop(target);
        const mounted = this.mountedNodes.get(id);
        const stillAnimating = mounted ? isSlideAnimating(mounted) : false;
        if (!stillAnimating && ++settledFrames >= 2) {
          break;
        }
        if (elapsed >= duration + SETTLE_EXTRA_TIMEOUT_MS) break;
      }
    } finally {
      el.removeEventListener("wheel", onUserInterrupt);
      el.removeEventListener("pointerdown", onUserInterrupt);
      el.removeEventListener("touchstart", onUserInterrupt);
    }
  }
}
