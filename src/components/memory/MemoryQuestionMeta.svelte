<script lang="ts">
    import CopyQuestionButton from "../quiz/CopyQuestionButton.svelte";
    import StreakIndicator from "../quiz/StreakIndicator.svelte";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import { useMemorySession } from "@/features/memory/context";
    import IconCards from "@tabler/icons-svelte/icons/cards";

    /**
     * 记忆模式答题区顶部那一行：题型图标 · 题号 · 复制 · 连对进度。
     *
     * 与刷题模式共用同一个槽（`ViewShell` 的 `header`），所以换模式时这一行的位置
     * 不会跳。连对进度只有一颗圆点时**整颗 indicator 都不出现**：
     * 一颗点只说明「答对一次就算过」，那是默认状态，摆在右上角纯属噪声。
     * 复习轮尤其明显——绝大多数卡的目标都是 1，答错之后才会变成多颗。
     */
    let { onJump }: { onJump?: (id: string) => void } = $props();

    const session = useMemorySession();
    const question = $derived(session.currentQuestion);

    /** 只有「需要连对多次」才值得显示进度点 */
    const showStreak = $derived(
        session.currentPoolItem !== undefined && session.requiredStreak > 1,
    );
</script>

{#if question}
    <div class="flex min-h-8 items-center gap-3">
        <IconCards
            size={16}
            stroke={1.75}
            class="text-muted-foreground shrink-0"
        />

        <div class="flex min-w-0 items-center gap-1 text-muted-foreground">
            {#if onJump}
                <Tooltip.Root delayDuration={300}>
                    <Tooltip.Trigger>
                        {#snippet child({ props })}
                            <button
                                {...props}
                                type="button"
                                class="hover:text-foreground focus-visible:ring-ring -mx-1 cursor-pointer truncate rounded-sm px-1 py-0.5 font-mono text-xs transition-colors outline-none focus-visible:ring-2"
                                aria-label={`在总览中查看卡片 ${question.id}`}
                                onclick={() => onJump(question.id)}
                            >
                                {question.id}
                            </button>
                        {/snippet}
                    </Tooltip.Trigger>
                    <Tooltip.Content>
                        <span>在总览中查看</span>
                    </Tooltip.Content>
                </Tooltip.Root>
            {:else}
                <span class="truncate text-xs font-mono">
                    {question.id}
                </span>
            {/if}
            <CopyQuestionButton
                status={session.copyQuestionStatus}
                onclick={() => void session.copyCurrentQuestion()}
            />
        </div>

        {#if showStreak}
            <div class="ml-auto flex items-center">
                <!-- 只展示连对进度：刷题模式那个「双击标记为已掌握」在记忆模式里
                     没有对应语义（掌握只能靠连对够次数毕业），所以传 readonly，
                     不给出会误导的掌握按钮 -->
                <StreakIndicator
                    item={session.currentPoolItem}
                    requiredStreak={session.requiredStreak}
                    maxLevel={session.requiredStreak}
                    readonly
                />
            </div>
        {/if}
    </div>
{/if}
