<script lang="ts" module>
  import type { ComponentProps } from "svelte";
  import { LazyComponent } from "$lib/lazyComponent.svelte";
  import { toastStore } from "@/features/toast.svelte";
  import type BankVersionImportDialogType from "./BankVersionImportDialog.svelte";

  export type ExamOverviewMode =
    | { kind: "paper" }
    | { kind: "attempt" }
    | { kind: "record"; recordId: string };

  const bankVersionImportDialogLoader = new LazyComponent<
    ComponentProps<typeof BankVersionImportDialogType>
  >(() => import("./BankVersionImportDialog.svelte"), {
    onError: (message) => toastStore.show("加载失败", message, "destructive"),
  });
</script>

<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { useExamSession } from "@/features/exam/context";
  import { useQuizSource } from "@/source/context";
  import {
    formatExamDuration,
    formatExamReferenceAnswer,
    formatExamTimer,
    formatExamUserAnswer,
  } from "@/features/exam/format";
  import {
    buildExamHeatmapCells,
    buildExamReviewHeatmapCells,
  } from "@/features/exam/overview";
  import {
    formatScoreNumber,
    isExamQuestionAnswered,
    questionMaxScore,
    totalRawScore,
  } from "@/features/exam/scoring";
  import { exportFilteredAsNewBank } from "@/features/overview/exportBank";
  import {
    applyBankVersionImport,
    type BankVersionAnalysis,
  } from "@/features/overview/bankVersionImport";
  import {
    deleteOverviewQuestion,
    deleteOverviewQuestions,
    saveOverviewQuestion,
  } from "@/features/overview/questionMutations";
  import { OverviewSelection } from "@/features/overview/useOverviewSelection.svelte";
  import { loadStoredState } from "@/store";
  import { QUESTION_TYPES } from "@/quiz/types/registry";
  import { QuestionCopyPattern } from "@/quiz/types/types";
  import type {
    ExamGrade,
    ExamQuestion,
    ExamQuestionType,
    ExamRecord,
    Question,
  } from "@/types";
  import type {
    FilterGroupDef,
    OverviewPanelMode,
  } from "@/components/shared/FilterBar.svelte";
  import type { QuestionGroup } from "./list/types";
  import { QuestionCopyStatusStore } from "@/components/quiz/useQuestionCopyStatus.svelte";
  import ExamOverviewCards from "./ExamOverviewCards.svelte";
  import ExamPaperRow from "./ExamPaperRow.svelte";
  import ExamAttemptRow from "./ExamAttemptRow.svelte";
  import ExamRecordRow from "./ExamRecordRow.svelte";
  import OverviewCard from "./OverviewCard.svelte";
  import HeatmapCard from "./HeatmapCard.svelte";
  import OverviewLayout from "./OverviewLayout.svelte";
  import QuestionEditorDialog from "./QuestionEditorDialog.svelte";
  import { OverviewFocusController } from "./useOverviewFocus.svelte";
  import { cn } from "$lib/utils";
  import IconCategory from "@tabler/icons-svelte/icons/category";
  import IconClock from "@tabler/icons-svelte/icons/clock";
  import IconListNumbers from "@tabler/icons-svelte/icons/list-numbers";
  import IconProgressCheck from "@tabler/icons-svelte/icons/progress-check";
  import IconTrophy from "@tabler/icons-svelte/icons/trophy";

  /**
   * 考试模式统一总览：由 `ExamOverviewMode` 判别联合驱动三种形态，共用
   * `OverviewLayout` / `OverviewCard` / `HeatmapCard` / `OverviewFilterBar` /
   * `OverviewList` / `QuestionPreview`：
   *
   * - `paper`：主页下的「试卷总览」（题量与总分 + 题型分布 + 试卷热力图，展示标准/参考答案）
   * - `attempt`：考试中的「答卷总览」（复用 `ExamOverviewCards`，严禁展示标准/参考答案，支持跳转作答）
   * - `record`：历史答卷「查看」弹窗（成绩汇总 + 成绩热力图 + 逐题作答对照、勾画与实时批改栏）
   */
  interface Props {
    mode: ExamOverviewMode;
    bankName: string;
    /** 打开后直接定位到指定题目 */
    focusId?: string | null;
    onFocusHandled?: () => void;
    /** 考试进行中（`attempt` 模式）点击「跳转作答」回到该题并关闭总览 */
    onJumpToExam?: (id: string) => void;
  }

  let {
    mode,
    bankName,
    focusId = null,
    onFocusHandled,
    onJumpToExam,
  }: Props = $props();

  const session = useExamSession();
  const source = useQuizSource();

  type AttemptStatusFilter = "answered" | "unanswered" | "marked";
  type RecordGradeFilter = ExamGrade["status"];
  type RecordMarkFilter = "marked" | "unmarked";
  type EditorModalState =
    | { kind: "closed" }
    | { kind: "create" }
    | { kind: "edit"; question: ExamQuestion };

  const EXAM_TYPE_ORDER: readonly ExamQuestionType[] = [
    "single",
    "multiple",
    "judgment",
    "blank",
    "subjective",
  ];

  let searchTerm = $state("");
  let typeFilter = $state<Set<ExamQuestionType>>(new Set());
  let attemptStatusFilter = $state<Set<AttemptStatusFilter>>(new Set());
  let recordGradeFilter = $state<Set<RecordGradeFilter>>(new Set());
  let recordMarkFilter = $state<Set<RecordMarkFilter>>(new Set());
  let panelMode = $state<OverviewPanelMode>("none");
  /** 历史答卷模式默认展开全部题目；仅记录用户手动收起的题目 ID */
  let recordCollapsedIds = $state<Set<string>>(new Set());
  const isPaperMode = $derived(mode.kind === "paper");
  const manageOpen = $derived(isPaperMode && panelMode === "manage");
  let editorModal = $state<EditorModalState>({ kind: "closed" });
  let versionImportOpen = $state(false);
  const versionImportState = $derived.by(() => {
    if (!isPaperMode || !versionImportOpen) return null;
    return loadStoredState(session.bankId);
  });
  const selection = new OverviewSelection<ExamQuestion>();

  function clearFilters(): void {
    searchTerm = "";
    typeFilter = new Set();
    attemptStatusFilter = new Set();
    recordGradeFilter = new Set();
    recordMarkFilter = new Set();
  }

  const focus = new OverviewFocusController({
    onBeforeJump: clearFilters,
    isCurrentUnanswered: () => mode.kind === "attempt",
  });
  onDestroy(() => focus.destroy());

  const modeKey = $derived.by(() => {
    switch (mode.kind) {
      case "paper":
        return "paper";
      case "attempt":
        return "attempt";
      case "record":
        return `record:${mode.recordId}`;
    }
  });

  let prevModeKey = untrack(() => modeKey);
  $effect(() => {
    const next = modeKey;
    if (next === prevModeKey) return;
    prevModeKey = next;
    clearFilters();
    recordCollapsedIds = new Set();
    panelMode = "none";
    editorModal = { kind: "closed" };
    versionImportOpen = false;
    selection.clear();
    focus.reset();
  });

  // 收起管理面板或切出试卷总览时同步清空勾选；筛选或题库变更收窄可见集合时裁掉不可见/已失效 ID
  $effect(() => {
    if (!manageOpen) {
      selection.clear();
      return;
    }
    selection.prune(filteredQuestions.map((q) => q.id));
  });

  $effect(() => {
    if (versionImportOpen) {
      untrack(() => void bankVersionImportDialogLoader.load());
    }
  });

  const activeAttempt = $derived(session.activeAttempt);
  const attemptAnswers = $derived(activeAttempt?.answers ?? {});
  const attemptMarkedSet = $derived(new Set(activeAttempt?.markedIds ?? []));

  const activeRecord = $derived.by<ExamRecord | null>(() => {
    switch (mode.kind) {
      case "paper":
      case "attempt":
        return null;
      case "record":
        return session.records.find((r) => r.id === mode.recordId) ?? null;
    }
  });
  const recordSummary = $derived(
    activeRecord ? session.summarizeRecord(activeRecord) : null,
  );
  const recordMarkedSet = $derived(new Set(activeRecord?.markedIds ?? []));
  const recordGradeSegments = $derived.by(() => {
    if (!recordSummary) return [];
    return [
      {
        label: "对",
        count: recordSummary.correctCount,
        colorClass: "text-success",
      },
      {
        label: "部分",
        count: recordSummary.partialCount,
        colorClass: "text-warning",
      },
      {
        label: "错",
        count: recordSummary.wrongCount,
        colorClass: "text-destructive",
      },
      {
        label: "待批改",
        count: recordSummary.pendingCount,
        colorClass: "text-muted-foreground",
      },
    ].filter((item) => item.count > 0);
  });

  const rawTotal = $derived(totalRawScore(session.questions));
  const allQuestionIds = $derived(new Set(session.questions.map((q) => q.id)));

  const copy = new QuestionCopyStatusStore({
    copyQuestion: (question, options) => {
      const examQ = question as ExamQuestion;
      switch (mode.kind) {
        case "paper":
          return session.copyQuestion(
            examQ,
            options,
            QuestionCopyPattern.QuestionWithAnswer,
          );
        case "attempt":
          return session.copyQuestion(
            examQ,
            options,
            QuestionCopyPattern.QuestionOnly,
            attemptAnswers[examQ.id],
          );
        case "record":
          return session.copyQuestion(
            examQ,
            options,
            QuestionCopyPattern.QuestionWithMyAnswerAndAnswer,
            activeRecord?.answers[examQ.id],
          );
      }
    },
  });

  interface TypeBreakdownItem {
    type: ExamQuestionType;
    shortName: string;
    count: number;
    totalScore: number;
  }

  const typeBreakdown = $derived.by<TypeBreakdownItem[]>(() => {
    const stats = new Map<ExamQuestionType, { count: number; score: number }>();
    for (const q of session.questions) {
      const prev = stats.get(q.type);
      const maxScore = questionMaxScore(q);
      if (prev) {
        prev.count += 1;
        prev.score += maxScore;
      } else {
        stats.set(q.type, { count: 1, score: maxScore });
      }
    }
    const items: TypeBreakdownItem[] = [];
    for (const type of EXAM_TYPE_ORDER) {
      const entry = stats.get(type);
      if (entry && entry.count > 0) {
        items.push({
          type,
          shortName: QUESTION_TYPES[type].shortName,
          count: entry.count,
          totalScore: entry.score,
        });
      }
    }
    return items;
  });

  const availableTypes = $derived(typeBreakdown.map((item) => item.type));

  const indexById = $derived.by(() => {
    const map = new Map<string, number>();
    session.questions.forEach((q, idx) => map.set(q.id, idx));
    return map;
  });

  function matchesBaseKeyword(
    q: ExamQuestion,
    idx: number,
    keyword: string,
  ): boolean {
    if (q.id.toLowerCase().includes(keyword)) return true;
    if (`第 ${idx + 1} 题`.includes(keyword)) return true;
    if (q.question.toLowerCase().includes(keyword)) return true;
    if (q.options?.some((opt) => opt.text.toLowerCase().includes(keyword))) {
      return true;
    }
    return false;
  }

  const filteredQuestions = $derived.by(() => {
    const keyword = searchTerm.trim().toLowerCase();
    return session.questions.filter((q, idx) => {
      if (typeFilter.size > 0 && !typeFilter.has(q.type)) return false;

      switch (mode.kind) {
        case "paper": {
          if (!keyword) return true;
          if (matchesBaseKeyword(q, idx, keyword)) return true;
          return formatExamReferenceAnswer(q).toLowerCase().includes(keyword);
        }
        case "attempt": {
          if (attemptStatusFilter.size > 0) {
            const isAnswered = isExamQuestionAnswered(attemptAnswers[q.id]);
            const isMarked = attemptMarkedSet.has(q.id);
            const match =
              (attemptStatusFilter.has("answered") && isAnswered) ||
              (attemptStatusFilter.has("unanswered") && !isAnswered) ||
              (attemptStatusFilter.has("marked") && isMarked);
            if (!match) return false;
          }
          if (!keyword) return true;
          // 考试进行中严禁检索标准/参考答案
          return matchesBaseKeyword(q, idx, keyword);
        }
        case "record": {
          const grades = activeRecord?.grades ?? {};
          const answers = activeRecord?.answers ?? {};
          const status: RecordGradeFilter = grades[q.id]?.status ?? "pending";
          if (recordGradeFilter.size > 0 && !recordGradeFilter.has(status)) {
            return false;
          }
          if (recordMarkFilter.size > 0) {
            const tag: RecordMarkFilter = recordMarkedSet.has(q.id)
              ? "marked"
              : "unmarked";
            if (!recordMarkFilter.has(tag)) return false;
          }
          if (!keyword) return true;
          if (matchesBaseKeyword(q, idx, keyword)) return true;
          if (
            formatExamUserAnswer(q, answers[q.id])
              .toLowerCase()
              .includes(keyword)
          ) {
            return true;
          }
          return formatExamReferenceAnswer(q).toLowerCase().includes(keyword);
        }
      }
    });
  });

  const grouped = $derived.by<QuestionGroup[]>(() => {
    const buckets = new Map<ExamQuestionType, ExamQuestion[]>();
    for (const q of filteredQuestions) {
      const list = buckets.get(q.type);
      if (list) list.push(q);
      else buckets.set(q.type, [q]);
    }
    const result: QuestionGroup[] = [];
    for (const type of EXAM_TYPE_ORDER) {
      const items = buckets.get(type);
      if (items && items.length > 0) {
        result.push({
          type,
          items: items.map((question) => ({
            question: question as Question,
          })),
        });
      }
    }
    return result;
  });

  const scopeApplied = $derived.by(() => {
    if (typeFilter.size > 0 || searchTerm.trim().length > 0) return true;
    switch (mode.kind) {
      case "paper":
        return false;
      case "attempt":
        return attemptStatusFilter.size > 0;
      case "record":
        return recordGradeFilter.size > 0 || recordMarkFilter.size > 0;
    }
  });

  const filterMeta = $derived.by(() => {
    switch (mode.kind) {
      case "paper":
        return {
          subject: "展示题目",
          searchPlaceholder: "搜索 编号、题干、选项、答案",
          searchLabel: "搜索题目",
        };
      case "attempt":
        return {
          subject: "展示题目",
          searchPlaceholder: "搜索 编号、题干、选项",
          searchLabel: "搜索题目",
        };
      case "record":
        return {
          subject: "答卷明细",
          searchPlaceholder: "搜索 题号、题干、作答或答案",
          searchLabel: "搜索答卷题目",
        };
    }
  });

  const filterGroups = $derived.by<FilterGroupDef[]>(() => {
    const typeGroup: FilterGroupDef | null =
      availableTypes.length > 1
        ? {
            label: "题目类型",
            values: [...typeFilter],
            onChange: (values) => {
              typeFilter = new Set(values as ExamQuestionType[]);
            },
            items: availableTypes.map((type) => {
              const def = QUESTION_TYPES[type];
              return {
                value: type,
                label: def.shortName,
                name: def.name,
                icon: def.icon,
              };
            }),
          }
        : null;

    switch (mode.kind) {
      case "paper":
        return typeGroup ? [typeGroup] : [];
      case "attempt":
        return [
          ...(typeGroup ? [typeGroup] : []),
          {
            label: "作答状态",
            values: [...attemptStatusFilter],
            onChange: (values) => {
              attemptStatusFilter = new Set(values as AttemptStatusFilter[]);
            },
            items: [
              { value: "answered", label: "已答" },
              { value: "unanswered", label: "未答" },
              { value: "marked", label: "已标记" },
            ],
          },
        ];
      case "record":
        return [
          {
            label: "批改状态",
            values: [...recordGradeFilter],
            onChange: (values) => {
              recordGradeFilter = new Set(values as RecordGradeFilter[]);
            },
            items: [
              { value: "pending", label: "待批改" },
              { value: "wrong", label: "错误" },
              { value: "partial", label: "部分得分" },
              { value: "correct", label: "正确" },
            ],
          },
          {
            label: "标记状态",
            values: [...recordMarkFilter],
            onChange: (values) => {
              recordMarkFilter = new Set(values as RecordMarkFilter[]);
            },
            items: [
              { value: "marked", label: "已标记" },
              { value: "unmarked", label: "未标记" },
            ],
          },
          ...(typeGroup ? [typeGroup] : []),
        ];
    }
  });

  const effectiveExpandedIds = $derived.by<ReadonlySet<string>>(() => {
    switch (mode.kind) {
      case "paper":
        return focus.expandedIds;
      case "attempt":
        return allQuestionIds;
      case "record": {
        if (recordCollapsedIds.size === 0) return allQuestionIds;
        const next = new Set<string>();
        for (const q of session.questions) {
          if (!recordCollapsedIds.has(q.id)) next.add(q.id);
        }
        return next;
      }
    }
  });

  function toggleRecordExpand(id: string): void {
    const next = new Set(recordCollapsedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    recordCollapsedIds = next;
  }

  function jumpToQuestion(id: string): void {
    switch (mode.kind) {
      case "paper":
        void focus.jumpTo(id, { expand: true });
        return;
      case "attempt":
        void focus.jumpTo(id, { expand: false });
        return;
      case "record":
        if (recordCollapsedIds.has(id)) {
          const next = new Set(recordCollapsedIds);
          next.delete(id);
          recordCollapsedIds = next;
        }
        void focus.jumpTo(id, { expand: true });
        return;
    }
  }

  $effect(() => {
    const id = focusId;
    if (id === null) return;
    jumpToQuestion(id);
    onFocusHandled?.();
  });

  const selectedVisibleQuestions = $derived(
    selection.selectedFrom(filteredQuestions),
  );
  const selectedCount = $derived(selectedVisibleQuestions.length);
  const allSelected = $derived(selection.allSelected(filteredQuestions));

  function toggleSelectQuestion(id: string): void {
    selection.toggle(id);
  }

  function toggleSelectAll(): void {
    selection.toggleAll(filteredQuestions);
  }

  function describePaperScope(): string {
    const parts: string[] = [];
    for (const type of EXAM_TYPE_ORDER) {
      if (typeFilter.has(type)) parts.push(QUESTION_TYPES[type].name);
    }
    const query = searchTerm.trim().replace(/\s+/g, " ");
    if (query) parts.push(`搜索：${query}`);
    return parts.join("+");
  }

  async function exportAsNewBank(): Promise<void> {
    if (selectedVisibleQuestions.length === 0) return;
    await exportFilteredAsNewBank({
      source,
      bankName,
      mode: "exam",
      description: describePaperScope(),
      questions: selectedVisibleQuestions,
    });
  }

  function batchDeleteQuestions(): void {
    const ids = selectedVisibleQuestions.map((q) => q.id);
    if (ids.length === 0) return;
    const error = deleteOverviewQuestions({
      source,
      bankId: session.bankId,
      questions: session.questions,
      ids,
      noun: "题目",
    });
    if (error === null) {
      focus.prune(ids);
      selection.clear();
    }
  }

  function saveQuestion(
    originalId: string | null,
    next: ExamQuestion,
  ): string | null {
    const error = saveOverviewQuestion({
      source,
      bankId: session.bankId,
      questions: session.questions,
      originalId,
      next,
      noun: "题目",
    });
    if (error === null && originalId !== null && originalId !== next.id) {
      selection.replaceId(originalId, next.id);
    }
    return error;
  }

  function deleteQuestion(id: string): string | null {
    const error = deleteOverviewQuestion({
      source,
      bankId: session.bankId,
      questions: session.questions,
      id,
      noun: "题目",
    });
    if (error === null) {
      focus.prune([id]);
      selection.remove(id);
    }
    return error;
  }

  async function importNewVersion(
    analysis: Extract<BankVersionAnalysis, { ok: true }>,
    options: { backupOriginal: boolean },
  ): Promise<string | null> {
    const error = await applyBankVersionImport({
      source,
      bankId: session.bankId,
      analysis,
      noun: "题目",
      backupOriginal: options.backupOriginal,
    });
    if (error === null) {
      focus.reset();
      selection.clear();
    }
    return error;
  }
</script>

<OverviewLayout
  filter={{
    subject: filterMeta.subject,
    searchTerm,
    onSearchChange: (value) => (searchTerm = value),
    searchPlaceholder: filterMeta.searchPlaceholder,
    searchLabel: filterMeta.searchLabel,
    groups: filterGroups,
    scopeApplied,
    panelMode,
    onPanelModeChange: (next) => (panelMode = next),
    ...(isPaperMode
      ? {
          manageLabel: "管理题目",
          selectedCount,
          allSelected,
          onToggleSelectAll: toggleSelectAll,
          onClearSelection: () => selection.clear(),
          onCreate: () => (editorModal = { kind: "create" }),
          createLabel: "添加题目",
          onBatchEdit: () => (versionImportOpen = true),
          onExport: exportAsNewBank,
          onBatchDelete: batchDeleteQuestions,
        }
      : {}),
    resultCount: filteredQuestions.length,
  }}
  list={{
    groups: grouped,
    expandedIds: effectiveExpandedIds,
    withHeaders: true,
    jumpTarget: focus.jumpTargetId,
    onJumpHandled: focus.onJumpHandled,
    highlightId: focus.highlightedId,
    emptyText: "当前筛选条件下没有题目",
  }}
>
  {#snippet cards()}
    {#if mode.kind === "paper"}
      <OverviewCard
        title="试卷题量"
        class="w-48"
        contentClass="justify-between gap-1"
      >
        {#snippet decor()}
          <IconListNumbers
            size={96}
            class="absolute -right-4 -bottom-5 -rotate-6"
          />
        {/snippet}
        <span
          class="font-display-accent text-2xl font-semibold tracking-tight tabular-nums"
        >
          {session.questions.length}
        </span>
        <span class="truncate text-xs text-muted-foreground tabular-nums">
          原卷总分 {formatScoreNumber(rawTotal)} 分 · {bankName}
        </span>
      </OverviewCard>

      <OverviewCard
        title="题型分布"
        class="w-max min-w-44"
        contentClass="justify-between gap-1"
      >
        {#snippet decor()}
          <IconCategory size={88} class="absolute -top-3 -right-2 rotate-12" />
        {/snippet}
        <div
          class={cn(
            "grid gap-x-4 gap-y-1",
            typeBreakdown.length > 3
              ? "grid-flow-col grid-rows-3"
              : "grid-cols-1",
          )}
        >
          {#each typeBreakdown as item (item.type)}
            <div
              class="flex items-center gap-1.5 text-xs whitespace-nowrap tabular-nums"
            >
              <span class="font-medium text-foreground">{item.shortName}</span>
              <span class="text-muted-foreground">
                {item.count} 题 · {formatScoreNumber(item.totalScore)} 分
              </span>
            </div>
          {/each}
        </div>
      </OverviewCard>

      <HeatmapCard
        title="试卷热力图"
        count={session.questions.length}
        cells={() => buildExamHeatmapCells(session.questions, {}, [], null)}
        onJump={jumpToQuestion}
      />
    {:else if mode.kind === "attempt"}
      {#if activeAttempt}
        <ExamOverviewCards
          questions={session.questions}
          answers={activeAttempt.answers}
          markedIds={activeAttempt.markedIds}
          currentId={activeAttempt.currentId}
          elapsedMs={session.elapsedMs}
          durationMinutes={activeAttempt.config.durationMinutes}
          onJump={jumpToQuestion}
        />
      {/if}
    {:else if mode.kind === "record"}
      {#if activeRecord && recordSummary}
        {@const record = activeRecord}
        {@const summary = recordSummary}
        <OverviewCard
          title={summary.hasScaling ? "折算得分" : "得分"}
          class="min-w-44"
          contentClass="justify-between gap-1"
        >
          {#snippet decor()}
            <IconTrophy size={92} class="absolute -top-3 -right-2 -rotate-12" />
          {/snippet}

          <div class="flex items-baseline gap-1 whitespace-nowrap tabular-nums">
            {#if summary.hasScaling}
              <span
                class="font-display-accent text-2xl font-semibold text-foreground"
              >
                {formatScoreNumber(summary.scaledAwarded)}
              </span>
              {#if summary.hasPending}
                <span
                  class="font-display-accent text-sm font-normal text-muted-foreground"
                >
                  (+{formatScoreNumber(summary.scaledPending)})
                </span>
              {/if}
            {:else}
              <span
                class="font-display-accent text-2xl font-semibold text-foreground"
              >
                {formatScoreNumber(summary.rawAwarded)}
              </span>
              {#if summary.hasPending}
                <span
                  class="font-display-accent text-sm font-normal text-muted-foreground"
                >
                  (+{formatScoreNumber(summary.rawPending)})
                </span>
              {/if}
            {/if}
          </div>

          <span
            class="text-xs whitespace-nowrap text-muted-foreground tabular-nums"
          >
            {#if summary.hasScaling}
              满分 {formatScoreNumber(summary.scaledTotal)} · 原卷 {formatScoreNumber(
                summary.rawAwarded,
              )}{#if summary.hasPending}
                (+{formatScoreNumber(summary.rawPending)}){/if}
            {:else}
              满分 {formatScoreNumber(summary.rawTotal)} 分
            {/if}
          </span>
        </OverviewCard>

        <OverviewCard
          title={recordGradeSegments.length > 0
            ? recordGradeSegments.map((item) => item.label).join(" / ")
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
            {#if recordGradeSegments.length > 0}
              {#each recordGradeSegments as seg, i (seg.label)}{#if i > 0}&thinsp;/&thinsp;{/if}<span
                  class={seg.colorClass}
                >
                  {seg.count}
                </span>{/each}
            {:else}
              <span class="text-foreground/40">0</span>
            {/if}
          </span>
          <span class="text-xs text-muted-foreground tabular-nums">
            共 {session.questions.length} 题{#if recordMarkedSet.size > 0}
              · 已标记 {recordMarkedSet.size}
            {/if}
          </span>
        </OverviewCard>

        <OverviewCard
          title="用时"
          class="w-36"
          contentClass="justify-between gap-1"
        >
          {#snippet decor()}
            <IconClock size={88} class="absolute top-2 -right-6 rotate-12" />
          {/snippet}

          <span
            class="font-display-accent text-2xl font-semibold text-foreground/75 tabular-nums"
          >
            {formatExamTimer(record.elapsedMs)}
          </span>
          <span class="text-xs text-muted-foreground tabular-nums">
            {#if record.config.durationMinutes !== null}
              限时 {record.config.durationMinutes} 分钟
            {:else}
              {formatExamDuration(record.elapsedMs)}
            {/if}
          </span>
        </OverviewCard>

        <HeatmapCard
          title="成绩热力图"
          count={session.questions.length}
          cells={() =>
            buildExamReviewHeatmapCells(
              session.questions,
              record.grades,
              record.markedIds,
            )}
          onJump={jumpToQuestion}
        />
      {/if}
    {/if}
  {/snippet}

  {#snippet row({ question, highlight })}
    {@const examQ = question as ExamQuestion}
    {@const idx = indexById.get(examQ.id) ?? 0}
    {@const maxScore = questionMaxScore(examQ)}

    {#if mode.kind === "paper"}
      <ExamPaperRow
        question={examQ}
        index={idx}
        {maxScore}
        {manageOpen}
        checked={selection.has(examQ.id)}
        expanded={effectiveExpandedIds.has(examQ.id)}
        highlighted={highlight}
        canDelete={session.questions.length > 1}
        copyStatus={copy.get(examQ.id)}
        onToggleSelect={() => toggleSelectQuestion(examQ.id)}
        onToggleExpand={() => focus.toggleExpand(examQ.id)}
        onCopy={(e) => copy.copy(e, examQ as Question)}
        onEdit={() => (editorModal = { kind: "edit", question: examQ })}
        onDelete={() => {
          deleteQuestion(examQ.id);
        }}
      />
    {:else if mode.kind === "attempt"}
      <ExamAttemptRow
        question={examQ}
        index={idx}
        {maxScore}
        userAnswer={attemptAnswers[examQ.id]}
        isMarked={attemptMarkedSet.has(examQ.id)}
        highlighted={highlight}
        {onJumpToExam}
      />
    {:else if mode.kind === "record" && activeRecord}
      {@const record = activeRecord}
      <ExamRecordRow
        question={examQ}
        index={idx}
        {maxScore}
        grade={record.grades[examQ.id]}
        userAnswer={record.answers[examQ.id]}
        highlights={record.highlights[examQ.id] ?? []}
        isMarked={recordMarkedSet.has(examQ.id)}
        expanded={effectiveExpandedIds.has(examQ.id)}
        highlighted={highlight}
        copyStatus={copy.get(examQ.id)}
        onToggleExpand={() => toggleRecordExpand(examQ.id)}
        onCopy={(e) => copy.copy(e, examQ as Question)}
        onGrade={(score) => session.gradeQuestion(examQ.id, score, record.id)}
      />
    {/if}
  {/snippet}
</OverviewLayout>

{#if isPaperMode}
  <QuestionEditorDialog
    open={editorModal.kind !== "closed"}
    onOpenChange={(nextOpen) => {
      if (!nextOpen) editorModal = { kind: "closed" };
    }}
    mode="exam"
    question={editorModal.kind === "edit" ? editorModal.question : null}
    existingQuestions={session.questions}
    canDelete={session.questions.length > 1}
    onSave={saveQuestion}
    onDelete={deleteQuestion}
  />

  {#if bankVersionImportDialogLoader.current && versionImportState}
    {@const BankVersionImportDialog = bankVersionImportDialogLoader.current}
    <BankVersionImportDialog
      open={versionImportOpen}
      onOpenChange={(nextOpen) => (versionImportOpen = nextOpen)}
      mode="exam"
      bankTitle={bankName}
      currentQuestions={session.questions}
      currentState={versionImportState}
      onConfirmImport={importNewVersion}
    />
  {/if}
{/if}
