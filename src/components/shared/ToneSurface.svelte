<script lang="ts">
    import type { Snippet } from "svelte";
    import type { HTMLAttributes } from "svelte/elements";
    import { cn } from "$lib/utils";
    import DotPattern, { type DotPatternCorner } from "./DotPattern.svelte";
    import { FLASH_ANIMATION_DURATION } from "@/components/quiz/FlashContainer.svelte";

    export type SurfaceTone = "neutral" | "success" | "warning" | "destructive";

    /**
     * 带语义色调底色与配套角落点阵的公共反馈容器。
     *
     * 刷题反馈条与记忆模式答案卡片共用同一套底色、点阵配色与暗色适配，
     * 仅通过 `settleSuccess` 区分「正确」态是常驻绿色还是随氛围光渐褪回中性灰。
     */
    interface Props extends HTMLAttributes<HTMLDivElement> {
        tone?: SurfaceTone;
        /** `tone="success"` 时是否从绿色渐褪回中性灰（记忆答案卡开启，刷题反馈条常驻绿色） */
        settleSuccess?: boolean;
        /** 角落点阵的锚点方向 */
        dotCorner?: DotPatternCorner;
        children: Snippet;
    }

    let {
        tone = "neutral",
        settleSuccess = false,
        dotCorner = "bottom-right",
        class: className,
        children,
        ...rest
    }: Props = $props();
</script>

<div
    class={cn(
        "tone-surface relative isolate overflow-hidden transition-colors duration-200 ease-out motion-reduce:transition-none",
        tone === "neutral" && "tone-neutral",
        tone === "success" &&
            (settleSuccess ? "tone-success-settle" : "tone-success"),
        tone === "warning" && "tone-warning",
        tone === "destructive" && "tone-destructive",
        className,
    )}
    style:--tone-settle-ms={`${FLASH_ANIMATION_DURATION}ms`}
    {...rest}
>
    <DotPattern
        variant="corner"
        corner={dotCorner}
        class="tone-surface-dots -z-1 transition-colors duration-200 ease-out motion-reduce:transition-none"
    />
    {@render children()}
</div>

<style>
    .tone-surface {
        --tone-neutral-bg: color-mix(in oklab, var(--muted) 55%, transparent);
        --tone-success-bg: color-mix(in oklab, var(--success) 6%, transparent);
        --tone-warning-bg: color-mix(in oklab, var(--warning) 6%, transparent);
        --tone-destructive-bg: color-mix(
            in oklab,
            var(--destructive) 5%,
            transparent
        );

        --tone-neutral-dot: var(--muted);
        --tone-success-dot: color-mix(
            in oklab,
            var(--success) 18%,
            transparent
        );
        --tone-warning-dot: color-mix(
            in oklab,
            var(--warning) 20%,
            transparent
        );
        --tone-destructive-dot: color-mix(
            in oklab,
            var(--destructive) 16%,
            transparent
        );
    }

    @media (prefers-color-scheme: dark) {
        .tone-surface {
            --tone-neutral-bg: color-mix(
                in oklab,
                var(--muted) 45%,
                transparent
            );
            --tone-success-bg: color-mix(
                in oklab,
                var(--success) 8%,
                transparent
            );
            --tone-warning-bg: color-mix(
                in oklab,
                var(--warning) 8%,
                transparent
            );
            --tone-destructive-bg: color-mix(
                in oklab,
                var(--destructive) 8%,
                transparent
            );

            --tone-success-dot: color-mix(
                in oklab,
                var(--success) 22%,
                transparent
            );
            --tone-warning-dot: color-mix(
                in oklab,
                var(--warning) 24%,
                transparent
            );
            --tone-destructive-dot: color-mix(
                in oklab,
                var(--destructive) 22%,
                transparent
            );
        }
    }

    .tone-surface.tone-neutral {
        background-color: var(--tone-neutral-bg);
    }

    .tone-surface.tone-neutral :global(.tone-surface-dots) {
        color: var(--tone-neutral-dot);
    }

    .tone-surface.tone-success {
        background-color: var(--tone-success-bg);
    }

    .tone-surface.tone-success :global(.tone-surface-dots) {
        color: var(--tone-success-dot);
    }

    .tone-surface.tone-warning {
        background-color: var(--tone-warning-bg);
    }

    .tone-surface.tone-warning :global(.tone-surface-dots) {
        color: var(--tone-warning-dot);
    }

    .tone-surface.tone-destructive {
        background-color: var(--tone-destructive-bg);
    }

    .tone-surface.tone-destructive :global(.tone-surface-dots) {
        color: var(--tone-destructive-dot);
    }

    /*
     * 渐褪型「正确」态：首帧着绿色，随后沿 `--ease-out` 在 `--tone-settle-ms`
     * 内与底色和点阵同步褪回中性灰；若中途改判为模糊 / 忘记，切类后由
     * `transition-colors` 衔接切色。
     */
    .tone-surface.tone-success-settle {
        background-color: var(--tone-neutral-bg);
        animation: tone-surface-settle var(--tone-settle-ms) var(--ease-out)
            both;
    }

    .tone-surface.tone-success-settle :global(.tone-surface-dots) {
        color: var(--tone-neutral-dot);
        animation: tone-surface-dot-settle var(--tone-settle-ms) var(--ease-out)
            both;
    }

    @keyframes tone-surface-settle {
        from {
            background-color: var(--tone-success-bg);
        }
        to {
            background-color: var(--tone-neutral-bg);
        }
    }

    @keyframes tone-surface-dot-settle {
        from {
            color: var(--tone-success-dot);
        }
        to {
            color: var(--tone-neutral-dot);
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .tone-surface.tone-success-settle,
        .tone-surface.tone-success-settle :global(.tone-surface-dots) {
            animation: none;
        }
    }
</style>
