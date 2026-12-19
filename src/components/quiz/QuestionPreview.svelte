<script lang="ts">
    import type { Snippet } from "svelte";
    import type { Question } from "@/types";
    import type { HTMLAttributes } from "svelte/elements";
    import { cn } from "$lib/utils";
    import { QUESTION_TYPES } from "@/quiz/types/registry";
    import RichText from "@/components/shared/RichText.svelte";
    import DotPattern from "@/components/shared/DotPattern.svelte";
    import IconCheck from "@tabler/icons-svelte/icons/check";

    interface Props extends HTMLAttributes<HTMLDivElement> {
        question: Question;
        /** 顶部元数据行：题号右侧的附加状态（如连对进度指示器 / 记忆标熟按钮）。 */
        status?: Snippet;
        /** 顶部元数据行最右侧的操作按钮（如复制、编辑）。 */
        actions?: Snippet;
        /** 是否显示顶部左侧勾选框（总览筛选面板展开时开启） */
        selectable?: boolean;
        /** 勾选状态 */
        checked?: boolean;
        /** 切换勾选回调 */
        onToggleSelect?: () => void;
    }

    let {
        question,
        status,
        actions,
        selectable = false,
        checked = false,
        onToggleSelect,
        class: className,
        ...rest
    }: Props = $props();

    const ReviewComponent = $derived(QUESTION_TYPES[question.type].Review);

    function handleCardClick(e: MouseEvent): void {
        if (!selectable) return;
        const target = e.target as Element | null;
        if (target?.closest("button, a, input, [role='button']")) return;
        onToggleSelect?.();
    }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    onclick={handleCardClick}
    class={cn(
        "border-border/60 bg-muted/40 relative isolate flex flex-col gap-2.5 overflow-hidden rounded-lg border px-4 py-3.5 transition-[background-color,border-color,box-shadow] duration-300",
        selectable && "cursor-pointer select-none",
        selectable && checked && "border-primary/40 bg-primary/5",
        selectable && !checked && "hover:border-foreground/25",
        className,
    )}
    {...rest}
>
    <DotPattern
        variant="corner"
        corner="bottom-right"
        class="text-muted -z-1"
    />
    <!-- 第一行：左（滑入式复选框 + 题号 + 状态），右（复制 / 编辑等操作） -->
    <div class="flex min-h-6 items-center justify-between gap-2">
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

        {#if actions && !selectable}
            <div
                class="text-muted-foreground flex shrink-0 items-center gap-0.5"
            >
                {@render actions()}
            </div>
        {/if}
    </div>

    <!-- 第二行：题干（独占整行，自然换行、支持多段 / 列表 / 代码块） -->
    <RichText
        text={question.question}
        class="text-foreground text-sm leading-relaxed font-medium"
    />

    <!-- 第三行：答案 / 选项预览 -->
    <ReviewComponent {question} />
</div>
