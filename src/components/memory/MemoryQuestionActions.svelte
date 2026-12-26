<script lang="ts">
    import { fade } from "svelte/transition";
    import { EASE_OUT } from "@/config/motion";
    import { prefersReducedMotion } from "$lib/utils";
    import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
    import { useMemorySession } from "@/features/memory/context";
    import { appSound } from "@/sound";
    import type { MemoryAnswerKind } from "@/quiz/types/memory/logic";
    import IconCheck from "@tabler/icons-svelte/icons/check";
    import IconX from "@tabler/icons-svelte/icons/x";
    import IconCircleHalf2 from "@tabler/icons-svelte/icons/circle-half-2";

    /**
     * 记忆模式底部固定区的操作行。
     *
     * 题干页：忘记 / 模糊 / 知道（点任意一个只做两件事：题干回到常规字号、展示答案）
     * 答案页：常显除当前档位外的另外两个改判按钮 + 下一题（共三个按钮），
     *   三档之间可自由切换，基于判分前快照重算不叠加。
     *
     * 它钉在底部（不跟着题面滚），所以「下一题」永远在拇指够得着的地方。
     */
    const session = useMemorySession();

    const intervalPreview = $derived(session.reviewIntervalPreview);

    const ANSWER_RATINGS = [
        { kind: "forget", label: "忘记" },
        { kind: "fuzzy", label: "模糊" },
        { kind: "know", label: "知道" },
    ] as const satisfies ReadonlyArray<{
        kind: MemoryAnswerKind;
        label: string;
    }>;

    const otherRatings = $derived(
        ANSWER_RATINGS.filter((item) => item.kind !== session.answerKind),
    );

    function formatPreviewTitle(
        action: string,
        label: string | undefined,
    ): string | undefined {
        if (!label) return undefined;
        return label === "毕业"
            ? `${action}：预计直接毕业`
            : `${action}：预计 ${label}后复习`;
    }

    function pick(kind: MemoryAnswerKind): void {
        session.pick(kind);
    }

    /** 手动下一题；自动下一题 / 轮次收尾不经过这里（它们有自己的结果音）。 */
    function nextQuestion(): void {
        appSound.play("next-question");
        session.advanceQuestionFlow();
    }
</script>

<!-- 答案页固定三个按钮（其余两档改判图标按钮 + 下一题），窄屏用更小的
     内边距并允许换行兜底，免得在 320px 宽的手机上溢出 -->
<div class="flex min-h-11 flex-wrap items-center justify-end gap-2">
    {#key session.showResult ? "result" : "asking"}
        <div
            class="flex flex-wrap items-center justify-end gap-2"
            in:fade={{
                duration: prefersReducedMotion ? 0 : 140,
                easing: EASE_OUT,
            }}
        >
            {#if !session.showResult}
                <PointerBlurButton
                    variant="outline"
                    size="lg"
                    class="px-5 sm:px-8"
                    title={formatPreviewTitle("忘记", intervalPreview?.forget)}
                    onclick={() => pick("forget")}
                >
                    <IconX size={16} stroke={2} />
                    忘记
                </PointerBlurButton>
                <PointerBlurButton
                    variant="outline"
                    size="lg"
                    class="px-5 sm:px-8"
                    title={formatPreviewTitle("模糊", intervalPreview?.fuzzy)}
                    onclick={() => pick("fuzzy")}
                >
                    <IconCircleHalf2 size={16} stroke={2} />
                    模糊
                </PointerBlurButton>
                <PointerBlurButton
                    size="lg"
                    class="px-5 sm:px-8"
                    title={formatPreviewTitle("知道", intervalPreview?.know)}
                    onclick={() => pick("know")}
                >
                    <IconCheck size={16} stroke={2} />
                    知道
                </PointerBlurButton>
            {:else}
                {#each otherRatings as item (item.kind)}
                    <PointerBlurButton
                        variant="outline"
                        size="icon-lg"
                        aria-label={item.label}
                        title={formatPreviewTitle(
                            item.label,
                            intervalPreview?.[item.kind],
                        ) ?? item.label}
                        onclick={() => session.changeAnswer(item.kind)}
                    >
                        {#if item.kind === "forget"}
                            <IconX size={16} stroke={2} />
                        {:else if item.kind === "fuzzy"}
                            <IconCircleHalf2 size={16} stroke={2} />
                        {:else}
                            <IconCheck size={16} stroke={2} />
                        {/if}
                    </PointerBlurButton>
                {/each}
                <PointerBlurButton
                    size="lg"
                    class="px-5 sm:px-8"
                    title={formatPreviewTitle(
                        "下一题",
                        intervalPreview?.[session.answerKind],
                    )}
                    onclick={nextQuestion}
                >
                    下一题
                </PointerBlurButton>
            {/if}
        </div>
    {/key}
</div>
