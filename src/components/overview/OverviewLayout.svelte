<script lang="ts">
    import { onMount, type Snippet } from "svelte";
    import { fly } from "svelte/transition";
    import { EASE_OUT } from "@/config/motion";
    import { cn, isCoarsePointer, prefersReducedMotion } from "$lib/utils";
    import { Button } from "$lib/components/ui/button";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import { ScrollEdges } from "@/lib/scrollEdges.svelte";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import type {
        FilterGroupDef,
        OverviewPanelMode,
        SortGroupDef,
    } from "@/components/shared/FilterBar.svelte";
    import { playSettingToggle } from "@/sound";
    import { OVERVIEW_RAIL_COLLAPSE_DISTANCE } from "./constants";
    import OverviewRail from "./OverviewRail.svelte";
    import OverviewFilterBar from "./OverviewFilterBar.svelte";
    import OverviewList from "./OverviewList.svelte";
    import type { QuestionGroup, QuestionRowContext } from "./list/types";
    import IconLayoutNavbar from "@tabler/icons-svelte/icons/layout-navbar";
    import IconPlus from "@tabler/icons-svelte/icons/plus";

    /**
     * 总览窗口的内部版面（刷题 / 记忆共用，由 `LazyDialog` 提供外层弹窗壳与标题栏）。
     *
     * 整体采用单一纵向滚动视口，以长题目列表为主体内容：
     *   - 顶部横向看板（`OverviewRail`）固定占位并在 `0..OVERVIEW_RAIL_COLLAPSE_DISTANCE`
     *     滚动区间内通过 CSS 滚动驱动动画（附不支持时的 JS 回退）原地缩小渐隐，
     *     上方由工具栏顶部的 32px 渐变羽化带柔和过渡，消除硬裁切；
     *   - 筛选与管理栏（`OverviewFilterBar`）紧随其下，滚动至顶边后 `sticky` 停留，
     *     同时在右侧显现「展开/收起统计看板」按钮——用户可在列表任意位置原地展开看板
     *     对照查看当前题目与热力图，无需滚回顶部；
     *   - 管理态下右下角浮出「添加」按钮，固定在滚动视口之外。
     */
    interface OverviewFilterConfig {
        subject: string;
        searchTerm: string;
        onSearchChange: (value: string) => void;
        searchPlaceholder: string;
        searchLabel: string;
        groups: FilterGroupDef[];
        sort?: SortGroupDef;
        scopeApplied: boolean;
        panelMode?: OverviewPanelMode;
        onPanelModeChange?: (mode: OverviewPanelMode) => void;
        manageLabel?: string;
        selectedCount?: number;
        allSelected?: boolean;
        onToggleSelectAll?: () => void;
        onClearSelection?: () => void;
        onCreate?: () => void;
        createLabel?: string;
        onBatchEdit?: () => void;
        onExport: () => void;
        onBatchMaster?: () => void;
        onBatchUnmaster?: () => void;
        onBatchDelete?: () => void;
        resultCount: number;
    }

    interface OverviewListConfig {
        groups: QuestionGroup[];
        expandedIds?: ReadonlySet<string>;
        withHeaders: boolean;
        jumpTarget: string | null;
        onJumpHandled: () => void;
        highlightId?: string | null;
        emptyText: string;
    }

    interface Props {
        /** rail 里的全部卡片 */
        cards: Snippet;
        filter: OverviewFilterConfig;
        list: OverviewListConfig;
        row: Snippet<[QuestionRowContext]>;
    }

    let { cards, filter, list, row }: Props = $props();

    const scrollEdges = new ScrollEdges("y");
    let scrollViewport = $state<HTMLElement | null>(null);
    let toolbarEl = $state<HTMLElement | null>(null);
    let listRegionEl = $state<HTMLElement | null>(null);
    let toolbarHeight = $state(0);
    let listOffsetTop = $state(0);
    let railPinned = $state(false);
    let searchInputRef = $state<HTMLInputElement | null>(null);

    const isManaging = $derived(filter.panelMode === "manage");

    const supportsScrollDriven =
        typeof CSS !== "undefined" &&
        typeof CSS.supports === "function" &&
        CSS.supports(
            "(animation-timeline: scroll()) and (animation-range: 0% 100%)",
        );

    const railProgress = $derived(
        Math.min(
            1,
            Math.max(0, scrollEdges.pos / OVERVIEW_RAIL_COLLAPSE_DISTANCE),
        ),
    );
    const railCollapsed = $derived(
        scrollEdges.pos >= OVERVIEW_RAIL_COLLAPSE_DISTANCE,
    );
    const railHidden = $derived(railCollapsed && !railPinned);
    /** 看板底部是否已被工具栏遮挡而显示不完整（驱动顶部 32px 柔边羽化的布尔开关） */
    const railClipped = $derived(!railPinned && scrollEdges.pos > 1);
    const toolbarStuck = $derived(railCollapsed);
    const showRailToggle = $derived(toolbarStuck || railPinned);
    const effectiveStickyInset = $derived(
        (railPinned ? OVERVIEW_RAIL_COLLAPSE_DISTANCE : 0) + toolbarHeight,
    );

    // 滚回最顶部时自动解除手动钉住，无缝交还给自然滚动位置
    $effect(() => {
        if (railPinned && scrollEdges.pos <= 1) {
            railPinned = false;
        }
    });

    function toggleRailPinned(): void {
        const next = !railPinned;
        railPinned = next;
        playSettingToggle(next);
    }

    // 不支持 CSS 滚动驱动动画的浏览器走轻量回退（只写合成层属性）
    const railFallbackStyle = $derived.by(() => {
        if (railPinned || supportsScrollDriven || prefersReducedMotion) {
            return undefined;
        }
        const opacity = Math.max(0, 1 - railProgress / 0.78);
        const scale = 1 - 0.1 * railProgress;
        const translateY = -10 * railProgress;
        return `opacity: ${opacity}; scale: ${scale}; translate: 0 ${translateY}px`;
    });

    // 测量吸顶工具栏高度与列表起点：仅用来对齐下方吸顶分组头、scroll-padding-top 与虚拟滚动坐标，
    // 不反向修改工具栏自身尺寸，避免触发 ResizeObserver 布局回路。
    $effect(() => {
        const el = toolbarEl;
        if (!el) return;

        const syncMetrics = (entries?: ResizeObserverEntry[]) => {
            const blockSize = entries?.[0]?.borderBoxSize?.[0]?.blockSize;
            const nextToolbarHeight =
                typeof blockSize === "number" && blockSize > 0
                    ? blockSize
                    : el.offsetHeight;
            toolbarHeight = nextToolbarHeight;
            const measuredOffset = listRegionEl?.offsetTop ?? 0;
            listOffsetTop =
                measuredOffset > 0
                    ? measuredOffset
                    : nextToolbarHeight > 0
                      ? OVERVIEW_RAIL_COLLAPSE_DISTANCE + nextToolbarHeight
                      : 0;
        };

        syncMetrics();
        const ro = new ResizeObserver((entries) => syncMetrics(entries));
        ro.observe(el);
        return () => ro.disconnect();
    });

    // 挂载后把焦点交给搜索框；触屏设备不抢焦点，免得弹键盘。
    onMount(() => {
        if (!isCoarsePointer) searchInputRef?.focus();
    });
</script>

<div class="overview-layout relative flex min-h-0 flex-1 flex-col">
    <ScrollFade
        edges={scrollEdges}
        fadeStart={false}
        bind:viewport={scrollViewport}
        class="min-h-0 flex-1"
        viewportClass="overview-scroll-viewport relative [overflow-anchor:none]"
        contentClass="flex min-h-full flex-col"
        style="--overview-rail-collapse: {OVERVIEW_RAIL_COLLAPSE_DISTANCE}px; --overview-sticky-inset: {effectiveStickyInset}px"
    >
        <!-- 顶部统计与热力图看板：sticky 钉在顶部并随滚动进度平滑缩小渐隐；
             在列表任意位置点击「展开统计看板」时原地浮现，保持当前阅读位置不跳转。 -->
        <div
            data-slot="overview-rail-sticky"
            data-collapsed={railHidden ? "true" : "false"}
            data-pinned={railPinned ? "true" : "false"}
            aria-hidden={railHidden || undefined}
            inert={railHidden || undefined}
            class={cn(
                "overview-rail-sticky sticky top-0 shrink-0 pt-3",
                railPinned ? "overview-rail-pinned bg-card z-(--z-content-chrome)" : "z-0",
                railHidden && "overview-rail-hidden",
            )}
        >
            <div class="overview-rail-motion" style={railFallbackStyle}>
                <OverviewRail label="题库统计与热力图">
                    {@render cards()}
                </OverviewRail>
            </div>
        </div>

        <!-- 筛选与管理栏：滚至顶边后吸顶停留；顶部带 32px 柔和羽化带消除对看板的硬裁切，
             底部在无分组头（记忆模式）时带 24px 柔和羽化带与 ScrollFade 视觉语言保持一致。 -->
        <div
            bind:this={toolbarEl}
            data-slot="overview-toolbar-sticky"
            data-stuck={toolbarStuck ? "true" : "false"}
            style="top: {railPinned ? OVERVIEW_RAIL_COLLAPSE_DISTANCE : 0}px"
            class={cn(
                "bg-card sticky z-(--z-content-chrome) shrink-0 border-b px-5 pt-3.5 pb-3 transition-[top,border-color,box-shadow] duration-200 ease-emphasized motion-reduce:transition-none",
                toolbarStuck
                    ? "border-border/70 shadow-[0_1px_8px_oklch(0_0_0/4%)] dark:shadow-[0_1px_10px_oklch(0_0_0/28%)]"
                    : "border-transparent",
            )}
        >
            <!-- 向上羽化：看板被工具栏遮挡显示不完整时以布尔开关平滑过渡显隐，消除微小滚动下的硬切边 -->
            <div
                aria-hidden="true"
                data-slot="overview-toolbar-top-feather"
                data-active={railClipped ? "true" : "false"}
                class={cn(
                    "overview-toolbar-top-feather pointer-events-none absolute inset-x-0 bottom-full h-8 transition-opacity duration-200 ease-emphasized motion-reduce:transition-none",
                    railClipped ? "opacity-100" : "opacity-0",
                )}
            ></div>

            <OverviewFilterBar
                subject={filter.subject}
                searchTerm={filter.searchTerm}
                onSearchChange={filter.onSearchChange}
                searchPlaceholder={filter.searchPlaceholder}
                searchLabel={filter.searchLabel}
                groups={filter.groups}
                sort={filter.sort}
                scopeApplied={filter.scopeApplied}
                bind:panelMode={
                    () => filter.panelMode ?? "none",
                    (next) => filter.onPanelModeChange?.(next)
                }
                manageLabel={filter.manageLabel}
                selectedCount={filter.selectedCount}
                allSelected={filter.allSelected}
                onToggleSelectAll={filter.onToggleSelectAll}
                onClearSelection={filter.onClearSelection}
                onBatchEdit={filter.onBatchEdit}
                onExport={filter.onExport}
                onBatchMaster={filter.onBatchMaster}
                onBatchUnmaster={filter.onBatchUnmaster}
                onBatchDelete={filter.onBatchDelete}
                resultCount={filter.resultCount}
                bind:inputRef={searchInputRef}
            >
                {#snippet toolbarExtra()}
                    <div
                        data-slot="overview-rail-toggle-wrap"
                        aria-hidden={!showRailToggle || undefined}
                        inert={!showRailToggle || undefined}
                        class={cn(
                            "grid shrink-0 transition-[grid-template-columns,opacity,margin] duration-200 ease-emphasized motion-reduce:transition-none",
                            showRailToggle
                                ? "grid-cols-[1fr] opacity-100"
                                : "pointer-events-none -ml-2 grid-cols-[0fr] opacity-0",
                        )}
                    >
                        <div class="overflow-hidden">
                            <Tooltip.Root>
                                <Tooltip.Trigger>
                                    {#snippet child({ props })}
                                        <Button
                                            {...props}
                                            type="button"
                                            variant={railPinned ? "secondary" : "outline"}
                                            size="icon-sm"
                                            aria-label={railPinned
                                                ? "收起统计看板"
                                                : "展开统计看板"}
                                            aria-pressed={railPinned}
                                            onclick={toggleRailPinned}
                                            class={cn(
                                                "h-8 w-8",
                                                railPinned &&
                                                    "border-border bg-secondary text-foreground",
                                            )}
                                        >
                                            <IconLayoutNavbar
                                                size={15}
                                                stroke={1.9}
                                            />
                                        </Button>
                                    {/snippet}
                                </Tooltip.Trigger>
                                <Tooltip.Content side="top">
                                    <span>
                                        {railPinned ? "收起统计看板" : "展开统计看板"}
                                    </span>
                                </Tooltip.Content>
                            </Tooltip.Root>
                        </div>
                    </div>
                {/snippet}
            </OverviewFilterBar>

            {#if !list.withHeaders}
                <!-- 向下羽化：记忆模式无吸顶分组头时，卡片从工具栏下方滑出采用与 ScrollFade 一致的 24px 柔边 -->
                <div
                    aria-hidden="true"
                    class={cn(
                        "overview-toolbar-bottom-feather pointer-events-none absolute inset-x-0 top-full h-6 transition-opacity duration-200 ease-emphasized motion-reduce:transition-none",
                        toolbarStuck ? "opacity-100" : "opacity-0",
                    )}
                ></div>
            {/if}
        </div>

        <!-- 主体虚拟列表区：独立不透明背景层，防止缩小中的看板从下方透出 -->
        <div
            bind:this={listRegionEl}
            data-slot="overview-list-region"
            class="bg-card relative z-0 flex flex-1 flex-col px-5"
        >
            <OverviewList
                grouped={list.groups}
                expandedIds={list.expandedIds}
                withHeaders={list.withHeaders}
                jumpTarget={list.jumpTarget}
                onJumpHandled={list.onJumpHandled}
                highlightId={list.highlightId}
                emptyText={list.emptyText}
                {scrollEdges}
                {scrollViewport}
                {listOffsetTop}
                stickyTopInset={effectiveStickyInset}
                {row}
            />
        </div>
    </ScrollFade>

    {#if isManaging && filter.onCreate}
        <div
            data-slot="overview-floating-actions"
            transition:fly={{
                x: 24,
                duration: prefersReducedMotion ? 0 : 200,
                easing: EASE_OUT,
            }}
            style="z-index: var(--z-content-chrome)"
            class="bg-popover/95 border-border/80 absolute right-6 bottom-5 flex items-center gap-1.5 rounded-full border p-1.5 shadow-lg backdrop-blur-md"
        >
            <Button
                type="button"
                variant="default"
                size="sm"
                onclick={filter.onCreate}
                class="rounded-full tracking-normal"
            >
                <IconPlus size={15} stroke={1.9} />
                <span>{filter.createLabel ?? "添加题目"}</span>
            </Button>
        </div>
    {/if}
</div>

<style>
    .overview-layout :global(.overview-scroll-viewport) {
        scroll-padding-top: calc(var(--overview-sticky-inset, 0px) + 8px);
    }

    .overview-rail-motion {
        transform-origin: center top;
    }

    .overview-rail-hidden {
        visibility: hidden;
        pointer-events: none;
    }

    .overview-toolbar-top-feather {
        background: linear-gradient(to top, var(--card) 0%, transparent 100%);
    }

    .overview-toolbar-bottom-feather {
        background: linear-gradient(to bottom, var(--card) 0%, transparent 100%);
    }

    @keyframes overview-rail-collapse {
        0% {
            opacity: 1;
            scale: 1;
            translate: 0 0;
        }
        78% {
            opacity: 0;
        }
        100% {
            opacity: 0;
            scale: 0.9;
            translate: 0 -10px;
        }
    }

    @keyframes overview-rail-pin-in {
        from {
            opacity: 0;
            scale: 0.94;
            translate: 0 -10px;
        }
        to {
            opacity: 1;
            scale: 1;
            translate: 0 0;
        }
    }

    @media (prefers-reduced-motion: no-preference) {
        @supports ((animation-timeline: scroll()) and (animation-range: 0% 100%)) {
            .overview-layout :global(.overview-scroll-viewport) {
                scroll-timeline-name: --overview-scroll;
                scroll-timeline-axis: block;
            }

            .overview-rail-motion {
                animation: overview-rail-collapse auto linear both;
                animation-timeline: --overview-scroll;
                animation-range: 0px var(--overview-rail-collapse, 140px);
                will-change: opacity, scale, translate;
            }
        }

        .overview-rail-pinned .overview-rail-motion {
            animation: overview-rail-pin-in 200ms var(--ease-emphasized) both;
        }
    }

    .overview-rail-pinned .overview-rail-motion {
        opacity: 1;
        scale: 1;
        translate: 0 0;
    }

    @media (prefers-reduced-motion: reduce) {
        .overview-rail-sticky:not(.overview-rail-pinned) {
            position: static;
        }

        .overview-rail-pinned .overview-rail-motion {
            animation: none;
        }
    }
</style>
