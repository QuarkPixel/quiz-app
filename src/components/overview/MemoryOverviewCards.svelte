<script lang="ts">
    import { useMemorySession } from "@/features/memory/context";
    import { memoryHeatmapCells } from "@/features/memory/overview";
    import type { ReviewForecastDay } from "@/features/memory/sessionQueries";
    import IconCalendarWeek from "@tabler/icons-svelte/icons/calendar-week";
    import IconProgressCheck from "@tabler/icons-svelte/icons/progress-check";
    import OverviewCard from "./OverviewCard.svelte";
    import HeatmapCard from "./HeatmapCard.svelte";

    /**
     * 记忆模式那一排卡片，按出现顺序写在一个文件里：
     *
     *   1. 未学习 / 学习中 / 复习中 / 已掌握
     *   2. 近 7 日预计待复习（日历横条）
     *   3. 卡片热力图
     *
     * 总览弹窗与首页**用的是同一个组件、同一份数据**，没有任何「传不传热力图」的
     * 分支——首页看到的就是总览顶部那一排，一个像素都不差。
     *
     * 共用的部分（底色、无描边、标题行、sticky）都在 `OverviewCard` 里，
     * 这里只写各自的内容——版式仍是一张一张手写的，不走「每张卡一个对象」的
     * 模板（试过，字号与间距会走形）。
     */
    interface Props {
        /** 点热力图格子：跳到列表里那一行（首页由 MemoryView 打开总览后跳） */
        onJump?: (id: string) => void;
    }

    const WEEKDAY_SHORT = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
    const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

    let { onJump }: Props = $props();

    const session = useMemorySession();
    const total = $derived(session.questions.length);
    const forecast = $derived(session.reviewForecast);
    const forecastMax = $derived(
        Math.max(1, ...forecast.map((day) => day.count)),
    );

    /** 柱高百分比（有题时保底 16%，避免 1 题在 40 题旁边细得看不见）。 */
    function barHeightPercent(count: number, max: number): number {
        if (count <= 0) return 0;
        return Math.max(16, Math.round((count / max) * 100));
    }

    function dayTooltip(day: ReviewForecastDay): string {
        const weekday = WEEKDAY_ZH[day.weekday] ?? "";
        if (day.offset === 0) {
            if (day.count === 0) return `今天（${weekday}）· 无待复习卡片`;
            if (day.done >= day.count) {
                return `今天（${weekday}）· 共 ${day.count} 道，已全部完成`;
            }
            if (day.done > 0) {
                return `今天（${weekday}）· 共 ${day.count} 道，已完成 ${day.done} 道`;
            }
            return `今天（${weekday}）· 共 ${day.count} 道待复习`;
        }
        const dayLabel =
            day.offset === 1
                ? `明天（${weekday}）`
                : day.offset === 2
                  ? `后天（${weekday}）`
                  : `${weekday}（${day.offset} 天后）`;
        return day.count > 0
            ? `${dayLabel} · 预计复习 ${day.count} 道`
            : `${dayLabel} · 预计无待复习`;
    }
</script>

<!-- 宽度按内容：四态标题「未学习 / 学习中 / 复习中 / 已掌握」与四组数字留足空间 -->
<OverviewCard
    title="未学习 / 学习中 / 复习中 / 已掌握"
    class="min-w-68"
    contentClass="justify-between gap-1"
>
    {#snippet decor()}
        <IconProgressCheck size={96} class="absolute -bottom-3 -right-4" />
    {/snippet}

    <!-- 数字与分隔斜杠都放进同一套 span 规则里（`*:font-display-accent`），
         斜杠用更淡的 foreground 色，和刷题模式的行内多数字写法一致。
         四态与总览筛选栏严格一一对应，四个数加起来等于总数 -->
    <span
        class="*:font-display-accent text-2xl font-semibold whitespace-nowrap text-foreground/10 tabular-nums"
    >
        <span class="text-foreground/40">{session.newCount}</span
        >&thinsp;/&thinsp;<span class="text-warning"
            >{session.learningCount}</span
        >&thinsp;/&thinsp;<span class="text-foreground/70"
            >{session.reviewingCount}</span
        >&thinsp;/&thinsp;<span class="text-success">{session.masteredCount}</span
        >
    </span>
    <span class="text-muted-foreground text-xs tabular-nums">
        共 {total} 道卡片
    </span>
</OverviewCard>

<!-- 7 日日历横条：今天起顺延 6 天；今天高亮并保留原本总量，柱条按 7 日峰值比例缩放 -->
<OverviewCard
    title="预计待复习"
    class="w-76"
    contentClass="gap-2"
>
    {#snippet decor()}
        <IconCalendarWeek size={96} class="absolute -top-3 -right-3 rotate-12" />
    {/snippet}

    <div
        role="list"
        aria-label="近 7 日预计待复习量"
        class="grid flex-1 grid-cols-7 gap-1"
    >
        {#each forecast as day (day.dayKey)}
            {@const isToday = day.offset === 0}
            {@const isNear = day.offset === 1 || day.offset === 2}
            {@const todayDone = isToday && day.count > 0 && day.done >= day.count}
            {@const doneRatio =
                isToday && day.count > 0
                    ? Math.min(100, Math.round((day.done / day.count) * 100))
                    : 0}
            {@const heightPct = barHeightPercent(day.count, forecastMax)}
            {@const label = dayTooltip(day)}
            {@const todaySurface = isToday
                ? todayDone
                    ? "color-mix(in oklab, var(--success) 10%, var(--overview-card-surface))"
                    : day.count > 0
                      ? "color-mix(in oklab, var(--warning) 10%, var(--overview-card-surface))"
                      : "color-mix(in oklab, var(--foreground) 5%, var(--overview-card-surface))"
                : undefined}
            <div
                role="listitem"
                title={label}
                aria-label={label}
                class="flex flex-col items-center justify-between rounded-sm px-0.5 py-1.5"
                style:background-color={todaySurface}
                style:--surface-bg={todaySurface}
            >
                <span
                    class={[
                        "text-[10px] leading-none font-medium tracking-wider",
                        isToday
                            ? todayDone
                                ? "text-success"
                                : day.count > 0
                                  ? "text-warning"
                                  : "text-foreground/70"
                            : isNear
                              ? "text-muted-foreground"
                              : "text-muted-foreground/65",
                    ]}
                >
                    {WEEKDAY_SHORT[day.weekday]}
                </span>

                <span
                    class={[
                        "font-display-accent text-sm leading-none font-semibold tabular-nums",
                        isToday
                            ? todayDone
                                ? "text-success"
                                : day.count > 0
                                  ? "text-warning"
                                  : "text-foreground/45"
                            : isNear
                              ? day.count > 0
                                ? "text-foreground/85"
                                : "text-foreground/25"
                              : day.count > 0
                                ? "text-foreground/55"
                                : "text-foreground/20",
                    ]}
                >
                    {day.count}
                </span>

                <div class="flex h-6 w-3.5 items-end justify-center">
                    {#if day.count > 0}
                        <div
                            class="flex w-full flex-col-reverse overflow-hidden rounded-[3px]"
                            style:height="{heightPct}%"
                        >
                            {#if isToday}
                                {#if doneRatio > 0}
                                    <span
                                        class="bg-success w-full shrink-0"
                                        style:height="{doneRatio}%"
                                    ></span>
                                {/if}
                                {#if doneRatio < 100}
                                    <span class="bg-warning w-full flex-1"></span>
                                {/if}
                            {:else}
                                <span
                                    class={[
                                        "size-full",
                                        isNear
                                            ? "bg-warning/55"
                                            : "bg-foreground/22",
                                    ]}
                                ></span>
                            {/if}
                        </div>
                    {:else}
                        <span class="bg-foreground/12 h-0.5 w-2.5 rounded-full"></span>
                    {/if}
                </div>
            </div>
        {/each}
    </div>
</OverviewCard>

<HeatmapCard
    title="卡片热力图"
    count={total}
    cells={() => memoryHeatmapCells(session)}
    {onJump}
/>
