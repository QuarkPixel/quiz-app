<script module lang="ts">
    import type { IconComponent } from "@/quiz/types/types";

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
    import * as ToggleGroup from "$lib/components/ui/toggle-group";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import { Button } from "$lib/components/ui/button";
    import { Input } from "$lib/components/ui/input";
    import IconAlignBoxLeftStretch from "@tabler/icons-svelte/icons/align-box-left-stretch";
    import IconSearch from "@tabler/icons-svelte/icons/search";
    import IconFilter from "@tabler/icons-svelte/icons/filter-2";
    import IconFilterSpark from "@tabler/icons-svelte/icons/filter-2-spark";
    import IconSortAscending from "@tabler/icons-svelte/icons/sort-ascending";
    import IconSortDescending from "@tabler/icons-svelte/icons/sort-descending";
    import {
        playSettingChoice,
        playSettingDeselect,
        playSettingToggle,
    } from "@/sound";

    /**
     * 总览筛选栏的外壳：`图标 + 展示对象 + 点线 + 搜索框 + 筛选按钮`，
     * 展开后是多组 ToggleGroup。
     *
     * 刷题与记忆两个模式的筛选栏只在三处不同：展示对象的措辞、分组定义、
     * 以及展开面板右侧那块附加内容（刷题是「导出为新题库」，记忆还多一个结果数）。
     * 外壳只此一份——以前两个文件 200 多行几乎逐行重复，改一处必须记得改另一处。
     */
    interface Props {
        /** 「展示题目」/「展示卡片」 */
        subject: string;
        searchTerm: string;
        onSearchChange: (value: string) => void;
        searchPlaceholder: string;
        searchLabel: string;
        groups: FilterGroupDef[];
        /** 排序分组（收在筛选面板内，单选 + 升降序切换） */
        sort?: SortGroupDef;
        /** 是否已经收窄了范围（按钮变绿、图标换成 spark） */
        scopeApplied: boolean;
        /** 筛选面板是否展开（支持双向绑定，总览据此同步开启题目勾选态） */
        expanded?: boolean;
        /** 展开面板底部的工具栏（全选 / 另存为新题库 / 添加题目 / 结果数） */
        actions?: Snippet;
        /** 打开总览时把焦点放到搜索框（两个模式同一套做法） */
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
        actions,
        inputRef = $bindable<HTMLInputElement | null>(null),
    }: Props = $props();

    /**
     * 这次点击是「取消」还是「选中」。
     *
     * `onValueChange` 只给新值；`group.values` 在这轮事件里还是旧值，外部重置
     * 筛选时又会整体变掉，不适合拿来判断方向。直接读按钮自己的 `data-state`
     * 最准：捕获阶段拿到的还是点击前的状态。
     *
     * 空格 / 回车由 ToggleGroup 自己的 keydown 处理，不会再派发 click，
     * 所以键盘也要在捕获阶段看一眼。
     */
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

<div class="flex flex-col gap-1">
    <div class="flex flex-wrap items-center gap-x-2 gap-y-3">
        <IconAlignBoxLeftStretch
            size={16}
            stroke={1.75}
            class="text-muted-foreground shrink-0"
        />
        <span class="shrink-0 text-sm font-medium">{subject}</span>
        <!-- 点线是装饰：窄屏把它整条收掉，宽度全让给搜索框
             （两端都是 flex-1 的话 375px 下搜索框只剩几十像素） -->
        <span
            class="dotted-leader text-muted-foreground/40 min-w-8 flex-1 max-sm:hidden"
        ></span>
        <!-- 窄屏靠 flex-1 + min-w-0 与筛选按钮挤在同一排；
             宽屏恢复成固定宽度（sm:flex-none 让 w-72 说话） -->
        <div class="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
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

        <Tooltip.Root>
            <Tooltip.Trigger>
                {#snippet child({ props })}
                    <Button
                        {...props}
                        type="button"
                        variant={expanded ? "secondary" : "ghost"}
                        class={scopeApplied || expanded
                            ? "text-success"
                            : undefined}
                        size="icon-sm"
                        aria-pressed={expanded}
                        aria-label={sort ? "筛选与排序" : "筛选"}
                        onclick={() => {
                            expanded = !expanded;
                            // 展开 / 收起是一组二值状态：与设置里的 switch 同一档
                            playSettingToggle(expanded);
                        }}
                    >
                        {#if scopeApplied}
                            <IconFilterSpark size={16} stroke={2} />
                        {:else}
                            <IconFilter size={16} stroke={2} />
                        {/if}
                    </Button>
                {/snippet}
            </Tooltip.Trigger>
            <Tooltip.Content side="top">
                <span>{sort ? "筛选与排序" : "筛选"}</span>
            </Tooltip.Content>
        </Tooltip.Root>
    </div>

    <div class="filter-collapsible" class:expanded={expanded}>
        <div class="filter-collapsible-inner">
            <div
                class="border-border/60 bg-muted/35 mt-1.5 flex flex-col gap-3 rounded-lg border p-3.5"
            >
                <div class="flex flex-wrap items-start gap-x-6 gap-y-3">
                    <!-- key 用下标：分组是静态的、不重排，用 label 做 key 会在
                         「同面板出现两个同名分组」时直接抛 each_key_duplicate -->
                    {#each groups as group, groupIndex (groupIndex)}
                        <!-- 捕获阶段只读状态、不拦事件：方向记在 pendingDeselect 里，
                             等 ToggleGroup 触发 onValueChange 时再用 -->
                        <!-- svelte-ignore a11y_no_static_element_interactions -->
                        <div
                            class="flex flex-col items-start gap-1.5"
                            onclickcapture={captureChoice}
                            onkeydowncapture={captureChoice}
                        >
                            <span class="text-muted-foreground text-xs font-medium">
                                {group.label}
                            </span>
                            <ToggleGroup.Root
                                type="multiple"
                                value={group.values}
                                spacing={1}
                                onValueChange={(v) => {
                                    const next = (v ?? []) as string[];
                                    // 多选有「进入 / 离开」两个方向：取消一项用
                                    // deselect，新选中用 select。方向来自点击前
                                    // 那颗按钮的 data-state，不依赖调用方回写时机。
                                    if (pendingDeselect) playSettingDeselect();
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
                                        aria-label={item.name ?? item.label}
                                    >
                                        {#if item.icon}
                                            <item.icon />
                                        {/if}
                                        <span class="text-xs">{item.label}</span>
                                    </ToggleGroup.Item>
                                {/each}
                            </ToggleGroup.Root>
                        </div>
                    {/each}

                    {#if sort}
                        <div class="flex flex-col items-start gap-1.5">
                            <span class="text-muted-foreground text-xs font-medium">
                                {sort.label}
                            </span>
                            <div class="flex items-center gap-1.5">
                                <ToggleGroup.Root
                                    type="single"
                                    bind:value={
                                        () => sort.value,
                                        (v) => {
                                            if (!v || v === sort.value) return;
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
                                            aria-label={item.name ?? item.label}
                                        >
                                            <span class="text-xs">{item.label}</span>
                                        </ToggleGroup.Item>
                                    {/each}
                                </ToggleGroup.Root>

                                <Tooltip.Root>
                                    <Tooltip.Trigger>
                                        {#snippet child({ props })}
                                            <Button
                                                {...props}
                                                type="button"
                                                variant="outline"
                                                size="icon-sm"
                                                aria-label={sort.direction === "asc"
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
                                            {sort.direction === "asc"
                                                ? "升序（点击切换降序）"
                                                : "降序（点击切换升序）"}
                                        </span>
                                    </Tooltip.Content>
                                </Tooltip.Root>
                            </div>
                        </div>
                    {/if}
                </div>

                {#if actions}
                    <div class="border-border/50 border-t pt-3">
                        {@render actions()}
                    </div>
                {/if}
            </div>
        </div>
    </div>
</div>
