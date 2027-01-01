<script lang="ts">
  import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
  import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
  import * as Tooltip from "$lib/components/ui/tooltip";
  import { Kbd } from "$lib/components/ui/kbd";
  import { useExamSession } from "@/features/exam/context";
  import { formatExamTimer } from "@/features/exam/format";
  import {
    formatScoreNumber,
    isExamQuestionAnswered,
    questionMaxScore,
  } from "@/features/exam/scoring";
  import { QUESTION_TYPES } from "@/quiz/types/registry";
  import { appSound } from "@/sound";
  import { cn } from "$lib/utils";
  import IconArrowLeft from "@tabler/icons-svelte/icons/arrow-left";
  import IconClock from "@tabler/icons-svelte/icons/clock";
  import IconClockExclamation from "@tabler/icons-svelte/icons/clock-exclamation";
  import IconFlag from "@tabler/icons-svelte/icons/flag";
  import IconFlagFilled from "@tabler/icons-svelte/icons/flag-filled";
  import IconSend from "@tabler/icons-svelte/icons/send";

  interface Props {
    onBack: () => void;
  }

  let { onBack }: Props = $props();

  const session = useExamSession();

  const question = $derived(session.currentQuestion);
  const typeIcon = $derived(
    question ? (QUESTION_TYPES[question.type]?.icon ?? null) : null,
  );
  const maxScore = $derived(question ? questionMaxScore(question) : 0);
  const isMarked = $derived(
    question
      ? (session.activeAttempt?.markedIds.includes(question.id) ?? false)
      : false,
  );

  const timerDisplay = $derived.by(() => {
    if (session.remainingMs !== null) {
      if (session.isTimeUp) {
        const overMs = Math.max(
          0,
          session.elapsedMs - (session.durationMs ?? 0),
        );
        return `超时 ${formatExamTimer(overMs)}`;
      }
      return `剩余 ${formatExamTimer(session.remainingMs)}`;
    }
    return `用时 ${formatExamTimer(session.elapsedMs)}`;
  });

  const rawElapsedPct = $derived.by(() => {
    const total = session.durationMs;
    if (total === null || total <= 0) return 0;
    return Math.max(0, (session.elapsedMs / total) * 100);
  });

  const elapsedPct = $derived(Math.min(100, rawElapsedPct));

  /** 0%–20% 进度区间内，已过进度条底色从透明平滑过渡到实色。 */
  const fillStrength = $derived(Math.min(1, Math.max(0, elapsedPct / 20)));
  const fillPct = $derived(Math.round(fillStrength * 100));
  /** 底色过半时切换为反白文字，避免浅底白字或灰底灰字。 */
  const invertTimerText = $derived(fillStrength >= 0.5);

  const timerTooltip = $derived.by(() => {
    const total = session.durationMs;
    if (total === null || total <= 0) return "";
    return `${formatExamTimer(session.elapsedMs)} / ${formatExamTimer(total)}（${rawElapsedPct.toFixed(1)}%）`;
  });

  const unansweredCount = $derived.by(() => {
    const answers = session.activeAttempt?.answers ?? {};
    let count = 0;
    for (const q of session.questions) {
      if (!isExamQuestionAnswered(answers[q.id])) count += 1;
    }
    return count;
  });

  function handleSubmit(): void {
    session.submit();
    appSound.play("round-complete");
  }

  function toggleMark(): void {
    if (!question) return;
    const nextMarked = !isMarked;
    session.toggleMark(question.id);
    appSound.play(nextMarked ? "option-select" : "option-deselect");
  }
</script>

<div class="flex flex-col gap-0.5">
  <div class="flex min-h-8 items-center justify-between gap-2">
    <Tooltip.Root delayDuration={300}>
      <Tooltip.Trigger>
        {#snippet child({ props })}
          <PointerBlurButton
            {...props}
            variant="ghost"
            size="sm"
            class="-ml-2.5 text-muted-foreground hover:text-foreground"
            onclick={onBack}
          >
            <IconArrowLeft size={16} stroke={1.75} />
            返回
          </PointerBlurButton>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content side="bottom" class="flex-col items-start gap-0.5">
        <span class="flex items-center gap-2">
          返回首页<Kbd class="text-xs">Esc</Kbd>
        </span>
        <span class="text-background/70">保留当前答卷与计时</span>
      </Tooltip.Content>
    </Tooltip.Root>

    {#if session.durationMs !== null}
      <Tooltip.Root delayDuration={200}>
        <Tooltip.Trigger>
          {#snippet child({ props })}
            {#if session.isTimeUp}
              <div
                {...props}
                class="inline-flex items-center gap-1.5 rounded-full border border-destructive bg-destructive px-2.5 py-0.5 text-xs font-medium text-destructive-foreground tabular-nums"
                role="timer"
                aria-live="off"
              >
                <IconClockExclamation size={14} stroke={1.75} />
                <span>{timerDisplay}</span>
              </div>
            {:else}
              <div
                {...props}
                class="relative inline-flex items-center overflow-hidden rounded-full border border-border bg-card text-xs font-medium tabular-nums"
                role="timer"
                aria-live="off"
              >
                <span
                  class="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-foreground"
                >
                  <IconClock size={14} stroke={1.75} />
                  <span>{timerDisplay}</span>
                </span>
                <span
                  class={cn(
                    "pointer-events-none absolute inset-0 inline-flex items-center gap-1.5 px-2.5 py-0.5 transition-[clip-path,background-color,color] duration-300 ease-out motion-reduce:transition-none",
                    invertTimerText ? "text-background" : "text-foreground",
                  )}
                  style:background-color={`color-mix(in oklab, var(--foreground) ${fillPct}%, transparent)`}
                  style:clip-path={`inset(0 ${100 - elapsedPct}% 0 0)`}
                  aria-hidden="true"
                >
                  <IconClock size={14} stroke={1.75} />
                  <span>{timerDisplay}</span>
                </span>
              </div>
            {/if}
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="bottom" class="tabular-nums">
          {timerTooltip}
        </Tooltip.Content>
      </Tooltip.Root>
    {:else}
      <div
        class="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-0.5 text-xs font-medium text-foreground tabular-nums"
        role="timer"
        aria-live="off"
      >
        <IconClock size={14} stroke={1.75} />
        <span>{timerDisplay}</span>
      </div>
    {/if}

    {#if question}
      <ConfirmActionButton
        variant="default"
        size="sm"
        onConfirm={handleSubmit}
        confirmClass="ring-2 ring-foreground/30"
      >
        {#snippet children({ confirming })}
          <IconSend size={14} stroke={1.75} />
          {#if confirming}
            {unansweredCount > 0
              ? `仍有 ${unansweredCount} 题未答，确认交卷`
              : "再次点击确认交卷"}
          {:else}
            交卷
          {/if}
        {/snippet}
      </ConfirmActionButton>
    {:else}
      <span class="w-12" aria-hidden="true"></span>
    {/if}
  </div>

  {#if question}
    <div class="flex min-h-8 items-center gap-3">
      {#if typeIcon}
        {#key question.type}
          {@const TypeIcon = typeIcon}
          <TypeIcon
            size={16}
            stroke={1.75}
            class="shrink-0 text-muted-foreground"
          />
        {/key}
      {/if}

      <div class="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <span class="truncate font-mono text-xs">
          {question.id}
        </span>
        <PointerBlurButton
          variant={isMarked ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={isMarked}
          class={cn(
            "gap-1.5 text-xs",
            !isMarked && "text-muted-foreground hover:text-foreground",
          )}
          onclick={toggleMark}
        >
          {#if isMarked}
            <IconFlagFilled size={14} class="text-warning" />
            已标记
          {:else}
            <IconFlag size={14} stroke={1.75} />
            标记
          {/if}
        </PointerBlurButton>
      </div>

      <span
        class="ml-auto shrink-0 text-xs font-medium text-muted-foreground tabular-nums"
      >
        {formatScoreNumber(maxScore)} 分
      </span>
    </div>
  {/if}
</div>
