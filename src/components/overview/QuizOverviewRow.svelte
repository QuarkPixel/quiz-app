<script lang="ts">
    import type { Question } from "@/types";
    import { cn } from "$lib/utils";
    import { Button } from "$lib/components/ui/button";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
    import IconPencil from "@tabler/icons-svelte/icons/pencil";
    import IconTrash from "@tabler/icons-svelte/icons/trash";
    import StreakIndicator from "../quiz/StreakIndicator.svelte";
    import CopyQuestionButton from "../quiz/CopyQuestionButton.svelte";
    import QuestionPreview from "../quiz/QuestionPreview.svelte";
    import type { ReviewIndicator } from "./list/types";
    import type { CopyQuestionStatus } from "@/quiz/session/types";

    /**
     * 刷题模式总览的一行：题目预览 + 连对指示器 + 题号。
     *
     * 记忆模式的那一行结构不同（状态文字本身就是「标熟」按钮），所以行渲染
     * 留在各自的适配器里，`OverviewList` 只负责虚拟布局。
     */

    interface Props {
        question: Question;
        indicator: ReviewIndicator | null;
        mastered?: boolean;
        selected: boolean;
        copyStatus: CopyQuestionStatus;
        onCopy: (event: MouseEvent, question: Question) => void;
        onEdit?: (question: Question) => void;
        onDelete?: (id: string) => void;
        canDelete?: boolean;
        onMaster?: (id: string) => void;
        onUnmaster?: (id: string) => void;
        selectable?: boolean;
        checked?: boolean;
        onToggleSelect?: () => void;
        expanded?: boolean;
        onToggleExpand?: () => void;
        /** 额外的卡片样式（热力图跳转过来的高亮） */
        class?: string;
    }

    let {
        question,
        indicator,
        mastered = false,
        selected,
        copyStatus,
        onCopy,
        onEdit,
        onDelete,
        canDelete = true,
        onMaster,
        onUnmaster,
        selectable = false,
        checked = false,
        onToggleSelect,
        expanded = false,
        onToggleExpand,
        class: className,
    }: Props = $props();
</script>

<QuestionPreview
    {question}
    {selectable}
    {checked}
    {onToggleSelect}
    collapsible
    {expanded}
    {onToggleExpand}
    data-review-question-id={question.id}
    class={cn(
        selected &&
            "border-foreground/20 bg-background ring-4 ring-foreground/5",
        className,
    )}
>
    {#snippet status()}
        {#if indicator}
            {#if !selectable && mastered && onUnmaster}
                <ConfirmActionButton
                    unstyled
                    class={cn(
                        "relative inline-flex items-center justify-center rounded-full",
                        "transition-colors hover:bg-foreground/10",
                    )}
                    confirmClass="bg-destructive text-destructive-foreground hover:bg-destructive px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap"
                    idleTitle="取消掌握并重新学习"
                    confirmTitle="再次点击确认重学"
                    idleAriaLabel="取消掌握并重新学习"
                    confirmAriaLabel="再次点击确认重学"
                    onConfirm={() => onUnmaster(question.id)}
                >
                    {#snippet children({ confirming })}
                        <span class={cn(confirming && "invisible")}>
                            <StreakIndicator
                                item={indicator.item}
                                requiredStreak={indicator.requiredStreak}
                                maxLevel={indicator.maxLevel}
                                size="compact"
                                readonly
                            />
                        </span>
                        {#if confirming}
                            <span
                                class="absolute inset-0 flex items-center justify-center"
                            >
                                重学
                            </span>
                        {/if}
                    {/snippet}
                </ConfirmActionButton>
            {:else}
                <StreakIndicator
                    item={indicator.item}
                    requiredStreak={indicator.requiredStreak}
                    maxLevel={indicator.maxLevel}
                    size="compact"
                    readonly={selectable || !onMaster}
                    onMaster={!selectable && onMaster
                        ? () => onMaster(question.id)
                        : undefined}
                />
            {/if}
        {/if}
    {/snippet}
    {#snippet actions()}
        {#if !selectable}
            <CopyQuestionButton
                status={copyStatus}
                onclick={(e: MouseEvent) => onCopy(e, question)}
            />
        {/if}
        {#if selectable && onEdit}
            <Tooltip.Root>
                <Tooltip.Trigger>
                    {#snippet child({ props })}
                        <Button
                            {...props}
                            variant="ghost"
                            size="icon-xs"
                            onclick={() => onEdit(question)}
                            aria-label="编辑题目"
                            class="text-muted-foreground hover:text-foreground shrink-0"
                        >
                            <IconPencil size={14} stroke={1.75} />
                        </Button>
                    {/snippet}
                </Tooltip.Trigger>
                <Tooltip.Content side="top">
                    <span>编辑题目</span>
                </Tooltip.Content>
            </Tooltip.Root>
        {/if}
        {#if selectable && onDelete}
            <ConfirmActionButton
                variant="ghost"
                size="icon-xs"
                disabled={!canDelete}
                class="text-muted-foreground hover:text-destructive shrink-0"
                confirmClass="bg-destructive text-destructive-foreground hover:bg-destructive hover:text-destructive-foreground px-1.5 w-auto text-[11px]"
                idleTitle={canDelete ? "删除题目" : "题库至少保留一道题目"}
                confirmTitle="再次点击确认删除"
                idleAriaLabel="删除题目"
                confirmAriaLabel="再次点击确认删除题目"
                onConfirm={() => onDelete(question.id)}
            >
                {#snippet children({ confirming })}
                    {#if confirming}
                        确认删除
                    {:else}
                        <IconTrash size={14} stroke={1.75} />
                    {/if}
                {/snippet}
            </ConfirmActionButton>
        {/if}
    {/snippet}
</QuestionPreview>
