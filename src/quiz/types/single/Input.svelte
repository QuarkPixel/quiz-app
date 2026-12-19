<script lang="ts">
    import type { QuestionInputProps } from "../types";
    import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
    import { playOptionSelect } from "../optionFeedback";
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
        autoSubmitOnSelection,
        shuffledOptions,
        selectedAnswers,
        onSelectedAnswersChange,
        onAutoSubmit,
    }: QuestionInputProps = $props();

    function handleClick(originalIndex: number): void {
        if (showResult) return;
        onSelectedAnswersChange?.([originalIndex]);
        if (autoSubmitOnSelection) {
            // 紧接着就会判分（answer-correct / answer-wrong），这里不能再响
            onAutoSubmit?.();
            return;
        }
        // 不自动提交：点了要等手动提交，必须让用户听见「选上了」
        playOptionSelect();
    }
</script>

{#each shuffledOptions as opt, idx}
    {@const correctAnswers = question.answer as number[]}
    {@const visualState = resolveOptionVisualState({
        showResult,
        isSelected: selectedAnswers.includes(opt.originalIndex),
        isCorrectOption: correctAnswers.includes(opt.originalIndex),
        readonlyDisplayMode,
    })}
    {@const displayLetter = String.fromCharCode(65 + idx)}
    <PointerBlurButton
        unstyled
        class={optionSurfaceClass(visualState, "items-start")}
        onclick={() => handleClick(opt.originalIndex)}
        disabled={showResult}
    >
        <span
            class={cn(
                "font-display-accent mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full text-sm font-semibold tracking-normal",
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
    </PointerBlurButton>
{/each}
