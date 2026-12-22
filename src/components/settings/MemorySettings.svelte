<script lang="ts">
    import { useMemorySession } from "@/features/memory/context";
    import {
        MEMORY_GRADUATE_REVIEWS_BOUNDS as REVIEWS_BOUNDS,
        MEMORY_RETENTION_BOUNDS as RETENTION_BOUNDS,
        previewMemoryPlan,
    } from "@/features/memory/algorithm";
    import { EASE_OUT } from "@/config/motion";
    import { BANK_SETTINGS_BOUNDS } from "@/bankSettings";
    import { MEMORY_SETTINGS_BOUNDS } from "@/features/memory/settings";
    import QuestionOrder from "../settings/QuestionOrder.svelte";
    import BankNameSetting from "./BankNameSetting.svelte";
    import ShortcutHelp from "./ShortcutHelp.svelte";
    import { Button } from "$lib/components/ui/button";
    import { Label } from "$lib/components/ui/label";
    import * as Slider from "$lib/components/ui/slider";
    import { Separator } from "$lib/components/ui/separator";
    import { Switch } from "$lib/components/ui/switch";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
    import IconRefresh from "@tabler/icons-svelte/icons/refresh";
    import IconPlus from "@tabler/icons-svelte/icons/plus";
    import IconInfoCircle from "@tabler/icons-svelte/icons/info-circle";
    import { debugOn } from "@/lib/debug";
    import { prefersReducedMotion } from "$lib/utils";
    import { playSettingStep, playSettingToggle } from "@/sound";
    import SettingsSection from "./SettingsSection.svelte";
    import SettingNumberRow from "./SettingNumberRow.svelte";
    import AnimatedNumber from "$lib/components/AnimatedNumber.svelte";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";

    // 面板内容按模式各写各的（记忆模式多了「掌握阈值」），同构的部分——Dialog 外壳
    // （`LazyDialog`）、section 标题、数字行、快捷键表——都走共用组件。
    interface Props {
        /** 当前题库 ID（用于修改名称） */
        bankId: string;
        /** 当前题库名称 */
        bankName: string;
    }

    let { bankId, bankName }: Props = $props();

    const session = useMemorySession();

    const graduateReviews = $derived(session.memorySettings.graduateReviews);
    const targetRetention = $derived(session.memorySettings.targetRetention);
    const retentionPercent = $derived(Math.round(targetRetention * 100));
    const minRetentionPct = Math.round(RETENTION_BOUNDS.min * 100);
    const maxRetentionPct = Math.round(RETENTION_BOUNDS.max * 100);

    const plan = $derived(previewMemoryPlan(graduateReviews, targetRetention));
    const DAYS_PER_YEAR = 365;
    const YEAR_FORMAT: Intl.NumberFormatOptions = {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
    };
    function formatPlanSpan(days: number): {
        value: number;
        unit: "天" | "年";
        format?: Intl.NumberFormatOptions;
        title?: string;
    } {
        if (days > DAYS_PER_YEAR) {
            return {
                value: Math.round((days / DAYS_PER_YEAR) * 10) / 10,
                unit: "年",
                format: YEAR_FORMAT,
                title: `${days.toLocaleString("zh-CN")} 天`,
            };
        }
        return { value: days, unit: "天" };
    }
    const totalSpan = $derived(formatPlanSpan(plan.totalDays));
    let planViewport = $state<HTMLElement | null>(null);

    /** 横向预览轨道支持普通鼠标竖滚转横滚（与 OverviewRail 同一手感）。 */
    function horizontalWheel(node: HTMLElement) {
        function onWheel(event: WheelEvent) {
            if (event.ctrlKey || node.scrollWidth <= node.clientWidth) return;
            if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
            node.scrollLeft += event.deltaY;
            event.preventDefault();
        }
        node.addEventListener("wheel", onWheel, { passive: false });
        return {
            destroy() {
                node.removeEventListener("wheel", onWheel);
            },
        };
    }

    /** 拖动滑块导致节奏条变化时，始终贴右固定（保留「掌握」在视口右侧，早期天数向左滚出）。 */
    $effect(() => {
        // 订阅步数与总天数，两个滑块变化都会重新对齐右端
        void plan.intervals.length;
        void plan.totalDays;
        const vp = planViewport;
        if (!vp) return;
        const pinRight = () => {
            vp.scrollLeft = Math.max(0, vp.scrollWidth - vp.clientWidth);
        };
        pinRight();
        const duration = pillTransitionDuration();
        if (duration === 0) return;

        // 宽度过渡期间 scrollWidth 会逐帧变化，持续贴右直到过渡收尾，避免「掌握」抖动
        const start = performance.now();
        let frame = 0;
        const tick = (now: number) => {
            pinRight();
            if (now - start < duration + 40) {
                frame = requestAnimationFrame(tick);
            }
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    });

    function pillTransitionDuration(): number {
        return prefersReducedMotion ? 0 : 200;
    }

    /**
     * 横向宽度 + 透明度 + 轻缩放过渡：进退场时平滑撑开/收拢宽度，让左右元素自然让位。
     *
     * 关键细节：
     * - 外层容器零 padding（间距放在内层 div），避免 border-box 下 width=0 仍卡住 6px 导致退场末帧跳变；
     * - 用 `scrollWidth` 测量自然宽度，不受 `scale` 变换或中途打断影响，末帧释放回 auto 时零跳变。
     */
    function pillSlide(node: Element) {
        const duration = pillTransitionDuration();
        const width = (node as HTMLElement).scrollWidth;
        return {
            duration,
            easing: EASE_OUT,
            css: (t: number) =>
                `width:${(t * width).toFixed(2)}px;opacity:${t};scale:${(0.9 + 0.1 * t).toFixed(3)};`,
        };
    }

</script>

<BankNameSetting {bankId} name={bankName} />

    <SettingsSection title="学习模式">
        <SettingNumberRow
            id="memory-round"
            label="目标每轮学习数"
            min={MEMORY_SETTINGS_BOUNDS.roundTarget.min}
            max={MEMORY_SETTINGS_BOUNDS.roundTarget.max}
            bind:value={session.memorySettings.roundTarget}
            onChange={() => {
                session.updateMemorySettings({
                    roundTarget: session.memorySettings.roundTarget,
                });
                playSettingStep();
            }}
        />
        <SettingNumberRow
            id="memory-streak"
            label="连续正确次数"
            min={BANK_SETTINGS_BOUNDS.correctStreakToMaster.min}
            max={BANK_SETTINGS_BOUNDS.correctStreakToMaster.max}
            bind:value={session.appState.settings.correctStreakToMaster}
            onChange={() => {
                session.updateBankSettings({
                    correctStreakToMaster:
                        session.appState.settings.correctStreakToMaster,
                });
                playSettingStep();
            }}
        />
        <!-- 每轮限定题数：把一批卡刷完就收尾，中途不再补新题进来 -->
        <div class="flex items-center justify-between gap-3">
            <Label
                for="memory-lock-round-pool"
                class="flex items-center gap-1 text-sm font-normal"
            >
                每轮限定题数
                <Tooltip.Root>
                    <Tooltip.Trigger>
                        {#snippet child({ props })}
                            <button
                                {...props}
                                type="button"
                                class="text-muted-foreground hover:text-foreground inline-flex items-center justify-center"
                                aria-label="关于每轮限定题数"
                            >
                                <IconInfoCircle size={14} stroke={1.5} />
                            </button>
                        {/snippet}
                    </Tooltip.Trigger>
                    <Tooltip.Content side="top" align="center">
                        <span class="max-w-56 text-pretty">
                            开启后，每轮只学固定的一批题目，掌握后不再补充新题；关闭时每掌握一题会自动补充新题，直至完成本轮目标。
                        </span>
                    </Tooltip.Content>
                </Tooltip.Root>
            </Label>
            <Switch
                id="memory-lock-round-pool"
                checked={session.memorySettings.lockRoundPool}
                onCheckedChange={(checked) => {
                    session.updateMemorySettings({ lockRoundPool: checked });
                    playSettingToggle(checked);
                }}
                size="sm"
            />
        </div>
    </SettingsSection>

    <Separator />

    <!-- 学习顺序：与刷题模式共用同一个 QuestionOrder 组件 -->
    <SettingsSection title="学习顺序">
        <QuestionOrder
            activeOrder={session.appState.settings.selectionMode}
            onSelect={(v) => session.updateBankSettings({ selectionMode: v })}
        />
    </SettingsSection>

    <Separator />

    <!-- 复习计划（FSRS）：目标留存率决定间隔疏密，掌握阈值次数决定复习步数；下方双行预览卡实时联动 -->
    <SettingsSection title="复习计划" class="gap-4">
        <div class="flex flex-col gap-1.5">
            <div class="flex items-baseline justify-between gap-2">
                <Label for="memory-retention" class="text-sm font-normal">
                    目标记忆留存率
                </Label>
                <span class="font-display-accent text-xs tracking-normal tabular-nums text-foreground/70">
                    <AnimatedNumber value={retentionPercent} />%
                </span>
            </div>
            <p class="text-xs text-muted-foreground">越高复习越频繁</p>
            <div class="pb-5 pt-2">
                <Slider.Root
                    id="memory-retention"
                    type="single"
                    min={minRetentionPct}
                    max={maxRetentionPct}
                    step={1}
                    value={retentionPercent}
                    onValueChange={(value) => {
                        const nextPct = Math.round(value);
                        if (nextPct === retentionPercent) return;
                        session.updateMemorySettings({
                            targetRetention: nextPct / 100,
                        });
                        playSettingStep(nextPct - minRetentionPct);
                    }}
                    trackPadding={3}
                >
                    {#snippet children({ tickItems })}
                        <span
                            class="bg-muted relative h-1.5 w-full grow cursor-pointer overflow-hidden rounded-full"
                        >
                            <Slider.Range />
                        </span>
                        <Slider.Thumb index={0} aria-label="目标记忆留存率" />
                        {#each tickItems as { index, value } (index)}
                            {#if value % 5 === 0}
                                <Slider.Tick {index} />
                                <Slider.TickLabel
                                    {index}
                                    position="bottom"
                                    class="mt-2 text-[10px] leading-none w-max"
                                >
                                    {value}%
                                </Slider.TickLabel>
                            {/if}
                        {/each}
                    {/snippet}
                </Slider.Root>
            </div>
        </div>

        <div class="flex flex-col gap-1.5">
            <div class="flex items-baseline justify-between gap-2">
                <Label for="memory-threshold" class="text-sm font-normal">
                    掌握阈值次数
                </Label>
                <span class="font-display-accent text-xs tracking-normal tabular-nums text-foreground/70">
                    <AnimatedNumber value={graduateReviews} /> 次
                </span>
            </div>
            <p class="text-xs text-muted-foreground">
                复习达到该次数对应的记忆稳定期后视为掌握
            </p>
            <div class="pb-5 pt-2">
                <Slider.Root
                    id="memory-threshold"
                    type="single"
                    min={REVIEWS_BOUNDS.min}
                    max={REVIEWS_BOUNDS.max}
                    step={1}
                    value={graduateReviews}
                    onValueChange={(value) => {
                        const next = Math.round(value);
                        if (next === session.memorySettings.graduateReviews) {
                            return;
                        }
                        session.updateMemorySettings({
                            graduateReviews: next,
                        });
                        playSettingStep(next - REVIEWS_BOUNDS.min);
                    }}
                    trackPadding={3}
                >
                    {#snippet children({ tickItems })}
                        <span
                            class="bg-muted relative h-1.5 w-full grow cursor-pointer overflow-hidden rounded-full"
                        >
                            <Slider.Range />
                        </span>
                        <Slider.Thumb index={0} aria-label="掌握阈值次数" />
                        {#each tickItems as { index, value } (index)}
                            <Slider.Tick {index} />
                            <Slider.TickLabel
                                {index}
                                position="bottom"
                                class="mt-2 text-[10px] leading-none w-max"
                            >
                                {value}次
                            </Slider.TickLabel>
                        {/each}
                    {/snippet}
                </Slider.Root>
            </div>
        </div>

        <!-- 复习节奏实时预览元组：两行布局（总天数摘要 + 单行居中/可横滚天数节点，最后一次复习以绿色标出） -->
        <div
            data-slot="memory-plan-preview"
            class="bg-muted/50 border-border/50 flex flex-col gap-2 rounded-lg border px-3 py-2.5"
        >
            <div
                class="text-muted-foreground flex items-center justify-between gap-2 text-xs"
            >
                <span class="inline-flex items-center gap-1">
                    预计复习节奏
                    <Tooltip.Root>
                        <Tooltip.Trigger>
                            {#snippet child({ props })}
                                <button
                                    {...props}
                                    type="button"
                                    class="text-muted-foreground hover:text-foreground inline-flex items-center justify-center"
                                    aria-label="关于预计复习节奏"
                                >
                                    <IconInfoCircle size={13} stroke={1.5} />
                                </button>
                            {/snippet}
                        </Tooltip.Trigger>
                        <Tooltip.Content side="top" align="center">
                            <span class="max-w-56 text-pretty">
                                按每次复习均选择「知道」估算的最快节奏；若中途出现「模糊」或「忘记」，实际所花费时间会更长。
                            </span>
                        </Tooltip.Content>
                    </Tooltip.Root>
                </span>
                <span class="tabular-nums" title={totalSpan.title}>
                    共 <AnimatedNumber
                        value={totalSpan.value}
                        format={totalSpan.format}
                    /> {totalSpan.unit}
                </span>
            </div>
            <ScrollFade
                axis="x"
                fadeSize={20}
                hideScrollbar
                bind:viewport={planViewport}
                class="-mx-3"
                viewportClass="touch-pan-x"
                viewportAction={horizontalWheel}
                contentClass="flex w-max min-w-full items-center justify-center px-3 py-0.5"
            >
                {#each plan.intervals as days, index (index)}
                    {@const isFinal = index === plan.intervals.length - 1}
                    {@const span = formatPlanSpan(days)}
                    <div
                        data-slot="memory-plan-step"
                        transition:pillSlide
                        class="shrink-0 overflow-hidden"
                    >
                        <div
                            class="flex items-center whitespace-nowrap {index > 0
                                ? 'pl-1.5'
                                : ''}"
                        >
                            {#if index > 0}
                                <span
                                    aria-hidden="true"
                                    class="text-muted-foreground/50 pr-1.5 select-none text-xs"
                                >
                                    →
                                </span>
                            {/if}
                            <span
                                title={span.title}
                                class="inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium tabular-nums transition-[background-color,color,border-color,box-shadow] duration-200 ease-out {isFinal
                                    ? 'bg-success/15 text-success border-transparent shadow-none'
                                    : 'bg-background text-foreground border-border/60 shadow-2xs'}"
                            >
                                <AnimatedNumber
                                    value={span.value}
                                    format={span.format}
                                />{span.unit}
                            </span>
                        </div>
                    </div>
                {/each}
            </ScrollFade>
        </div>
    </SettingsSection>

    <Separator />

    <!-- ── 调试区：只在 dev 模式显示（删掉 devClock.ts 时连同这一段一起删） ── -->
    {#if debugOn()}
        <SettingsSection title="时间修改">
            <div class="flex items-center justify-between gap-3">
                <Label for="memory-debug-day" class="text-sm font-normal">
                    当前时间 + 天数
                </Label>
                <div class="flex items-center gap-1.5">
                    <span
                        class="font-display-accent text-sm tracking-normal tabular-nums text-foreground/60"
                    >
                        {session.debugDayOffset}
                    </span>
                    {#if session.debugDayOffset > 0}
                        <Button
                            variant="outline"
                            size="icon-sm"
                            aria-label="重置天数偏移"
                            onclick={() => {
                                session.debugResetDays();
                                session.exitSession();
                            }}
                        >
                            <IconRefresh size={14} stroke={1.75} />
                        </Button>
                    {/if}
                    <Button
                        id="memory-debug-day"
                        variant="outline"
                        size="icon-sm"
                        aria-label="加一天"
                        onclick={() => {
                            session.debugAddDay();
                            session.exitSession();
                        }}
                    >
                        <IconPlus size={14} stroke={2} />
                    </Button>
                </div>
            </div>
            <p class="text-muted-foreground text-xs leading-relaxed">
                把「今天」往后推一天，回到首页点「复习」就能看到到期的卡片。
            </p>
        </SettingsSection>

        <Separator />
    {/if}

    <!-- 快捷键说明：与刷题模式共用同一个组件，应用级那部分直接读
         `@/config` 的注册表（不手抄，应用级新键不会漏） -->
    <ShortcutHelp
        answerRows={[
            { label: "知道 / 下一题", keys: ["Space", "Enter"] },
            { label: "模糊", keys: ["'"] },
            { label: "忘记 / 记错了", keys: [";"] },
            { label: "退出本轮", keys: ["Esc"] },
        ]}
    />

    <Separator />

    <ConfirmActionButton
        variant="destructive"
        size="sm"
        class="w-full"
        confirmClass="ring-destructive/40 ring-2"
        onConfirm={() => session.reset()}
    >
        {#snippet children({ confirming })}
            <IconRefresh size={14} stroke={1.75} />
            {confirming ? "再次点击以确认" : "重置记忆模式进度"}
        {/snippet}
    </ConfirmActionButton>
