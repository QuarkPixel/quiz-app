<script lang="ts">
    import { type Snippet, untrack } from "svelte";
    import type { Question } from "@/types";
    import type { HTMLAttributes } from "svelte/elements";
    import { cn, prefersReducedMotion } from "$lib/utils";
    import { Button } from "$lib/components/ui/button";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import { QUESTION_TYPES } from "@/quiz/types/registry";
    import RichText from "@/components/shared/RichText.svelte";
    import DotPattern from "@/components/shared/DotPattern.svelte";
    import { playSettingToggle } from "@/sound";
    import IconCheck from "@tabler/icons-svelte/icons/check";
    import IconChevronDown from "@tabler/icons-svelte/icons/chevron-down";

    interface Props extends HTMLAttributes<HTMLDivElement> {
        question: Question;
        /** 顶部元数据行：题号右侧的附加状态（如连对进度指示器 / 记忆标熟按钮）。 */
        status?: Snippet;
        /** 顶部元数据行最右侧的操作按钮（如复制、编辑、删除）。 */
        actions?: Snippet;
        /** 是否显示顶部左侧勾选框（总览管理模式开启时） */
        selectable?: boolean;
        /** 勾选状态 */
        checked?: boolean;
        /** 切换勾选回调 */
        onToggleSelect?: () => void;
        /** 是否支持折叠收起答案 / 选项预览（总览默认开启且默认收起） */
        collapsible?: boolean;
        /** 当前是否展开答案 / 选项预览 */
        expanded?: boolean;
        /** 切换展开 / 收起回调 */
        onToggleExpand?: () => void;
        /** 跳转落地后的短时高亮光环 */
        highlighted?: boolean;
    }

    let {
        question,
        status,
        actions,
        selectable = false,
        checked = false,
        onToggleSelect,
        collapsible = false,
        expanded = false,
        onToggleExpand,
        highlighted = false,
        class: className,
        ...rest
    }: Props = $props();

    const ReviewComponent = $derived(QUESTION_TYPES[question.type].Review);
    const isCollapsed = $derived(collapsible && !expanded);
    const showBody = $derived(!isCollapsed);

    // 保留 DOM 至收起 CSS Grid 过渡结束，收起态彻底卸载 ReviewComponent 避免无谓内存占用。
    let bodyMounted = $state(untrack(() => !isCollapsed));
    let bodyOpen = $state(untrack(() => !isCollapsed));
    let bodyCloseTimer: ReturnType<typeof setTimeout> | null = null;
    let bodyOpenRaf: number | null = null;

    function clearBodyTimers(): void {
        if (bodyCloseTimer !== null) {
            clearTimeout(bodyCloseTimer);
            bodyCloseTimer = null;
        }
        if (bodyOpenRaf !== null) {
            cancelAnimationFrame(bodyOpenRaf);
            bodyOpenRaf = null;
        }
    }

    function finishBodyClose(): void {
        clearBodyTimers();
        if (!showBody) bodyMounted = false;
    }

    $effect(() => {
        const shouldShow = showBody;
        untrack(() => {
            clearBodyTimers();
            if (shouldShow) {
                const wasMounted = bodyMounted;
                bodyMounted = true;
                if (prefersReducedMotion || wasMounted) {
                    bodyOpen = true;
                } else {
                    bodyOpen = false;
                    bodyOpenRaf = requestAnimationFrame(() => {
                        bodyOpenRaf = null;
                        if (showBody) bodyOpen = true;
                    });
                }
            } else {
                bodyOpen = false;
                if (prefersReducedMotion) {
                    bodyMounted = false;
                } else if (bodyMounted) {
                    // 兜底：若 transitionend 未触发（如后台标签页 / 测试环境），超时后仍释放 DOM。
                    bodyCloseTimer = setTimeout(finishBodyClose, 260);
                }
            }
        });
        return clearBodyTimers;
    });

    function handleBodyTransitionEnd(e: TransitionEvent): void {
        if (e.target !== e.currentTarget) return;
        if (e.propertyName !== "grid-template-rows") return;
        if (!showBody) finishBodyClose();
    }

    /** 收起态将多行/代码块题干压平为单行摘要，配合 `h-6 truncate` 保证所有收起卡片严格等高。 */
    const collapsedStem = $derived(
        isCollapsed
            ? question.question
                  .replace(/```[^\n`]*/g, "")
                  .replace(/\r\n?|\n/g, " ")
                  .replace(/\s+/g, " ")
                  .trim()
            : "",
    );

    function handleCardClick(e: MouseEvent): void {
        const target = e.target as Element | null;
        if (target?.closest("button, a, input, [role='button']")) return;
        if (selectable) {
            onToggleSelect?.();
            return;
        }
        if (!collapsible) return;
        // 用户划词选中文本时不误触展开/收起
        if (window.getSelection()?.toString()) return;
        playSettingToggle(!expanded);
        onToggleExpand?.();
    }

    function handleToggleExpand(e: MouseEvent): void {
        e.stopPropagation();
        playSettingToggle(!expanded);
        onToggleExpand?.();
    }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    onclick={handleCardClick}
    class={cn(
        "border-border/60 bg-muted/40 relative isolate flex flex-col overflow-hidden rounded-lg border px-4 py-3.5 transition-[background-color,border-color,box-shadow] duration-300",
        selectable && "cursor-pointer select-none",
        !selectable && collapsible && "hover:border-foreground/20 cursor-pointer",
        selectable && checked && "border-primary/40 bg-primary/5",
        selectable && !checked && "hover:border-foreground/25",
        highlighted && "border-foreground/20 ring-2 ring-foreground/20",
        className,
    )}
    {...rest}
>
    <DotPattern
        variant="corner"
        corner="bottom-right"
        class="text-muted -z-1 top-auto h-24 transform-gpu"
    />
    <!-- 第一行：左（滑入式复选框 + 题号 + 状态），右（操作 + 展开按钮） -->
    <div class="flex h-6 items-center justify-between gap-2">
        <div class="flex min-w-0 items-center">
            <div
                class={cn("select-checkbox-slot", selectable && "open")}
                inert={!selectable}
            >
                <div class="select-checkbox-slot-inner">
                    <div class="p-0.5">
                        <button
                            type="button"
                            role="checkbox"
                            aria-checked={checked}
                            aria-label={`选择题目 ${question.id}`}
                            onclick={(e) => {
                                e.stopPropagation();
                                onToggleSelect?.();
                            }}
                            class={cn(
                                "flex size-4 shrink-0 items-center justify-center rounded border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                checked
                                    ? "border-primary bg-primary text-primary-foreground"
                                    : "border-foreground/25 bg-background hover:border-foreground/50",
                            )}
                        >
                            {#if checked}
                                <IconCheck size={12} stroke={2.5} />
                            {/if}
                        </button>
                    </div>
                </div>
            </div>

            <div class="flex min-w-0 items-center gap-2">
                <span class="text-muted-foreground shrink-0 font-mono text-xs">
                    {question.id}
                </span>
                {@render status?.()}
            </div>
        </div>

        {#if actions || collapsible}
            <div
                class="text-muted-foreground flex shrink-0 items-center gap-0.5"
            >
                {@render actions?.()}
                {#if collapsible}
                    <Tooltip.Root>
                        <Tooltip.Trigger>
                            {#snippet child({ props })}
                                <Button
                                    {...props}
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    aria-expanded={expanded}
                                    aria-label={expanded
                                        ? "收起答案"
                                        : "展开答案"}
                                    onclick={handleToggleExpand}
                                    class="text-muted-foreground hover:text-foreground shrink-0"
                                >
                                    <IconChevronDown
                                        size={15}
                                        stroke={1.9}
                                        class={cn(
                                            "transition-transform duration-200",
                                            expanded && "rotate-180",
                                        )}
                                    />
                                </Button>
                            {/snippet}
                        </Tooltip.Trigger>
                        <Tooltip.Content side="top">
                            <span>{expanded ? "收起详情" : "展开详情"}</span>
                        </Tooltip.Content>
                    </Tooltip.Root>
                {/if}
            </div>
        {/if}
    </div>

    <!-- 第二行：收起态固定单行截断保证严格等高，展开态展示完整多段/列表/代码块题干 -->
    {#if isCollapsed}
        <div
            data-preview-stem="collapsed"
            class="text-foreground mt-2.5 h-6 truncate text-sm leading-6 font-medium"
        >
            <RichText text={collapsedStem} inline class="whitespace-nowrap" />
        </div>
    {:else}
        <RichText
            text={question.question}
            class="text-foreground mt-2.5 text-sm leading-6 font-medium"
        />
    {/if}

    <!-- 第三行：答案 / 选项预览（总览默认收起，CSS Grid 0fr ↔ 1fr 过渡） -->
    {#if bodyMounted}
        <div
            data-preview-body
            class={cn("preview-body", bodyOpen && "open")}
            ontransitionend={handleBodyTransitionEnd}
        >
            <div class="preview-body-inner">
                <div class="pt-2.5">
                    <ReviewComponent {question} />
                </div>
            </div>
        </div>
    {/if}
</div>

<style>
    .preview-body {
        display: grid;
        grid-template-rows: 0fr;
        transition: grid-template-rows 200ms var(--ease-emphasized);
    }
    .preview-body.open {
        grid-template-rows: 1fr;
    }
    .preview-body-inner {
        overflow: hidden;
        min-height: 0;
    }
    @media (prefers-reduced-motion: reduce) {
        .preview-body {
            transition-duration: 0s;
        }
    }
</style>
