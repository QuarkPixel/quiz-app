<script lang="ts">
    import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import { scale } from "svelte/transition";
    import { EASE_SPRING } from "@/config/motion";
    import { cn, prefersReducedMotion } from "$lib/utils";
    import IconCopy from "@tabler/icons-svelte/icons/copy";
    import IconCopyCheck from "@tabler/icons-svelte/icons/copy-check";
    import IconAlertCircle from "@tabler/icons-svelte/icons/alert-circle";
    import type { CopyQuestionStatus } from "@/quiz/session/types";

    interface Props {
        status: CopyQuestionStatus;
        onclick: (e: MouseEvent) => void;
        onpointerdown?: (e: PointerEvent) => void;
        onpointermove?: (e: PointerEvent) => void;
        onpointerup?: (e: PointerEvent) => void;
        onpointercancel?: (e: PointerEvent) => void;
    }

    let {
        status,
        onclick,
        onpointerdown,
        onpointermove,
        onpointerup,
        onpointercancel,
    }: Props = $props();

    const label = $derived(
        status === "copied"
            ? "已复制"
            : status === "error"
              ? "复制失败"
              : "复制题目",
    );
</script>

<Tooltip.Root delayDuration={0}>
    <Tooltip.Trigger>
        {#snippet child({ props })}
            <PointerBlurButton
                {...props}
                variant={status === "idle" ? "ghost" : "secondary"}
                size="icon-xs"
                class={cn(
                    status === "copied" && "text-success hover:text-success",
                    status === "error" &&
                        "text-destructive hover:text-destructive",
                )}
                aria-label={label}
                {onclick}
                {onpointerdown}
                {onpointermove}
                {onpointerup}
                {onpointercancel}
            >
                {#if status === "copied"}
                    <span
                        class="inline-flex"
                        in:scale={{
                            start: 0.75,
                            duration: prefersReducedMotion ? 0 : 150,
                            easing: EASE_SPRING,
                        }}
                    >
                        <IconCopyCheck stroke={1.75} />
                    </span>
                {:else if status === "error"}
                    <span
                        class="inline-flex"
                        in:scale={{
                            start: 0.75,
                            duration: prefersReducedMotion ? 0 : 150,
                            easing: EASE_SPRING,
                        }}
                    >
                        <IconAlertCircle stroke={1.75} />
                    </span>
                {:else}
                    <IconCopy stroke={1.75} />
                {/if}
            </PointerBlurButton>
        {/snippet}
    </Tooltip.Trigger>
    <Tooltip.Content>
        <span>{label}</span>
    </Tooltip.Content>
</Tooltip.Root>
