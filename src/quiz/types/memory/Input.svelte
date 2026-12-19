<script lang="ts">
    import type { QuestionInputProps } from "../types";
    import RichText from "@/components/shared/RichText.svelte";
    import DotPattern from "@/components/shared/DotPattern.svelte";
    import { FLASH_ANIMATION_DURATION } from "@/components/quiz/FlashContainer.svelte";
    import { cn } from "$lib/utils";

    /**
     * 记忆题型在「答案页」展示的答案卡片。
     * 支持有限 Markdown 子集（换行、加粗、斜体、删除线、代码、列表）。
     */
    let {
        question,
        showResult,
        answerTone = "neutral",
    }: QuestionInputProps = $props();
</script>

{#if showResult}
    <div
        class={cn(
            "memory-answer-card surface-translucent relative isolate overflow-hidden rounded-2xl px-6 py-5 sm:px-7 sm:py-6 transition-colors duration-200",
            answerTone === "neutral" && "tone-neutral",
            answerTone === "success" && "tone-success",
            answerTone === "warning" && "tone-warning",
            answerTone === "destructive" && "tone-destructive",
        )}
        data-answer-tone={answerTone}
        style:--answer-settle-ms={`${FLASH_ANIMATION_DURATION}ms`}
    >
        <DotPattern
            variant="corner"
            corner="bottom-right"
            class="memory-answer-dots -z-1 transition-colors duration-200"
        />
        <RichText
            text={(question.answer as string) ?? ""}
            class="text-foreground/90 gap-3 text-[15px] leading-[1.85] tracking-[0.015em] font-normal sm:text-base [&_li]:leading-[1.8] [&_ol]:space-y-1.5 [&_strong]:font-semibold [&_strong]:text-foreground [&_ul]:space-y-1.5 [&_ul]:marker:text-muted-foreground/70 [&_ol]:marker:text-muted-foreground/70"
        />
    </div>
{/if}

<style>
    .memory-answer-card {
        --answer-neutral-bg: color-mix(in oklab, var(--muted) 55%, transparent);
        --answer-success-bg: color-mix(in oklab, var(--success) 6%, transparent);
        --answer-warning-bg: color-mix(in oklab, var(--warning) 6%, transparent);
        --answer-destructive-bg: color-mix(
            in oklab,
            var(--destructive) 5%,
            transparent
        );

        --answer-neutral-dot: var(--muted);
        --answer-success-dot: color-mix(
            in oklab,
            var(--success) 18%,
            transparent
        );
        --answer-warning-dot: color-mix(
            in oklab,
            var(--warning) 20%,
            transparent
        );
        --answer-destructive-dot: color-mix(
            in oklab,
            var(--destructive) 16%,
            transparent
        );
    }

    @media (prefers-color-scheme: dark) {
        .memory-answer-card {
            --answer-neutral-bg: color-mix(
                in oklab,
                var(--muted) 45%,
                transparent
            );
            --answer-success-bg: color-mix(
                in oklab,
                var(--success) 8%,
                transparent
            );
            --answer-warning-bg: color-mix(
                in oklab,
                var(--warning) 8%,
                transparent
            );
            --answer-destructive-bg: color-mix(
                in oklab,
                var(--destructive) 8%,
                transparent
            );

            --answer-success-dot: color-mix(
                in oklab,
                var(--success) 22%,
                transparent
            );
            --answer-warning-dot: color-mix(
                in oklab,
                var(--warning) 24%,
                transparent
            );
            --answer-destructive-dot: color-mix(
                in oklab,
                var(--destructive) 22%,
                transparent
            );
        }
    }

    .memory-answer-card.tone-neutral {
        background-color: var(--answer-neutral-bg);
    }

    .memory-answer-card.tone-neutral :global(.memory-answer-dots) {
        color: var(--answer-neutral-dot);
    }

    .memory-answer-card.tone-warning {
        background-color: var(--answer-warning-bg);
    }

    .memory-answer-card.tone-warning :global(.memory-answer-dots) {
        color: var(--answer-warning-dot);
    }

    .memory-answer-card.tone-destructive {
        background-color: var(--answer-destructive-bg);
    }

    .memory-answer-card.tone-destructive :global(.memory-answer-dots) {
        color: var(--answer-destructive-dot);
    }

    /*
     * 「知道」的答案卡片：首帧与模糊 / 忘记同级着绿色，随后立即沿 `--ease-out`
     * （先快后慢，无起点停滞）在 `FLASH_ANIMATION_DURATION` 内渐褪为中性灰，
     * 卡片底色与右下角点阵同步收尾；若中途改判为模糊 / 忘记，移除 `.tone-success`
     * 后由 `transition-colors` 衔接切色。
     */
    .memory-answer-card.tone-success {
        background-color: var(--answer-neutral-bg);
        animation: memory-answer-settle var(--answer-settle-ms) var(--ease-out)
            both;
    }

    .memory-answer-card.tone-success :global(.memory-answer-dots) {
        color: var(--answer-neutral-dot);
        animation: memory-answer-dot-settle var(--answer-settle-ms)
            var(--ease-out) both;
    }

    @keyframes memory-answer-settle {
        from {
            background-color: var(--answer-success-bg);
        }
        to {
            background-color: var(--answer-neutral-bg);
        }
    }

    @keyframes memory-answer-dot-settle {
        from {
            color: var(--answer-success-dot);
        }
        to {
            color: var(--answer-neutral-dot);
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .memory-answer-card.tone-success,
        .memory-answer-card.tone-success :global(.memory-answer-dots) {
            animation: none;
        }
    }
</style>
