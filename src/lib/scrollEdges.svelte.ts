/**
 * 滚动容器两端的「还能滚」判定阈值（像素）。
 *
 * 超出部分小于这个数就不提示——差几像素不值得亮起边缘渐变遮罩。
 */
export const SCROLL_EDGE_MIN_OVERFLOW_PX = 8;

/**
 * 一根滚动轴两端的边缘状态。
 *
 * 所有带有边缘渐变提示的滚动容器（`<ScrollFade>`、总览顶部横向 rail、
 * 侧边栏题库列表等）共用这份读数与判据：
 *
 *   - **超出阈值才算「能滚」**：差几像素不值得亮遮罩，否则末尾那一条
 *     永远亮着的边缘渐变会显得很脏；
 *   - **离两端 1px 以内算贴边**：亚像素残差（`scrollTop` 剩 0.5）会让
 *     遮罩永远挂着。
 */
export type ScrollAxis = "x" | "y";

export interface ScrollEdgesOptions {
    /** 判定「能滚」的最小溢出像素（默认 `SCROLL_EDGE_MIN_OVERFLOW_PX`）。 */
    minOverflowPx?: number;
    /** 判定「贴边」的容差像素（默认 `1`，兼容亚像素残差）。 */
    edgeSlackPx?: number;
}

export class ScrollEdges {
    readonly axis: ScrollAxis;
    private readonly minOverflowPx: number;
    private readonly edgeSlackPx: number;

    /** 滚动容器（`overflow-*: auto` 的那一层），由 `observeViewport` 或 `bind:this` 接进来。 */
    el = $state<HTMLElement | null>(null);
    /** 滚动位置：横向是 `scrollLeft`，纵向是 `scrollTop`。 */
    pos = $state(0);
    /** 视口尺寸（`clientWidth` / `clientHeight`）。 */
    viewport = $state(0);
    /** 内容尺寸（`scrollWidth` / `scrollHeight`）。 */
    content = $state(0);

    /** 还能滚动的总距离 */
    readonly max = $derived(Math.max(0, this.content - this.viewport));

    /**
     * 物理上是否真的可滚动（过滤 `edgeSlackPx` 以内的亚像素舍入残差）。
     * 与 `overflowing`（亮边缘遮罩的视觉阈值）不同：即使只多出几像素也能滚，
     * 需要保留原生触边回弹；反之完全不可滚时应切到 `overscroll-*-none`，
     * 避免触控板在静止内容上拖出空回弹。
     */
    readonly scrollable: boolean;

    /** 超出阈值才算「能滚」（决定是否显示边缘渐变遮罩） */
    readonly overflowing: boolean;

    /** 起点那一侧还有被切掉的内容（横向 = 左边，纵向 = 上方） */
    readonly canScrollStart: boolean;

    /** 终点那一侧还有被切掉的内容（横向 = 右边，纵向 = 下方） */
    readonly canScrollEnd: boolean;

    constructor(axis: ScrollAxis, options: ScrollEdgesOptions = {}) {
        this.axis = axis;
        this.minOverflowPx =
            options.minOverflowPx ?? SCROLL_EDGE_MIN_OVERFLOW_PX;
        this.edgeSlackPx = options.edgeSlackPx ?? 1;
        this.scrollable = $derived(this.max > this.edgeSlackPx);
        this.overflowing = $derived(this.max > this.minOverflowPx);
        this.canScrollStart = $derived(
            this.overflowing && this.pos > this.edgeSlackPx,
        );
        this.canScrollEnd = $derived(
            this.overflowing && this.pos < this.max - this.edgeSlackPx,
        );
    }

    private pendingRaf: number | null = null;

    /** 从 DOM 读一遍（滚动、视口或内容尺寸变化都走这里） */
    sync(): void {
        const el = this.el;
        if (!el) return;

        const horizontal = this.axis === "x";
        const pos = horizontal ? el.scrollLeft : el.scrollTop;
        const viewport = horizontal ? el.clientWidth : el.clientHeight;
        const content = horizontal ? el.scrollWidth : el.scrollHeight;

        // 只在真的变了时写：`sync` 也会被 `ResizeObserver` 高频调用
        if (this.pos !== pos) this.pos = pos;
        if (this.viewport !== viewport) this.viewport = viewport;
        if (this.content !== content) this.content = content;
    }

    /** 将同一帧内多次 Resize / Mutation 观察回调合并为一次 rAF 测高，避免连续布局过渡时重复回流。 */
    private scheduleSync(): void {
        if (this.pendingRaf !== null) return;
        this.pendingRaf = requestAnimationFrame(() => {
            this.pendingRaf = null;
            this.sync();
        });
    }

    private cancelScheduledSync(): void {
        if (this.pendingRaf !== null) {
            cancelAnimationFrame(this.pendingRaf);
            this.pendingRaf = null;
        }
    }

    /**
     * 视口层监听（Svelte action）：绑定滚动容器、监听 `scroll` 与容器尺寸变化。
     */
    observeViewport = (node: HTMLElement) => {
        this.el = node;
        this.sync();

        const onScroll = (): void => this.sync();
        node.addEventListener("scroll", onScroll, { passive: true });
        const observer = new ResizeObserver(() => this.scheduleSync());
        observer.observe(node);

        return {
            destroy: () => {
                node.removeEventListener("scroll", onScroll);
                observer.disconnect();
                this.cancelScheduledSync();
                if (this.el === node) {
                    this.el = null;
                }
            },
        };
    };

    /**
     * 内容层测量（Svelte action）：
     *
     * 内容长高 / 变宽（增删列表项、热力图列数变化等）不会触发 `scroll` 事件，
     * 靠 `ResizeObserver` 盯住内容层，并在变化时统一通过 `sync()` 读取滚动容器的
     * `scrollWidth / scrollHeight`（与 `clientWidth / clientHeight` 口径一致，避免
     * 因容器 `padding` 导致读数偏差）。
     */
    observeContent = (node: HTMLElement) => {
        this.sync();
        const resizeObserver = new ResizeObserver(() => this.scheduleSync());
        resizeObserver.observe(node);

        // `SwapFade` 的退场层走 `position: absolute`，会临时撑大 `scrollHeight`；
        // 退场结束从 DOM 移除时内容盒自身尺寸没变、`ResizeObserver` 不会触发，
        // 靠 `MutationObserver` 在子节点变动后补一次合并重测，避免底部遮罩残留在不可滚页面上。
        const mutationObserver = new MutationObserver(() =>
            this.scheduleSync(),
        );
        mutationObserver.observe(node, { childList: true, subtree: true });

        return {
            destroy: () => {
                resizeObserver.disconnect();
                mutationObserver.disconnect();
                this.cancelScheduledSync();
            },
        };
    };
}
