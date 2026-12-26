<script module lang="ts">
    import type { IconComponent } from "@/quiz/types/types";

    /** 顶栏右侧互斥面板模式：一次只展开「筛选」或「管理」，再次点击当前项则收起。 */
    export type OverviewPanelMode = "none" | "filter" | "manage";

    /** 筛选面板里的一组多选按钮（如「学习进度」三个选项）。 */
    export interface FilterGroupDef {
        label: string;
        /** 当前选中的值 */
        values: string[];
        /** 无障碍名（不传就用按钮文字） */
        items: {
            value: string;
            label: string;
            name?: string;
            icon?: IconComponent;
        }[];
        onChange: (values: string[]) => void;
    }

    /** 筛选面板里的单选排序分组（可选，目前仅记忆模式使用）。 */
    export interface SortGroupDef {
        label: string;
        value: string;
        direction: "asc" | "desc";
        items: {
            value: string;
            label: string;
            name?: string;
        }[];
        onChange: (value: string) => void;
        onToggleDirection: () => void;
    }
</script>

<script lang="ts">
    import type { Snippet } from "svelte";
    import { fly } from "svelte/transition";
    import { EASE_OUT } from "@/config/motion";
    import * as Card from "$lib/components/ui/card";
    import * as Tabs from "$lib/components/ui/tabs";
    import * as ToggleGroup from "$lib/components/ui/toggle-group";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import { Button } from "$lib/components/ui/button";
    import { Input } from "$lib/components/ui/input";
    import { cn, prefersReducedMotion } from "$lib/utils";
    import IconAlignBoxLeftStretch from "@tabler/icons-svelte/icons/align-box-left-stretch";
    import IconFilter from "@tabler/icons-svelte/icons/filter";
    import IconListCheck from "@tabler/icons-svelte/icons/list-check";
    import IconSearch from "@tabler/icons-svelte/icons/search";
    import IconSortAscending from "@tabler/icons-svelte/icons/sort-ascending";
    import IconSortDescending from "@tabler/icons-svelte/icons/sort-descending";
    import {
        playSettingChoice,
        playSettingDeselect,
        playSettingToggle,
    } from "@/sound";

    /**
     * 总览筛选与管理栏的外壳：
     * - 顶栏：`图标 + 展示对象 + 结果数 + 点线 + 搜索框 + Tabs 切换（筛选 / 管理，支持再次点击取消选中）`
     * - 展开/收起：外层单一 `.filter-collapsible` 做高度过渡
     * - 左右切换（筛选 ↔ 管理）：退场层脱离文档流水平滑出，舞台容器用 WAAPI 做高度 FLIP 过渡
     */
    interface Props {
        /** 「展示题目」/「展示卡片」 */
        subject: string;
        /** 当前筛选结果数（常驻展示在标题旁） */
        resultCount?: number;
        searchTerm: string;
        onSearchChange: (value: string) => void;
        searchPlaceholder: string;
        searchLabel: string;
        groups: FilterGroupDef[];
        /** 排序分组（收在筛选面板内，单选 + 升降序切换） */
        sort?: SortGroupDef;
        /** 是否已经收窄了范围（筛选按钮高亮） */
        scopeApplied: boolean;
        /** 当前展开的互斥面板：`"none" | "filter" | "manage"` */
        panelMode?: OverviewPanelMode;
        /** 管理按钮无障碍标签与 Tooltip 文案 */
        manageLabel?: string;
        /** 管理面板内容 */
        managePanel?: Snippet;
        /** 紧贴折叠面板下方、列表上方的轻量工具条（例如管理态下的「全选」行） */
        belowPanels?: Snippet;
        /** 顶栏最右侧附加控件（例如滚动收起看板后的「展开/收起看板」按钮） */
        toolbarExtra?: Snippet;
        /** 打开总览时把焦点放到搜索框（两个模式同一套做法） */
        inputRef?: HTMLInputElement | null;
    }

    let {
        subject,
        resultCount,
        searchTerm,
        onSearchChange,
        searchPlaceholder,
        searchLabel,
        groups,
        sort,
        scopeApplied,
        panelMode = $bindable<OverviewPanelMode>("none"),
        manageLabel = "管理",
        managePanel,
        belowPanels,
        toolbarExtra,
        inputRef = $bindable<HTMLInputElement | null>(null),
    }: Props = $props();

    const filterLabel = $derived(sort ? "筛选与排序" : "筛选");
    const tabValue = $derived(panelMode === "none" ? "" : panelMode);
    const panelOpen = $derived(panelMode !== "none");

    /** 折叠收起期间保留上一次激活的面板内容，避免高度动画还没走完内容就突然清空 */
    let displayedPanel = $state<"filter" | "manage">("filter");
    /** 水平切换方向：filter → manage 为 +1（向右进 / 向左出），manage → filter 为 -1 */
    let slideDirection = $state<1 | -1>(1);
    /** 仅在「已展开状态下左右切换」时触发水平滑入滑出，从收起态展开时只走垂直高度动画 */
    let animateHorizontal = $state(false);
    let stageEl: HTMLDivElement | null = null;
    let heightAnim: Animation | null = null;
    let pendingFromHeight: number | null = null;

    $effect(() => {
        if (panelMode === "filter" || panelMode === "manage") {
            displayedPanel = panelMode;
        }
    });

    $effect(() => {
        // 追踪 displayedPanel 变化：新面板挂载、旧面板已脱离文档流后，用 WAAPI 做高度 FLIP 过渡
        void displayedPanel;
        const fromHeight = pendingFromHeight;
        pendingFromHeight = null;
        if (
            fromHeight === null ||
            !stageEl ||
            prefersReducedMotion ||
            typeof stageEl.animate !== "function"
        ) {
            return;
        }
        const toHeight = stageEl.getBoundingClientRect().height;
        if (Math.abs(fromHeight - toHeight) < 0.5) return;

        heightAnim = stageEl.animate(
            [{ height: `${fromHeight}px` }, { height: `${toHeight}px` }],
            {
                duration: 200,
                easing: "cubic-bezier(0.42, 0, 0, 1)",
            },
        );
        const current = heightAnim;
        current.onfinish = current.oncancel = () => {
            if (heightAnim === current) heightAnim = null;
        };
    });

    function clearPanelOutroStyles(node: Element): void {
        const el = node as HTMLElement;
        if (el.style === undefined) return;
        el.style.position = "";
        el.style.top = "";
        el.style.left = "";
        el.style.right = "";
        el.style.pointerEvents = "";
    }

    function panelFlyIn(
        node: Element,
        params: { x: number; duration: number },
    ) {
        clearPanelOutroStyles(node);
        return fly(node, {
            x: params.x,
            duration: params.duration,
            easing: EASE_OUT,
        });
    }

    function panelFlyOut(
        node: Element,
        params: { x: number; duration: number },
    ) {
        if (params.duration > 0) {
            const el = node as HTMLElement;
            if (el.style !== undefined) {
                el.style.position = "absolute";
                el.style.top = "0";
                el.style.left = "0";
                el.style.right = "0";
                el.style.pointerEvents = "none";
            }
        }
        return fly(node, {
            x: params.x,
            duration: params.duration,
            easing: EASE_OUT,
        });
    }

    function handlePanelModeChange(raw: string): void {
        const next: OverviewPanelMode =
            raw === "filter" || raw === "manage" ? raw : "none";
        if (next === panelMode) return;
        const prev = panelMode;

        if (prev !== "none" && next !== "none") {
            slideDirection = next === "manage" ? 1 : -1;
            animateHorizontal = true;
            if (stageEl && !prefersReducedMotion) {
                pendingFromHeight = stageEl.getBoundingClientRect().height;
            }
            heightAnim?.cancel();
            heightAnim = null;
        } else {
            animateHorizontal = false;
            pendingFromHeight = null;
            heightAnim?.cancel();
            heightAnim = null;
        }

        panelMode = next;
        if (next === "filter" || next === "manage") {
            displayedPanel = next;
        }
        if (next === "none") {
            playSettingToggle(false);
        } else if (prev === "none") {
            playSettingToggle(true);
        } else {
            playSettingChoice();
        }
    }

    const slideDuration = $derived(
        animateHorizontal && !prefersReducedMotion ? 200 : 0,
    );

    let pendingDeselect = false;

    function toggleItemAt(target: EventTarget | null): HTMLElement | null {
        const element = target instanceof HTMLElement ? target : null;
        return element?.closest<HTMLElement>("[data-value][data-state]") ?? null;
    }

    function captureChoice(event: MouseEvent | KeyboardEvent): void {
        if (event instanceof KeyboardEvent) {
            if (event.key !== "Enter" && event.key !== " ") return;
        }
        pendingDeselect = toggleItemAt(event.target)?.dataset.state === "on";
    }
</script>

<Tabs.Root
    value={tabValue}
    onValueChange={handlePanelModeChange}
    allowDeselect
    class="flex flex-col gap-1"
>
    <div class="flex flex-wrap items-center gap-x-2 gap-y-3">
        <IconAlignBoxLeftStretch
            size={16}
            stroke={1.75}
            class="text-muted-foreground shrink-0"
        />
        <span class="shrink-0 text-sm font-medium">{subject}</span>
        {#if resultCount !== undefined}
            <span
                data-slot="overview-result-count"
                class="text-muted-foreground shrink-0 text-xs tabular-nums"
            >
                {resultCount} 道
            </span>
        {/if}
        <!-- 点线是装饰：窄屏把它整条收掉，中屏按剩余空间弹性收缩，保证右侧按钮组不折行 -->
        <span
            class="dotted-leader text-muted-foreground/40 min-w-0 flex-1 max-sm:hidden"
        ></span>
        <!-- 窄屏靠 flex-1 + min-w-0 与切换按钮挤在同一排；中屏适度收窄搜索框，宽屏恢复 w-72 -->
        <div class="relative min-w-0 flex-1 sm:w-60 sm:flex-none md:w-72">
            <IconSearch
                class="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
            />
            <Input
                bind:ref={inputRef}
                value={searchTerm}
                oninput={(e) => onSearchChange(e.currentTarget.value)}
                class="pl-8"
                placeholder={searchPlaceholder}
                aria-label={searchLabel}
            />
        </div>

        <Tabs.List class="shrink-0">
            <Tooltip.Root>
                <Tooltip.Trigger>
                    {#snippet child({ props })}
                        <Tabs.Trigger
                            {...props}
                            value="filter"
                            aria-label={filterLabel}
                            class={cn(
                                "px-2",
                                scopeApplied &&
                                    "text-success dark:text-success dark:data-[state=active]:text-success",
                            )}
                        >
                            <IconFilter size={15} stroke={1.9} />
                        </Tabs.Trigger>
                    {/snippet}
                </Tooltip.Trigger>
                <Tooltip.Content side="top">
                    <span>{filterLabel}</span>
                </Tooltip.Content>
            </Tooltip.Root>

            {#if managePanel}
                <Tooltip.Root>
                    <Tooltip.Trigger>
                        {#snippet child({ props })}
                            <Tabs.Trigger
                                {...props}
                                value="manage"
                                aria-label={manageLabel}
                                class="px-2"
                            >
                                <IconListCheck size={15} stroke={1.9} />
                            </Tabs.Trigger>
                        {/snippet}
                    </Tooltip.Trigger>
                    <Tooltip.Content side="top">
                        <span>{manageLabel}</span>
                    </Tooltip.Content>
                </Tooltip.Root>
            {/if}
        </Tabs.List>

        {#if toolbarExtra}
            {@render toolbarExtra()}
        {/if}
    </div>

    <div class="filter-collapsible" class:expanded={panelOpen}>
        <div class="filter-collapsible-inner">
            <!-- 使用内边框 border + ring-0，避免 Card 默认外扩 ring-1 被 overflow-hidden 裁切 -->
            <Card.Root
                size="sm"
                class="border-border/60 bg-muted/35 mt-1.5 border shadow-none ring-0"
            >
                <Card.Content class="overflow-hidden">
                    <div bind:this={stageEl} class="relative">
                        {#if displayedPanel === "filter"}
                            <div
                                data-slot="filter-tab-panel"
                                in:panelFlyIn={{
                                    x: slideDirection * 28,
                                    duration: slideDuration,
                                }}
                                out:panelFlyOut={{
                                    x: -slideDirection * 28,
                                    duration: slideDuration,
                                }}
                            >
                                <div
                                    class="flex flex-wrap items-start gap-x-6 gap-y-3"
                                >
                                    <!-- key 用下标：分组是静态的、不重排 -->
                                    {#each groups as group, groupIndex (groupIndex)}
                                        <!-- svelte-ignore a11y_no_static_element_interactions -->
                                        <div
                                            class="flex flex-col items-start gap-1.5"
                                            onclickcapture={captureChoice}
                                            onkeydowncapture={captureChoice}
                                        >
                                            <span
                                                class="text-muted-foreground text-xs font-medium"
                                            >
                                                {group.label}
                                            </span>
                                            <ToggleGroup.Root
                                                type="multiple"
                                                value={group.values}
                                                spacing={1}
                                                onValueChange={(v) => {
                                                    const next = (v ??
                                                        []) as string[];
                                                    if (pendingDeselect)
                                                        playSettingDeselect();
                                                    else playSettingChoice();
                                                    pendingDeselect = false;
                                                    group.onChange(next);
                                                }}
                                                variant="outline"
                                                size="sm"
                                                class="*:data-[state=on]:bg-primary/80 *:data-[state=on]:text-primary-foreground *:data-[state=on]:border-transparent"
                                            >
                                                {#each group.items as item (item.value)}
                                                    <ToggleGroup.Item
                                                        value={item.value}
                                                        aria-label={item.name ??
                                                            item.label}
                                                    >
                                                        {#if item.icon}
                                                            <item.icon />
                                                        {/if}
                                                        <span class="text-xs"
                                                            >{item.label}</span
                                                        >
                                                    </ToggleGroup.Item>
                                                {/each}
                                            </ToggleGroup.Root>
                                        </div>
                                    {/each}

                                    {#if sort}
                                        <div
                                            class="flex flex-col items-start gap-1.5"
                                        >
                                            <span
                                                class="text-muted-foreground text-xs font-medium"
                                            >
                                                {sort.label}
                                            </span>
                                            <div
                                                class="flex items-center gap-1.5"
                                            >
                                                <ToggleGroup.Root
                                                    type="single"
                                                    bind:value={
                                                        () => sort.value,
                                                        (v) => {
                                                            if (
                                                                !v ||
                                                                v === sort.value
                                                            )
                                                                return;
                                                            playSettingChoice();
                                                            sort.onChange(v);
                                                        }
                                                    }
                                                    spacing={1}
                                                    variant="outline"
                                                    size="sm"
                                                    class="*:data-[state=on]:bg-primary/80 *:data-[state=on]:text-primary-foreground *:data-[state=on]:border-transparent"
                                                >
                                                    {#each sort.items as item (item.value)}
                                                        <ToggleGroup.Item
                                                            value={item.value}
                                                            aria-label={item.name ??
                                                                item.label}
                                                        >
                                                            <span
                                                                class="text-xs"
                                                                >{item.label}</span
                                                            >
                                                        </ToggleGroup.Item>
                                                    {/each}
                                                </ToggleGroup.Root>

                                                <Tooltip.Root>
                                                    <Tooltip.Trigger>
                                                        {#snippet child({
                                                            props,
                                                        })}
                                                            <Button
                                                                {...props}
                                                                type="button"
                                                                variant="outline"
                                                                size="icon-sm"
                                                                aria-label={sort.direction ===
                                                                "asc"
                                                                    ? "当前升序，点击切换降序"
                                                                    : "当前降序，点击切换升序"}
                                                                onclick={() => {
                                                                    playSettingChoice();
                                                                    sort.onToggleDirection();
                                                                }}
                                                            >
                                                                {#if sort.direction === "asc"}
                                                                    <IconSortAscending
                                                                        size={15}
                                                                        stroke={1.75}
                                                                    />
                                                                {:else}
                                                                    <IconSortDescending
                                                                        size={15}
                                                                        stroke={1.75}
                                                                    />
                                                                {/if}
                                                            </Button>
                                                        {/snippet}
                                                    </Tooltip.Trigger>
                                                    <Tooltip.Content side="top">
                                                        <span>
                                                            {sort.direction ===
                                                            "asc"
                                                                ? "升序（点击切换降序）"
                                                                : "降序（点击切换升序）"}
                                                        </span>
                                                    </Tooltip.Content>
                                                </Tooltip.Root>
                                            </div>
                                        </div>
                                    {/if}
                                </div>
                            </div>
                        {:else if managePanel}
                            <div
                                data-slot="manage-tab-panel"
                                in:panelFlyIn={{
                                    x: slideDirection * 28,
                                    duration: slideDuration,
                                }}
                                out:panelFlyOut={{
                                    x: -slideDirection * 28,
                                    duration: slideDuration,
                                }}
                            >
                                {@render managePanel()}
                            </div>
                        {/if}
                    </div>
                </Card.Content>
            </Card.Root>
        </div>
    </div>

    {#if belowPanels}
        {@render belowPanels()}
    {/if}
</Tabs.Root>
