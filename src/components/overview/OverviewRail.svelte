<script lang="ts">
    import type { Snippet } from "svelte";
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
        children: Snippet;
    }

    let { label, children }: Props = $props();

    const rail = new RailScroll();
    provideOverviewRail(rail);
</script>

<ScrollFade
    axis="x"
    fadeSize={28}
    edges={rail}
    hideScrollbar
    class="shrink-0"
    viewportClass="h-full touch-pan-x"
    contentClass="flex h-full w-max min-w-full items-stretch justify-between gap-3 px-5"
    viewportAction={rail.wheel}
    viewportProps={{
        role: "group",
        "aria-label": label,
        style: `height: ${OVERVIEW_RAIL_HEIGHT}px`,
    }}
>
    {@render children()}
</ScrollFade>
