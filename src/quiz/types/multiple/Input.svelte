<script lang="ts">
    import type { QuestionInputProps } from "../types";
    import { blurPointerActivatedButton } from "../activation";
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
    }: QuestionInputProps = $props();

    function handleClick(event: MouseEvent, originalIndex: number): void {
        if (showResult) return;
        // 多选没有「选中即提交」，点一下永远有方向：进入 select，离开 deselect
        const wasSelected = selectedAnswers.includes(originalIndex);
        const next = wasSelected
            ? selectedAnswers.filter((i) => i !== originalIndex)
            : [...selectedAnswers, originalIndex];
        onSelectedAnswersChange?.(next);
        blurPointerActivatedButton(event);
        if (wasSelected) {
            playOptionDeselect();
        } else {
            playOptionSelect();
        }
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
    <button
        type="button"
        class={optionSurfaceClass(visualState, "items-start")}
        onclick={(event) => handleClick(event, opt.originalIndex)}
        disabled={showResult}
    >
        <span
            class={cn(
                "mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-xs text-sm font-semibold",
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
    </button>
{/each}
