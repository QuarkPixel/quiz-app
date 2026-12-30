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
      <Sidebar.MenuItem {...props} oncontextmenucapture={onPrepareContextMenu}>
        <Sidebar.MenuButton
          {isActive}
          class={[
            "group/btn h-9.5 py-1.5 group-data-[collapsible=icon]:h-8! group-data-[collapsible=icon]:p-2!",
            !isActive &&
              "md:group-has-data-[sidebar=menu-action]/menu-item:pr-2!",
            isSelected
              ? "bg-sidebar-accent/60 text-sidebar-accent-foreground ring-1 ring-sidebar-ring/50"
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
              class="shrink-0 scale-100 text-muted-foreground opacity-100 transition-[opacity,scale] duration-200 ease-emphasized group-data-[collapsible=icon]:scale-75 group-data-[collapsible=icon]:opacity-0 motion-reduce:transition-none"
            />
            <span
              class="pointer-events-none absolute inset-0 inline-flex scale-75 items-center justify-center text-sm font-medium opacity-0 transition-[opacity,scale] duration-200 ease-emphasized group-data-[collapsible=icon]:scale-100 group-data-[collapsible=icon]:opacity-100 motion-reduce:transition-none"
            >
              {bank.name.charAt(0)}
              <modeMeta.icon
                stroke={2.25}
                class="absolute top-0 left-0 size-8! text-sidebar-foreground opacity-0 transition-opacity duration-300 group-hover/btn:opacity-10 motion-reduce:transition-none"
              />
            </span>
          </span>
          <span class="sidebar-bank-info flex min-w-0 flex-1 flex-col gap-1">
            <span class="flex min-w-0 items-center gap-1.5">
              <span class="min-w-0 flex-1 truncate text-left">
                {bank.name}
              </span>
              {#if badge?.mode === "memory" && badge.dueCount > 0}
                <span
                  class="shrink-0 rounded-full bg-warning/15 px-1.5 py-px text-[10px] leading-tight font-medium text-warning tabular-nums"
                  title={`今日待复习 ${badge.dueCount} 张`}
                >
                  {badge.dueCount}
                </span>
              {:else if badge?.mode === "quiz" && badge.masteredCount > 0}
                <span
                  class="shrink-0 text-[11px] font-normal text-sidebar-foreground/50 tabular-nums"
                  title={`已掌握 ${badge.masteredCount} / ${badge.totalCount} 题`}
                >
                  {badge.masteredCount}/{badge.totalCount}
                </span>
              {:else}
                <span
                  class="shrink-0 text-[11px] font-normal text-sidebar-foreground/50 tabular-nums"
                >
                  {bank.count}
                </span>
              {/if}
            </span>
            <SegmentedProgressBar
              progress={badge?.progress}
              class={cn(
                "h-0.5 w-full rounded-full bg-foreground/10 transition-opacity duration-200 ease-emphasized motion-reduce:transition-none",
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
                class="sidebar-bank-action top-1/2! right-1.5 -translate-y-1/2 cursor-pointer"
                onclick={onPrepareDropdownMenu}
              >
                <IconDots size={14} stroke={1.75} />
                <span class="sr-only">操作</span>
              </Sidebar.MenuAction>
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content side="right" align="start" class="w-52">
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
       桌面端展开态始终保持 mask-image 挂载（常态 alpha 为 1，完全不透明），
       这样无论鼠标移出还是点击切换为激活态，遮罩都能平滑过渡而不会在帧 0 跳变；
       侧边栏折叠为图标态时移除 mask-image，避免折叠动画期重算离屏遮罩。 */
  .sidebar-bank-info {
    --sidebar-mask-alpha: 1;
    opacity: 1;
    translate: 0 0;
    transition:
      --sidebar-mask-alpha 160ms var(--ease-out) 60ms,
      opacity 200ms var(--ease-emphasized) 50ms,
      translate 200ms var(--ease-emphasized) 50ms;
  }

  :global([data-collapsible="icon"]) .sidebar-bank-info {
    flex: none;
    width: calc(var(--sidebar-width) - 3.5rem);
    opacity: 0;
    translate: -0.5rem 0;
    pointer-events: none;
    mask-image: none;
    -webkit-mask-image: none;
    transition:
      --sidebar-mask-alpha 160ms var(--ease-out),
      opacity 150ms var(--ease-emphasized) 0ms,
      translate 150ms var(--ease-emphasized) 0ms;
  }

  :global([data-collapsible="icon"] [data-sidebar="menu-button"][data-active])
    .sidebar-bank-info {
    width: calc(var(--sidebar-width) - 5rem);
  }

  /* 仅桌面端（>= 48rem）使用渐变遮罩与右侧滑入操作按钮；
       手机端操作按钮常驻可见，统一走三段式预留右侧空间，不使用遮罩。 */
  @media (width >= 48rem) {
    .sidebar-bank-info {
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
    }

    /* 悬停 / 聚焦 / 菜单展开（未选中项）：先淡出右侧文字（0ms），再让更多按钮滑入（60ms）。
       离开时反向错开：按钮立即收起（0ms），文字延时 60ms 恢复。
       点击选中时 MenuButton padding-right（200ms）同步让出空间，mask 保持挂载并延时 80ms 淡回 1，避免跳变。 */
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
      transition:
        --sidebar-mask-alpha 140ms var(--ease-out) 0ms,
        opacity 200ms var(--ease-emphasized) 50ms,
        translate 200ms var(--ease-emphasized) 50ms;
    }

    :global(
      [data-sidebar="menu-item"]:has([data-sidebar="menu-button"][data-active])
        .sidebar-bank-info
    ) {
      --sidebar-mask-alpha: 1;
      transition:
        --sidebar-mask-alpha 140ms var(--ease-out) 80ms,
        opacity 200ms var(--ease-emphasized) 50ms,
        translate 200ms var(--ease-emphasized) 50ms;
    }

    /* 仅桌面端展开态接管显隐与右侧滑入（折叠态交回 sidebar-menu-action 原语的
       group-data-[collapsible=icon]:* 规则处理）；
       使用 transform 而非 translate，避免与 Tailwind v4 的 -translate-y-1/2（独立 translate 属性）冲突。 */
    :global(
      [data-slot="sidebar"]:not([data-collapsible="icon"]) .sidebar-bank-action
    ) {
      opacity: 0;
      transform: translateX(0.375rem);
      pointer-events: none;
      transition:
        opacity 120ms var(--ease-out) 0ms,
        transform 150ms var(--ease-out) 0ms,
        scale 150ms var(--ease-emphasized) 0ms;
    }

    :global(
      [data-slot="sidebar"]:not([data-collapsible="icon"])
        [data-sidebar="menu-item"]:hover
        .sidebar-bank-action
    ),
    :global(
      [data-slot="sidebar"]:not([data-collapsible="icon"])
        [data-sidebar="menu-item"]:focus-within
        .sidebar-bank-action
    ),
    :global(
      [data-slot="sidebar"]:not([data-collapsible="icon"])
        [data-sidebar="menu-item"]
        .sidebar-bank-action[data-state="open"]
    ),
    :global(
      [data-slot="sidebar"]:not([data-collapsible="icon"])
        [data-sidebar="menu-item"]:has(
          [data-sidebar="menu-button"][data-active]
        )
        .sidebar-bank-action
    ) {
      opacity: 1;
      transform: translateX(0);
      pointer-events: auto;
      transition:
        opacity 150ms var(--ease-emphasized) 60ms,
        transform 180ms var(--ease-emphasized) 60ms,
        scale 150ms var(--ease-emphasized) 0ms;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .sidebar-bank-info,
    :global([data-collapsible="icon"]) .sidebar-bank-info,
    :global(.sidebar-bank-action) {
      transition: none;
    }
  }
</style>
