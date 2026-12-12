<script lang="ts">
    import type { Snippet } from "svelte";
    import type { Question } from "@/types";
    import type { HTMLAttributes } from "svelte/elements";
    import { cn } from "$lib/utils";
    import { QUESTION_TYPES } from "@/quiz/types/registry";
    import RichText from "@/components/shared/RichText.svelte";
    import IconCheck from "@tabler/icons-svelte/icons/check";

    interface Props extends HTMLAttributes<HTMLDivElement> {
        question: Question;
        /** 题干右侧紧贴的内联内容（如复制按钮）。 */
        action?: Snippet;
        /** 整行最右侧内容（如进度指示器、题号、编辑按钮）。 */
        trailing?: Snippet;
        /** 是否显示左侧勾选框（总览筛选面板展开时开启） */
        selectable?: boolean;
        /** 勾选状态 */
        checked?: boolean;
        /** 切换勾选回调 */
        onToggleSelect?: () => void;
    }

    let {
        question,
        action,
        trailing,
        selectable = false,
        checked = false,
        onToggleSelect,
        class: className,
        ...rest
    }: Props = $props();

    const ReviewComponent = $derived(QUESTION_TYPES[question.type].Review);
</script>

<div
    class={cn(
        "border-border/60 bg-muted/40 flex gap-3 rounded-lg border px-4 py-3 transition-[background-color,border-color,box-shadow] duration-300",
        selectable && checked && "border-primary/40 bg-primary/5",
        className,
    )}
    {...rest}
>
    {#if selectable}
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
                "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                checked
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-foreground/25 bg-background hover:border-foreground/50",
            )}
        >
            {#if checked}
                <IconCheck size={12} stroke={2.5} />
            {/if}
        </button>
    {/if}

    <div class="flex min-w-0 flex-1 flex-col gap-2">
        <div class="flex gap-2">
            <div class="flex flex-1 items-start gap-1">
                <RichText
                    text={question.question}
                    class="text-foreground flex-1 text-sm leading-relaxed font-medium"
                />
                {@render action?.()}
            </div>
            {#if trailing}
                <div class="flex shrink-0 items-center gap-2 pt-0.5">
                    {@render trailing()}
                </div>
            {/if}
        </div>

        <ReviewComponent {question} />
    </div>
</div>
