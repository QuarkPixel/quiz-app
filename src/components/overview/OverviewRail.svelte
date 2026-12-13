<script lang="ts">
    import type { Snippet } from "svelte";
    import { cn } from "$lib/utils";
    import { OVERVIEW_RAIL_HEIGHT } from "@/config/overview";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import { RailScroll } from "./rail.svelte";
    import { provideOverviewRail } from "./railContext";

    /**
     * 总览顶部那条横向滚动带。
     *
     * 内容是一整排卡片（统计卡 + 热力图，见 `*OverviewCards.svelte`）。高度由
     * `OVERVIEW_RAIL_HEIGHT` 固定，子项都 `h-full`——这就是「省出垂直空间」的全部来源。
     *
     * 边缘渐变遮罩由 `<ScrollFade>` 通过 `mask-image` 擦淡内容本身，不依赖外层底色，
     * 所以无论放在弹窗（`bg-popover`）还是首页（`bg-background`）都能直接复用。
     *
     * 触摸屏走原生横向滚动（`overflow-x: auto` + `touch-pan-x`），这里不接管；
     * 鼠标滚轮的映射见 `rail.svelte.ts` 的 `wheel`。
     */
    interface Props {
        /** 无障碍名，如「题库统计与热力图」 */
        label: string;
        /**
         * 嵌在页面正文列（`ViewShell` 内）时设为 `true`：负外边距与内部左右留白用同一份
         * `--rail-px`（窄屏 16px / 宽屏 20px），既让渐变区借用页面留白，又保证首末卡片
         * 与上下内容 0px 严丝合缝且不在窄屏撑出横向滚动条。
         *
         * 弹窗（`OverviewDialog`）里 rail 本身通栏，保持默认 `false`（内部 `px-5` 与弹窗对齐）。
         */
        bleed?: boolean;
        class?: string;
        children: Snippet;
    }

    let {
        label,
        bleed = false,
        class: className,
        children,
    }: Props = $props();

    const rail = new RailScroll();
    provideOverviewRail(rail);
</script>

<ScrollFade
    axis="x"
    fadeSize={28}
    edges={rail}
    hideScrollbar
    class={cn(
        "shrink-0 text-left",
        bleed
            ? "-mx-4 self-stretch [--rail-px:1rem] sm:-mx-5 sm:[--rail-px:1.25rem]"
            : "[--rail-px:1.25rem]",
        className,
    )}
    style="height: {OVERVIEW_RAIL_HEIGHT}px"
    viewportClass="touch-pan-x"
    contentClass="flex h-full w-max min-w-full items-stretch justify-between gap-3 px-(--rail-px)"
    viewportAction={rail.wheel}
    viewportProps={{
        role: "group",
        "aria-label": label,
    }}
>
    {@render children()}
</ScrollFade>
