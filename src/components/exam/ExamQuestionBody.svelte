<script lang="ts" module>
  import type { ExamAnswerValue, ExamQuestion } from "@/types";
  import type { ShuffledOption } from "@/quiz/types/types";
  import { getBlankAnswers } from "@/quiz/types/blank/logic";

  /** 考试模式不打乱选项顺序，按原始下标构造 `ShuffledOption[]`。 */
  export function buildExamOptions(question: ExamQuestion): ShuffledOption[] {
    return (
      question.options?.map((option, originalIndex) => ({
        ...option,
        originalIndex,
      })) ?? []
    );
  }

  /** 将 `ExamAnswerValue` 映射为题型 `Input` 消费的 `selectedAnswers: number[]`。 */
  export function examAnswerToSelectedAnswers(
    question: ExamQuestion,
    answer: ExamAnswerValue | undefined,
  ): number[] {
    if (question.type === "judgment") {
      return typeof answer === "boolean" ? [answer ? 0 : 1] : [];
    }
    if (question.type === "single" || question.type === "multiple") {
      if (
        Array.isArray(answer) &&
        answer.every((item) => typeof item === "number")
      ) {
        return answer as number[];
      }
    }
    return [];
  }

  /** 将题型 `Input` 产出的 `selectedAnswers: number[]` 映射回 `ExamAnswerValue`。 */
  export function selectedAnswersToExamAnswer(
    question: ExamQuestion,
    selected: number[],
  ): ExamAnswerValue | undefined {
    if (question.type === "judgment") {
      return selected.length > 0 ? selected[0] === 0 : undefined;
    }
    if (question.type === "single") {
      return selected.length > 0 ? [selected[0]] : undefined;
    }
    if (question.type === "multiple") {
      const sorted = [...selected].sort((a, b) => a - b);
      return sorted.length > 0 ? sorted : undefined;
    }
    return undefined;
  }

  /** 将 `ExamAnswerValue` 映射为题型 `Input` 消费的 `blankAnswerInputs: string[]`。 */
  export function examAnswerToBlankInputs(
    question: ExamQuestion,
    answer: ExamAnswerValue | undefined,
  ): string[] {
    if (question.type === "subjective") {
      return [typeof answer === "string" ? answer : ""];
    }
    if (question.type === "blank") {
      const count = Math.max(1, getBlankAnswers(question).length);
      if (Array.isArray(answer)) {
        return Array.from({ length: count }, (_, i) => String(answer[i] ?? ""));
      }
      if (typeof answer === "string") {
        return Array.from({ length: count }, (_, i) => (i === 0 ? answer : ""));
      }
      return Array.from({ length: count }, () => "");
    }
    return [];
  }

  /** 将题型 `Input` 产出的 `blankAnswerInputs: string[]` 映射回 `ExamAnswerValue`。 */
  export function blankInputsToExamAnswer(
    question: ExamQuestion,
    inputs: string[],
  ): ExamAnswerValue | undefined {
    if (question.type === "subjective") {
      return inputs[0] ?? "";
    }
    if (question.type === "blank") {
      const count = Math.max(1, getBlankAnswers(question).length);
      if (count === 1) {
        return inputs[0] ?? "";
      }
      return Array.from({ length: count }, (_, i) => inputs[i] ?? "");
    }
    return undefined;
  }
</script>

<script lang="ts">
  import { tick } from "svelte";
  import SwapFade from "../shared/SwapFade.svelte";
  import ExamTextWithHighlights from "./ExamTextWithHighlights.svelte";
  import ExamHighlightPopover from "./ExamHighlightPopover.svelte";
  import { useExamSession } from "@/features/exam/context";
  import { isExamHighlightTarget } from "@/features/exam/highlights";
  import {
    hasOpenModalOverlay,
    isImeComposing,
  } from "@/features/quiz/keyboard";
  import { SWAP_LEAVING_ATTR } from "@/lib/transitions/swap";
  import { isCoarsePointer } from "$lib/utils";
  import { appSound } from "@/sound";
  import { QUESTION_TYPES } from "@/quiz/types/registry";
  import type { QuestionInputProps } from "@/quiz/types/types";
  import type { ExamHighlight } from "@/types";

  /**
   * 考试模式答题区（单一 `ViewShell.children` 滚动槽）：
   * 题干（支持划词勾画）+ 复用的题型 `Input`（单选 / 多选 / 判断 / 填空 / 主观）。
   */
  const session = useExamSession();

  let questionContainer = $state<HTMLDivElement | null>(null);
  let removeHighlightTarget = $state<{
    highlightId: string;
    rect: DOMRect;
  } | null>(null);

  const attempt = $derived(session.activeAttempt);
  const question = $derived(session.currentQuestion);
  const typeDef = $derived(
    question ? (QUESTION_TYPES[question.type] ?? null) : null,
  );
  const highlights = $derived(
    question ? (attempt?.highlights[question.id] ?? []) : [],
  );
  const currentAnswer = $derived(
    question ? attempt?.answers[question.id] : undefined,
  );

  // 切题或卸载时清理残留的取消勾画浮层
  $effect(() => {
    void question?.id;
    removeHighlightTarget = null;
  });

  // 填空题 / 主观题切入或挂载时自动聚焦首个输入控件（尊重粗指针设备、模态弹窗与换题退场层）
  $effect(() => {
    const q = question;
    if (!q || !session.activeAttempt) return;
    if (q.type !== "blank" && q.type !== "subjective") return;
    if (isCoarsePointer) return;
    const container = questionContainer;
    if (!container) return;

    const selector =
      q.type === "blank"
        ? ".blank-input:not(:disabled)"
        : "textarea:not(:disabled)";

    void tick().then(() => {
      if (!session.activeAttempt || session.currentQuestion?.id !== q.id)
        return;
      if (hasOpenModalOverlay()) return;
      const target = [
        ...container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
          selector,
        ),
      ].find((el) => el.closest(`[${SWAP_LEAVING_ATTR}]`) === null);
      target?.focus();
    });
  });

  function handleInputKeyDown(event: KeyboardEvent): void {
    if (question?.type !== "blank") return;
    if (
      event.key !== "Enter" ||
      isImeComposing(event) ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    const target = event.target;
    if (
      !(target instanceof HTMLInputElement) ||
      !target.classList.contains("blank-input")
    ) {
      return;
    }
    if (
      session.currentIndex < 0 ||
      session.currentIndex >= session.questions.length - 1
    ) {
      return;
    }
    event.preventDefault();
    appSound.play("next-question");
    session.goToNextQuestion();
  }

  function maybeAutoNext(targetQuestion: ExamQuestion, value: number[]): void {
    if (targetQuestion.type !== "single" && targetQuestion.type !== "judgment")
      return;
    if (value.length === 0) {
      session.cancelAutoNext();
      return;
    }
    session.scheduleAutoNext(targetQuestion.id);
  }

  function handleAddHighlight(
    target: string,
    start: number,
    end: number,
    text: string,
  ): void {
    if (!question || !isExamHighlightTarget(target)) return;
    session.addHighlight(question.id, { target, start, end, text });
  }

  function handleRemoveHighlight(highlightId: string): void {
    if (!question) return;
    session.removeHighlight(question.id, highlightId);
  }

  function handleHighlightClick(
    highlight: ExamHighlight,
    event: MouseEvent,
  ): void {
    const el = event.currentTarget as HTMLElement | null;
    if (!el) return;
    removeHighlightTarget = {
      highlightId: highlight.id,
      rect: el.getBoundingClientRect(),
    };
  }

  const inputProps = $derived.by<QuestionInputProps | null>(() => {
    if (!question) return null;
    return {
      question,
      showResult: false,
      isCorrect: false,
      autoSubmitOnSelection: false,
      shuffledOptions: buildExamOptions(question),
      selectedAnswers: examAnswerToSelectedAnswers(question, currentAnswer),
      blankAnswerInputs: examAnswerToBlankInputs(question, currentAnswer),
      onSelectedAnswersChange: (value) => {
        session.setAnswer(
          question.id,
          selectedAnswersToExamAnswer(question, value),
        );
        maybeAutoNext(question, value);
      },
      onBlankAnswerInputsChange: (value) => {
        session.setAnswer(
          question.id,
          blankInputsToExamAnswer(question, value),
        );
      },
      optionText: examOptionText,
    };
  });
</script>

{#snippet examOptionText({
  text,
  originalIndex,
}: {
  text: string;
  originalIndex: number;
})}
  <ExamTextWithHighlights
    {text}
    target={`option:${originalIndex}`}
    {highlights}
    inline
    onHighlightClick={handleHighlightClick}
  />
{/snippet}

<div bind:this={questionContainer} class="flex flex-1 flex-col">
  <SwapFade
    seq={question?.id ?? "empty"}
    class="flex flex-1 flex-col"
    itemClass="flex flex-1 flex-col"
  >
    {#if question && typeDef && inputProps}
      <div class="text-lg/relaxed font-medium text-foreground">
        <ExamTextWithHighlights
          text={question.question}
          target="stem"
          {highlights}
          onHighlightClick={handleHighlightClick}
        />
      </div>

      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="mt-6 flex flex-col gap-2.5" onkeydown={handleInputKeyDown}>
        {#key `${question.id}:${question.type}`}
          {@const InputComponent = typeDef.Input}
          <InputComponent {...inputProps} />
        {/key}
      </div>
    {:else}
      <div
        class="flex flex-1 items-center justify-center py-16 text-center text-sm text-muted-foreground"
      >
        当前试卷暂无题目
      </div>
    {/if}
  </SwapFade>
</div>

<ExamHighlightPopover
  container={questionContainer}
  removeTarget={removeHighlightTarget}
  onAddHighlight={handleAddHighlight}
  onRemoveHighlight={handleRemoveHighlight}
  onClearRemoveTarget={() => {
    removeHighlightTarget = null;
  }}
/>
