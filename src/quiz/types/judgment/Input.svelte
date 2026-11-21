<script lang="ts">
    import type { QuestionInputProps } from "../types";
    import { blurPointerActivatedButton } from "../activation";
    import { playOptionSelect } from "../optionFeedback";
    import { cn } from "$lib/utils";
    import IconCheck from "@tabler/icons-svelte/icons/check";
    import IconX from "@tabler/icons-svelte/icons/x";

    let {
        question,
        showResult,
        readonlyDisplayMode = "answer",
        autoSubmitOnSelection,
        selectedAnswers,
        onSelectedAnswersChange,
        onAutoSubmit,
    }: QuestionInputProps = $props();

    const options = [
        { idx: 0, label: "正确", value: true, icon: IconCheck },
        { idx: 1, label: "错误", value: false, icon: IconX },
    ];

    function handleClick(event: MouseEvent, idx: number): void {
        if (showResult) return;
        onSelectedAnswersChange?.([idx]);
        blurPointerActivatedButton(event);
        if (autoSubmitOnSelection) {
            // 紧接着就会判分（answer-correct / answer-wrong），这里不能再响
            onAutoSubmit?.();
            return;
        }
        playOptionSelect();
    }
</script>

{#each options as opt}
    {@const isSelected = selectedAnswers.includes(opt.idx)}
    {@const isOptionCorrect =
        showResult && (question.answer as boolean) === opt.value}
    {@const isWrong =
        showResult && isSelected && (question.answer as boolean) !== opt.value}
    {@const isPreviewCorrect =
        readonlyDisplayMode === "preview" && isOptionCorrect}
    {@const OptIcon = opt.icon}
    <button
        type="button"
        class={cn(
            "border-border bg-background hover:bg-muted flex items-center gap-3 rounded-lg border px-4 py-3.5 text-left text-base transition-colors disabled:cursor-default",
            isSelected && !showResult && "border-foreground bg-muted",
            isPreviewCorrect && "border-warning bg-warning/8 text-warning",
            isOptionCorrect &&
                !isPreviewCorrect &&
                "border-success bg-success/8 text-success",
            isWrong && "border-destructive bg-destructive/8 text-destructive",
        )}
        onclick={(event) => handleClick(event, opt.idx)}
        disabled={showResult}
    >
        <OptIcon size={18} stroke={2} />
        {opt.label}
    </button>
{/each}
