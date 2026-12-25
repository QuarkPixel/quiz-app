<script lang="ts">
    import * as Sidebar from "$lib/components/ui/sidebar";
    import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
    import * as ContextMenu from "$lib/components/ui/context-menu";
    import IdLabel from "@/components/shared/IdLabel.svelte";
    import SegmentedProgressBar from "@/components/shared/SegmentedProgressBar.svelte";
    import { BANK_MODE_META } from "@/features/bankModeMeta";
    import type { BankSummary } from "@/source/types";
    import type { BankSidebarBadge } from "./sidebarBankSummary";
    import { cn } from "$lib/utils";
    import IconArrowUp from "@tabler/icons-svelte/icons/arrow-big-up-lines";
    import IconCopy from "@tabler/icons-svelte/icons/copy";
    import IconDots from "@tabler/icons-svelte/icons/dots";
    import IconEdit from "@tabler/icons-svelte/icons/edit";
    import IconExport from "@tabler/icons-svelte/icons/upload";
    import IconTrash from "@tabler/icons-svelte/icons/trash";

    interface Props {
        bank: BankSummary;
        badge: BankSidebarBadge | undefined;
        isActive: boolean;
        isSelected: boolean;
        selectedCount: number;
        showSelectionLabel: boolean;
        showSingleBankDetails: boolean;
        exportLabel: string;
        moveToTopLabel: string;
        deleteLabel: string;
        contextMenuOpen: boolean;
        dropdownMenuOpen: boolean;
        onBankClick: (event: MouseEvent) => void;
        onPrepareContextMenu: () => void;
        onPrepareDropdownMenu: () => void;
        onContextMenuOpenChange: (open: boolean) => void;
        onDropdownMenuOpenChange: (open: boolean) => void;
        onRename: () => void;
        onDuplicate: () => void;
        onExport: () => void;
        onMoveToTop: () => void;
        onDelete: () => void;
    }

    let {
        bank,
        badge,
        isActive,
        isSelected,
        selectedCount,
        showSelectionLabel,
        showSingleBankDetails,
        exportLabel,
        moveToTopLabel,
        deleteLabel,
        contextMenuOpen,
        dropdownMenuOpen,
        onBankClick,
        onPrepareContextMenu,
        onPrepareDropdownMenu,
        onContextMenuOpenChange,
        onDropdownMenuOpenChange,
        onRename,
        onDuplicate,
        onExport,
        onMoveToTop,
        onDelete,
    }: Props = $props();

    const modeMeta = $derived(BANK_MODE_META[bank.mode]);
</script>

{#snippet bankActionItems(kind: "dropdown" | "context")}
    {@const Menu = kind === "dropdown" ? DropdownMenu : ContextMenu}
    {#if showSelectionLabel}
        <Menu.Label>
            已选 {selectedCount} 个题库
        </Menu.Label>
        <Menu.Separator />
    {/if}

    {#if showSingleBankDetails}
        <Menu.Item onSelect={onRename}>
            <IconEdit size={14} stroke={1.75} />
            <span>重命名</span>
        </Menu.Item>
        <Menu.Item onSelect={onDuplicate}>
            <IconCopy size={14} stroke={1.75} />
            <span>创建副本</span>
        </Menu.Item>
    {/if}
    <Menu.Item onSelect={onExport}>
        <IconExport size={14} stroke={1.75} />
        <span>{exportLabel}</span>
    </Menu.Item>
    <Menu.Separator />

    <Menu.Item onSelect={onMoveToTop}>
        <IconArrowUp size={14} stroke={1.75} />
        <span>{moveToTopLabel}</span>
    </Menu.Item>
    <Menu.Item variant="destructive" onSelect={onDelete}>
        <IconTrash size={14} stroke={1.75} />
        <span>{deleteLabel}</span>
    </Menu.Item>

    {#if showSingleBankDetails}
        <Menu.Separator />
        <Menu.Label class="py-1.5 leading-none">
            <IdLabel label="ID" value={bank.id} />
        </Menu.Label>
    {/if}
{/snippet}

<ContextMenu.Root open={contextMenuOpen} onOpenChange={onContextMenuOpenChange}>
    <ContextMenu.Trigger>
        {#snippet child({ props })}
            <Sidebar.MenuItem
                {...props}
                oncontextmenucapture={onPrepareContextMenu}
            >
                <Sidebar.MenuButton
                    {isActive}
                    class={[
                        "group/btn h-9.5 py-1.5 group-data-[collapsible=icon]:h-8! group-data-[collapsible=icon]:p-2!",
                        !isActive &&
                            "md:group-has-data-[sidebar=menu-action]/menu-item:pr-2!",
                        isSelected
                            ? "ring-sidebar-ring/50 bg-sidebar-accent/60 text-sidebar-accent-foreground ring-1"
                            : undefined,
                    ]}
                    onclick={onBankClick}
                    tooltipContent={bank.name}
                >
                    <!-- 左侧 16×16 锚点：展开态模式图标 ↔ 收起态首字母平滑交叉过渡 -->
                    <span
                        class="relative inline-flex size-4 shrink-0 items-center justify-center"
                        aria-hidden="true"
                    >
                        <modeMeta.icon
                            size={14}
                            stroke={1.75}
                            class="text-muted-foreground shrink-0 scale-100 opacity-100 transition-[opacity,scale] duration-200 ease-emphasized motion-reduce:transition-none group-data-[collapsible=icon]:scale-75 group-data-[collapsible=icon]:opacity-0"
                        />
                        <span
                            class="pointer-events-none absolute inset-0 inline-flex scale-75 items-center justify-center text-sm font-medium opacity-0 transition-[opacity,scale] duration-200 ease-emphasized motion-reduce:transition-none group-data-[collapsible=icon]:scale-100 group-data-[collapsible=icon]:opacity-100"
                        >
                            {bank.name.charAt(0)}
                            <modeMeta.icon
                                stroke={2.25}
                                class="text-sidebar-foreground absolute left-0 top-0 size-8! opacity-0 transition-opacity duration-300 group-hover/btn:opacity-10 motion-reduce:transition-none"
                            />
                        </span>
                    </span>
                    <span
                        class="sidebar-bank-info flex min-w-0 flex-1 flex-col gap-1"
                    >
                        <span class="flex min-w-0 items-center gap-1.5">
                            <span class="min-w-0 flex-1 truncate text-left">
                                {bank.name}
                            </span>
                            {#if badge?.mode === "memory" && badge.dueCount > 0}
                                <span
                                    class="bg-warning/15 text-warning shrink-0 rounded-full px-1.5 py-px text-[10px] font-medium leading-tight tabular-nums"
                                    title={`今日待复习 ${badge.dueCount} 张`}
                                >
                                    {badge.dueCount}
                                </span>
                            {:else if badge?.mode === "quiz" && badge.masteredCount > 0}
                                <span
                                    class="text-sidebar-foreground/50 shrink-0 text-[11px] font-normal tabular-nums"
                                    title={`已掌握 ${badge.masteredCount} / ${badge.totalCount} 题`}
                                >
                                    {badge.masteredCount}/{badge.totalCount}
                                </span>
                            {:else}
                                <span
                                    class="text-sidebar-foreground/50 shrink-0 text-[11px] font-normal tabular-nums"
                                >
                                    {bank.count}
                                </span>
                            {/if}
                        </span>
                        <SegmentedProgressBar
                            progress={badge?.progress}
                            class={cn(
                                "bg-foreground/10 h-[2px] w-full rounded-full transition-opacity duration-200 ease-emphasized motion-reduce:transition-none",
                                !isActive && "opacity-60",
                            )}
                        />
                    </span>
                </Sidebar.MenuButton>

                <DropdownMenu.Root
                    open={dropdownMenuOpen}
                    onOpenChange={onDropdownMenuOpenChange}
                >
                    <DropdownMenu.Trigger>
                        {#snippet child({ props })}
                            <Sidebar.MenuAction
                                {...props}
                                class="top-1/2! right-1.5 -translate-y-1/2 cursor-pointer"
                                onclick={onPrepareDropdownMenu}
                                showOnHover={!isActive}
                            >
                                <IconDots size={14} stroke={1.75} />
                                <span class="sr-only">操作</span>
                            </Sidebar.MenuAction>
                        {/snippet}
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content
                        side="right"
                        align="start"
                        class="w-52"
                    >
                        {@render bankActionItems("dropdown")}
                    </DropdownMenu.Content>
                </DropdownMenu.Root>
            </Sidebar.MenuItem>
        {/snippet}
    </ContextMenu.Trigger>
    <ContextMenu.Content side="right" align="start" class="w-48">
        {@render bankActionItems("context")}
    </ContextMenu.Content>
</ContextMenu.Root>

<style>
    /* 使用 data-sidebar 而非 data-slot：bits-ui Trigger 的 {...props} 会覆盖 data-slot。
       仅未选中项（无 data-active）在需要给右侧操作按钮让位时挂载 mask-image，
       平时与折叠展开动画期间不常驻离屏遮罩层，避免逐帧重算 mask 导致掉帧。 */
    .sidebar-bank-info {
        --sidebar-mask-alpha: 1;
        opacity: 1;
        translate: 0 0;
        transition:
            --sidebar-mask-alpha 180ms var(--ease-out),
            opacity 200ms var(--ease-emphasized) 50ms,
            translate 200ms var(--ease-emphasized) 50ms;
    }

    :global([data-collapsible="icon"]) .sidebar-bank-info {
        flex: none;
        width: calc(var(--sidebar-width) - 3.5rem);
        opacity: 0;
        translate: -0.5rem 0;
        pointer-events: none;
        transition:
            --sidebar-mask-alpha 180ms var(--ease-out),
            opacity 150ms var(--ease-emphasized) 0ms,
            translate 150ms var(--ease-emphasized) 0ms;
    }

    :global(
            [data-collapsible="icon"]
                [data-sidebar="menu-button"][data-active]
        )
        .sidebar-bank-info {
        width: calc(var(--sidebar-width) - 5rem);
    }

    /* 仅桌面端（>= 48rem）未选中项使用两段式 + 悬停渐变遮罩；
       手机端操作按钮常驻可见，统一走三段式预留右侧空间，不使用遮罩。 */
    @media (width >= 48rem) {
        :global(
                [data-sidebar="menu-item"]:not(
                        :has([data-sidebar="menu-button"][data-active])
                    ):hover
            )
            .sidebar-bank-info,
        :global(
                [data-sidebar="menu-item"]:not(
                        :has([data-sidebar="menu-button"][data-active])
                    ):focus-within
            )
            .sidebar-bank-info,
        :global(
                [data-sidebar="menu-item"]:not(
                        :has([data-sidebar="menu-button"][data-active])
                    ):has([data-sidebar="menu-action"][data-state="open"])
            )
            .sidebar-bank-info {
            --sidebar-mask-alpha: 0;
            mask-image: linear-gradient(
                to right,
                #000 calc(100% - 3rem),
                rgb(0 0 0 / var(--sidebar-mask-alpha)) calc(100% - 0.5rem)
            );
            -webkit-mask-image: linear-gradient(
                to right,
                #000 calc(100% - 3rem),
                rgb(0 0 0 / var(--sidebar-mask-alpha)) calc(100% - 0.5rem)
            );
            transition-delay: 40ms, 50ms, 50ms;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .sidebar-bank-info,
        :global([data-collapsible="icon"]) .sidebar-bank-info {
            transition: none;
        }
    }
</style>
