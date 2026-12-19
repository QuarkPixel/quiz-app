<script lang="ts">
    import CopyQuestionButton from "./CopyQuestionButton.svelte";
    import StreakIndicator from "./StreakIndicator.svelte";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import { QUESTION_TYPES } from "@/quiz/types/registry";
    import { useQuizSession } from "@/quiz/session/context";
    import { useQuizUiActions } from "@/quiz/session/uiContext";

    /**
     * 答题区顶部那一行：题型图标 · 题号 · 复制 · 掌握进度。
     *
     * 它**不在滚动区里**（见 `ViewShell` 的版面说明）：题干再长，题号与连对进度
     * 都还钉在顶上。新题预览（`isPreviewingNewQuestion`）共用同一行，只是右边那颗
     * 从「掌握进度」换成 `PREVIEW` 徽标——以前那是两份几乎一样的模板，现在只有
     * 右边这一处分支。
     */
    const session = useQuizSession();
    const uiActions = useQuizUiActions();

    const previewing = $derived(session.isPreviewingNewQuestion);
    const question = $derived(
        previewing ? session.currentNewQuestion : session.currentQuestion,
    );
    const typeIcon = $derived(
        question ? (QUESTION_TYPES[question.type]?.icon ?? null) : null,
    );

    async function copy(event: MouseEvent): Promise<void> {
        event.stopPropagation();
        if (previewing) {
            await session.copyPreviewQuestion();
            return;
        }
        await session.copyCurrentQuestion();
    }
</script>

{#if question}
    <div class="flex min-h-8 items-center gap-3">
        {#if typeIcon}
            {#key question.type}
                {@const TypeIcon = typeIcon}
                <TypeIcon
                    size={16}
                    stroke={1.75}
                    class="text-muted-foreground shrink-0"
                />
            {/key}
        {/if}

        <div class="flex min-w-0 items-center gap-1 text-muted-foreground">
            <Tooltip.Root delayDuration={300}>
                <Tooltip.Trigger>
                    {#snippet child({ props })}
                        <button
                            {...props}
                            type="button"
                            class="hover:text-foreground focus-visible:ring-ring -mx-1 cursor-pointer truncate rounded-sm px-1 py-0.5 font-mono text-xs transition-colors outline-none focus-visible:ring-2"
                            aria-label={`在总览中查看题目 ${question.id}`}
                            onclick={() => uiActions.openReviewAt(question.id)}
                        >
                            {question.id}
                        </button>
                    {/snippet}
                </Tooltip.Trigger>
                <Tooltip.Content>
                    <span>在总览中查看</span>
                </Tooltip.Content>
            </Tooltip.Root>
            <CopyQuestionButton
                status={session.copyQuestionStatus}
                onclick={copy}
            />
        </div>

        <div class="ml-auto flex items-center">
            {#if previewing}
                <StreakIndicator
                    variant="label"
                    label="PREVIEW"
                    onMaster={() => session.markPreviewQuestionAsMastered()}
                />
            {:else if session.currentPoolItem}
                <StreakIndicator
                    item={session.currentPoolItem}
                    requiredStreak={session.requiredStreak}
                    maxLevel={Math.max(
                        session.appState.settings.correctStreakToMaster,
                        session.appState.settings.correctStreakAfterMistake,
                    )}
                    onMaster={() => session.markCurrentAsMastered()}
                />
            {/if}
        </div>
    </div>
{/if}
