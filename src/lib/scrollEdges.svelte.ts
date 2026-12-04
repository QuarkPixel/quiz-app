import { SCROLL_EDGE_MIN_OVERFLOW_PX } from "@/config/ui";

/**
 * 一根滚动轴两端的边缘状态。
 *
 * 两个消费方：总览顶部那条**横向** rail（`components/overview/rail.svelte.ts`）
 * 与侧边栏的**纵向**题库列表。两者只差一个轴——横向读
 * `scrollLeft / clientWidth / scrollWidth`，纵向读
 * `scrollTop / clientHeight / scrollHeight`；判据必须完全一样：
 *
 *   - **超出阈值才算「能滚」**：差几像素不值得亮遮罩，否则末尾那一条
 *     永远亮着的边缘渐变会显得很脏；
 *   - **离两端 1px 以内算贴边**：亚像素残差（`scrollTop` 剩 0.5）会让
 *     遮罩永远挂着。
 *
 * 这份读数与判据只写一次。抄两份的结果一定是「同一份代码，两个文件里
 * 各改了一半」。
 */
export type ScrollAxis = "x" | "y";

export class ScrollEdges {
    readonly axis: ScrollAxis;

    /** 滚动容器（`overflow-*: auto` 的那一层），由 `bind:this` 接进来。 */
    el = $state<HTMLElement | null>(null);
    /** 滚动位置：横向是 `scrollLeft`，纵向是 `scrollTop`。 */
    pos = $state(0);
    /** 视口尺寸（`clientWidth` / `clientHeight`）。 */
    viewport = $state(0);
    /** 内容尺寸（`scrollWidth` / `scrollHeight`）。 */
    content = $state(0);

    /** 还能滚动的总距离 */
    readonly max = $derived(Math.max(0, this.content - this.viewport));

    /** 超出阈值才算「能滚」 */
    readonly overflowing = $derived(this.max > SCROLL_EDGE_MIN_OVERFLOW_PX);

    /** 起点那一侧还有被切掉的内容（横向 = 左边，纵向 = 上方） */
    readonly canScrollStart = $derived(this.overflowing && this.pos > 1);

    /** 终点那一侧还有被切掉的内容（横向 = 右边，纵向 = 下方） */
    readonly canScrollEnd = $derived(
        this.overflowing && this.pos < this.max - 1,
    );

    constructor(axis: ScrollAxis) {
        this.axis = axis;
    }

    /** 从 DOM 读一遍（滚动、尺寸变化都走这里） */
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

    /**
     * 内容层测量。
     *
     * 内容长高 / 变宽（新增题库、热力图列数变化）**不会**触发 `scroll` 事件，
     * 得靠 `ResizeObserver` 盯住内容那一层。传给滚动容器的直接子元素用
     * `use:edges.observeContent`。
     */
    observeContent = (node: HTMLElement) => {
        const measure = (): number =>
            this.axis === "x" ? node.offsetWidth : node.offsetHeight;

        const update = (): void => {
            const next = measure();
            if (this.content !== next) this.content = next;
        };

        update();
        const observer = new ResizeObserver(update);
        observer.observe(node);
        return {
            destroy() {
                observer.disconnect();
            },
        };
    };
}
