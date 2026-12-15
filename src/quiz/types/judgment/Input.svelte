<script lang="ts">
    import type { QuestionInputProps } from "../types";
    import { blurPointerActivatedButton } from "../activation";
    import { playOptionSelect } from "../optionFeedback";
    import {
        optionSurfaceClass,
        resolveOptionVisualState,
    } from "../optionSurface";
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
    {@const visualState = resolveOptionVisualState({
        showResult,
        isSelected: selectedAnswers.includes(opt.idx),
        isCorrectOption: (question.answer as boolean) === opt.value,
        readonlyDisplayMode,
    })}
    {@const OptIcon = opt.icon}
    <button
        type="button"
        class={optionSurfaceClass(
            visualState,
            cn(
                "items-center",
                visualState === "preview" && "text-warning",
                visualState === "correct" && "text-success",
                visualState === "wrong" && "text-destructive",
            ),
        )}
        onclick={(event) => handleClick(event, opt.idx)}
        disabled={showResult}
    >
        <OptIcon size={18} stroke={2} />
        {opt.label}
    </button>
{/each}
