<script lang="ts">
  import RichText from "@/components/shared/RichText.svelte";
  import { useExamSession } from "@/features/exam/context";
  import {
    examOptionLetter,
    examQuestionTypeName,
    formatExamDateTime,
    formatExamDuration,
    formatExamReferenceAnswer,
    formatExamUserAnswer,
    formatGradeStatusLabel,
  } from "@/features/exam/format";
  import {
    formatScoreNumber,
    questionMaxScore,
    summarizeAttemptScores,
  } from "@/features/exam/scoring";
  import type { ExamQuestion, ExamRecord } from "@/types";

  interface Props {
    /** 试卷标题 */
    title?: string;
    /** 试卷题目列表（省略时从 ExamSession 读取） */
    questions?: readonly ExamQuestion[];
    /** 当前要导出的已归档考试记录 */
    attempt?: ExamRecord | null;
  }

  let {
    title = "考试试卷",
    questions: questionsProp,
    attempt: attemptProp,
  }: Props = $props();

  const session = useExamSession();

  const questions = $derived(questionsProp ?? session.questions);
  const attempt = $derived(attemptProp ?? null);

  const summary = $derived(
    attempt
      ? summarizeAttemptScores(
          questions,
          attempt.grades,
          attempt.config.targetMaxScore,
        )
      : null,
  );

  const markedSet = $derived(new Set(attempt?.markedIds ?? []));

  const breakdownLine = $derived.by(() => {
    if (!summary) return "";
    const segments = [
      { label: "对", count: summary.correctCount },
      { label: "错", count: summary.wrongCount },
      { label: "部分得分", count: summary.partialCount },
      { label: "待批改", count: summary.pendingCount },
    ]
      .filter((item) => item.count > 0)
      .map((item) => `${item.label} ${item.count}`);
    return [...segments, `共 ${questions.length} 题`].join(" · ");
  });
</script>

{#if attempt && summary}
  <article
    class="exam-print-root hidden bg-white text-neutral-900 print:block"
    aria-label="考试打印导出视图"
  >
    <!-- 试卷抬头与成绩汇总 -->
    <header class="mb-6 break-inside-avoid border-b border-neutral-300 pb-4">
      <h1 class="text-xl font-semibold tracking-tight text-neutral-950">
        {title}
      </h1>

      <div
        class="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-neutral-600 tabular-nums"
      >
        <span>开始时间：{formatExamDateTime(attempt.startedAt)}</span>
        {#if attempt.submittedAt !== undefined}
          <span>交卷时间：{formatExamDateTime(attempt.submittedAt)}</span>
        {/if}
        <span>用时：{formatExamDuration(attempt.elapsedMs)}</span>
        {#if attempt.config.durationMinutes !== null}
          <span>限时：{attempt.config.durationMinutes} 分钟</span>
        {:else}
          <span>限时：不限时</span>
        {/if}
      </div>

      <div
        class="mt-4 flex flex-wrap items-baseline justify-between gap-4 rounded-md border border-neutral-300 bg-neutral-50 px-4 py-3"
      >
        <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1 tabular-nums">
          {#if summary.hasScaling}
            <div class="text-lg font-semibold text-neutral-950">
              折算得分：{formatScoreNumber(
                summary.scaledAwarded,
              )}{#if summary.hasPending}
                <span class="ml-1 font-normal text-neutral-500">
                  (+{formatScoreNumber(summary.scaledPending)})
                </span>{/if}
              <span class="ml-1 text-xs font-normal text-neutral-600">
                / {formatScoreNumber(summary.scaledTotal)}
              </span>
            </div>
            <div class="text-xs text-neutral-600">
              原卷得分：{formatScoreNumber(
                summary.rawAwarded,
              )}{#if summary.hasPending}
                <span class="ml-0.5 text-neutral-500">
                  (+{formatScoreNumber(summary.rawPending)})
                </span>{/if} / {formatScoreNumber(summary.rawTotal)}
            </div>
          {:else}
            <div class="text-lg font-semibold text-neutral-950">
              得分：{formatScoreNumber(
                summary.rawAwarded,
              )}{#if summary.hasPending}
                <span class="ml-1 font-normal text-neutral-500">
                  (+{formatScoreNumber(summary.rawPending)})
                </span>{/if}
              <span class="ml-1 text-xs font-normal text-neutral-600">
                / {formatScoreNumber(summary.rawTotal)}
              </span>
            </div>
          {/if}
        </div>

        <div class="text-xs text-neutral-700 tabular-nums">
          {breakdownLine}
        </div>
      </div>
    </header>

    <!-- 逐题作答与批改明细 -->
    <ol class="space-y-3">
      {#each questions as question, index (question.id)}
        {@const grade = attempt.grades[question.id]}
        {@const maxScore = questionMaxScore(question)}
        {@const userAnswer = attempt.answers[question.id]}
        {@const refAnswer = formatExamReferenceAnswer(question)}
        {@const isMarked = markedSet.has(question.id)}
        {@const highlights = attempt.highlights[question.id] ?? []}
        <li
          class="exam-print-question break-inside-avoid rounded-md border border-neutral-300 px-3.5 py-3"
        >
          <div
            class="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200 pb-1.5"
          >
            <div class="flex items-center gap-2 text-xs">
              <span class="font-semibold text-neutral-950 tabular-nums">
                第 {index + 1} 题
              </span>
              <span
                class="rounded border border-neutral-300 px-1.5 py-0.5 text-[11px] text-neutral-700"
              >
                {examQuestionTypeName(question)}
              </span>
              {#if isMarked}
                <span
                  class="rounded border border-neutral-400 bg-neutral-100 px-1.5 py-0.5 text-[11px] text-neutral-800"
                >
                  已标记
                </span>
              {/if}
            </div>

            <div class="flex items-center gap-2 text-xs tabular-nums">
              <span class="text-neutral-600">
                {formatGradeStatusLabel(grade)}
              </span>
              <span class="font-semibold text-neutral-950">
                {#if !grade || grade.status === "pending"}
                  待批改 / {formatScoreNumber(maxScore)} 分
                {:else}
                  {formatScoreNumber(grade.score)} / {formatScoreNumber(
                    maxScore,
                  )} 分
                {/if}
              </span>
            </div>
          </div>

          <!-- 题干 -->
          <div class="text-sm/relaxed text-neutral-950">
            <RichText text={question.question} />
          </div>

          <!-- 选项 -->
          {#if question.options && question.options.length > 0}
            <ul
              class="mt-2 flex flex-col gap-1 pl-1 text-xs/relaxed text-neutral-800"
            >
              {#each question.options as option, optIdx (optIdx)}
                <li>
                  <span class="mr-1.5 font-medium tabular-nums">
                    {examOptionLetter(optIdx)}.
                  </span>
                  <RichText text={option.text} inline />
                </li>
              {/each}
            </ul>
          {/if}

          <!-- 勾画摘录 -->
          {#if highlights.length > 0}
            <div class="mt-2 text-xs text-neutral-600">
              <span class="font-medium text-neutral-700">勾画：</span>
              {highlights.map((h) => `「${h.text}」`).join(" ")}
            </div>
          {/if}

          <!-- 作答与答案对照 -->
          <div
            class="mt-2.5 grid grid-cols-1 gap-1.5 border-t border-dashed border-neutral-200 pt-2 text-xs/relaxed"
          >
            <div>
              <span class="font-medium text-neutral-700">我的作答：</span>
              {#if question.type === "subjective" && typeof userAnswer === "string" && userAnswer.trim().length > 0}
                <div class="mt-0.5 whitespace-pre-wrap text-neutral-900">
                  {userAnswer}
                </div>
              {:else}
                <span class="text-neutral-900">
                  {formatExamUserAnswer(question, userAnswer)}
                </span>
              {/if}
            </div>

            {#if question.answer !== undefined && refAnswer}
              <div>
                <span class="font-medium text-neutral-700">
                  {question.type === "subjective" ? "参考答案：" : "标准答案："}
                </span>
                {#if question.type === "subjective"}
                  <div class="mt-0.5 text-neutral-800">
                    <RichText text={refAnswer} />
                  </div>
                {:else}
                  <span class="text-neutral-900">{refAnswer}</span>
                {/if}
              </div>
            {/if}
          </div>
        </li>
      {/each}
    </ol>
  </article>
{/if}

<style>
  @media print {
    @page {
      size: A4;
      margin: 14mm;
    }

    :global(html),
    :global(body) {
      color-scheme: light !important;
      background: #ffffff !important;
      color: #171717 !important;
      height: auto !important;
      min-height: 0 !important;
      overflow: visible !important;
      margin: 0 !important;
      padding: 0 !important;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    :global(#app),
    :global([data-slot="sidebar-wrapper"]),
    :global([data-slot="sidebar-inset"]),
    :global(.app-shell),
    :global(.app-shell :has(.exam-print-root)) {
      display: block !important;
      height: auto !important;
      min-height: 0 !important;
      overflow: visible !important;
      background: #ffffff !important;
      margin: 0 !important;
      padding: 0 !important;
      box-shadow: none !important;
      border-radius: 0 !important;
    }

    :global(.app-shell > header),
    :global([data-slot="sidebar"]),
    :global([data-slot="sidebar-gap"]),
    :global([data-slot="sidebar-container"]),
    :global([data-slot="sidebar-rail"]),
    :global([data-slot="dropdown-menu-content"]),
    :global([data-slot="dropdown-menu-sub-content"]),
    :global([data-slot="context-menu-content"]),
    :global([data-slot="tooltip-content"]),
    :global([data-slot="drawer-overlay"]),
    :global([data-slot="drawer-content"]),
    :global([data-vaul-overlay]),
    :global([data-vaul-drawer]),
    :global([role="status"]) {
      display: none !important;
    }

    .exam-print-root {
      color-scheme: light;
      --background: #ffffff;
      --foreground: #171717;
      --muted: #f5f5f5;
      --muted-foreground: #525252;
      --border: #d4d4d4;
      display: block !important;
      width: 100%;
      color: #171717;
      background: #ffffff;
    }

    .exam-print-question {
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .exam-print-root :global(pre) {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      overflow: visible;
      background: #f5f5f5 !important;
      color: #171717 !important;
      border: 1px solid #e5e5e5;
    }

    .exam-print-root :global(code) {
      color: #171717 !important;
    }
  }
</style>
