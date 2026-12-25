<script lang="ts">
    import { fade } from "svelte/transition";
    import { EASE_OUT } from "@/config/motion";
    import { prefersReducedMotion } from "$lib/utils";
    import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
    import { useMemorySession } from "@/features/memory/context";
    import { appSound } from "@/sound";
    import {
        memoryAnswerDowngrades,
        type MemoryAnswerKind,
    } from "@/quiz/types/memory/logic";
    import IconCheck from "@tabler/icons-svelte/icons/check";
    import IconX from "@tabler/icons-svelte/icons/x";
    import IconCircleHalf2 from "@tabler/icons-svelte/icons/circle-half-2";

    /**
     * 记忆模式底部固定区的操作行。
     *
     * 题干页：忘记 / 模糊 / 知道（点任意一个只做两件事：题干回到常规字号、展示答案）
     * 答案页：按刚选的那一档给出「降级」入口（见 `memoryAnswerDowngrades`）——
     *   知道 → 记错了 / 模糊 / 下一题；模糊 → 记错了 / 下一题；忘记 → 只有下一题。
     *
     * 它钉在底部（不跟着题面滚），所以「下一题」永远在拇指够得着的地方。
     */
    const session = useMemorySession();

    const downgrades = $derived(memoryAnswerDowngrades(session.answerKind));
    const intervalPreview = $derived(session.reviewIntervalPreview);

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

<!-- 最多会同时出现三个按钮（记错了 / 模糊 / 下一题），所以窄屏用更小的
     内边距，并允许换行兜底，免得在 320px 宽的手机上溢出 -->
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
                {#if downgrades.wrong}
                    <!-- 反悔入口（一步到位、不叠加）：知道 / 模糊 → 记错了 -->
                    <PointerBlurButton
                        variant="outline"
                        size="icon-lg"
                        onclick={() => session.markAsWrong()}
                        title={formatPreviewTitle("记错了", intervalPreview?.forget) ??
                            "记错了"}
                        aria-label="记错了"
                    >
                        <IconX size={16} stroke={2} />
                    </PointerBlurButton>
                {/if}
                {#if downgrades.fuzzy}
                    <!-- 刚选了「知道」才给这一档：其实只是模糊 -->
                    <PointerBlurButton
                        variant="outline"
                        size="icon-lg"
                        onclick={() => session.markAsFuzzy()}
                        title={formatPreviewTitle("模糊", intervalPreview?.fuzzy) ??
                            "模糊"}
                        aria-label="模糊"
                    >
                        <IconCircleHalf2 size={16} stroke={2} />
                    </PointerBlurButton>
                {/if}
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
