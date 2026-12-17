<script lang="ts">
    import type { QuestionInputProps } from "../types";
    import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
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

    function handleClick(idx: number): void {
        if (showResult) return;
        onSelectedAnswersChange?.([idx]);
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
    <PointerBlurButton
        unstyled
        class={optionSurfaceClass(
            visualState,
            cn(
                "items-center",
                visualState === "preview" && "text-warning",
                visualState === "correct" && "text-success",
                visualState === "wrong" && "text-destructive",
            ),
        )}
        onclick={() => handleClick(opt.idx)}
        disabled={showResult}
    >
        <OptIcon size={18} stroke={2} />
        {opt.label}
    </PointerBlurButton>
{/each}
