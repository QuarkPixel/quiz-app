<script lang="ts">
  import type { ExamAnswerValue, ExamQuestion } from "@/types";
  import { formatScoreNumber } from "@/features/exam/scoring";
  import { Button } from "$lib/components/ui/button";
  import RichText from "@/components/shared/RichText.svelte";
  import { cn } from "$lib/utils";
  import IconArrowUpRight from "@tabler/icons-svelte/icons/arrow-up-right";
  import IconCheck from "@tabler/icons-svelte/icons/check";
  import IconFlagFilled from "@tabler/icons-svelte/icons/flag-filled";
  import IconX from "@tabler/icons-svelte/icons/x";

  /**
   * 考试总览 `attempt`（作答中）模式的单题行组件。
   *
   * 严格不变量：严禁读取或渲染 `question.answer`（标准 / 参考答案），
   * 仅展示考生自己当前的作答状态与印章，并支持跳转回考试界面作答。
   */
  interface Props {
    question: ExamQuestion;
    index: number;
    maxScore: number;
    userAnswer: ExamAnswerValue | undefined;
    isMarked: boolean;
    highlighted?: boolean;
    onJumpToExam?: (id: string) => void;
  }

  let {
    question,
    index,
    maxScore,
    userAnswer,
    isMarked,
    highlighted = false,
    onJumpToExam,
  }: Props = $props();

  const selectedIndices = $derived(
    Array.isArray(userAnswer)
      ? userAnswer.filter((v): v is number => typeof v === "number")
      : [],
  );

  const blankAnswerText = $derived.by(() => {
    if (userAnswer === undefined) return "";
    if (Array.isArray(userAnswer)) {
      return userAnswer
        .map((v) => String(v).trim())
        .filter((v) => v.length > 0)
        .join("；");
    }
    return String(userAnswer).trim();
  });

  const subjectiveAnswerText = $derived(
    typeof userAnswer === "string" ? userAnswer.trim() : "",
  );
</script>

<div
  data-review-question-id={question.id}
  class={cn(
    "flex flex-col gap-2 rounded-lg border px-4 py-3 text-sm transition-colors",
    highlighted
      ? "border-foreground bg-muted/60"
      : "border-border/60 bg-muted/40",
  )}
>
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="flex min-w-0 items-center gap-2 text-xs">
      <span class="font-medium text-foreground tabular-nums">
        第 {index + 1} 题
      </span>
      <span class="font-mono text-muted-foreground/70">{question.id}</span>
      <span class="text-muted-foreground tabular-nums">
        {formatScoreNumber(maxScore)} 分
      </span>
      {#if isMarked}
        <span
          class="inline-flex items-center gap-0.5 text-warning"
          title="已标记"
        >
          <IconFlagFilled size={12} stroke={1.75} />
          已标记
        </span>
      {/if}
    </div>

    {#if onJumpToExam}
      <Button
        variant="ghost"
        size="xs"
        onclick={() => onJumpToExam(question.id)}
      >
        跳转作答
        <IconArrowUpRight size={12} stroke={1.75} />
      </Button>
    {/if}
  </div>

  <div class="flex items-start gap-1.5">
    <RichText
      text={question.question}
      class="min-w-0 text-sm/relaxed text-foreground select-text"
    />
    {#if question.type === "judgment" && typeof userAnswer === "boolean"}
      <span
        data-exam-answer-stamp={userAnswer ? "true" : "false"}
        aria-label={userAnswer ? "我的作答：正确" : "我的作答：错误"}
        title={userAnswer ? "我的作答：正确" : "我的作答：错误"}
        class="pointer-events-none mt-0.5 inline-flex shrink-0 items-center justify-center"
      >
        {#if userAnswer}
          <IconCheck size={18} stroke={2.75} class="-rotate-8 text-success" />
        {:else}
          <IconX size={18} stroke={2.75} class="rotate-6 text-destructive" />
        {/if}
      </span>
    {/if}
  </div>

  {#if (question.type === "single" || question.type === "multiple") && question.options}
    <div class="flex flex-col gap-1">
      {#each question.options as opt, i}
        {@const isUserSelected = selectedIndices.includes(i)}
        <div class="flex items-start gap-2 rounded px-1.5 py-1">
          <span
            class="relative mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-muted font-display-accent text-[10px] font-semibold tracking-normal text-muted-foreground"
          >
            {String.fromCharCode(65 + i)}
            {#if isUserSelected}
              <IconCheck
                size={20}
                stroke={2.75}
                data-exam-answer-stamp="selected"
                aria-label="已选择"
                class="pointer-events-none absolute -right-1.5 -bottom-1.5 -rotate-8 text-success"
              />
            {/if}
          </span>
          <RichText
            text={opt.text}
            inline
            class={cn(
              "flex-1 text-sm",
              isUserSelected ? "text-foreground" : "text-muted-foreground",
            )}
          />
        </div>
      {/each}
    </div>
  {:else if question.type === "blank"}
    <div
      class="rounded-md border border-border/50 bg-background/60 px-2.5 py-1.5 text-xs"
    >
      <span class="text-muted-foreground">我的作答：</span>
      <span
        class={cn(
          blankAnswerText
            ? "font-medium text-foreground select-text"
            : "text-muted-foreground",
        )}
      >
        {blankAnswerText || "未作答"}
      </span>
    </div>
  {:else if question.type === "subjective"}
    <div
      class="rounded-md border border-border/50 bg-background/60 px-2.5 py-1.5 text-xs"
    >
      <span class="text-muted-foreground">我的作答：</span>
      <span
        class={cn(
          subjectiveAnswerText
            ? "font-medium text-foreground select-text"
            : "text-muted-foreground",
        )}
      >
        {subjectiveAnswerText || "未作答"}
      </span>
    </div>
  {/if}
</div>
