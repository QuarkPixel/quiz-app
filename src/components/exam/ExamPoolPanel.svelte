<script lang="ts">
  import type { ExamQuestion } from "@/types";
  import { useExamSession } from "@/features/exam/context";
  import { EXAM_HEAT_MARKED_ANSWERED_COLOR } from "@/features/exam/overview";
  import {
    formatScoreNumber,
    isExamQuestionAnswered,
    questionMaxScore,
  } from "@/features/exam/scoring";
  import { QUESTION_TYPES } from "@/quiz/types/registry";
  import { MediaQuery } from "svelte/reactivity";
  import { COMPACT_LAYOUT_QUERY } from "@/config";
  import { cn } from "$lib/utils";
  import { Button } from "$lib/components/ui/button";
  import * as Tooltip from "$lib/components/ui/tooltip";
  import ScrollFade from "@/components/shared/ScrollFade.svelte";
  import IconFlagFilled from "@tabler/icons-svelte/icons/flag-filled";

  interface Props {
    /** 点击题号跳转后的可选回调（例如窄屏 `PoolDrawer` 内跳转后关闭抽屉） */
    onNavigate?: () => void;
  }

  let { onNavigate }: Props = $props();

  const session = useExamSession();
  const compact = new MediaQuery(COMPACT_LAYOUT_QUERY);

  const TYPE_ORDER: readonly ExamQuestion["type"][] = [
    "single",
    "multiple",
    "judgment",
    "blank",
    "subjective",
  ];

  const CHINESE_NUMERALS = [
    "零",
    "一",
    "二",
    "三",
    "四",
    "五",
    "六",
    "七",
    "八",
    "九",
    "十",
  ] as const;

  function toChineseNumeral(n: number): string {
    if (n >= 0 && n < CHINESE_NUMERALS.length) return CHINESE_NUMERALS[n];
    return String(n);
  }

  function previewStem(text: string): string {
    const cleaned = text.replace(/\s+/g, " ").trim();
    return cleaned.length > 64 ? `${cleaned.slice(0, 64)}…` : cleaned;
  }

  type CellState =
    "unanswered" | "answered" | "marked-unanswered" | "marked-answered";

  const STATE_LABEL: Record<CellState, string> = {
    unanswered: "未作答",
    answered: "已作答",
    "marked-unanswered": "已标记 · 未作答",
    "marked-answered": "已标记 · 已作答",
  };

  interface GroupedItem {
    question: ExamQuestion;
    globalIndex: number;
    score: number;
    state: CellState;
    isCurrent: boolean;
  }

  interface QuestionGroup {
    type: ExamQuestion["type"];
    ordinal: number;
    totalScore: number;
    items: GroupedItem[];
  }

  const markedSet = $derived(new Set(session.activeAttempt?.markedIds ?? []));
  const markedCount = $derived(
    session.questions.reduce(
      (acc, q) => acc + (markedSet.has(q.id) ? 1 : 0),
      0,
    ),
  );

  const groups = $derived.by<QuestionGroup[]>(() => {
    const answers = session.activeAttempt?.answers ?? {};
    const currentId = session.currentQuestion?.id ?? null;
    const buckets = new Map<ExamQuestion["type"], GroupedItem[]>();

    session.questions.forEach((q, idx) => {
      const answered = isExamQuestionAnswered(answers[q.id]);
      const marked = markedSet.has(q.id);
      const state: CellState = marked
        ? answered
          ? "marked-answered"
          : "marked-unanswered"
        : answered
          ? "answered"
          : "unanswered";

      const list = buckets.get(q.type) ?? [];
      list.push({
        question: q,
        globalIndex: idx + 1,
        score: questionMaxScore(q),
        state,
        isCurrent: q.id === currentId,
      });
      buckets.set(q.type, list);
    });

    const orderedTypes: ExamQuestion["type"][] = [...TYPE_ORDER];
    for (const type of buckets.keys()) {
      if (!orderedTypes.includes(type)) orderedTypes.push(type);
    }

    const result: QuestionGroup[] = [];
    let ordinal = 0;
    for (const type of orderedTypes) {
      const items = buckets.get(type);
      if (!items || items.length === 0) continue;
      ordinal += 1;
      const totalScore = items.reduce((sum, item) => sum + item.score, 0);
      result.push({
        type,
        ordinal,
        totalScore,
        items,
      });
    }
    return result;
  });

  function cellButtonVariant(
    state: CellState,
    isCurrent: boolean,
  ): "default" | "outline" | "secondary" {
    if (state === "unanswered") {
      return isCurrent ? "default" : "outline";
    }
    return "secondary";
  }

  function cellStateClass(state: CellState, isCurrent: boolean): string {
    const activeRing =
      isCurrent && state !== "unanswered"
        ? "ring-2 ring-ring/40 ring-offset-2 ring-offset-background"
        : "";
    switch (state) {
      case "unanswered":
        return isCurrent ? "" : "text-muted-foreground hover:text-foreground";
      case "answered":
        return cn(
          "border-transparent bg-success text-success-foreground hover:bg-success/90",
          activeRing,
        );
      case "marked-unanswered":
        return cn(
          "border-transparent bg-warning text-warning-foreground hover:bg-warning/90",
          activeRing,
        );
      case "marked-answered":
        return cn(
          "border-transparent text-success-foreground hover:brightness-95",
          activeRing,
        );
    }
  }

  function cellStateStyle(state: CellState): string | undefined {
    return state === "marked-answered"
      ? `background-color: ${EXAM_HEAT_MARKED_ANSWERED_COLOR}`
      : undefined;
  }

  function handleCellClick(id: string): void {
    session.goToQuestion(id);
    onNavigate?.();
  }
</script>

<ScrollFade
  enabled={!compact.current}
  fadeSize={20}
  hideScrollbar
  class="min-h-0 flex-1"
  viewportClass="overflow-visible lg:overflow-x-hidden lg:overflow-y-auto"
  contentClass="lg:flex lg:min-h-full lg:flex-col lg:justify-center"
  viewportProps={{ "aria-label": "答题卡" }}
>
  <div class="flex flex-col gap-4 px-1 py-5">
    <!-- 顶部栏：已标记计数（有标记时才显示） -->
    {#if markedCount > 0}
      <div
        class="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums"
      >
        <IconFlagFilled size={13} class="text-warning" />
        <span>已标记 {markedCount} 题</span>
      </div>
    {/if}

    <!-- 按题型分组的 5 列题号网格 -->
    {#if groups.length === 0}
      <p class="px-3 py-10 text-center text-xs text-muted-foreground/60">
        暂无题目
      </p>
    {:else}
      <div class="flex flex-col gap-4">
        {#each groups as group (group.type)}
          {@const TypeIcon = QUESTION_TYPES[group.type].icon}
          <section class="flex flex-col gap-2">
            <h3
              class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground tabular-nums"
            >
              <TypeIcon size={13} stroke={1.75} class="shrink-0" />
              <span class="truncate">
                {toChineseNumeral(group.ordinal)}、{QUESTION_TYPES[group.type]
                  .name}（{formatScoreNumber(group.totalScore)} 分）
              </span>
            </h3>

            <div class="grid grid-cols-5 gap-1.5">
              {#each group.items as item (item.question.id)}
                <Tooltip.Root delayDuration={200}>
                  <Tooltip.Trigger>
                    {#snippet child({ props })}
                      <Button
                        {...props}
                        variant={cellButtonVariant(item.state, item.isCurrent)}
                        size="default"
                        data-exam-jump={item.question.id}
                        data-cell-state={item.state}
                        aria-current={item.isCurrent ? "true" : undefined}
                        aria-label={`第 ${item.globalIndex} 题，${STATE_LABEL[item.state]}`}
                        style={cellStateStyle(item.state)}
                        class={cn(
                          "h-8 w-full rounded-md px-0 text-xs font-medium tabular-nums",
                          cellStateClass(item.state, item.isCurrent),
                        )}
                        onclick={() => handleCellClick(item.question.id)}
                      >
                        {item.globalIndex}
                      </Button>
                    {/snippet}
                  </Tooltip.Trigger>
                  <Tooltip.Content
                    sideOffset={6}
                    class="max-w-64 text-xs/relaxed"
                  >
                    <div class="flex flex-col gap-1">
                      <span class="font-medium tabular-nums">
                        第 {item.globalIndex} 题 · {STATE_LABEL[item.state]} · {formatScoreNumber(
                          item.score,
                        )} 分
                      </span>
                      <span class="line-clamp-3 text-background/75">
                        {previewStem(item.question.question)}
                      </span>
                    </div>
                  </Tooltip.Content>
                </Tooltip.Root>
              {/each}
            </div>
          </section>
        {/each}
      </div>
    {/if}

    <!-- 语义色图例（与 overview.ts 共用同一组 token） -->
    <div
      class="grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-border/60 pt-3 text-[11px] text-muted-foreground"
    >
      <div class="flex items-center gap-1.5">
        <span
          class="size-2.5 shrink-0 rounded-[3px] border border-border bg-background"
        ></span>
        <span>未答</span>
      </div>
      <div class="flex items-center gap-1.5">
        <span class="size-2.5 shrink-0 rounded-[3px] bg-success"></span>
        <span>已答</span>
      </div>
      <div class="flex items-center gap-1.5">
        <span class="size-2.5 shrink-0 rounded-[3px] bg-warning"></span>
        <span>标记未答</span>
      </div>
      <div class="flex items-center gap-1.5">
        <span
          class="size-2.5 shrink-0 rounded-[3px]"
          style:background-color={EXAM_HEAT_MARKED_ANSWERED_COLOR}
        ></span>
        <span>标记已答</span>
      </div>
    </div>
  </div>
</ScrollFade>
