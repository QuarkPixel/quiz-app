<script lang="ts">
    import type { Snippet } from "svelte";
    import FilterBar, {
        type FilterGroupDef,
        type OverviewPanelMode,
        type SortGroupDef,
    } from "@/components/shared/FilterBar.svelte";
    import { fade } from "svelte/transition";
    import { EASE_OUT } from "@/config/motion";
    import { prefersReducedMotion } from "$lib/utils";
    import { Button } from "$lib/components/ui/button";
    import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
    import { cn } from "$lib/utils";
    import IconArrowUpRight from "@tabler/icons-svelte/icons/arrow-up-right";
    import IconCheck from "@tabler/icons-svelte/icons/check";
    import IconChecks from "@tabler/icons-svelte/icons/checks";
    import IconDatabaseExport from "@tabler/icons-svelte/icons/database-export";
    import IconPlus from "@tabler/icons-svelte/icons/plus";
    import IconReplace from "@tabler/icons-svelte/icons/replace";
    import IconRotateClockwise from "@tabler/icons-svelte/icons/rotate-clockwise";
    import IconTrash from "@tabler/icons-svelte/icons/trash";

    /**
     * 总览下半部分的筛选与管理栏（`展示题目` / `展示卡片`）。
     *
     * 信息层级：
     * - 顶栏右侧 Tabs 互斥切换：「筛选 / 筛选与排序」（只读展现）vs「管理题目 / 管理卡片」（编辑态）
     * - 管理面板内左右分两块：左「批量编辑」（标熟 / 重学 / 删除已选），右为大矩形卡片入口（「另存为新题库 +」与整库「批量修改 ↗」）
     * - 「全选」脱离框外，紧贴列表上方作为选择条
     * - 独立操作「添加」由 `OverviewLayout` 悬浮在列表右下角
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
        /** 是否已经收窄了范围（筛选按钮高亮） */
        scopeApplied: boolean;
        /** 当前展开的互斥面板 */
        panelMode?: OverviewPanelMode;
        /** 管理按钮文案（如「管理题目」/「管理卡片」） */
        manageLabel?: string;
        /** 已勾选数量 */
        selectedCount?: number;
        /** 当前展示项是否已全选 */
        allSelected?: boolean;
        /** 切换全选 / 取消全选 */
        onToggleSelectAll?: () => void;
        /** 清空勾选 */
        onClearSelection?: () => void;
        /** 打开「批量修改题库」窗口（整库级） */
        onBatchEdit?: () => void;
        /** 将已选项目另存为新题库 */
        onExport?: () => void;
        onBatchMaster?: () => void;
        onBatchUnmaster?: () => void;
        onBatchDelete?: () => void;
        /** 当前筛选结果数（不是分组数） */
        resultCount: number;
        /** 顶栏最右侧附加控件（如滚动后展开/收起统计看板按钮） */
        toolbarExtra?: Snippet;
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
        panelMode = $bindable<OverviewPanelMode>("none"),
        manageLabel = "管理题目",
        selectedCount = 0,
        allSelected = false,
        onToggleSelectAll,
        onClearSelection,
        onBatchEdit,
        onExport,
        onBatchMaster,
        onBatchUnmaster,
        onBatchDelete,
        resultCount,
        toolbarExtra,
        inputRef = $bindable<HTMLInputElement | null>(null),
    }: Props = $props();

    const hasSelection = $derived(selectedCount > 0);
</script>

<FilterBar
    {subject}
    {resultCount}
    {searchTerm}
    {onSearchChange}
    {searchPlaceholder}
    {searchLabel}
    {groups}
    {sort}
    {scopeApplied}
    {manageLabel}
    {toolbarExtra}
    bind:panelMode
    bind:inputRef
>
    {#snippet managePanel()}
        <div
            class="flex flex-wrap items-center justify-between gap-4"
        >
            <!-- 左区：批量编辑（针对已勾选项目） -->
            <div class="flex flex-col items-start gap-2">
                <span class="text-muted-foreground text-xs font-medium">
                    批量编辑
                </span>
                <div class="flex flex-wrap items-center gap-1.5">
                    {#if onBatchMaster}
                        <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={!hasSelection}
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
                            disabled={!hasSelection}
                            onclick={onBatchUnmaster}
                            class="rounded-full tracking-normal"
                        >
                            <IconRotateClockwise size={14} stroke={1.75} />
                            重学
                        </Button>
                    {/if}
                    {#if (onBatchMaster || onBatchUnmaster) && onBatchDelete}
                        <span
                            aria-hidden="true"
                            class="bg-border mx-0.5 h-3.5 w-px shrink-0"
                        ></span>
                    {/if}
                    {#if onBatchDelete}
                        <ConfirmActionButton
                            variant="outline"
                            size="xs"
                            disabled={!hasSelection}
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
                                {confirming ? "确认删除" : "删除已选"}
                            {/snippet}
                        </ConfirmActionButton>
                    {/if}
                </div>
            </div>

            <!-- 右区：大矩形卡片入口（「另存为新题库 +」与整库「批量修改 ↗」） -->
            {#if onExport || onBatchEdit}
                <div
                    class="ml-auto flex flex-wrap items-center justify-end gap-2"
                >
                    {#if onExport}
                        <Button
                            type="button"
                            variant={hasSelection ? "default" : "outline"}
                            disabled={!hasSelection}
                            onclick={onExport}
                            class={cn(
                                "relative h-auto min-w-36 flex-col items-start justify-center gap-0.5 rounded-lg border px-3.5 py-2.5 pr-8 text-left",
                                hasSelection
                                    ? "border-transparent hover:bg-primary/90"
                                    : "border-border/60",
                            )}
                        >
                            <IconPlus
                                size={14}
                                stroke={1.9}
                                class={cn(
                                    "absolute top-2 right-2",
                                    hasSelection
                                        ? "text-primary-foreground/75"
                                        : "text-muted-foreground",
                                )}
                            />
                            <span
                                class="flex items-center gap-1.5 text-xs font-medium"
                            >
                                <IconDatabaseExport size={14} stroke={1.75} />
                                另存为新题库
                            </span>
                            <span
                                class={cn(
                                    "text-[11px] font-normal tabular-nums",
                                    hasSelection
                                        ? "text-primary-foreground/75"
                                        : "text-muted-foreground",
                                )}
                            >
                                {#if hasSelection}
                                    导出已选 {selectedCount} 道
                                {:else}
                                    勾选项目后可用
                                {/if}
                            </span>
                        </Button>
                    {/if}
                    {#if onBatchEdit}
                        <Button
                            type="button"
                            variant="secondary"
                            onclick={onBatchEdit}
                            class="relative h-auto min-w-36 flex-col items-start justify-center gap-0.5 rounded-lg border border-border/60 px-3.5 py-2.5 pr-8 text-left"
                        >
                            <IconArrowUpRight
                                size={14}
                                stroke={1.9}
                                class="text-muted-foreground absolute top-2 right-2"
                            />
                            <span
                                class="flex items-center gap-1.5 text-xs font-medium"
                            >
                                <IconReplace size={14} stroke={1.75} />
                                批量修改
                            </span>
                            <span
                                class="text-muted-foreground text-[11px] font-normal"
                            >
                                导出或导入新版本
                            </span>
                        </Button>
                    {/if}
                </div>
            {/if}
        </div>
    {/snippet}

    {#snippet belowPanels()}
        {@const showSelectBar = panelMode === "manage"}
        <div
            aria-hidden={!showSelectBar}
            inert={!showSelectBar}
            class={cn(
                "grid transition-[grid-template-rows,opacity,margin] duration-200 ease-emphasized motion-reduce:transition-none",
                showSelectBar
                    ? "mt-1.5 grid-rows-[1fr] opacity-100"
                    : "pointer-events-none -mt-1 grid-rows-[0fr] opacity-0",
            )}
        >
            <div class="overflow-hidden">
                <div
                    class="flex items-center justify-between gap-2 px-0.5 py-0.5"
                >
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
                            {#if hasSelection}
                                已选 {selectedCount} / {resultCount} 道
                            {:else}
                                勾选项目可批量删除、调整进度或另存为新题库
                            {/if}
                        </span>
                    </div>
                    {#if hasSelection && onClearSelection}
                        <div
                            in:fade={{
                                duration: prefersReducedMotion ? 0 : 140,
                                easing: EASE_OUT,
                            }}
                        >
                            <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onclick={onClearSelection}
                                class="text-muted-foreground hover:text-foreground h-6 px-2 text-xs"
                            >
                                清空选择
                            </Button>
                        </div>
                    {/if}
                </div>
            </div>
        </div>
    {/snippet}
</FilterBar>
