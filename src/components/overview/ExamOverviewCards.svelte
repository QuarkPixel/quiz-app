<script lang="ts">
  import type { ExamAnswerValue, ExamQuestion } from "@/types";
  import { buildExamHeatmapCells } from "@/features/exam/overview";
  import { computeWeightedProgress } from "@/features/exam/scoring";
  import IconGauge from "@tabler/icons-svelte/icons/gauge";
  import IconProgressCheck from "@tabler/icons-svelte/icons/progress-check";
  import HeatmapCard from "./HeatmapCard.svelte";
  import OverviewCard from "./OverviewCard.svelte";

  /**
   * 考试模式作答中（`attempt`）那一排统计卡片，按出现顺序写在一个文件里：
   *
   *   1. 已答 / 未答 / 已标记
   *   2. 预计进度（按题型加权，含实际与预计双标记进度条）
   *   3. 答题热力图（点击跳题）
   *
   * 与 `QuizOverviewCards.svelte` / `MemoryOverviewCards.svelte` **同一套规格**、
   * 平行对称置于 `src/components/overview/`：直接输出同级 `OverviewCard` +
   * `HeatmapCard`，由外层 `<OverviewRail>` 提供统一 128px 高度、横向滚动与边缘渐变，
   * 供 `ExamOverview` 作答中总览使用。
   */
  interface Props {
    questions: readonly ExamQuestion[];
    answers: Readonly<Record<string, ExamAnswerValue>>;
    markedIds: readonly string[];
    currentId?: string | null;
    elapsedMs: number;
    /** 考试总时长（分钟）；为 `null` 或 `<= 0` 时视为不限时 */
    durationMinutes: number | null;
    /** 点击热力图格子时跳转到对应题目 */
    onJump?: (id: string) => void;
  }

  let {
    questions,
    answers,
    markedIds,
    currentId = null,
    elapsedMs,
    durationMinutes,
    onJump,
  }: Props = $props();

  const progress = $derived(
    computeWeightedProgress(
      questions,
      answers,
      elapsedMs,
      durationMinutes,
      markedIds,
    ),
  );

  const isTimed = $derived(durationMinutes !== null && durationMinutes > 0);

  function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
  }

  function formatEquiv(value: number): string {
    if (!Number.isFinite(value)) return "0";
    const rounded = Math.round(value * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  const actualPct = $derived(
    Math.round(clamp01(progress.actualWeightRatio) * 100),
  );
  const expectedPct = $derived(
    isTimed ? Math.round(clamp01(progress.expectedWeightRatio) * 100) : null,
  );

  const isBehind = $derived(
    expectedPct !== null &&
      clamp01(progress.actualWeightRatio) + 1e-6 <
        clamp01(progress.expectedWeightRatio),
  );

  const equivDelta = $derived(
    isTimed ? progress.actualQuestionEquiv - progress.expectedQuestionEquiv : 0,
  );

  const pacingText = $derived.by(() => {
    if (!isTimed) return "不限时 · 按题型加权";
    const absDelta = Math.round(Math.abs(equivDelta) * 10) / 10;
    if (absDelta < 0.1) return "目前进度持平";
    const label = formatEquiv(absDelta);
    return equivDelta > 0 ? `目前领先 ${label} 题` : `目前落后 ${label} 题`;
  });

  const barAriaLabel = $derived(
    isTimed
      ? `实际加权进度 ${actualPct}%，预计进度 ${expectedPct}%`
      : `实际加权进度 ${actualPct}%`,
  );

  const statusSegments = $derived.by(() =>
    [
      {
        label: "已答",
        count: progress.answeredCount,
        colorClass: "text-success",
      },
      {
        label: "未答",
        count: progress.remainingCount,
        colorClass: "text-foreground/40",
      },
      {
        label: "已标记",
        count: progress.markedCount,
        colorClass: "text-warning",
      },
    ].filter((item) => item.count > 0),
  );
</script>

<OverviewCard
  title={statusSegments.length > 0
    ? statusSegments.map((item) => item.label).join(" / ")
    : "答题情况"}
  class="min-w-44"
  contentClass="justify-between gap-1"
>
  {#snippet decor()}
    <IconProgressCheck size={96} class="absolute -right-4 -bottom-5" />
  {/snippet}

  <span
    class="text-2xl font-semibold whitespace-nowrap text-foreground/10 tabular-nums *:font-display-accent"
  >
    {#if statusSegments.length > 0}
      {#each statusSegments as seg, i (seg.label)}{#if i > 0}&thinsp;/&thinsp;{/if}<span
          class={seg.colorClass}
        >
          {seg.count}
        </span>{/each}
    {:else}
      <span class="text-foreground/40">0</span>
    {/if}
  </span>
  <span class="text-xs text-muted-foreground tabular-nums">
    共 {progress.totalCount} 题
  </span>
</OverviewCard>

<OverviewCard
  title="预计进度"
  class="w-60"
  contentClass="justify-between gap-1"
>
  {#snippet decor()}
    <IconGauge size={88} class="absolute -top-3 -right-1 rotate-12" />
  {/snippet}

  <div class="flex flex-col gap-1.5">
    <div class="flex items-baseline justify-between gap-2">
      <span
        class={[
          "font-display-accent text-2xl leading-none font-semibold tabular-nums",
          isBehind ? "text-warning" : "text-success",
        ]}
      >
        {actualPct}%
      </span>
      <span class="truncate text-xs text-muted-foreground tabular-nums">
        {#if isTimed}
          {formatEquiv(progress.actualQuestionEquiv)} / 预计 {formatEquiv(
            progress.expectedQuestionEquiv,
          )} 题
        {:else}
          约 {formatEquiv(progress.actualQuestionEquiv)} / {progress.totalCount}
          题
        {/if}
      </span>
    </div>

    <div
      role="progressbar"
      aria-label={barAriaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={actualPct}
      class="relative h-1.5 w-full rounded-full bg-foreground/10"
    >
      <div
        class={[
          "h-full rounded-full transition-[width] duration-300 ease-out motion-reduce:transition-none",
          isBehind ? "bg-warning" : "bg-success",
        ]}
        style:width="{actualPct}%"
      ></div>
      {#if expectedPct !== null}
        <div
          data-slot="exam-expected-progress-marker"
          title="预计进度 {expectedPct}%"
          class="pointer-events-none absolute top-1/2 h-3 w-0.5 -translate-1/2 rounded-full bg-foreground/75"
          style:left="{expectedPct}%"
        ></div>
      {/if}
    </div>
  </div>

  <span class="truncate text-xs text-muted-foreground tabular-nums">
    {pacingText}
  </span>
</OverviewCard>

<HeatmapCard
  title="答题热力图"
  count={progress.totalCount}
  cells={() => buildExamHeatmapCells(questions, answers, markedIds, currentId)}
  {onJump}
/>
