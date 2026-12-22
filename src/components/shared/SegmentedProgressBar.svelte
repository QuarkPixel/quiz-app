<script lang="ts">
    /**
     * 共享的三态分段细进度条（已完成绿色 + 进行中多段渐变色）。
     *
     * 负责统一做 `done` / `seen` 边界截断与空进度隐藏；外观尺寸、定位与轨道色由调用方通过 `class` 控制。
     */
    import type { SegmentedProgress } from "@/features/quiz/learningProgress";
    import { cn } from "$lib/utils";

    interface Props {
        progress: SegmentedProgress | undefined;
        class?: string;
    }

    let { progress, class: className }: Props = $props();

    const total = $derived(Math.max(0, progress?.total ?? 0));
    const done = $derived(
        Math.min(Math.max(0, progress?.done ?? 0), total),
    );
    const seen = $derived(
        Math.min(Math.max(0, progress?.seen ?? 0), Math.max(0, total - done)),
    );
    const visible = $derived(total > 0 && (done > 0 || seen > 0));
</script>

{#if visible && progress}
    <span aria-hidden="true" class={cn("flex overflow-hidden", className)}>
        {#if done > 0}
            <span
                class="bg-success h-full transition-[width] duration-500 ease-emphasized motion-reduce:transition-none"
                style="width: {(done / total) * 100}%"
            ></span>
        {/if}
        {#if seen > 0}
            <span
                class="flex h-full overflow-hidden transition-[width] duration-500 ease-emphasized motion-reduce:transition-none"
                style="width: {(seen / total) * 100}%"
            >
                {#each progress.segments as seg (seg.level)}
                    {#if seg.widthPercent > 0}
                        <span
                            class="h-full"
                            style="width: {seg.widthPercent}%; background-color: {seg.color}"
                        ></span>
                    {/if}
                {/each}
            </span>
        {/if}
    </span>
{/if}
