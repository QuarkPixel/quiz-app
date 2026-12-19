<script lang="ts">
    import FilterBar, {
        type FilterGroupDef,
        type SortGroupDef,
    } from "@/components/shared/FilterBar.svelte";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import { Button } from "$lib/components/ui/button";
    import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
    import IconCheck from "@tabler/icons-svelte/icons/check";
    import IconChecks from "@tabler/icons-svelte/icons/checks";
    import IconDatabaseExport from "@tabler/icons-svelte/icons/database-export";
    import IconPlus from "@tabler/icons-svelte/icons/plus";
    import IconRotateClockwise from "@tabler/icons-svelte/icons/rotate-clockwise";
    import IconTrash from "@tabler/icons-svelte/icons/trash";

    /**
     * 总览下半部分的那条「标题」——`展示题目` / `展示卡片`。
     *
     * 两个模式以前各有一份 `ReviewFilterBar` / `MemoryFilterBar`，除了文案与分组
     * 定义之外逐行重复（连导出按钮的显隐规则都是抄的）。现在文案与分组都是数据，
     * 外壳只有这一份：标题 + 点线 + 搜索框 + 筛选按钮 + 右侧「导出 / 结果数」。
     */
    interface Props {
        /** 「展示题目」/「展示卡片」 */
        subject: string;
        searchTerm: string;
        onSearchChange: (value: string) => void;
        searchPlaceholder: string;
        searchLabel: string;
        groups: FilterGroupDef[];
        sort?: SortGroupDef;
        /** 是否已经收窄了范围（按钮变绿、图标换成 spark） */
        scopeApplied: boolean;
        /** 筛选面板展开状态（双向绑定，同步控制列表勾选态） */
        expanded?: boolean;
        /** 已勾选数量（> 0 时展示「另存为新题库」按钮） */
        selectedCount?: number;
        /** 当前展示项是否已全选 */
        allSelected?: boolean;
        /** 切换全选 / 取消全选 */
        onToggleSelectAll?: () => void;
        onCreate?: () => void;
        createLabel?: string;
        onExport: () => void;
        onBatchMaster?: () => void;
        onBatchUnmaster?: () => void;
        onBatchDelete?: () => void;
        /** 当前筛选结果数（不是分组数） */
        resultCount: number;
        /** 打开总览时把焦点放到搜索框 */
        inputRef?: HTMLInputElement | null;
    }

    let {
        subject,
        searchTerm,
        onSearchChange,
        searchPlaceholder,
        searchLabel,
        groups,
        sort,
        scopeApplied,
        expanded = $bindable(false),
        selectedCount = 0,
        allSelected = false,
        onToggleSelectAll,
        onCreate,
        createLabel = "添加题目",
        onExport,
        onBatchMaster,
        onBatchUnmaster,
        onBatchDelete,
        resultCount,
        inputRef = $bindable<HTMLInputElement | null>(null),
    }: Props = $props();
</script>

<FilterBar
    {subject}
    {searchTerm}
    {onSearchChange}
    {searchPlaceholder}
    {searchLabel}
    {groups}
    {sort}
    {scopeApplied}
    bind:expanded
    bind:inputRef
>
    {#snippet actions()}
        <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2.5">
                {#if onToggleSelectAll}
                    <Button
                        type="button"
                        variant={allSelected ? "secondary" : "outline"}
                        size="xs"
                        disabled={resultCount === 0}
                        onclick={onToggleSelectAll}
                        class="rounded-full tracking-normal"
                    >
                        <IconChecks size={14} stroke={1.75} />
                        {allSelected ? "取消全选" : "全选"}
                    </Button>
                {/if}
                <span class="text-muted-foreground text-xs tabular-nums">
                    {resultCount} 道{#if selectedCount > 0} · 已选 {selectedCount} 道{/if}
                </span>
            </div>

            <!-- 批量操作与另存为新题库放在添加按钮左侧：动态显隐时不会让最右侧的添加按钮发生位移 -->
            <div class="flex flex-wrap items-center gap-2">
                {#if selectedCount > 0}
                    {#if onBatchMaster}
                        <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onclick={onBatchMaster}
                            class="rounded-full tracking-normal"
                        >
                            <IconCheck size={14} stroke={1.75} />
                            标熟
                        </Button>
                    {/if}
                    {#if onBatchUnmaster}
                        <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onclick={onBatchUnmaster}
                            class="rounded-full tracking-normal"
                        >
                            <IconRotateClockwise size={14} stroke={1.75} />
                            重学
                        </Button>
                    {/if}
                    {#if onBatchDelete}
                        <ConfirmActionButton
                            variant="outline"
                            size="xs"
                            class="rounded-full tracking-normal text-destructive hover:text-destructive"
                            confirmClass="border-destructive bg-destructive text-destructive-foreground hover:bg-destructive hover:text-destructive-foreground"
                            idleTitle="删除已选项目"
                            confirmTitle="再次点击确认删除"
                            idleAriaLabel="删除已选的 {selectedCount} 道"
                            confirmAriaLabel="再次点击确认删除已选的 {selectedCount} 道"
                            onConfirm={onBatchDelete}
                        >
                            {#snippet children({ confirming })}
                                <IconTrash size={14} stroke={1.75} />
                                {confirming ? "确认删除" : "删除"}
                            {/snippet}
                        </ConfirmActionButton>
                    {/if}
                    {#if onBatchMaster || onBatchUnmaster || onBatchDelete}
                        <span
                            aria-hidden="true"
                            class="bg-border mx-0.5 h-3.5 w-px shrink-0"
                        ></span>
                    {/if}
                    <Tooltip.Root>
                        <Tooltip.Trigger>
                            {#snippet child({ props })}
                                <Button
                                    {...props}
                                    type="button"
                                    variant="outline"
                                    size="xs"
                                    onclick={onExport}
                                    class="rounded-full tracking-normal"
                                >
                                    <IconDatabaseExport
                                        size={14}
                                        stroke={1.75}
                                    />
                                    另存为新题库
                                </Button>
                            {/snippet}
                        </Tooltip.Trigger>
                        <Tooltip.Content side="top">
                            <span>将已选的 {selectedCount} 道另存为新题库</span>
                        </Tooltip.Content>
                    </Tooltip.Root>
                {/if}
                {#if onCreate}
                    <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onclick={onCreate}
                        class="rounded-full tracking-normal"
                    >
                        <IconPlus size={14} stroke={1.75} />
                        {createLabel}
                    </Button>
                {/if}
            </div>
        </div>
    {/snippet}
</FilterBar>
