<script lang="ts">
  import { untrack } from "svelte";
  import { flip } from "svelte/animate";
  import { slide } from "svelte/transition";
  import { EASE_EMPHASIZED, EASE_OUT } from "@/config/motion";
  import { useExamSession } from "@/features/exam/context";
  import {
    formatExamDateTime,
    formatExamDuration,
    formatExamTimer,
  } from "@/features/exam/format";
  import {
    buildExamHeatmapCells,
    buildExamReviewHeatmapCells,
  } from "@/features/exam/overview";
  import {
    formatScoreNumber,
    isExamQuestionAnswered,
    totalRawScore,
  } from "@/features/exam/scoring";
  import {
    parseDurationMinutesInput,
    parseTargetMaxScoreInput,
  } from "@/features/exam/settings";
  import type { SegmentedProgress } from "@/features/quiz/learningProgress";
  import { appSound, playSettingStep, playSettingToggle } from "@/sound";
  import type { ExamRecord } from "@/types";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import { Switch } from "$lib/components/ui/switch";
  import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
  import { cn, prefersReducedMotion } from "$lib/utils";
  import SegmentedProgressBar from "../shared/SegmentedProgressBar.svelte";
  import OverviewRail from "@/components/overview/OverviewRail.svelte";
  import OverviewCard from "@/components/overview/OverviewCard.svelte";
  import HeatmapCard from "@/components/overview/HeatmapCard.svelte";
  import IconClipboardCheck from "@tabler/icons-svelte/icons/clipboard-check";
  import IconClock from "@tabler/icons-svelte/icons/clock";
  import IconEye from "@tabler/icons-svelte/icons/eye";
  import IconHistory from "@tabler/icons-svelte/icons/history";
  import IconListNumbers from "@tabler/icons-svelte/icons/list-numbers";
  import IconPlayerPlay from "@tabler/icons-svelte/icons/player-play";
  import IconSend from "@tabler/icons-svelte/icons/send";
  import IconTrash from "@tabler/icons-svelte/icons/trash";
  import IconTrophy from "@tabler/icons-svelte/icons/trophy";

  interface Props {
    name: string;
    onResume?: () => void;
    onSubmitted?: (recordId: string) => void;
    onViewRecord?: (record: ExamRecord) => void;
  }

  let { name, onResume, onSubmitted, onViewRecord }: Props = $props();

  const session = useExamSession();

  const rawTotal = $derived(totalRawScore(session.questions));
  const questionCount = $derived(session.questions.length);
  const activeAttempt = $derived(session.activeAttempt);
  const isDurationLocked = $derived(Boolean(activeAttempt));
  const records = $derived(session.records);

  const initialConfig = untrack(() => session.defaultConfig);
  const untimed = $derived(session.defaultConfig.durationMinutes === null);
  let durationInput = $state<string | number | null>(
    initialConfig.durationMinutes !== null
      ? String(initialConfig.durationMinutes)
      : "60",
  );
  let targetScoreInput = $state<string | number | null>(
    initialConfig.targetMaxScore !== null
      ? formatScoreNumber(initialConfig.targetMaxScore)
      : "",
  );

  // 设置面板修改默认配置时同步到首页输入行
  $effect(() => {
    const cfg = session.defaultConfig;
    if (cfg.durationMinutes !== null) {
      durationInput = String(cfg.durationMinutes);
    }
    targetScoreInput =
      cfg.targetMaxScore !== null ? formatScoreNumber(cfg.targetMaxScore) : "";
  });

  const parsedDurationMinutes = $derived.by<number | null>(() => {
    if (untimed) return null;
    return (
      parseDurationMinutesInput(String(durationInput ?? "")) ??
      session.defaultConfig.durationMinutes
    );
  });

  const parsedTargetMaxScore = $derived.by<number | null>(() => {
    const trimmed = String(targetScoreInput ?? "").trim();
    if (!trimmed) return null;
    return (
      parseTargetMaxScoreInput(trimmed) ?? session.defaultConfig.targetMaxScore
    );
  });

  const hasCustomScale = $derived(
    parsedTargetMaxScore !== null &&
      rawTotal > 0 &&
      Math.abs(parsedTargetMaxScore - rawTotal) > 1e-6,
  );

  const EMPTY_PROGRESS: SegmentedProgress = {
    done: 0,
    seen: 0,
    total: 0,
    segments: [],
  };

  /** 进行中作答的分段进度（已答绿 + 已标记未答橙） */
  const takingProgress = $derived.by<SegmentedProgress>(() => {
    if (!activeAttempt || questionCount === 0) {
      return EMPTY_PROGRESS;
    }
    const markedSet = new Set(activeAttempt.markedIds);
    let answered = 0;
    let markedUnanswered = 0;
    for (const q of session.questions) {
      if (isExamQuestionAnswered(activeAttempt.answers[q.id])) {
        answered += 1;
      } else if (markedSet.has(q.id)) {
        markedUnanswered += 1;
      }
    }
    return {
      done: answered,
      seen: markedUnanswered,
      total: questionCount,
      segments:
        markedUnanswered > 0
          ? [{ level: 1, color: "var(--warning)", widthPercent: 100 }]
          : [],
    };
  });

  const bestRawScore = $derived.by<number | null>(() => {
    if (records.length === 0) return null;
    let best = -1;
    for (const record of records) {
      const summary = session.summarizeRecord(record);
      if (summary.rawAwarded > best) best = summary.rawAwarded;
    }
    return best >= 0 ? best : null;
  });

  const latestRecord = $derived(records[0] ?? null);

  const heatmapTitle = $derived.by(() => {
    if (activeAttempt) return "当前答题热力图";
    if (latestRecord) return "最近一次成绩";
    return "试卷热力图";
  });

  const heatmapJump = $derived<((id: string) => void) | undefined>(
    activeAttempt
      ? (id: string) => {
          session.goToQuestion(id);
          onResume?.();
        }
      : undefined,
  );

  function buildHomeHeatmapCells() {
    if (activeAttempt) {
      return buildExamHeatmapCells(
        session.questions,
        activeAttempt.answers,
        activeAttempt.markedIds,
        activeAttempt.currentId,
      );
    }
    if (latestRecord) {
      return buildExamReviewHeatmapCells(
        session.questions,
        latestRecord.grades,
        latestRecord.markedIds,
      );
    }
    return buildExamHeatmapCells(session.questions, {}, [], null);
  }

  function commitDurationConfig(): void {
    if (untimed) return;
    const parsed = parseDurationMinutesInput(String(durationInput ?? ""));
    if (parsed === null) {
      durationInput = String(session.defaultConfig.durationMinutes ?? 60);
      return;
    }
    durationInput = String(parsed);
    session.updateDefaultConfig({ durationMinutes: parsed });
    playSettingStep();
  }

  function commitTargetScoreConfig(): void {
    const trimmed = String(targetScoreInput ?? "").trim();
    if (!trimmed) {
      session.updateDefaultConfig({ targetMaxScore: null });
      playSettingStep();
      return;
    }
    const parsed = parseTargetMaxScoreInput(trimmed);
    if (parsed === null) {
      targetScoreInput =
        session.defaultConfig.targetMaxScore !== null
          ? formatScoreNumber(session.defaultConfig.targetMaxScore)
          : "";
      return;
    }
    targetScoreInput = formatScoreNumber(parsed);
    session.updateDefaultConfig({ targetMaxScore: parsed });
    playSettingStep();
  }

  function handleUntimedChange(checked: boolean): void {
    if (checked) {
      session.updateDefaultConfig({ durationMinutes: null });
    } else {
      const currentParsed = parseDurationMinutesInput(
        String(durationInput ?? ""),
      );
      const nextDuration = currentParsed ?? 60;
      durationInput = String(nextDuration);
      session.updateDefaultConfig({ durationMinutes: nextDuration });
    }
    playSettingToggle(checked);
  }

  function handleStartExam(): void {
    if (questionCount === 0) return;
    session.startExam({
      durationMinutes: parsedDurationMinutes,
      targetMaxScore: parsedTargetMaxScore,
    });
    appSound.play("session-start");
  }

  interface EntryCard {
    icon: typeof IconPlayerPlay;
    title: string;
    hint: string;
    watermark: typeof IconClipboardCheck;
  }

  const startHint = $derived(
    `${parsedDurationMinutes !== null ? `限时 ${parsedDurationMinutes} 分钟` : "不限时"} · ${
      hasCustomScale && parsedTargetMaxScore !== null
        ? `折算 ${formatScoreNumber(parsedTargetMaxScore)} 分`
        : `原卷 ${formatScoreNumber(rawTotal)} 分`
    }`,
  );
</script>

{#snippet cardProgressBar(progress: SegmentedProgress, inverted: boolean)}
  <SegmentedProgressBar
    {progress}
    class={cn(
      "pointer-events-none absolute inset-x-0 bottom-0 z-(--z-local) h-1.25 bg-foreground/15 backdrop-blur",
      inverted && "surface-inverted",
    )}
  />
{/snippet}

{#snippet entryButton(
  card: EntryCard,
  variant: "default" | "outline",
  disabled: boolean,
  progress: SegmentedProgress,
  onclick: () => void,
)}
  <Button
    {variant}
    {disabled}
    {onclick}
    class={[
      "relative isolate h-auto w-full justify-start gap-3 overflow-hidden px-4 pt-3 pb-3.5 text-left disabled:opacity-80",
      variant === "outline" && "hover:bg-secondary dark:hover:bg-secondary",
    ]}
  >
    <card.watermark class="absolute right-0 -bottom-3 size-25 opacity-20" />
    <card.icon stroke={1.5} class="size-8 shrink-0" />
    <span class="flex min-w-0 flex-col items-start">
      <span class="text-sm font-semibold">{card.title}</span>
      <span class="text-xs tabular-nums opacity-60">{card.hint}</span>
    </span>
    {@render cardProgressBar(progress, variant === "default")}
    {#if variant === "default"}
      <span
        aria-hidden="true"
        class="pointer-events-none absolute inset-0 z-(--z-local) rounded-[calc(var(--radius-lg)-1px)] inset-ring inset-ring-primary/20"
      ></span>
    {/if}
  </Button>
{/snippet}

<div class="flex w-full flex-col gap-5">
  <!-- 题库标题与单行副标题 -->
  <div class="flex flex-col gap-1">
    <h1
      class="truncate text-3xl font-semibold tracking-tight text-foreground"
      title={name}
    >
      {name}
    </h1>
    <p class="text-sm text-muted-foreground tabular-nums">
      共 {questionCount} 题 · 原卷总分 {formatScoreNumber(rawTotal)} 分
    </p>
  </div>

  <!-- 主入口卡片（镜像 MemoryHome.svelte 的 entryButton 视觉语言） -->
  {#if activeAttempt}
    <div class="flex items-stretch gap-3">
      <div class="min-w-0 flex-1">
        {@render entryButton(
          {
            icon: IconPlayerPlay,
            title: "继续考试",
            hint: `已答 ${takingProgress.done} / ${questionCount} 题 · 用时 ${formatExamTimer(session.elapsedMs)}`,
            watermark: IconClipboardCheck,
          },
          "default",
          false,
          takingProgress,
          () => onResume?.(),
        )}
      </div>

      <ConfirmActionButton
        variant="outline"
        class="h-auto shrink-0 flex-row items-center justify-center gap-2 px-5 hover:bg-secondary dark:hover:bg-secondary"
        confirmClass="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/15"
        idleTitle="交卷并保存记录"
        confirmTitle="再次点击确认交卷并保存记录"
        idleAriaLabel="交卷并保存记录"
        confirmAriaLabel="确认交卷并保存记录"
        onConfirm={() => {
          const recordId = session.submit();
          appSound.play("round-complete");
          if (recordId) onSubmitted?.(recordId);
        }}
      >
        {#snippet children({ confirming })}
          <IconSend stroke={1.5} class="size-5 shrink-0" />
          <span class="text-sm font-medium whitespace-nowrap">
            {confirming ? "确认交卷" : "交卷"}
          </span>
        {/snippet}
      </ConfirmActionButton>
    </div>
  {:else}
    {@render entryButton(
      {
        icon: IconPlayerPlay,
        title: "开始新考试",
        hint: questionCount === 0 ? "当前题库暂无题目" : startHint,
        watermark: IconClipboardCheck,
      },
      "default",
      questionCount === 0,
      EMPTY_PROGRESS,
      handleStartExam,
    )}
  {/if}

  <!-- 紧凑结构化考试参数行 -->
  <div
    class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-lg border border-border/60 bg-muted/40 px-3.5 py-2.5"
    aria-label="考试参数配置"
  >
    <div
      class={cn(
        "flex flex-wrap items-center gap-2",
        isDurationLocked && "opacity-60",
      )}
    >
      <label
        class={cn(
          "flex items-center gap-1.5 text-xs text-muted-foreground select-none",
          isDurationLocked ? "cursor-not-allowed" : "cursor-pointer",
        )}
      >
        <Switch
          checked={untimed}
          disabled={isDurationLocked}
          size="sm"
          onCheckedChange={handleUntimedChange}
        />
        <span>不限时</span>
      </label>
      {#if !untimed}
        <Label
          for="exam-duration-input"
          class="ml-1 text-xs font-medium text-muted-foreground"
        >
          考试时长
        </Label>
        <div class="flex items-center gap-1.5">
          <Input
            id="exam-duration-input"
            type="number"
            min="1"
            step="1"
            disabled={isDurationLocked}
            placeholder="60"
            class="h-7 w-16 text-center text-xs tabular-nums"
            bind:value={durationInput}
            onchange={commitDurationConfig}
          />
          <span class="text-xs text-muted-foreground">分钟</span>
        </div>
      {/if}
    </div>

    <span
      aria-hidden="true"
      class="hidden h-4 w-px shrink-0 bg-border/60 sm:block"
    ></span>

    <div class="flex items-center gap-2">
      <Label
        for="exam-target-score-input"
        class="text-xs font-medium text-muted-foreground"
      >
        目标满分
      </Label>
      <div class="flex items-center gap-1.5">
        <Input
          id="exam-target-score-input"
          type="number"
          min="1"
          step="any"
          placeholder={formatScoreNumber(rawTotal)}
          class="h-7 w-20 text-center text-xs tabular-nums"
          bind:value={targetScoreInput}
          onchange={commitTargetScoreConfig}
        />
        <span class="text-xs text-muted-foreground">分</span>
      </div>
    </div>
  </div>

  <!-- 统计卡片与热力图 -->
  <OverviewRail label="统计卡片" bleed>
    <OverviewCard
      title="题库题量"
      class="w-44"
      contentClass="justify-between gap-1"
    >
      {#snippet decor()}
        <IconListNumbers
          size={96}
          class="absolute -right-4 -bottom-5 -rotate-6"
        />
      {/snippet}

      <span class="text-2xl font-semibold text-foreground/80 tabular-nums">
        <span class="font-display-accent">{questionCount}</span>
      </span>
      <span class="text-xs text-muted-foreground tabular-nums">
        原卷总分 {formatScoreNumber(rawTotal)} 分
      </span>
    </OverviewCard>

    <OverviewCard
      title="已考次数与最高分"
      class="w-44"
      contentClass="justify-between gap-1"
    >
      {#snippet decor()}
        <IconTrophy size={88} class="absolute -top-2 -right-3 rotate-12" />
      {/snippet}

      <span
        class={cn(
          "font-display-accent text-2xl font-semibold tabular-nums",
          bestRawScore !== null ? "text-success" : "text-foreground/40",
        )}
      >
        {bestRawScore !== null ? formatScoreNumber(bestRawScore) : "--"}
      </span>
      <span class="text-xs text-muted-foreground tabular-nums">
        已考 {records.length} 次{#if bestRawScore !== null}
          · / {formatScoreNumber(rawTotal)}
        {/if}
      </span>
    </OverviewCard>

    <HeatmapCard
      title={heatmapTitle}
      count={questionCount}
      cells={buildHomeHeatmapCells}
      onJump={heatmapJump}
    />
  </OverviewRail>

  <!-- 已考记录 -->
  {#if records.length > 0}
    <section
      out:slide={{
        duration: prefersReducedMotion ? 0 : 160,
        easing: EASE_OUT,
      }}
      class="flex flex-col gap-2.5"
      aria-labelledby="exam-records-heading"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-1.5">
          <IconHistory
            size={15}
            stroke={1.75}
            class="shrink-0 text-muted-foreground"
          />
          <h2
            id="exam-records-heading"
            class="text-sm font-medium text-foreground"
          >
            已考记录
          </h2>
        </div>
        <span class="text-xs text-muted-foreground tabular-nums">
          {records.length} 条
        </span>
      </div>

      <ul class="flex flex-col gap-2">
        {#each records as record (record.id)}
          {@const summary = session.summarizeRecord(record)}
          <li
            animate:flip={{
              duration: prefersReducedMotion ? 0 : 200,
              easing: EASE_EMPHASIZED,
            }}
            out:slide={{
              duration: prefersReducedMotion ? 0 : 160,
              easing: EASE_OUT,
            }}
            class="flex flex-col gap-2.5 rounded-lg border border-border/60 bg-muted/40 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
          >
            <div class="flex min-w-0 flex-col gap-1">
              <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span
                  class="text-base font-semibold text-foreground tabular-nums"
                >
                  <span class="font-display-accent">
                    {formatScoreNumber(summary.rawAwarded)}
                  </span>{#if summary.hasPending}
                    <span
                      class="ml-0.5 text-sm font-normal text-muted-foreground"
                    >
                      (+{formatScoreNumber(summary.rawPending)})
                    </span>
                  {/if}
                  <span class="text-xs font-normal text-muted-foreground">
                    / {formatScoreNumber(summary.rawTotal)}
                  </span>
                </span>
                {#if summary.hasScaling}
                  <span
                    class="rounded-md bg-background/70 px-1.5 py-0.5 text-xs text-foreground tabular-nums"
                  >
                    折算 {formatScoreNumber(
                      summary.scaledAwarded,
                    )}{#if summary.hasPending}
                      <span class="text-muted-foreground">
                        (+{formatScoreNumber(summary.scaledPending)})
                      </span>
                    {/if}
                    / {formatScoreNumber(summary.scaledTotal)}
                  </span>
                {/if}
              </div>

              <div
                class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums"
              >
                <span>
                  {formatExamDateTime(
                    record.finishedAt ?? record.submittedAt ?? record.startedAt,
                  )}
                </span>
                <span class="inline-flex items-center gap-1">
                  <IconClock size={12} stroke={1.75} />
                  {formatExamDuration(record.elapsedMs)}
                </span>
                {#if summary.hasPending}
                  <span class="text-warning">
                    待批改 {summary.pendingCount} 题
                  </span>
                {/if}
              </div>
            </div>

            <div class="flex shrink-0 items-center gap-1">
              {#if onViewRecord}
                <Button
                  variant="outline"
                  size="sm"
                  onclick={() => onViewRecord(record)}
                >
                  <IconEye size={14} stroke={1.75} />
                  查看
                </Button>
              {/if}
              <ConfirmActionButton
                variant="ghost"
                size="icon-sm"
                class="text-muted-foreground hover:text-destructive"
                confirmClass="bg-destructive/10 text-destructive hover:bg-destructive/15 hover:text-destructive"
                idleAriaLabel="删除记录"
                confirmAriaLabel="确认删除记录"
                idleTitle="删除"
                confirmTitle="确认删除"
                onConfirm={() => {
                  session.deleteRecord(record.id);
                }}
              >
                <IconTrash size={14} stroke={1.75} />
              </ConfirmActionButton>
            </div>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</div>
