<script lang="ts">
    import type { Question, ActivePoolItem } from "@/types";
    import { getRequiredStreak } from "@/features/quiz";
    import { QUESTION_TYPES_LOGIC } from "@/quiz/types/registry-logic";
    import { cn, prefersReducedMotion } from "$lib/utils";
    import { flip } from "svelte/animate";
    import { fly } from "svelte/transition";
    import { EASE_OUT, EASE_SPRING } from "@/config/motion";
    import { onDestroy } from "svelte";
    import { MediaQuery } from "svelte/reactivity";
    import { COMPACT_LAYOUT_QUERY } from "@/config";
    import { Button } from "$lib/components/ui/button";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import RichText from "@/components/shared/RichText.svelte";
    import StreakIndicator from "./StreakIndicator.svelte";
    import CopyQuestionButton from "./CopyQuestionButton.svelte";
    import { QuestionCopyStatusStore } from "./useQuestionCopyStatus.svelte";
    import { useQuizSession } from "@/quiz/session/context";
    import { useQuizUiActions } from "@/quiz/session/uiContext";
    import { QuestionCopyPattern } from "@/quiz/types/types";

    interface Props {
        /** 点击题号在总览中查看该题时的可选钩子（例如窄屏抽屉先收起抽屉） */
        onSelectQuestion?: (id: string) => void;
    }

    let { onSelectQuestion }: Props = $props();

    /** 活动池列表项的 flip / in 动画时长（毫秒）。 */
    const POOL_ITEM_FLIP_DURATION_MS = 420;

    /** 活动池列表项的 out 动画时长（毫秒）。 */
    const POOL_ITEM_OUT_DURATION_MS = 260;

    /** 活动池里「答案在这张卡上」的指示点展示时长（毫秒）。 */
    const POOL_ANSWER_POINTER_REVEAL_MS = 3000;

    /** 活动池里判定「这是一次点击而不是拖动」的位移容差（像素）。 */
    const POOL_ANSWER_POINTER_TAP_TOLERANCE_PX = 10;

    const session = useQuizSession();
    const uiActions = useQuizUiActions();
    const copy = new QuestionCopyStatusStore(session);
    const compact = new MediaQuery(COMPACT_LAYOUT_QUERY);
    const flipMs = $derived(
        prefersReducedMotion ? 0 : POOL_ITEM_FLIP_DURATION_MS,
    );
    const outMs = $derived(
        prefersReducedMotion ? 0 : POOL_ITEM_OUT_DURATION_MS,
    );

    const questionMap = $derived(
        new Map(session.questions.map((q) => [q.id, q])),
    );

    type PoolEntry = {
        item: ActivePoolItem;
        question: Question;
        requiredStreak: number;
        maxLevel: number;
        isLatest: boolean;
        answerText: string;
    };

    type PointerTapState = {
        id: string;
        pointerId: number;
        startX: number;
        startY: number;
    };

    let revealedAnswerKeys = $state<Record<string, number>>({});
    const revealAnswerTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const pointerTapStates = new Map<number, PointerTapState>();

    function clearRevealAnswerTimer(id: string): void {
        const timer = revealAnswerTimers.get(id);
        if (!timer) return;

        clearTimeout(timer);
        revealAnswerTimers.delete(id);
    }

    function hideRevealedAnswer(id: string): void {
        const nextRevealedAnswerKeys = { ...revealedAnswerKeys };
        delete nextRevealedAnswerKeys[id];
        revealedAnswerKeys = nextRevealedAnswerKeys;
    }

    function revealAnswerForPointerTap(id: string): void {
        clearRevealAnswerTimer(id);

        revealedAnswerKeys = {
            ...revealedAnswerKeys,
            [id]: (revealedAnswerKeys[id] ?? 0) + 1,
        };

        const timer = setTimeout(() => {
            if (revealAnswerTimers.get(id) !== timer) return;
            revealAnswerTimers.delete(id);
            hideRevealedAnswer(id);
        }, POOL_ANSWER_POINTER_REVEAL_MS);
        revealAnswerTimers.set(id, timer);
    }

    function canRevealAnswerWithPointer(event: PointerEvent): boolean {
        return event.pointerType === "touch" || event.pointerType === "pen";
    }

    function handlePoolItemPointerDown(event: PointerEvent, id: string): void {
        if (!canRevealAnswerWithPointer(event)) return;

        pointerTapStates.set(event.pointerId, {
            id,
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
        });
    }

    function handlePoolItemPointerMove(event: PointerEvent): void {
        const pointerTapState = pointerTapStates.get(event.pointerId);
        if (!pointerTapState) return;

        const dx = event.clientX - pointerTapState.startX;
        const dy = event.clientY - pointerTapState.startY;
        if (Math.hypot(dx, dy) > POOL_ANSWER_POINTER_TAP_TOLERANCE_PX) {
            pointerTapStates.delete(event.pointerId);
        }
    }

    function handlePoolItemPointerEnd(event: PointerEvent): void {
        if (!canRevealAnswerWithPointer(event)) return;

        const pointerTapState = pointerTapStates.get(event.pointerId);
        if (pointerTapState) {
            revealAnswerForPointerTap(pointerTapState.id);
            pointerTapStates.delete(event.pointerId);
        }
    }

    function handlePoolItemPointerCancel(event: PointerEvent): void {
        pointerTapStates.delete(event.pointerId);
    }

    onDestroy(() => {
        revealAnswerTimers.forEach((timer) => clearTimeout(timer));
        revealAnswerTimers.clear();
        pointerTapStates.clear();
    });

    function jumpToQuestion(id: string): void {
        if (onSelectQuestion) {
            onSelectQuestion(id);
        } else {
            uiActions.openReviewAt(id);
        }
    }

    let entries = $derived.by<PoolEntry[]>(() => {
        const currentId = session.currentQuestion?.id ?? null;
        const visible = session.appState.activePool.filter(
            (item) => item.id !== currentId,
        );
        // 最近被选过的（lastSelectedRound 最大）在最上面
        const sorted = visible
            .slice()
            .sort((a, b) => b.lastSelectedRound - a.lastSelectedRound);
        const result: PoolEntry[] = [];
        for (let i = 0; i < sorted.length; i++) {
            const item = sorted[i];
            const q = questionMap.get(item.id);
            if (!q) continue;
            result.push({
                item,
                question: q,
                requiredStreak: getRequiredStreak(item, session.appState),
                maxLevel: Math.max(
                    session.appState.settings.correctStreakToMaster,
                    session.appState.settings.correctStreakAfterMistake,
                ),
                isLatest: i === 0,
                answerText: QUESTION_TYPES_LOGIC[q.type].formatAnswerText(q),
            });
        }
        return result;
    });
</script>

<ScrollFade
    enabled={!compact.current}
    fadeSize={20}
    hideScrollbar
    class="min-h-0 flex-1"
    viewportClass="overflow-visible lg:overflow-x-hidden lg:overflow-y-auto"
    contentClass="lg:flex lg:min-h-full lg:flex-col lg:justify-center"
    viewportProps={{ "aria-label": "活动题目池" }}
>
    {#if entries.length === 0}
        <p class="text-muted-foreground/60 px-3 py-12 text-center text-xs">
            池中暂无其它题目
        </p>
    {:else}
        <ul class="flex flex-col gap-4 py-5 px-1">
            {#each entries as entry (entry.item.id)}
                <li
                    animate:flip={{ duration: flipMs }}
                    in:fly={{
                        y: -14,
                        duration: flipMs,
                        easing: EASE_SPRING,
                        opacity: 0,
                    }}
                    out:fly={{
                        x: -12,
                        duration: outMs,
                        easing: EASE_OUT,
                        opacity: 0,
                    }}
                    class="pool-item flex flex-col gap-1.5"
                    onpointerdown={(event) =>
                        handlePoolItemPointerDown(event, entry.item.id)}
                    onpointermove={handlePoolItemPointerMove}
                    onpointerup={handlePoolItemPointerEnd}
                    onpointercancel={handlePoolItemPointerCancel}
                >
                    <div
                        class="text-muted-foreground/70 flex items-center justify-between gap-2 text-[10px]"
                    >
                        <div class="flex items-center gap-1">
                            <Tooltip.Root delayDuration={300}>
                                <Tooltip.Trigger>
                                    {#snippet child({ props })}
                                        <button
                                            {...props}
                                            type="button"
                                            data-pool-id-jump={entry.item.id}
                                            class="hover:text-foreground focus-visible:ring-ring -mx-1 cursor-pointer truncate rounded-sm px-1 py-0.5 font-mono transition-colors outline-none focus-visible:ring-2"
                                            aria-label={`在总览中查看题目 ${entry.item.id}`}
                                            onclick={(event) => {
                                                event.stopPropagation();
                                                jumpToQuestion(entry.item.id);
                                            }}
                                            onpointerdown={(event) =>
                                                event.stopPropagation()}
                                            onpointermove={(event) =>
                                                event.stopPropagation()}
                                            onpointerup={(event) =>
                                                event.stopPropagation()}
                                            onpointercancel={(event) =>
                                                event.stopPropagation()}
                                        >
                                            {entry.item.id}
                                        </button>
                                    {/snippet}
                                </Tooltip.Trigger>
                                <Tooltip.Content>
                                    <span>在总览中查看</span>
                                </Tooltip.Content>
                            </Tooltip.Root>
                            <CopyQuestionButton
                                status={copy.get(entry.item.id)}
                                onclick={(event: MouseEvent) =>
                                    copy.copy(
                                        event,
                                        entry.question,
                                        QuestionCopyPattern.QuestionWithAnswer,
                                    )}
                                onpointerdown={(event) =>
                                    event.stopPropagation()}
                                onpointermove={(event) =>
                                    event.stopPropagation()}
                                onpointerup={(event) => event.stopPropagation()}
                                onpointercancel={(event) =>
                                    event.stopPropagation()}
                            />
                        </div>
                        <StreakIndicator
                            item={entry.item}
                            requiredStreak={entry.requiredStreak}
                            maxLevel={entry.maxLevel}
                            size="compact"
                            variant={entry.item.hasBeenShown
                                ? "streak"
                                : "label"}
                            label="NEW"
                            readonly
                        />
                    </div>

                    <Button
                        variant="link"
                        data-pool-stem-jump={entry.item.id}
                        aria-label={`在总览中查看题目 ${entry.item.id}`}
                        class="text-foreground/90 hover:text-foreground h-auto w-full justify-start border-0 p-0 text-left text-[13px] leading-normal font-normal whitespace-normal underline-offset-2"
                        onclick={(event) => {
                            event.stopPropagation();
                            jumpToQuestion(entry.item.id);
                        }}
                        onpointerdown={(event) => event.stopPropagation()}
                        onpointermove={(event) => event.stopPropagation()}
                        onpointerup={(event) => event.stopPropagation()}
                        onpointercancel={(event) => event.stopPropagation()}
                    >
                        <span class="line-clamp-2 pb-0.5">
                            <RichText text={entry.question.question} inline />
                        </span>
                    </Button>

                    {#key revealedAnswerKeys[entry.item.id] ?? 0}
                        <p
                            class={cn(
                                "pool-answer",
                                "text-success/90 text-[12px] transition-opacity duration-200 ease-out motion-reduce:transition-none",
                                entry.isLatest
                                    ? "opacity-100"
                                    : revealedAnswerKeys[entry.item.id] !==
                                        undefined
                                      ? "pointer-reveal"
                                      : "opacity-0",
                            )}
                        >
                            <RichText text={entry.answerText} inline />
                        </p>
                    {/key}
                </li>
            {/each}
        </ul>
    {/if}
</ScrollFade>

<style>
    .pool-answer.pointer-reveal {
        /* `ease-in`：先基本维持不动、末尾才快速淡掉。匀速的话它从第一帧就开始
           变淡，三秒里一直「正在消失」，反而看不清答案 */
        animation: pool-answer-fade-out 3000ms var(--ease-in) forwards;
    }

    @keyframes pool-answer-fade-out {
        from {
            opacity: 1;
        }
        to {
            opacity: 0;
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .pool-answer.pointer-reveal {
            animation-duration: 0ms;
        }
    }

    @media (hover: hover) and (pointer: fine) {
        .pool-item:hover .pool-answer {
            opacity: 1;
        }
    }

    @media (hover: none) and (pointer: coarse) {
        .pool-item {
            -webkit-touch-callout: none;
            -webkit-user-select: none;
            touch-action: manipulation;
            user-select: none;
        }
    }
</style>
