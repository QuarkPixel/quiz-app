<script lang="ts">
    import { onMount, type Snippet } from "svelte";
    import { isCoarsePointer } from "$lib/utils";
    import type {
        FilterGroupDef,
        SortGroupDef,
    } from "@/components/shared/FilterBar.svelte";
    import OverviewRail from "./OverviewRail.svelte";
    import OverviewFilterBar from "./OverviewFilterBar.svelte";
    import OverviewList from "./OverviewList.svelte";
    import type { QuestionGroup, QuestionRowContext } from "./list/types";

    /**
     * 总览窗口的内部版面（刷题 / 记忆共用，由 `LazyDialog` 提供外层弹窗壳与标题栏）。
     *
     * 版面只有上下两块：
     *   上：一条横向 rail —— 整排卡片（统计卡 + 热力图卡），高度一致，省垂直空间
     *   下：标题（展示题目 / 展示卡片）+ 虚拟列表，**只有列表可滚**
     *
     * 外层 `LazyDialog`（`variant="wide"`）本身 `overflow-hidden`，不会出现
     * 「两个滚动区域打架」——触摸屏上手指划哪一块都不再有歧义。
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
        expanded?: boolean;
        onExpandedChange?: (expanded: boolean) => void;
        selectedCount?: number;
        allSelected?: boolean;
        onToggleSelectAll?: () => void;
        onCreate?: () => void;
        createLabel?: string;
        onExport: () => void;
        onBatchMaster?: () => void;
        onBatchUnmaster?: () => void;
        onBatchDelete?: () => void;
        resultCount: number;
    }

    interface OverviewListConfig {
        groups: QuestionGroup[];
        withHeaders: boolean;
        jumpTarget: string | null;
        onJumpHandled: () => void;
        highlightId?: string | null;
        emptyText: string;
    }

    interface Props {
        /**
         * rail 里的**全部**卡片。由调用方原样画（`{@render cards()}`）——
         * 卡片在哪个文件、有几张、谁带热力图，版面一概不管。
         */
        cards: Snippet;
        filter: OverviewFilterConfig;
        list: OverviewListConfig;
        row: Snippet<[QuestionRowContext]>;
    }

    let { cards, filter, list, row }: Props = $props();

    let searchInputRef = $state<HTMLInputElement | null>(null);

    // 挂载后把焦点交给搜索框（无论同步命中缓存还是异步加载完成）；触屏设备不抢焦点，免得弹键盘。
    onMount(() => {
        if (!isCoarsePointer) searchInputRef?.focus();
    });
</script>

<div class="pt-3">
    <OverviewRail label="题库统计与热力图">
        {@render cards()}
    </OverviewRail>
</div>

<div class="flex min-h-0 flex-1 flex-col gap-3 px-5 pt-4 pb-3">
    <OverviewFilterBar
        subject={filter.subject}
        searchTerm={filter.searchTerm}
        onSearchChange={filter.onSearchChange}
        searchPlaceholder={filter.searchPlaceholder}
        searchLabel={filter.searchLabel}
        groups={filter.groups}
        sort={filter.sort}
        scopeApplied={filter.scopeApplied}
        bind:expanded={
            () => filter.expanded ?? false,
            (next) => filter.onExpandedChange?.(next)
        }
        selectedCount={filter.selectedCount}
        allSelected={filter.allSelected}
        onToggleSelectAll={filter.onToggleSelectAll}
        onCreate={filter.onCreate}
        createLabel={filter.createLabel}
        onExport={filter.onExport}
        onBatchMaster={filter.onBatchMaster}
        onBatchUnmaster={filter.onBatchUnmaster}
        onBatchDelete={filter.onBatchDelete}
        resultCount={filter.resultCount}
        bind:inputRef={searchInputRef}
    />

    <OverviewList
        grouped={list.groups}
        withHeaders={list.withHeaders}
        jumpTarget={list.jumpTarget}
        onJumpHandled={list.onJumpHandled}
        highlightId={list.highlightId}
        emptyText={list.emptyText}
        {row}
    />
</div>
