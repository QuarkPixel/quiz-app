<script lang="ts">
  import type {
    ExamAnswerValue,
    ExamGrade,
    ExamHighlight,
    ExamQuestion,
  } from "@/types";
  import type { CopyQuestionStatus } from "@/quiz/session/types";
  import {
    formatExamUserAnswer,
    formatGradeStatusLabel,
  } from "@/features/exam/format";
  import {
    formatScoreNumber,
    isExamQuestionAnswered,
  } from "@/features/exam/scoring";
  import { computeBlankDiff } from "@/quiz/types/blank/diff";
  import { getBlankAnswers, isBlankItemCorrect } from "@/quiz/types/blank/logic";
  import QuestionPreview from "@/components/quiz/QuestionPreview.svelte";
  import CopyQuestionButton from "@/components/quiz/CopyQuestionButton.svelte";
  import BlankField from "@/components/quiz/BlankField.svelte";
  import ExamGradingBar from "@/components/exam/ExamGradingBar.svelte";
  import { cn } from "$lib/utils";
  import IconFlagFilled from "@tabler/icons-svelte/icons/flag-filled";
  import IconHighlight from "@tabler/icons-svelte/icons/highlight";

  /**
   * 考试总览 `record`（历史答卷）模式的单题行组件：
   * 展示批改徽章、标记、填空逐空 diff / 作答内容、考场勾画摘录、参考答案与实时批改栏。
   */
  interface Props {
    question: ExamQuestion;
    index: number;
    maxScore: number;
    grade: ExamGrade | undefined;
    userAnswer: ExamAnswerValue | undefined;
    highlights: readonly ExamHighlight[];
    isMarked: boolean;
    expanded: boolean;
    highlighted?: boolean;
    copyStatus: CopyQuestionStatus;
    onToggleExpand: () => void;
    onCopy: (e: MouseEvent) => void;
    onGrade: (score: number) => void;
  }

  let {
    question,
    index,
    maxScore,
    grade,
    userAnswer,
    highlights,
    isMarked,
    expanded,
    highlighted = false,
    copyStatus,
    onToggleExpand,
    onCopy,
    onGrade,
  }: Props = $props();

  const hasUserAnswer = $derived(isExamQuestionAnswered(userAnswer));

  function scoreBadgeClass(g: ExamGrade | undefined): string {
    if (!g || g.status === "pending") {
      return "border-border bg-muted text-muted-foreground";
    }
    switch (g.status) {
      case "correct":
        return "border-success/30 bg-success/10 text-success";
      case "wrong":
        return "border-destructive/30 bg-destructive/10 text-destructive";
      case "partial":
        return "border-warning/35 bg-warning/10 text-warning";
    }
  }

  function getUserBlankInputs(
    q: ExamQuestion,
    answer: unknown,
  ): {
    userBlanks: string[];
    refAnswers: string[];
    hasRef: boolean;
    count: number;
  } {
    const hasRef = q.answer !== undefined;
    const refAnswers = hasRef ? getBlankAnswers(q) : [];
    const userBlanks = Array.isArray(answer)
      ? answer.map((v) => String(v))
      : typeof answer === "string"
        ? [answer]
        : [];
    const count = Math.max(1, refAnswers.length, userBlanks.length);
    return { userBlanks, refAnswers, hasRef, count };
  }
</script>

<QuestionPreview
  {question}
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
    <span
      class={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums",
        scoreBadgeClass(grade),
      )}
    >
      <span>{formatGradeStatusLabel(grade)}</span>
      <span>·</span>
      {#if !grade || grade.status === "pending"}
        <span>待批改 / {formatScoreNumber(maxScore)} 分</span>
      {:else}
        <span>
          {formatScoreNumber(grade.score)} / {formatScoreNumber(maxScore)} 分
        </span>
      {/if}
    </span>
    {#if isMarked}
      <span
        class="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-warning/35 bg-warning/10 px-1.5 py-0.5 text-[11px] font-medium text-warning"
      >
        <IconFlagFilled size={11} />
        <span>已标记</span>
      </span>
    {/if}
  {/snippet}

  {#snippet actions()}
    <CopyQuestionButton status={copyStatus} onclick={onCopy} />
  {/snippet}

  {#snippet bodyExtra()}
    <div class="flex flex-col gap-2.5">
      <!-- 我的作答（填空题走 BlankField 逐空 diff，其余展示结构化作答块） -->
      {#if question.type === "blank"}
        {@const blankData = getUserBlankInputs(question, userAnswer)}
        <div
          class="flex flex-col gap-1.5 rounded-md border border-border/50 bg-background/60 px-3 py-2"
        >
          <span class="text-xs font-medium text-muted-foreground">
            我的作答
          </span>
          <div class="flex flex-col gap-1">
            {#each Array.from({ length: blankData.count }, (_, i) => i) as blankIdx (blankIdx)}
              {@const uVal = blankData.userBlanks[blankIdx] ?? ""}
              {@const refVal = blankData.refAnswers[blankIdx] ?? ""}
              {@const itemOk =
                blankData.hasRef && isBlankItemCorrect(refVal, uVal)}
              {@const diff =
                blankData.hasRef && !itemOk
                  ? computeBlankDiff(uVal, refVal)
                  : null}
              {@const tone = !blankData.hasRef
                ? "neutral"
                : itemOk
                  ? "success"
                  : "destructive"}
              <BlankField
                {tone}
                index={blankData.count > 1 ? blankIdx + 1 : undefined}
                ariaLabel={blankData.count > 1
                  ? `第 ${blankIdx + 1} 空作答`
                  : "我的作答"}
                disabled
              >
                {#if diff}
                  <span>
                    {#each diff as seg, segIdx (segIdx)}
                      {#if seg.type === "extra"}
                        <span class="text-destructive line-through">
                          {seg.text}
                        </span>
                      {:else if seg.type === "missing"}
                        <span
                          class="text-muted-foreground/70 underline decoration-dotted underline-offset-2"
                        >
                          {seg.text}
                        </span>
                      {:else}
                        <span>{seg.text}</span>
                      {/if}
                    {/each}
                  </span>
                {:else if uVal.trim().length > 0}
                  <span class={cn(itemOk ? "text-success" : "text-foreground")}>
                    {uVal}
                  </span>
                {:else}
                  <span class="text-sm font-normal text-muted-foreground">
                    未作答
                  </span>
                {/if}
              </BlankField>
            {/each}
          </div>
        </div>
      {:else}
        <div
          class="flex flex-col gap-1 rounded-md border border-border/50 bg-background/60 px-3 py-2 text-xs/relaxed"
        >
          <span class="font-medium text-muted-foreground">我的作答</span>
          {#if question.type === "subjective" && hasUserAnswer && typeof userAnswer === "string"}
            <div class="whitespace-pre-wrap text-foreground">
              {userAnswer}
            </div>
          {:else}
            <span
              class={cn(
                !hasUserAnswer
                  ? "text-muted-foreground"
                  : grade?.status === "correct"
                    ? "font-medium text-success"
                    : grade?.status === "wrong"
                      ? "font-medium text-destructive"
                      : "text-foreground",
              )}
            >
              {formatExamUserAnswer(question, userAnswer)}
            </span>
          {/if}
        </div>
      {/if}

      <!-- 考场勾画摘录 -->
      {#if highlights.length > 0}
        <div class="flex flex-wrap items-center gap-1.5 text-xs">
          <span class="inline-flex items-center gap-1 text-muted-foreground">
            <IconHighlight stroke={1.75} class="size-3.5" />
            <span>勾画</span>
          </span>
          {#each highlights as hl (hl.id)}
            <span
              class="rounded border border-warning/35 bg-warning/10 px-1.5 py-0.5 text-foreground"
            >
              {hl.text}
            </span>
          {/each}
        </div>
      {/if}

      <!-- 人工批改栏（实时写回当前历史答卷记录） -->
      <ExamGradingBar {question} {index} {grade} {onGrade} />
    </div>
  {/snippet}
</QuestionPreview>
