<script lang="ts">
  import type { ExamQuestion } from "@/types";
  import type { CopyQuestionStatus } from "@/quiz/session/types";
  import { formatScoreNumber } from "@/features/exam/scoring";
  import QuestionPreview from "@/components/quiz/QuestionPreview.svelte";
  import CopyQuestionButton from "@/components/quiz/CopyQuestionButton.svelte";
  import { Button } from "$lib/components/ui/button";
  import * as Tooltip from "$lib/components/ui/tooltip";
  import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
  import IconPencil from "@tabler/icons-svelte/icons/pencil";
  import IconTrash from "@tabler/icons-svelte/icons/trash";

  /**
   * 考试总览 `paper`（试卷总览）模式的单题行组件。
   */
  interface Props {
    question: ExamQuestion;
    index: number;
    maxScore: number;
    manageOpen: boolean;
    checked: boolean;
    expanded: boolean;
    highlighted?: boolean;
    canDelete: boolean;
    copyStatus: CopyQuestionStatus;
    onToggleSelect: () => void;
    onToggleExpand: () => void;
    onCopy: (e: MouseEvent) => void;
    onEdit: () => void;
    onDelete: () => void;
  }

  let {
    question,
    index,
    maxScore,
    manageOpen,
    checked,
    expanded,
    highlighted = false,
    canDelete,
    copyStatus,
    onToggleSelect,
    onToggleExpand,
    onCopy,
    onEdit,
    onDelete,
  }: Props = $props();
</script>

<QuestionPreview
  {question}
  selectable={manageOpen}
  {checked}
  {onToggleSelect}
  collapsible
  {expanded}
  {onToggleExpand}
  {highlighted}
  data-review-question-id={question.id}
>
  {#snippet status()}
    <span class="shrink-0 text-xs font-medium text-foreground tabular-nums">
      第 {index + 1} 题
    </span>
    <span class="shrink-0 text-xs text-muted-foreground tabular-nums">
      {formatScoreNumber(maxScore)} 分
    </span>
  {/snippet}

  {#snippet actions()}
    {#if !manageOpen}
      <CopyQuestionButton status={copyStatus} onclick={onCopy} />
    {/if}
    {#if manageOpen || expanded}
      <Tooltip.Root>
        <Tooltip.Trigger>
          {#snippet child({ props })}
            <Button
              {...props}
              variant="ghost"
              size="icon-xs"
              onclick={onEdit}
              aria-label="编辑题目"
              class="shrink-0 text-muted-foreground hover:text-foreground"
            >
              <IconPencil size={14} stroke={1.75} />
            </Button>
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="top">
          <span>编辑题目</span>
        </Tooltip.Content>
      </Tooltip.Root>
      <ConfirmActionButton
        variant="ghost"
        size="icon-xs"
        disabled={!canDelete}
        class="shrink-0 text-muted-foreground hover:text-destructive"
        confirmClass="bg-destructive text-destructive-foreground hover:bg-destructive hover:text-destructive-foreground px-1.5 w-auto text-[11px]"
        idleTitle={canDelete ? "删除题目" : "题库至少保留一道题目"}
        confirmTitle="再次点击确认删除"
        idleAriaLabel="删除题目"
        confirmAriaLabel="再次点击确认删除题目"
        onConfirm={onDelete}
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
