<script lang="ts">
    import { useMemorySession } from "@/features/memory/context";
    import type { MemoryRoundProgress } from "@/features/memory/sessionQueries";
    import { Button } from "$lib/components/ui/button";
    import IconSchool from "@tabler/icons-svelte/icons/school";
    import IconRepeat from "@tabler/icons-svelte/icons/repeat";
    import IconCircleDashedCheck from "@tabler/icons-svelte/icons/circle-dashed-check";
    import IconCircleDashedX from "@tabler/icons-svelte/icons/circle-dashed-x";
    import IconCards from "@tabler/icons-svelte/icons/cards";
    import IconRosetteDiscountCheck from "@tabler/icons-svelte/icons/rosette-discount-check";
    import MemoryOverviewCards from "@/components/overview/MemoryOverviewCards.svelte";
    import OverviewRail from "@/components/overview/OverviewRail.svelte";
    import IconConfetti from "@tabler/icons-svelte/icons/confetti";
    import IconBounceRightFilled from "@tabler/icons-svelte/icons/bounce-right-filled";

    /**
     * 记忆模式首页。只用现有 Button / Card 组件，不写自定义样式。
     *
     * 两个入口各有三种状态（共 6 种），靠「今天有没有用过 + 库里还剩多少」区分：
     *
     *   学习：待学习 / 今天已学完 / 本来就没有要学的内容
     *   复习：待复习 / 今日已复习完 / 本来就没有在复习的卡片
     */
    interface Props {
        /** 题库标题（侧边栏里的名字），首页顶部大字展示 */
        name: string;
        /** 点热力图格子：打开总览并跳到对应卡片（没有列表可跳时不传） */
        onJump?: (id: string) => void;
    }

    let { name, onJump }: Props = $props();

    const session = useMemorySession();

    const hasAnythingToReview = $derived(session.reviewingCount > 0);
    // 学到一半但一道都没掌握的卡也算「有得学」：这一轮还留着，点进去接着继续
    const hasAnythingToLearn = $derived(session.learnableCount > 0);

    /**
     * 学习入口的四种状态：
     *   due   —— 今天还没学过一轮，还有得学 → 加重色按钮（黑底）
     *   extra —— 今天已经学过一轮，但还有得学 → 普通按钮（白底），**仍可点**，点了就是加学
     *   done  —— 今天学过一轮、而且没有更多新卡了 → 灰掉
     *   empty —— 本来就没有要学的新卡 → 灰掉
     */
    const learnState = $derived(
        hasAnythingToLearn
            ? session.learnedToday
                ? "extra"
                : "due"
            : session.learnedToday
              ? "done"
              : "empty",
    );

    /** 只有「还有得学」的两态可点：学过一轮之后按钮降色但不失效 */
    const learnClickable = $derived(
        learnState === "due" || learnState === "extra",
    );

    /** 复习入口的三种状态：到期的 + 答错后还没补完连对的都算「今天要复习」 */
    const reviewState = $derived(
        session.reviewableCount > 0
            ? "due"
            : hasAnythingToReview
              ? "done"
              : "empty",
    );

    const learnCard = $derived.by(() => {
        if (learnState === "due") {
            // 上一轮学到一半 → 说清楚是接着继续，别让人以为要从头再来
            const resuming = session.hasOngoingRound && session.roundGoal > 0;
            return {
                icon: IconSchool,
                title: "学习新的题目",
                hint: resuming
                    ? `接着上一轮 · 已掌握 ${session.roundCompletedCount} / ${session.targetPerRound}`
                    : `还有 ${session.learnableCount} 道 · 每轮 ${session.nextBatchSize} 道`,
                watermark: IconCircleDashedCheck,
            };
        }
        if (learnState === "extra") {
            return {
                icon: IconSchool,
                title: "再学一轮",
                hint: `今日目标已完成 · 还有 ${session.learnableCount} 道`,
                watermark: IconBounceRightFilled,
            };
        }
        if (learnState === "done") {
            return {
                icon: IconCircleDashedCheck,
                title: "今日学习已完成",
                hint: "今日目标已学完",
                watermark: IconConfetti,
            };
        }
        return {
            icon: IconRosetteDiscountCheck,
            title: "学习已完成",
            hint: "没有需要学习的卡片",
            watermark: IconRosetteDiscountCheck,
        };
    });

    const reviewCard = $derived.by(() => {
        if (reviewState === "due") {
            return {
                icon: IconRepeat,
                title: "复习",
                hint: `今日还有 ${session.reviewableCount} 道待复习`,
                watermark: IconRepeat,
            };
        }
        if (reviewState === "done") {
            return {
                icon: IconCircleDashedCheck,
                title: "今日复习已完成",
                hint: "所有卡片都已复习",
                watermark: IconConfetti,
            };
        }
        return {
            icon: IconCircleDashedX,
            title: "无需复习",
            hint: "今天没有需要复习的卡片",
            watermark: IconCards,
        };
    });

    const COMPLETE_PROGRESS: MemoryRoundProgress = {
        done: 1,
        seen: 0,
        total: 1,
        segments: [],
    };
    const EMPTY_PROGRESS: MemoryRoundProgress = {
        done: 0,
        seen: 0,
        total: 0,
        segments: [],
    };

    const learnProgress = $derived<MemoryRoundProgress>(
        session.bankLearningProgress,
    );

    const reviewProgress = $derived.by<MemoryRoundProgress>(() => {
        if (reviewState === "done") return COMPLETE_PROGRESS;
        if (reviewState === "empty") return EMPTY_PROGRESS;
        return session.reviewRoundProgress;
    });
    const learnVariant = $derived<"default" | "outline">(
        learnState === "due" ? "default" : "outline",
    );
    const reviewVariant = $derived<"default" | "outline">(
        reviewState === "due" ? "default" : "outline",
    );
</script>

{#snippet cardProgressBar(progress: MemoryRoundProgress)}
    {@const total = Math.max(0, progress.total)}
    {@const done = Math.min(Math.max(0, progress.done), total)}
    {@const seen = Math.min(
        Math.max(0, progress.seen),
        Math.max(0, total - done),
    )}
    <!--
        紧贴按钮最底部一整条（5px 高，由按钮自身的 overflow-hidden + rounded-lg 裁切底部圆角）；
        底色采用与刷题模式进度条待学习段（bg-foreground/15）视觉一致的不透明灰，盖住底部大水印图标。
    -->
    <span
        aria-hidden="true"
        class="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex h-[5px]"
        style="background-color: color-mix(in oklab, var(--foreground) 15%, var(--background))"
    >
        {#if total > 0}
            {#if done > 0}
                <span
                    class="bg-success h-full transition-[width] duration-500"
                    style="width: {(done / total) * 100}%"
                ></span>
            {/if}
            {#if seen > 0}
                <span
                    class="flex h-full overflow-hidden transition-[width] duration-500"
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
        {/if}
    </span>
{/snippet}

<div class="flex w-full flex-col gap-5">
    <!-- 题库标题：首页上方正好空着，用大字展示 -->
    <h1
        class="text-foreground truncate text-3xl font-semibold tracking-tight"
        title={name}
    >
        {name}
    </h1>

    <!-- 两个入口 -->
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <!-- 颜色全部来自主题变量：今天还没学 → 加重色；
             其余状态（加学 / 已学完 / 无新卡）统一保留 outline 实体背景，
             不可点击时仅禁用交互而不退回透明 ghost。 -->
        <Button
            variant={learnVariant}
            class={learnClickable
                ? learnVariant === "default"
                    ? "relative h-auto w-full justify-start gap-3 overflow-hidden px-4 pt-3 pb-3.5 text-left outline-1 -outline-offset-1 outline-primary/35 disabled:opacity-80"
                    : "relative h-auto w-full justify-start gap-3 overflow-hidden px-4 pt-3 pb-3.5 text-left outline-1 -outline-offset-1 outline-background/35 disabled:opacity-80"
                : "relative h-auto w-full justify-start gap-3 overflow-hidden px-4 pt-3 pb-3.5 text-left disabled:opacity-80"}
            disabled={!learnClickable}
            onclick={() => session.startLearning()}
        >
            <learnCard.watermark
                class="absolute -bottom-3 right-0 opacity-20 size-25"
            />
            <learnCard.icon stroke={1.5} class="shrink-0 size-8" />
            <span class="flex min-w-0 flex-col items-start">
                <span class="text-sm font-semibold">{learnCard.title}</span>
                <span class="text-xs opacity-60">{learnCard.hint}</span>
            </span>
            {@render cardProgressBar(learnProgress)}
        </Button>

        <Button
            variant={reviewVariant}
            class={reviewState === "due"
                ? "relative h-auto w-full justify-start gap-3 overflow-hidden px-4 pt-3 pb-3.5 text-left outline-1 -outline-offset-1 outline-primary/35 disabled:opacity-80"
                : "relative h-auto w-full justify-start gap-3 overflow-hidden px-4 pt-3 pb-3.5 text-left disabled:opacity-80"}
            disabled={reviewState !== "due"}
            onclick={() => session.startReview()}
        >
            <reviewCard.watermark
                class="absolute -bottom-3 right-0 opacity-20 size-25"
            />
            <reviewCard.icon stroke={1.5} class="shrink-0 size-8" />
            <span class="flex min-w-0 flex-col items-start">
                <span class="text-sm font-semibold">{reviewCard.title}</span>
                <span class="text-xs opacity-60">{reviewCard.hint}</span>
            </span>
            {@render cardProgressBar(reviewProgress)}
        </Button>
    </div>

    <!-- 与总览**同一排卡片**（`MemoryOverviewCards`，连热力图一起）：宽度不够时
         横向滚动（渐变遮罩来自 rail），够宽时靠 `justify-between` 铺开。
         首页的热力图点了会打开总览并跳到那张卡（`onJump` 由 `MemoryView` 注入）；
         首页本身没有列表，跳转发生在总览里。
         `-mx-4` 抵消页面自己的内边距，让 rail 的 px-5 与上面的标题大致对齐。 -->
    <div class="-mx-4">
        <OverviewRail label="统计卡片">
            <MemoryOverviewCards {onJump} />
        </OverviewRail>
    </div>
</div>
