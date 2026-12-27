<script lang="ts">
    import { onDestroy, untrack, type Snippet } from "svelte";
    import { fade } from "svelte/transition";
    import { EASE_OUT } from "@/config/motion";
    import { prefersReducedMotion } from "$lib/utils";
    import IconFishBoneFilled from "@tabler/icons-svelte/icons/fish-bone-filled";
    import { cn } from "$lib/utils";
    import { ScrollEdges } from "@/lib/scrollEdges.svelte";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import { QUESTION_TYPES } from "@/quiz/types/registry";
    import { getVisibleRange, STICKY_HEADER_TOP_PX } from "./list/layout";
    import { VirtualScroll } from "./list/useVirtualScroll.svelte";
    import type { QuestionGroup, QuestionRowContext } from "./list/types";

    /**
     * 总览下半部分的虚拟列表。
     *
     * 只做布局与虚拟滚动，**不认识任何模式**：行由调用方的 `row` snippet 画
     * （刷题模式是 `QuizOverviewRow`，记忆模式是「状态 + 题号」那张卡）。
     * 高度跟踪与跳转收敛由 `VirtualScroll` 通过 `use:vs.measureHeight` 直接维护，
     * 同时接收 `expandedIds` 以区分收起态与已展开卡片的实时/缓存高度。
     *
     * 支持两种挂载形态：
     *   - **嵌入统一滚动容器**（`OverviewLayout` 传入 `scrollEdges` + `scrollViewport`）：
     *     直接作为滚动内容的下半部分渲染，与上方看板/吸顶工具栏共用同一滚动视口；
     *   - **独立滚动容器**（未传 `scrollEdges`，如测试夹具）：自建 `<ScrollFade>`。
     */
    const EMPTY_EXPANDED: ReadonlySet<string> = new Set();

    interface Props {
        grouped: QuestionGroup[];
        /** 当前处于展开态的题目 ID 集合（默认空集，卡片全收起）。 */
        expandedIds?: ReadonlySet<string>;
        jumpTarget: string | null;
        onJumpHandled: () => void;
        /**
         * 是否插题型分组头。记忆模式只有一种题型，传 false：
         * 列表里没有那条 sticky 标题条，布局里也没有它的高度。
         * 构造时定死——列表长什么样是版面选择，中途改只会白算一遍布局。
         */
        withHeaders?: boolean;
        /** 跳转高亮的目标题；只透传给 `row`，列表自己不负责计时与上色 */
        highlightId?: string | null;
        row: Snippet<[QuestionRowContext]>;
        /** 空列表文案（记忆模式说的是「卡片」） */
        emptyText?: string;
        /** 外部统一滚动容器的 `ScrollEdges` 实例（传入时列表不再自建滚动壳）。 */
        scrollEdges?: ScrollEdges;
        /** 外部统一滚动容器的视口 DOM 节点（与 `scrollEdges` 成对传入）。 */
        scrollViewport?: HTMLElement | null;
        /** 列表顶边距外部滚动容器内容顶部的偏移（像素）。 */
        listOffsetTop?: number;
        /** 外部滚动视口顶部吸顶工具栏高度（像素）。 */
        stickyTopInset?: number;
    }

    let {
        grouped,
        expandedIds = EMPTY_EXPANDED,
        jumpTarget = null,
        onJumpHandled,
        withHeaders = true,
        highlightId = null,
        row,
        emptyText = "当前筛选条件下没有题目",
        scrollEdges,
        scrollViewport = null,
        listOffsetTop = 0,
        stickyTopInset = 0,
    }: Props = $props();

    const isEmbedded = untrack(() => scrollEdges !== undefined);

    // 版面选择取构造时的值就够（两个调用方都传常量，中途不会变）；
    // grouped 与 expandedIds 通过 getter 注入，让 layouts 在同一渲染轮次同步更新。
    const vs = new VirtualScroll({
        withHeaders: untrack(() => withHeaders),
        getGrouped: () => grouped,
        getExpandedIds: () => expandedIds,
    });
    const edges = untrack(() => scrollEdges ?? new ScrollEdges("y"));

    // 复用 ScrollFade 的单一 scroll + ResizeObserver 读数喂给虚拟列表
    // 分开监听 pos 与 viewport，避免 viewport 变化时用尚未同步的旧 edges.pos 覆写刚跳完的 vs.scrollTop
    $effect(() => {
        vs.scrollTop = edges.pos;
    });
    $effect(() => {
        if (edges.viewport > 0) vs.viewportHeight = edges.viewport;
    });
    $effect(() => {
        vs.listOffsetTop = listOffsetTop;
        vs.stickyTopInset = stickyTopInset;
    });
    $effect(() => {
        if (!isEmbedded) return;
        const el = scrollViewport;
        vs.listEl = el;
        if (!el) return;
        const handle = vs.observeViewport(el);
        return () => handle.destroy();
    });

    // 防快速连点与卸载竞态：新跳转或卸载都会使旧跳转失效，不再误清 jumpTarget
    let jumpSeq = 0;
    $effect(() => {
        const id = jumpTarget;
        if (!id) return;
        const seq = ++jumpSeq;
        const rafId = requestAnimationFrame(() => {
            if (seq !== jumpSeq) return;
            vs.performJump(id, () => seq === jumpSeq).then(() => {
                if (seq === jumpSeq) onJumpHandled();
            });
        });
        return () => {
            cancelAnimationFrame(rafId);
            if (seq === jumpSeq) jumpSeq++;
        };
    });

    onDestroy(() => {
        jumpSeq++;
        vs.destroy();
    });
</script>

{#snippet listBody()}
    {#if withHeaders}
        <!-- 有吸顶题型分组头时：留一条薄底色带盖住从圆角分组头上方露出的卡片。 -->
        <div
            style="top: {stickyTopInset}px"
            class="bg-card sticky left-0 z-(--z-local) -mb-6 h-6 w-[calc(100%+0.5rem)] -translate-x-1 -translate-y-1"
        ></div>
    {/if}

    {#each vs.layouts as section, sectionIndex (section.header?.id ?? `section-${sectionIndex}`)}
        {#if section.header}
            {@const Icon = QUESTION_TYPES[section.header.questionType].icon}
            <div
                style="top: {stickyTopInset + STICKY_HEADER_TOP_PX}px"
                class={cn(
                    "bg-card border-foreground/10 sticky z-(--z-local) flex items-center gap-2 rounded-full border py-1.5 pr-3 pl-3",
                    section.gapBefore > 0 && "mt-3",
                )}
                use:vs.measureHeight={section.header.id}
            >
                <Icon size={14} stroke={1.75} class="text-muted-foreground" />
                <span class="text-xs font-medium tracking-wide">
                    {QUESTION_TYPES[section.header.questionType].name}
                </span>
                <span class="text-muted-foreground text-xs tabular-nums">
                    {section.header.count} 题
                </span>
            </div>
        {/if}

        {@const range = getVisibleRange(
            section,
            vs.effectiveScrollTop,
            vs.effectiveViewportHeight,
        )}

        <!-- 题目区域：上下占位块 + 中间可见切片走正常文档流，真实布局坐标与视觉坐标一致，
             既避免 Chromium overflow-anchor 与 transform 冲突，又保证展开/收起过渡物理零重叠 -->
        <div class="w-full">
            {#if range && section.questionItems.length > 0}
                {@const sliceTop = section.questionOffsets[range.start]}
                {@const sliceEndBottom =
                    section.questionOffsets[range.end] +
                    section.questionHeights[range.end]}
                {@const sliceBottom = Math.max(
                    0,
                    section.questionsTotalHeight - sliceEndBottom,
                )}
                {#if sliceTop > 0}
                    <div
                        style="height: {sliceTop}px;"
                        aria-hidden="true"
                    ></div>
                {/if}
                {#each section.questionItems.slice(range.start, range.end + 1) as qItem (qItem.id)}
                    <div
                        use:vs.measureHeight={qItem.id}
                        style="contain: layout style;"
                    >
                        <div class="pt-2.5">
                            {@render row({
                                question: qItem.question,
                                highlight: highlightId === qItem.id,
                            })}
                        </div>
                    </div>
                {/each}
                {#if sliceBottom > 0}
                    <div
                        style="height: {sliceBottom}px;"
                        aria-hidden="true"
                    ></div>
                {/if}
            {:else}
                <div
                    style="height: {section.questionsTotalHeight}px;"
                    aria-hidden="true"
                ></div>
            {/if}
        </div>
    {/each}
{/snippet}

{#if grouped.length === 0}
    <div
        class="flex min-h-48 flex-1 flex-col items-center px-3 py-10"
        in:fade={{
            duration: prefersReducedMotion ? 0 : 140,
            easing: EASE_OUT,
        }}
    >
        <IconFishBoneFilled size={64} class="text-muted-foreground" />
        <span class="text-muted-foreground ml-2">{emptyText}</span>
    </div>
{:else if isEmbedded}
    <div class="relative pb-6">
        {@render listBody()}
    </div>
{:else}
    <ScrollFade
        {edges}
        fadeStart={!withHeaders}
        bind:viewport={vs.listEl}
        viewportAction={vs.observeViewport}
        class="-mr-3 -ml-1 min-h-0 flex-1"
        viewportClass="relative pr-1 pl-1 [overflow-anchor:none]"
        contentClass="pb-6"
    >
        {@render listBody()}
    </ScrollFade>
{/if}
