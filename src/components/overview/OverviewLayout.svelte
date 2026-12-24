<script lang="ts">
    import { onMount, type Snippet } from "svelte";
    import { fly } from "svelte/transition";
    import { circOut } from "svelte/easing";
    import { isCoarsePointer, prefersReducedMotion } from "$lib/utils";
    import { Button } from "$lib/components/ui/button";
    import type {
        FilterGroupDef,
        OverviewPanelMode,
        SortGroupDef,
    } from "@/components/shared/FilterBar.svelte";
    import OverviewRail from "./OverviewRail.svelte";
    import OverviewFilterBar from "./OverviewFilterBar.svelte";
    import OverviewList from "./OverviewList.svelte";
    import type { QuestionGroup, QuestionRowContext } from "./list/types";
    import IconPlus from "@tabler/icons-svelte/icons/plus";

    /**
     * 总览窗口的内部版面（刷题 / 记忆共用，由 `LazyDialog` 提供外层弹窗壳与标题栏）。
     *
     * 管理态下右下角浮出「添加」按钮，与管理面板内的批量操作分离。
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

    let searchInputRef = $state<HTMLInputElement | null>(null);

    const isManaging = $derived(filter.panelMode === "manage");

    // 挂载后把焦点交给搜索框；触屏设备不抢焦点，免得弹键盘。
    onMount(() => {
        if (!isCoarsePointer) searchInputRef?.focus();
    });
</script>

<div class="pt-3">
    <OverviewRail label="题库统计与热力图">
        {@render cards()}
    </OverviewRail>
</div>

<div class="relative flex min-h-0 flex-1 flex-col gap-3 px-5 pt-4 pb-3">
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
    />

    <OverviewList
        grouped={list.groups}
        expandedIds={list.expandedIds}
        withHeaders={list.withHeaders}
        jumpTarget={list.jumpTarget}
        onJumpHandled={list.onJumpHandled}
        highlightId={list.highlightId}
        emptyText={list.emptyText}
        {row}
    />

    {#if isManaging && filter.onCreate}
        <div
            data-slot="overview-floating-actions"
            transition:fly={{
                x: 24,
                duration: prefersReducedMotion ? 0 : 200,
                easing: circOut,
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
