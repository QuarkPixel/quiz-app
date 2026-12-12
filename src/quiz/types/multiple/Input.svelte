<script lang="ts">
    import type { QuestionInputProps } from "../types";
    import { blurPointerActivatedButton } from "../activation";
    import { playOptionDeselect, playOptionSelect } from "../optionFeedback";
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
    {@const isSelected = selectedAnswers.includes(opt.originalIndex)}
    {@const isOptionCorrect =
        showResult && correctAnswers.includes(opt.originalIndex)}
    {@const isWrong =
        showResult &&
        isSelected &&
        !correctAnswers.includes(opt.originalIndex)}
    {@const isPreviewCorrect =
        readonlyDisplayMode === "preview" && isOptionCorrect}
    {@const displayLetter = String.fromCharCode(65 + idx)}
    <button
        type="button"
        class={cn(
            "border-border bg-background hover:bg-muted flex items-start gap-3 rounded-lg border px-4 py-3.5 text-left text-base transition-colors disabled:cursor-default",
            isSelected && !showResult && "border-foreground bg-muted",
            isPreviewCorrect && "border-warning bg-warning/8",
            isOptionCorrect && !isPreviewCorrect && "border-success bg-success/8",
            isWrong && "border-destructive bg-destructive/8",
        )}
        onclick={(event) => handleClick(event, opt.originalIndex)}
        disabled={showResult}
    >
        <span
            class={cn(
                "mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-xs text-sm font-semibold",
                isPreviewCorrect
                    ? "bg-warning text-warning-foreground"
                    : isOptionCorrect
                    ? "bg-success text-success-foreground"
                    : isWrong
                      ? "bg-destructive text-destructive-foreground"
                      : isSelected && !showResult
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
                isPreviewCorrect && "text-warning",
                isOptionCorrect && !isPreviewCorrect && "text-success",
                isWrong && "text-destructive",
            )}
        />
    </button>
{/each}
