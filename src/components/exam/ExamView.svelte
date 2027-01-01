<script lang="ts" module>
  import type { Snippet } from "svelte";
  import type { ExamQuestion, ExamRecord } from "@/types";
  import type { ExamOverviewMode } from "../overview/ExamOverview.svelte";
  import { LazyComponent } from "@/lib/lazyComponent.svelte";
  import { toastStore } from "@/features/toast.svelte";

  const notifyPanelError = (message: string) => {
    toastStore.show("加载失败", message, "destructive");
  };

  const poolDrawerLoader = new LazyComponent<{
    open: boolean;
    title?: string;
    onOpenChange?: (open: boolean) => void;
    children: Snippet<[{ viewport: HTMLElement | null }]>;
  }>(() => import("../shared/PoolDrawer.svelte"), {
    onError: notifyPanelError,
  });

  const examSettingsLoader = new LazyComponent<{
    bankId: string;
    bankName: string;
  }>(() => import("../settings/ExamSettings.svelte"), {
    onError: notifyPanelError,
  });

  const examOverviewLoader = new LazyComponent<{
    mode: ExamOverviewMode;
    bankName: string;
    focusId?: string | null;
    onFocusHandled?: () => void;
    onJumpToExam?: (id: string) => void;
  }>(() => import("../overview/ExamOverview.svelte"), {
    onError: notifyPanelError,
  });

  const examPrintViewLoader = new LazyComponent<{
    title?: string;
    questions?: ExamQuestion[];
    attempt?: ExamRecord | null;
  }>(() => import("./ExamPrintView.svelte"), {
    onError: notifyPanelError,
  });

  const examAiImportDialogLoader = new LazyComponent<{
    open: boolean;
    title: string;
    recordId?: string;
    record?: ExamRecord | null;
    onOpenChange: (open: boolean) => void;
  }>(() => import("./ExamAiImportDialog.svelte"), {
    onError: notifyPanelError,
  });
</script>

<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { MediaQuery } from "svelte/reactivity";
  import type { ExamBank } from "@/source/types";
  import type { Question } from "@/types";
  import { ExamSession } from "@/features/exam/ExamSession.svelte";
  import { provideExamSession } from "@/features/exam/context";
  import { formatExamDateTime } from "@/features/exam/format";
  import { isExamQuestionAnswered } from "@/features/exam/scoring";
  import { activeWork } from "@/features/sync/activeWork.svelte";
  import { ViewModalController } from "@/features/viewModal.svelte";
  import {
    hasOpenModalOverlay,
    hasSelectedText,
    isActivationKey,
    isEditingTarget,
    isImeComposing,
    isInsideSwitchableDialog,
    isInteractiveTarget,
    isMultilineEditingTarget,
    isTargetInsideModalDialog,
  } from "@/features/quiz/keyboard";
  import { QUESTION_TYPES_LOGIC } from "@/quiz/types/registry-logic";
  import {
    playOptionDeselect,
    playOptionSelect,
  } from "@/quiz/types/optionFeedback";
  import { COMPACT_LAYOUT_QUERY, SHORTCUTS, SWAP_MS } from "@/config";
  import { swapIn } from "@/lib/transitions/swap";
  import { prefersReducedMotion } from "$lib/utils";
  import { appSound } from "@/sound";
  import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
  import { Button } from "$lib/components/ui/button";
  import ViewShell from "../layout/ViewShell.svelte";
  import ToolbarIconButton from "../layout/ToolbarIconButton.svelte";
  import SwapFade from "../shared/SwapFade.svelte";
  import LazyDialog from "../shared/LazyDialog.svelte";
  import IdLabel from "../shared/IdLabel.svelte";
  import BankIdFooter from "../settings/BankIdFooter.svelte";
  import ExamHome from "./ExamHome.svelte";
  import ExamQuestionMeta from "./ExamQuestionMeta.svelte";
  import ExamQuestionBody, {
    buildExamOptions,
    examAnswerToBlankInputs,
    examAnswerToSelectedAnswers,
    selectedAnswersToExamAnswer,
  } from "./ExamQuestionBody.svelte";
  import ExamQuestionActions from "./ExamQuestionActions.svelte";
  import ExamProgressBar from "./ExamProgressBar.svelte";
  import ExamPoolPanel from "./ExamPoolPanel.svelte";
  import ExamTimeUpDialog from "./ExamTimeUpDialog.svelte";
  import IconBook2 from "@tabler/icons-svelte/icons/book-2";
  import IconChevronDown from "@tabler/icons-svelte/icons/chevron-down";
  import IconDownload from "@tabler/icons-svelte/icons/download";
  import IconFileCode from "@tabler/icons-svelte/icons/file-code";
  import IconFileImport from "@tabler/icons-svelte/icons/file-import";
  import IconMarkdown from "@tabler/icons-svelte/icons/markdown";
  import IconFileTypePdf from "@tabler/icons-svelte/icons/file-type-pdf";
  import IconSettings from "@tabler/icons-svelte/icons/settings";
  import IconStack2 from "@tabler/icons-svelte/icons/stack-2";

  /**
   * 考试模式的装配层：与 `MemoryView` 同构，全部版面交给 `ViewShell` 的固定槽位。
   */
  let { bank }: { bank: ExamBank } = $props();

  // bank 在外层用 {#key bank.id} 控制重建，这里按构造期快照初始化
  // svelte-ignore state_referenced_locally
  const session = new ExamSession(bank.id, bank.questions);
  provideExamSession(session);

  // 同一题库被原地编辑 / 同步更新时，就地同步给当前会话
  $effect(() => {
    const next = bank.questions;
    untrack(() => session.updateQuestions(next));
  });

  type ExamScreen = "home" | "taking";

  /** 当前在总览弹窗中查看的历史记录 ID（从 session.records 派生，确保批量更新分数后即时响应）。 */
  let viewingRecordId = $state<string | null>(null);
  const viewingRecord = $derived(
    viewingRecordId
      ? (session.records.find((r) => r.id === viewingRecordId) ?? null)
      : null,
  );
  /** 控制用户从进行中状态暂回首页，不清除 activeAttempt。 */
  let stayOnHome = $state(false);
  /** 打印导出目标：优先显式触发打印的记录或当前查看的历史答卷。 */
  let printTargetRecord = $state<ExamRecord | null>(null);
  /** 控制「导入 AI 批改 JSON」对话框开关。 */
  let aiImportOpen = $state(false);
  /** 交卷后立即弹出历史答卷弹窗时已播过 `round-complete`，跳过叠加的 `dialog-open`。 */
  let skipNextOverviewOpenSound = false;

  const screen = $derived.by<ExamScreen>(() => {
    if (stayOnHome || !session.activeAttempt) return "home";
    return "taking";
  });

  const overviewMode = $derived.by<ExamOverviewMode>(() => {
    if (viewingRecord) {
      return { kind: "record", recordId: viewingRecord.id };
    }
    return screen === "taking" ? { kind: "attempt" } : { kind: "paper" };
  });

  const overviewTitle = $derived.by(() => {
    switch (overviewMode.kind) {
      case "paper":
        return "试卷总览";
      case "attempt":
        return "答卷总览";
      case "record":
        return "历史答卷";
    }
  });

  const activeRecordForPrint = $derived(
    printTargetRecord ?? viewingRecord ?? null,
  );

  // 进入答题态时显式恢复计时器，离开答题态或组件卸载时暂停并刷盘
  $effect(() => {
    if (screen === "taking") {
      untrack(() => session.resumeTimer());
      return () => {
        untrack(() => session.pauseTimer());
      };
    }
  });

  onMount(() => {
    const leave = activeWork.enter(bank.id);
    return () => {
      session.destroy();
      leave();
    };
  });

  $effect(() => {
    activeWork.setBusy(bank.id, session.activeAttempt !== undefined);
  });

  // svelte-ignore state_referenced_locally
  const modal = new ViewModalController(bank.id);

  // 全局设置打开时收起视图内面板，避免两层弹窗叠在一起
  $effect(() => {
    modal.syncWithGlobalSettings();
  });

  // 当前查看的历史记录若被删除或清空，自动收起弹窗并清理目标 ID
  $effect(() => {
    if (viewingRecordId !== null && viewingRecord === null) {
      viewingRecordId = null;
      if (modal.showOverview) {
        modal.setOverviewOpen(false);
      }
    }
  });

  function openRecordOverview(
    recordId: string,
    options?: { skipSound?: boolean },
  ): void {
    if (options?.skipSound) {
      skipNextOverviewOpenSound = true;
    }
    viewingRecordId = recordId;
    modal.setOverviewOpen(true);
  }

  function toggleStandardOverview(): void {
    if (modal.showOverview) {
      modal.setOverviewOpen(false);
    } else {
      viewingRecordId = null;
      modal.setOverviewOpen(true);
    }
  }

  function consumeOverviewSkipOpenSound(): boolean {
    if (skipNextOverviewOpenSound) {
      skipNextOverviewOpenSound = false;
      return true;
    }
    return modal.overviewOpenedByJump;
  }

  // 当任意入口（如 ExamQuestionMeta）调用 session.submit() 归档后，立即弹出该记录的批改总览
  $effect(() => {
    const submittedId = session.lastSubmittedRecordId;
    if (submittedId) {
      untrack(() => {
        stayOnHome = false;
        openRecordOverview(submittedId, { skipSound: true });
        session.clearLastSubmittedRecordId();
      });
    }
  });

  // 当通过 startExam 开始新考试时，自动切入答题页
  let lastAttemptId: string | undefined = untrack(
    () => session.activeAttempt?.id,
  );
  $effect(() => {
    const nextId = session.activeAttempt?.id;
    if (nextId && nextId !== lastAttemptId) {
      stayOnHome = false;
      viewingRecordId = null;
    }
    lastAttemptId = nextId;
  });

  // ── 答题卡的两种摆法（与刷题/记忆模式同构：宽屏持久化偏好，窄屏瞬态抽屉） ──
  const compact = new MediaQuery(COMPACT_LAYOUT_QUERY);
  let poolDrawerOpen = $state(false);

  function setPoolDrawerOpen(next: boolean): void {
    if (poolDrawerOpen === next) return;
    poolDrawerOpen = next;
    appSound.play(next ? "pool-expand" : "pool-collapse");
  }

  $effect(() => {
    if (compact.current && screen === "taking") {
      void poolDrawerLoader.load();
    } else {
      poolDrawerOpen = false;
    }
  });

  const timeUpDialogOpen = $derived(screen === "taking" && session.isTimeUp);

  const progressStats = $derived.by(() => {
    const answers = session.activeAttempt?.answers ?? {};
    const markedSet = new Set(session.activeAttempt?.markedIds ?? []);
    let answered = 0;
    let markedUnanswered = 0;
    for (const q of session.questions) {
      if (isExamQuestionAnswered(answers[q.id])) {
        answered += 1;
      } else if (markedSet.has(q.id)) {
        markedUnanswered += 1;
      }
    }
    return {
      answered,
      markedUnanswered,
      total: session.questions.length,
    };
  });

  const swapMs = $derived(prefersReducedMotion ? 0 : SWAP_MS);

  async function handleExportRecord(record: ExamRecord): Promise<void> {
    printTargetRecord = record;
    const [, { exportExamToPrint, formatExamPrintTitle }] = await Promise.all([
      examPrintViewLoader.load(),
      import("@/features/exam/exportPrint"),
    ]);
    if (!examPrintViewLoader.current) return;
    await tick();
    exportExamToPrint(
      formatExamPrintTitle(
        bank.name,
        record.finishedAt ?? record.submittedAt ?? record.startedAt,
      ),
    );
  }

  function buildExportParams(record: ExamRecord) {
    return {
      title: bank.name,
      questions: session.questions,
      attempt: record,
      summary: session.summarizeRecord(record),
    };
  }

  async function handleExportJson(record: ExamRecord): Promise<void> {
    const { exportExamToJson } = await import("@/features/exam/exportData");
    exportExamToJson(buildExportParams(record));
    toastStore.show("已导出 JSON", "答卷数据已开始下载。", "success");
  }

  async function handleExportMarkdown(record: ExamRecord): Promise<void> {
    const { exportExamToMarkdown } = await import("@/features/exam/exportData");
    exportExamToMarkdown(buildExportParams(record));
    toastStore.show("已导出 Markdown", "答卷报告已开始下载。", "success");
  }

  async function handleOpenAiImport(): Promise<void> {
    aiImportOpen = true;
    await examAiImportDialogLoader.load();
    if (!examAiImportDialogLoader.current) {
      aiImportOpen = false;
    }
  }

  function handleBackToHome(): void {
    stayOnHome = true;
  }

  function openSubmittedRecord(recordId: string | null): void {
    if (!recordId) return;
    stayOnHome = false;
    openRecordOverview(recordId, { skipSound: true });
    session.clearLastSubmittedRecordId();
  }

  function handleResume(): void {
    viewingRecordId = null;
    stayOnHome = false;
  }

  function togglePoolPanel(): void {
    if (screen !== "taking") return;
    if (compact.current) setPoolDrawerOpen(!poolDrawerOpen);
    else session.togglePool();
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || isImeComposing(event)) return;

    const isMod = event.metaKey || event.ctrlKey;
    const target =
      typeof Element !== "undefined" && event.target instanceof Element
        ? event.target
        : null;
    const inOverlay = hasOpenModalOverlay(event);

    // ⌘/Ctrl + 单键：设置 / 总览 / 答题卡 / 复制题目
    if (isMod && !event.altKey && !event.shiftKey) {
      const key = event.key.toLowerCase();
      if (inOverlay) {
        if (isInsideSwitchableDialog(event)) {
          if (key === SHORTCUTS.toggleSettings) {
            modal.toggleSettings();
            event.preventDefault();
          } else if (key === SHORTCUTS.toggleReview) {
            toggleStandardOverview();
            event.preventDefault();
          }
        }
        return;
      }

      if (key === SHORTCUTS.toggleSettings) {
        modal.toggleSettings();
        event.preventDefault();
        return;
      }
      if (key === SHORTCUTS.toggleReview) {
        toggleStandardOverview();
        event.preventDefault();
        return;
      }
      if (key === SHORTCUTS.togglePool) {
        if (screen === "taking") {
          togglePoolPanel();
          event.preventDefault();
        }
        return;
      }
      if (key === SHORTCUTS.copyQuestion) {
        if (
          screen === "taking" &&
          !isEditingTarget(event) &&
          !hasSelectedText()
        ) {
          void session.copyCurrentQuestion({ announce: true });
          event.preventDefault();
        }
        return;
      }
      if (isActivationKey(event)) {
        if (screen === "taking" && session.currentIndex > 0) {
          appSound.play("prev-question");
          session.goToPrevQuestion();
          event.preventDefault();
        }
        return;
      }
      return;
    }

    // 其余修饰键组合交还浏览器
    if (isMod || event.altKey) return;

    // 模态浮层打开时不穿透；弹窗内单行输入框按 Enter 失焦立即落盘
    if (inOverlay) {
      if (
        event.code === "Enter" &&
        isTargetInsideModalDialog(event) &&
        isEditingTarget(event) &&
        !isMultilineEditingTarget(event)
      ) {
        (target as HTMLElement | null)?.blur();
      }
      return;
    }

    // 输入框 / 文本域内不抢占按键
    if (isEditingTarget(event)) return;

    // Esc：返回首页
    if (event.key === "Escape") {
      if (screen !== "home") {
        handleBackToHome();
        event.preventDefault();
      }
      return;
    }

    if (screen !== "taking") return;

    // ← / →：上一题 / 下一题
    if (event.key === "ArrowLeft") {
      if (session.currentIndex > 0) {
        appSound.play("prev-question");
        session.goToPrevQuestion();
        event.preventDefault();
      }
      return;
    }
    if (event.key === "ArrowRight") {
      if (
        session.currentIndex >= 0 &&
        session.currentIndex < session.questions.length - 1
      ) {
        appSound.play("next-question");
        session.goToNextQuestion();
        event.preventDefault();
      }
      return;
    }

    // Enter / Space（非编辑态、非交互控件）：下一题
    if (isActivationKey(event)) {
      if (isInteractiveTarget(event)) return;
      if (
        session.currentIndex >= 0 &&
        session.currentIndex < session.questions.length - 1
      ) {
        appSound.play("next-question");
        session.goToNextQuestion();
        event.preventDefault();
      }
      return;
    }

    // 题型级按键（A–Z / 1–9 选选项，autoSubmitOnSelection: false）
    const question = session.currentQuestion;
    if (!question) return;

    const currentAnswer = session.activeAttempt?.answers[question.id];
    const prevSelected = examAnswerToSelectedAnswers(question, currentAnswer);
    const logic = QUESTION_TYPES_LOGIC[question.type];
    const action = logic?.getKeyboardAction(
      {
        question: question as Question,
        showResult: false,
        autoSubmitOnSelection: false,
        shuffledOptions: buildExamOptions(question),
        selectedAnswers: prevSelected,
        blankAnswerInputs: examAnswerToBlankInputs(question, currentAnswer),
      },
      {
        key: event.key.toLowerCase(),
        code: event.code,
        scope: "global",
      },
    );

    if (!action || action.kind !== "set-selected-answers") return;
    if (isInteractiveTarget(event) && isActivationKey(event)) return;

    const nextAnswer = selectedAnswersToExamAnswer(question, action.value);
    session.setAnswer(question.id, nextAnswer);
    if (question.type === "multiple") {
      if (action.value.length < prevSelected.length) {
        playOptionDeselect();
      } else {
        playOptionSelect();
      }
    } else {
      playOptionSelect();
      if (question.type === "single" || question.type === "judgment") {
        if (action.value.length > 0) {
          session.scheduleAutoNext(question.id);
        } else {
          session.cancelAutoNext();
        }
      }
    }
    event.preventDefault();
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#snippet leftControls()}
  <div class="flex items-center gap-1">
    <ToolbarIconButton
      icon={IconSettings}
      label="当前题库设置"
      shortcut="toggleSettings"
      rotateClass="hover:rotate-30"
      expanded={modal.showSettings}
      onclick={() => modal.toggleSettings()}
      onPrefetch={() => void examSettingsLoader.load()}
    />
    <ToolbarIconButton
      icon={IconBook2}
      label={screen === "taking" ? "答卷总览" : "试卷总览"}
      shortcut="toggleReview"
      rotateClass="hover:rotate-10"
      expanded={modal.showOverview}
      onclick={toggleStandardOverview}
      onPrefetch={() => void examOverviewLoader.load()}
    />
  </div>
{/snippet}

{#snippet rightControls()}
  {#if screen === "taking"}
    <div in:swapIn={{ duration: swapMs }}>
      {#if compact.current}
        <ToolbarIconButton
          icon={IconStack2}
          label="查看答题卡"
          tooltip="查看答题卡"
          shortcut="togglePool"
          rotateClass="hover:rotate-[-8deg]"
          onclick={() => setPoolDrawerOpen(true)}
        />
      {:else}
        <ToolbarIconButton
          icon={IconStack2}
          label="查看答题卡"
          tooltip="{session.showPool ? '收起' : '展开'}答题卡"
          shortcut="togglePool"
          rotateClass="hover:rotate-[-8deg]"
          pressed={session.showPool}
          onclick={() => session.togglePool()}
        />
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet headerSlot()}
  {#if screen === "taking"}
    <div in:swapIn={{ duration: swapMs }}>
      <ExamQuestionMeta onBack={handleBackToHome} />
    </div>
  {/if}
{/snippet}

{#snippet actionsSlot()}
  {#if screen === "taking"}
    <div in:swapIn={{ duration: swapMs }}>
      <ExamQuestionActions />
    </div>
  {/if}
{/snippet}

{#snippet progressSlot()}
  {#if screen === "taking"}
    <div in:swapIn={{ duration: swapMs }}>
      <ExamProgressBar
        done={progressStats.answered}
        learning={progressStats.markedUnanswered}
        total={progressStats.total}
      />
    </div>
  {/if}
{/snippet}

{#snippet poolSlot()}
  {#if screen === "taking"}
    <ExamPoolPanel />
  {/if}
{/snippet}

{#snippet overviewHeaderExtra()}
  {#if overviewMode.kind === "record" && viewingRecord}
    {@const record = viewingRecord}
    <span
      class="text-xs leading-none font-normal tracking-wide text-muted-foreground tabular-nums"
    >
      {formatExamDateTime(
        record.finishedAt ?? record.submittedAt ?? record.startedAt,
      )}
    </span>
    <div class="ml-auto flex shrink-0 items-center gap-1.5">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <Button {...props} variant="outline" size="sm">
              <IconDownload size={14} stroke={1.75} />
              <span>导出</span>
              <IconChevronDown size={14} stroke={1.75} />
            </Button>
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" class="w-48">
          <DropdownMenu.Item onclick={() => void handleExportRecord(record)}>
            <IconFileTypePdf size={15} stroke={1.75} />
            <span>导出 PDF</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item onclick={() => void handleExportJson(record)}>
            <IconFileCode size={15} stroke={1.75} />
            <span>导出 JSON</span>
          </DropdownMenu.Item>
          <DropdownMenu.Item onclick={() => void handleExportMarkdown(record)}>
            <IconMarkdown size={15} stroke={1.75} />
            <span>导出 Markdown</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>

      <Button
        variant="outline"
        size="sm"
        onclick={() => void handleOpenAiImport()}
        onpointerenter={() => void examAiImportDialogLoader.load()}
      >
        <IconFileImport size={14} stroke={1.75} />
        <span>外部批改</span>
      </Button>
    </div>
  {:else}
    <IdLabel label="ID" value={bank.id} />
  {/if}
{/snippet}

<div class="flex min-h-0 flex-1 flex-col print:hidden">
  <ViewShell
    header={screen === "taking" ? headerSlot : undefined}
    actions={screen === "taking" ? actionsSlot : undefined}
    progress={progressSlot}
    aside={poolSlot}
    asideOpen={screen === "taking" && session.showPool}
    left={leftControls}
    right={rightControls}
    scrollTopButton
  >
    <SwapFade
      seq={screen}
      class="flex min-h-0 flex-1 flex-col"
      itemClass="flex min-h-0 flex-1 flex-col"
    >
      {#if screen === "home"}
        <div class="my-auto w-full">
          <ExamHome
            name={bank.name}
            onResume={handleResume}
            onSubmitted={openSubmittedRecord}
            onViewRecord={(record) => openRecordOverview(record.id)}
          />
        </div>
      {:else if screen === "taking"}
        <ExamQuestionBody />
      {/if}
    </SwapFade>
  </ViewShell>
</div>

{#if compact.current && screen === "taking" && poolDrawerLoader.current}
  {@const PoolDrawer = poolDrawerLoader.current}
  <PoolDrawer
    open={poolDrawerOpen}
    title="答题卡"
    onOpenChange={setPoolDrawerOpen}
  >
    {#snippet children()}
      <ExamPoolPanel onNavigate={() => setPoolDrawerOpen(false)} />
    {/snippet}
  </PoolDrawer>
{/if}

<LazyDialog
  open={modal.showSettings}
  onOpenChange={(next) => modal.setSettingsOpen(next)}
  loader={examSettingsLoader}
  shortcutId="toggleSettings"
  title="当前题库设置"
  skipCloseSound={modal.skipSettingsCloseSound}
>
  {#snippet children(ExamSettings)}
    <ExamSettings bankId={bank.id} bankName={bank.name} />
  {/snippet}
  {#snippet footer()}
    <BankIdFooter {bank} />
  {/snippet}
</LazyDialog>

<LazyDialog
  open={modal.showOverview}
  onOpenChange={(next) => modal.setOverviewOpen(next)}
  loader={examOverviewLoader}
  variant="wide"
  shortcutId="toggleReview"
  title={overviewTitle}
  headerExtra={overviewHeaderExtra}
  skipOpenSound={consumeOverviewSkipOpenSound}
  skipCloseSound={modal.skipOverviewCloseSound}
>
  {#snippet children(ExamOverview)}
    <ExamOverview
      mode={overviewMode}
      bankName={bank.name}
      focusId={modal.overviewFocusId}
      onFocusHandled={() => modal.clearOverviewFocus()}
      onJumpToExam={(id) => {
        session.goToQuestion(id);
        modal.setOverviewOpen(false);
      }}
    />
  {/snippet}
</LazyDialog>

{#if examAiImportDialogLoader.current}
  {@const ExamAiImportDialog = examAiImportDialogLoader.current}
  <ExamAiImportDialog
    open={aiImportOpen}
    title={bank.name}
    recordId={viewingRecord?.id}
    record={viewingRecord}
    onOpenChange={(next) => {
      aiImportOpen = next;
    }}
  />
{/if}

<ExamTimeUpDialog
  open={timeUpDialogOpen}
  onContinue={() => session.dismissTimeUp()}
  onSubmit={() => {
    session.dismissTimeUp();
    const recordId = session.submit();
    openSubmittedRecord(recordId);
    appSound.play("round-complete");
  }}
/>

{#if activeRecordForPrint && examPrintViewLoader.current}
  {@const ExamPrintView = examPrintViewLoader.current}
  <div class="hidden print:block">
    <ExamPrintView
      title={bank.name}
      questions={session.questions}
      attempt={activeRecordForPrint}
    />
  </div>
{/if}
