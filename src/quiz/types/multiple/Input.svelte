<script lang="ts">
  import type { QuestionInputProps } from "../types";
  import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
  import { hasNonEmptyTextSelection } from "../_choiceSelection";
  import { playOptionDeselect, playOptionSelect } from "../optionFeedback";
  import {
    optionSurfaceClass,
    resolveOptionVisualState,
  } from "../optionSurface";
  import RichText from "@/components/shared/RichText.svelte";
  import { cn } from "$lib/utils";

  let {
    question,
    showResult,
    readonlyDisplayMode = "answer",
    autoSubmitOnSelection: _autoSubmitOnSelection,
    shuffledOptions,
    selectedAnswers,
    onSelectedAnswersChange,
    optionText,
  }: QuestionInputProps = $props();

  function handleClick(originalIndex: number): void {
    if (showResult || hasNonEmptyTextSelection()) return;
    // 多选没有「选中即提交」，点一下永远有方向：进入 select，离开 deselect
    const wasSelected = selectedAnswers.includes(originalIndex);
    const next = wasSelected
      ? selectedAnswers.filter((i) => i !== originalIndex)
      : [...selectedAnswers, originalIndex];
    onSelectedAnswersChange?.(next);
    if (wasSelected) {
      playOptionDeselect();
    } else {
      playOptionSelect();
    }
  }
</script>

{#each shuffledOptions as opt, idx}
  {@const correctAnswers = Array.isArray(question.answer)
    ? (question.answer as number[])
    : []}
  {@const visualState = resolveOptionVisualState({
    showResult,
    isSelected: selectedAnswers.includes(opt.originalIndex),
    isCorrectOption: correctAnswers.includes(opt.originalIndex),
    readonlyDisplayMode,
  })}
  {@const displayLetter = String.fromCharCode(65 + idx)}
  <PointerBlurButton
    unstyled
    class={optionSurfaceClass(
      visualState,
      optionText ? "items-start select-text" : "items-start",
    )}
    onclick={() => handleClick(opt.originalIndex)}
    disabled={showResult}
  >
    <span
      class={cn(
        "mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-xs font-display-accent text-sm font-semibold tracking-normal",
        visualState === "preview"
          ? "bg-warning text-warning-foreground"
          : visualState === "correct"
            ? "bg-success text-success-foreground"
            : visualState === "wrong"
              ? "bg-destructive text-destructive-foreground"
              : visualState === "selected"
                ? "bg-foreground text-background"
                : "bg-foreground/10 text-muted-foreground",
      )}
    >
      {displayLetter}
    </span>
    {#if optionText}
      <span
        class={cn(
          "flex-1 leading-relaxed",
          visualState === "preview" && "text-warning",
          visualState === "correct" && "text-success",
          visualState === "wrong" && "text-destructive",
        )}
      >
        {@render optionText({
          text: opt.text,
          originalIndex: opt.originalIndex,
          visualState,
        })}
      </span>
    {:else}
      <RichText
        text={opt.text}
        inline
        class={cn(
          "flex-1 leading-relaxed",
          visualState === "preview" && "text-warning",
          visualState === "correct" && "text-success",
          visualState === "wrong" && "text-destructive",
        )}
      />
    {/if}
  </PointerBlurButton>
{/each}
