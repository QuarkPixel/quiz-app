<script lang="ts">
  import { onDestroy } from "svelte";
  import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
  import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
  import SwapFade from "../shared/SwapFade.svelte";
  import RichText from "../shared/RichText.svelte";
  import { cn } from "$lib/utils";
  import { QUESTION_TYPES } from "@/quiz/types/registry";
  import { useQuizSession } from "@/quiz/session/context";
  import { useQuizUiActions } from "@/quiz/session/uiContext";
  import { toastStore } from "@/features/toast.svelte";
  import { appTts } from "@/tts";
  import type { Question } from "@/types";
  import type { QuestionInputProps } from "@/quiz/types/types";
  import IconConfetti from "@tabler/icons-svelte/icons/confetti";
  import IconInputCheck from "@tabler/icons-svelte/icons/input-check";
  import IconCircleArrowUpRightFilled from "@tabler/icons-svelte/icons/circle-arrow-up-right-filled";
  import IconFilterMinus from "@tabler/icons-svelte/icons/filter-minus";
  import IconRefresh from "@tabler/icons-svelte/icons/refresh";
  import OverviewRail from "@/components/overview/OverviewRail.svelte";
  import QuizOverviewCards from "@/components/overview/QuizOverviewCards.svelte";

  /**
   * 滚动区里的全部内容：题干 + 作答控件（没有题时是空状态）。
   *
   * 换题过渡套在最外面（`SwapFade`）：题号 / 连对进度那一行在固定区里，
   * 不参与过渡——只让「题面」这一层淡出淡入，视觉上就是纸换了一页。
   */
  const session = useQuizSession();
  const uiActions = useQuizUiActions();

  const previewing = $derived(session.isPreviewingNewQuestion);
  const question = $derived(
    previewing ? session.currentNewQuestion : session.currentQuestion,
  );
  const typeDef = $derived(
    question ? (QUESTION_TYPES[question.type] ?? null) : null,
  );

  /** 预览态：把「答案」当成用户的选择摊开，并锁死一切交互 */
  function previewShuffledOptions(q: Question) {
    return (
      q.options?.map((option, originalIndex) => ({
        ...option,
        originalIndex,
      })) ?? []
    );
  }

  function previewSelectedAnswers(q: Question): number[] {
    if (q.type === "judgment") return [(q.answer as boolean) ? 0 : 1];
    if (q.type === "single" || q.type === "multiple") {
      return [...(q.answer as number[])];
    }
    return [];
  }

  function previewBlankAnswerInputs(q: Question): string[] {
    if (q.type !== "blank") return [];
    return Array.isArray(q.answer)
      ? [...(q.answer as string[])]
      : [q.answer as string];
  }

  const inputProps = $derived.by<QuestionInputProps | null>(() => {
    if (!question) return null;

    if (previewing) {
      return {
        question,
        showResult: true,
        isCorrect: true,
        readonlyDisplayMode: "preview",
        autoSubmitOnSelection: false,
        shuffledOptions: previewShuffledOptions(question),
        selectedAnswers: previewSelectedAnswers(question),
        blankAnswerInputs: previewBlankAnswerInputs(question),
        onSelectedAnswersChange: () => {},
        onBlankAnswerInputsChange: () => {},
        ttsSettings: session.appState.settings.tts,
        ttsRequestId: `preview:${session.presentationSeq}:${question.id}`,
      };
    }

    return {
      question,
      showResult: session.showResult,
      isCorrect: session.isCorrect,
      autoSubmitOnSelection: session.appState.settings.autoSubmitOnSelection,
      shuffledOptions: session.shuffledOptions,
      selectedAnswers: session.selectedAnswers,
      blankAnswerInputs: session.blankAnswerInputs,
      onSelectedAnswersChange: (value) => {
        session.selectedAnswers = value;
      },
      onBlankAnswerInputsChange: (value) => {
        session.blankAnswerInputs = value;
      },
      onAutoSubmit: () => session.submit(),
    };
  });

  /** 换题（或进出预览态、进入完成/空态）才播过渡；同一道题里从「答题」到「出结果」不算换题 */
  const swapKey = $derived(
    question && typeDef && inputProps
      ? `q:${session.presentationSeq}:${previewing}`
      : `empty:${session.stats.total}:${session.stats.mastered}:${session.allMastered}`,
  );

  function autoSpeakQuestion(
    q: Question | null,
    tts: typeof session.appState.settings.tts,
    requestId: string,
  ): void {
    if (!tts.autoRead) return;
    const speakable = appTts.resolveSpeakable(q, tts);
    if (!speakable) return;
    void appTts.speak(speakable.text, speakable.language, requestId, {
      onError: (msg) => toastStore.show("语音朗读失败", msg, "destructive"),
    });
  }

  // 提交答案或进入新题预览时自动朗读正确答案（不论正误）；换题或离开视图时立即停止旧朗读。
  let prevAutoReadSeq = session.presentationSeq;
  let prevAutoReadShown = session.showResult;
  let prevPreviewKey = "";
  $effect(() => {
    const seq = session.presentationSeq;
    const shown = session.showResult;
    const isPreview = previewing;
    const q = question;
    const tts = session.appState.settings.tts;
    const previewKey = isPreview && q ? `${seq}:${q.id}` : "";

    if (seq !== prevAutoReadSeq) {
      appTts.stop();
      prevAutoReadSeq = seq;
      prevAutoReadShown = shown;
      prevPreviewKey = previewKey;
      if (isPreview && q) {
        autoSpeakQuestion(q, tts, `preview:${seq}:${q.id}`);
      }
      return;
    }

    if (previewKey !== prevPreviewKey) {
      prevPreviewKey = previewKey;
      if (isPreview && q) {
        autoSpeakQuestion(q, tts, `preview:${seq}:${q.id}`);
      } else if (!isPreview) {
        appTts.stop();
      }
    }

    if (!prevAutoReadShown && shown && !isPreview && q) {
      autoSpeakQuestion(q, tts, `quiz:${seq}:${q.id}`);
    }
    prevAutoReadShown = shown;
  });

  onDestroy(() => {
    appTts.stop();
  });
</script>

<SwapFade seq={swapKey} class="flex flex-1 flex-col">
  {#if question && typeDef && inputProps}
    <RichText
      text={question.question}
      class="text-lg/relaxed font-medium text-foreground"
    />

    <div
      class={cn(
        "mt-6 flex flex-col gap-2.5",
        previewing && "pointer-events-none",
      )}
    >
      {#key question.type}
        {@const InputComponent = typeDef.Input}
        <InputComponent {...inputProps} />
      {/key}
    </div>
  {:else}
    <div
      class="flex flex-1 flex-col items-center justify-center gap-4 text-center text-muted-foreground"
    >
      {#if session.stats.total === 0}
        <span class="text-base">当前筛选条件下没有题目</span>
      {:else if session.stats.mastered === session.stats.total}
        {#if session.allMastered}
          <IconConfetti size={64} class="text-foreground/30" />
          <span class="text-lg font-bold text-foreground">
            所有题目已掌握
          </span>
          <!-- 与总览同一排统计卡 + 热力图：宽度不够时横向滚动，点击热力图打开总览并定位到该题 -->
          <OverviewRail label="统计卡片" bleed class="my-2">
            <QuizOverviewCards onJump={uiActions.openReviewAt} />
          </OverviewRail>
          <PointerBlurButton onclick={uiActions.openReview}>
            <IconCircleArrowUpRightFilled size={14} stroke={1.75} />
            查看总览
          </PointerBlurButton>
          <ConfirmActionButton
            variant="destructive"
            size="xs"
            onConfirm={() => session.reset()}
            confirmClass="ring-destructive/40 ring-2"
          >
            {#snippet children({ confirming })}
              <IconRefresh size={14} stroke={1.75} />
              {confirming ? "再次点击以清空进度" : "重新开始"}
            {/snippet}
          </ConfirmActionButton>
        {:else}
          <IconInputCheck size={64} class="text-foreground/30" />
          <span class="mb-3 text-lg font-bold text-foreground">
            当前题型筛选下所有题目已掌握
          </span>
          <PointerBlurButton onclick={() => session.setFilter("all")}>
            <IconFilterMinus size={14} stroke={1.75} />
            切换到全部题型
          </PointerBlurButton>
        {/if}
      {:else}
        <span class="text-sm">正在加载...</span>
      {/if}
    </div>
  {/if}
</SwapFade>
