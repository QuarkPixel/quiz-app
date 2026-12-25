<script lang="ts">
    import type { ActivePoolItem } from "@/types";
    import type { MemoryPoolEntry } from "@/features/memory/pool";
    import { useMemorySession } from "@/features/memory/context";
    import { flip } from "svelte/animate";
    import { fade, fly } from "svelte/transition";
    import { EASE_OUT, EASE_SPRING } from "@/config/motion";
    import { MediaQuery } from "svelte/reactivity";
    import { COMPACT_LAYOUT_QUERY } from "@/config";
    import { prefersReducedMotion } from "$lib/utils";
    import { ScrollEdges } from "@/lib/scrollEdges.svelte";
    import { Button } from "$lib/components/ui/button";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import RichText from "@/components/shared/RichText.svelte";
    import StreakIndicator from "@/components/quiz/StreakIndicator.svelte";
    import CopyQuestionButton from "@/components/quiz/CopyQuestionButton.svelte";
    import { QuestionCopyStatusStore } from "@/components/quiz/useQuestionCopyStatus.svelte";
    import { QuestionCopyPattern } from "@/quiz/types/types";
    import IconCheck from "@tabler/icons-svelte/icons/check";

    /** 列表项的 flip / in 动画时长（毫秒）。 */
    const POOL_ITEM_FLIP_DURATION_MS = 420;

    /** 列表项的 out 动画时长（毫秒）。 */
    const POOL_ITEM_OUT_DURATION_MS = 260;

    /** 触发手动滚动接管的键盘导航键。 */
    const SCROLL_KEYS = new Set([
        "ArrowUp",
        "ArrowDown",
        "PageUp",
        "PageDown",
        "Home",
        "End",
    ]);

    interface Props {
        /** 点击题号或题干文字：打开总览并定位到该题，`mastered` 决定打开时是否展开答案。 */
        onSelectQuestion: (id: string, mastered: boolean) => void;
        /** 面板/抽屉当前是否可见：每次从收起变为展开时，若用户未手动滚过则重新尝试居中分割线。 */
        visible?: boolean;
        /** 窄屏抽屉由外层 `PoolDrawer` 提供滚动视口，传入后可复用同一套分割线居中逻辑。 */
        externalViewport?: HTMLElement | null;
    }

    let {
        onSelectQuestion,
        visible = true,
        externalViewport = null,
    }: Props = $props();

    const session = useMemorySession();
    const copy = new QuestionCopyStatusStore(session);
    const compact = new MediaQuery(COMPACT_LAYOUT_QUERY);
    const scrollEdges = new ScrollEdges("y");

    const pool = $derived(session.pool);
    const isEmpty = $derived(
        pool.mastered.length === 0 && pool.learning.length === 0,
    );
    const showDivider = $derived(
        pool.mastered.length > 0 && pool.learning.length > 0,
    );

    const masteredLabel = $derived(
        session.run === "reviewing" ? "已完成" : "已学会",
    );
    const learningLabel = $derived(
        session.run === "reviewing" ? "待复习" : "学习中",
    );

    const flipMs = $derived(
        prefersReducedMotion ? 0 : POOL_ITEM_FLIP_DURATION_MS,
    );
    const outMs = $derived(
        prefersReducedMotion ? 0 : POOL_ITEM_OUT_DURATION_MS,
    );

    let innerViewport = $state<HTMLElement | null>(null);
    let dividerEl = $state<HTMLElement | null>(null);

    /** 宽屏用自身 `ScrollFade` 视口，窄屏抽屉用外层 `PoolDrawer` 的滚动视口。 */
    const activeViewport = $derived(
        compact.current ? externalViewport : innerViewport,
    );

    /**
     * 用户是否手动滚动过本轮题目列表。
     *
     * 默认为 `false`：在正常可滚动范围内尝试将分割线置于视口中央（居中不了就保持
     * 默认排版，不强行撑占位）；一旦用户主动滚动，立刻交还控制权。切换新轮或重新
     * 打开窄屏抽屉时复位。
     */
    let userScrolled = $state(false);

    $effect(() => {
        void session.run;
        userScrolled = false;
    });

    // 窄屏抽屉每次打开都是新的瞬态视图：关闭时复位手动滚动标记，下次打开重新尝试居中。
    $effect(() => {
        if (compact.current && !visible) {
            userScrolled = false;
        }
    });

    $effect(() => {
        const node = activeViewport;
        if (!node) return;

        const markUserScrolled = () => {
            if (node.scrollHeight > node.clientHeight + 1) {
                userScrolled = true;
            }
        };
        const onWheel = (event: WheelEvent) => {
            if (event.deltaY !== 0) markUserScrolled();
        };
        const onTouchMove = () => {
            markUserScrolled();
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (SCROLL_KEYS.has(event.key)) markUserScrolled();
        };

        node.addEventListener("wheel", onWheel, { passive: true });
        node.addEventListener("touchmove", onTouchMove, { passive: true });
        node.addEventListener("keydown", onKeyDown);

        return () => {
            node.removeEventListener("wheel", onWheel);
            node.removeEventListener("touchmove", onTouchMove);
            node.removeEventListener("keydown", onKeyDown);
        };
    });

    function tryCenterDivider(): void {
        const vp = activeViewport;
        const div = dividerEl;
        if (!vp || !div || vp.clientHeight <= 0) return;
        const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
        if (maxScroll <= 0) return;

        const vpRect = vp.getBoundingClientRect();
        const divRect = div.getBoundingClientRect();
        const divCenterInContent =
            vp.scrollTop + (divRect.top - vpRect.top) + divRect.height / 2;
        const target = Math.max(
            0,
            Math.min(maxScroll, divCenterInContent - vp.clientHeight / 2),
        );
        if (Math.abs(vp.scrollTop - target) >= 0.5) {
            vp.scrollTop = target;
        }
    }

    // 仅在可滚动范围内尝试把分割线居中（只调 scrollTop，不反过来驱动布局尺寸）。
    // 抽屉 / 侧栏刚展开时首帧布局可能尚未落定，补一帧 rAF 确保位置精确。
    $effect(() => {
        if (userScrolled || !visible || !showDivider) return;
        void pool.mastered.length;
        void pool.learning.length;
        void scrollEdges.content;
        void scrollEdges.viewport;
        void activeViewport;
        void dividerEl;
        tryCenterDivider();
        const frame = requestAnimationFrame(() => {
            if (!userScrolled && visible && showDivider) {
                tryCenterDivider();
            }
        });
        return () => cancelAnimationFrame(frame);
    });

    function toStreakItem(entry: MemoryPoolEntry): ActivePoolItem {
        return {
            id: entry.id,
            consecutiveCorrect: entry.streak,
            hasEverMistaken: false,
            hasBeenShown: entry.seen,
            lastSelectedRound: 0,
        };
    }
</script>

{#snippet poolCardContent(entry: MemoryPoolEntry)}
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
                            data-pool-id-jump={entry.id}
                            class="hover:text-foreground focus-visible:ring-ring -mx-1 cursor-pointer truncate rounded-sm px-1 py-0.5 font-mono transition-colors outline-none focus-visible:ring-2"
                            aria-label={`在总览中查看卡片 ${entry.id}`}
                            onclick={() =>
                                onSelectQuestion(entry.id, entry.mastered)}
                        >
                            {entry.id}
                        </button>
                    {/snippet}
                </Tooltip.Trigger>
                <Tooltip.Content>
                    <span>在总览中查看</span>
                </Tooltip.Content>
            </Tooltip.Root>
            <CopyQuestionButton
                status={copy.get(entry.id)}
                onclick={(event: MouseEvent) => {
                    event.stopPropagation();
                    void copy.copy(
                        event,
                        entry.question,
                        entry.mastered
                            ? QuestionCopyPattern.QuestionWithAnswer
                            : QuestionCopyPattern.QuestionOnly,
                    );
                }}
            />
        </div>

        {#if entry.mastered}
            <span
                class="text-success inline-flex items-center gap-0.5 text-[10px]"
                aria-label={masteredLabel}
            >
                <IconCheck size={12} stroke={2.25} />
            </span>
        {:else if session.run === "learning" && !entry.seen}
            <StreakIndicator
                item={toStreakItem(entry)}
                requiredStreak={entry.requiredStreak}
                maxLevel={entry.requiredStreak}
                size="compact"
                variant="label"
                label="NEW"
                readonly
            />
        {:else if entry.requiredStreak > 1 && entry.seen}
            <StreakIndicator
                item={toStreakItem(entry)}
                requiredStreak={entry.requiredStreak}
                maxLevel={entry.requiredStreak}
                size="compact"
                variant="streak"
                readonly
            />
        {/if}
    </div>

    <Button
        variant="link"
        data-pool-stem-jump={entry.id}
        aria-label={`在总览中查看卡片 ${entry.id}`}
        class="text-foreground/90 hover:text-foreground h-auto w-full justify-start border-0 p-0 text-left text-[13px] leading-normal font-normal whitespace-normal underline-offset-2"
        onclick={() => onSelectQuestion(entry.id, entry.mastered)}
    >
        <span class="line-clamp-2 pb-0.5">
            <RichText text={entry.question.question} inline />
        </span>
    </Button>
{/snippet}

<ScrollFade
    edges={scrollEdges}
    enabled={!compact.current}
    fadeSize={20}
    hideScrollbar
    bind:viewport={innerViewport}
    class="min-h-0 flex-1"
    viewportClass="overflow-visible lg:overflow-x-hidden lg:overflow-y-auto"
    contentClass="lg:flex lg:min-h-full lg:flex-col lg:justify-center"
    viewportProps={{
        "aria-label": "本轮题目",
        "data-memory-pool-auto-centered": userScrolled ? "false" : "true",
    }}
>
    {#if isEmpty}
        <p class="text-muted-foreground/60 px-3 py-12 text-center text-xs">
            本轮暂无其它题目
        </p>
    {:else}
        <div class="flex flex-col gap-4 py-5 px-1">
            {#if pool.mastered.length > 0}
                <ul data-pool-section="mastered" class="flex flex-col gap-4">
                    {#each pool.mastered as entry (entry.id)}
                        <li
                            data-memory-pool-item={entry.id}
                            data-memory-pool-section="mastered"
                            animate:flip={{ duration: flipMs }}
                            in:fly={{
                                y: 14,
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
                        >
                            {@render poolCardContent(entry)}
                        </li>
                    {/each}
                </ul>
            {/if}

            {#if showDivider}
                <div
                    bind:this={dividerEl}
                    data-pool-divider="true"
                    transition:fade={{
                        duration: prefersReducedMotion ? 0 : 180,
                        easing: EASE_OUT,
                    }}
                    class="flex items-center gap-2 py-0.5 select-none"
                    role="separator"
                >
                    <div class="bg-border/80 h-px flex-1"></div>
                    <span class="text-muted-foreground/60 text-[10px] tabular-nums">
                        {masteredLabel} {pool.mastered.length} · {learningLabel} {pool.learning.length}
                    </span>
                    <div class="bg-border/80 h-px flex-1"></div>
                </div>
            {/if}

            {#if pool.learning.length > 0}
                <ul data-pool-section="learning" class="flex flex-col gap-4">
                    {#each pool.learning as entry (entry.id)}
                        <li
                            data-memory-pool-item={entry.id}
                            data-memory-pool-section="learning"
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
                        >
                            {@render poolCardContent(entry)}
                        </li>
                    {/each}
                </ul>
            {/if}
        </div>
    {/if}
</ScrollFade>
