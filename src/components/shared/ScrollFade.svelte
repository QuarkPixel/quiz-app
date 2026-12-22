<script lang="ts">
    import type { Snippet } from "svelte";
    import type { HTMLAttributes } from "svelte/elements";
    import { cn } from "$lib/utils";
    import { ScrollEdges, type ScrollAxis } from "@/lib/scrollEdges.svelte";

    /**
     * 通用边缘渐变滚动容器。
     *
     * 用 CSS `mask-image` 擦淡可滚动边缘，而不是铺渐变色浮层：
     *   - 不依赖父级底色（实心 `bg-background` / `bg-card` / `bg-popover` 与半透明
     *     `bg-sidebar-desktop` 都能直接复用，深浅色主题无需各配一套颜色）；
     *   - 遮罩长度走 `app.css` 注册的 `--scroll-fade-start` / `--scroll-fade-end`，
     *     滚动到贴边 / 离边时平滑渐隐渐显。
     */
    interface Props {
        /** 滚动方向（默认纵向 `"y"`）。 */
        axis?: ScrollAxis;
        /** 两端渐变遮罩长度（像素，默认 `24`）。 */
        fadeSize?: number;
        /** 是否启用滚动边缘渐变（如侧边栏折叠成图标栏或窄屏禁用时可传 `false`）。 */
        enabled?: boolean;
        /** 是否启用起始端（顶 / 左）渐变（默认 `true`；有吸顶分组头时可关闭以免擦淡吸顶条）。 */
        fadeStart?: boolean;
        /** 是否启用末端（底 / 右）渐变（默认 `true`）。 */
        fadeEnd?: boolean;
        /** 是否隐藏原生滚动条。 */
        hideScrollbar?: boolean;
        /** 外层容器类名（控制自身在父布局中的尺寸与定位）。 */
        class?: string;
        /** 外层容器行内样式（如固定高度 `height: 128px`，避免把高度写在内层 `flex-1` 视口上被 `flex-basis: 0%` 覆盖）。 */
        style?: string;
        /** 内层滚动视口类名（控制 `overflow`、内边距、`overscroll-contain` 等）。 */
        viewportClass?: string;
        /** 内容包裹层类名（`ResizeObserver` 监听这一层的尺寸变化）。 */
        contentClass?: string;
        /** 外部传入的控制器实例（如 `RailScroll`）；不传则内部自建。 */
        edges?: ScrollEdges;
        /** 暴露滚动视口 DOM 引用，供外部测量或命令式滚动。 */
        viewport?: HTMLElement | null;
        /** 附加到滚动视口的 Svelte action（如横向滚轮接管）。 */
        viewportAction?: (
            node: HTMLElement,
        ) => { destroy?: () => void } | void;
        /** 透传给滚动视口的额外 HTML 属性（如 `role`、`aria-label`、`data-slot`）。 */
        viewportProps?: HTMLAttributes<HTMLElement>;
        children: Snippet;
    }

    let {
        axis = "y",
        fadeSize = 24,
        enabled = true,
        fadeStart = true,
        fadeEnd = true,
        hideScrollbar = false,
        class: className,
        style,
        viewportClass,
        contentClass,
        edges: externalEdges,
        viewport = $bindable<HTMLElement | null>(null),
        viewportAction,
        viewportProps,
        children,
    }: Props = $props();

    // axis 与 externalEdges 在组件生命周期内固定，只取初始值。
    // svelte-ignore state_referenced_locally
    const edges = externalEdges ?? new ScrollEdges(axis);

    const startFade = $derived(
        enabled && fadeStart && edges.canScrollStart ? fadeSize : 0,
    );
    const endFade = $derived(
        enabled && fadeEnd && edges.canScrollEnd ? fadeSize : 0,
    );
    const masked = $derived(
        enabled && (fadeStart || fadeEnd) && edges.scrollable,
    );

    function runViewportAction(node: HTMLElement) {
        const result = viewportAction?.(node);
        return {
            destroy() {
                result?.destroy?.();
            },
        };
    }
</script>

<div
    data-scroll-fade-axis={axis}
    class={cn(
        "scroll-fade relative flex min-h-0 flex-col",
        axis === "x" && "scroll-fade-x",
        masked && "scroll-fade-masked",
        className,
    )}
    style="--scroll-fade-start: {startFade}px; --scroll-fade-end: {endFade}px{style ? `; ${style}` : ""}"
>
    <div
        {...viewportProps}
        bind:this={viewport}
        use:edges.observeViewport
        use:runViewportAction
        class={cn(
            "min-h-0 flex-1",
            axis === "x"
                ? [
                      "overflow-x-auto overflow-y-hidden",
                      edges.scrollable
                          ? "overscroll-x-contain"
                          : "overscroll-x-none",
                  ]
                : [
                      "overflow-y-auto overflow-x-hidden",
                      edges.scrollable
                          ? "overscroll-y-contain"
                          : "overscroll-y-none",
                  ],
            hideScrollbar &&
                "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
            viewportClass,
        )}
    >
        <div use:edges.observeContent class={contentClass}>
            {@render children()}
        </div>
    </div>
</div>

<style>
    .scroll-fade {
        --scroll-fade-dir: to bottom;
        transition:
            --scroll-fade-start 200ms var(--ease-emphasized),
            --scroll-fade-end 200ms var(--ease-emphasized);
    }

    .scroll-fade-masked {
        -webkit-mask-image: linear-gradient(
            var(--scroll-fade-dir),
            transparent 0,
            #000 var(--scroll-fade-start, 0px),
            #000 calc(100% - var(--scroll-fade-end, 0px)),
            transparent 100%
        );
        mask-image: linear-gradient(
            var(--scroll-fade-dir),
            transparent 0,
            #000 var(--scroll-fade-start, 0px),
            #000 calc(100% - var(--scroll-fade-end, 0px)),
            transparent 100%
        );
    }

    .scroll-fade-x {
        --scroll-fade-dir: to right;
    }

    @media (prefers-reduced-motion: reduce) {
        .scroll-fade {
            transition-duration: 0ms;
        }
    }
</style>
