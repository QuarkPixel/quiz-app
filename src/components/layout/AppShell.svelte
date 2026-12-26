<script lang="ts">
    import { untrack, type Snippet } from "svelte";
    import { scale } from "svelte/transition";
    import { EASE_OUT } from "@/config/motion";

    import { useSidebar } from "$lib/components/ui/sidebar";
    import logoRaw from "/assets/icons/logo.svg?raw";

    import { cn, prefersReducedMotion } from "$lib/utils";
    import { globalSettingsDialog } from "@/features/globalSettingsDialog.svelte";
    import { syncConfigStore } from "@/features/sync/config.svelte";
    import { syncEngine } from "@/features/sync/engine.svelte";
    import {
        labelOf,
        toneOf,
        type SyncTone,
    } from "@/features/sync/indicator";
    import { handleSyncNowShortcut } from "@/features/sync/shortcut";
    import { appSound } from "@/sound";
    import { formatAppShortcut } from "$lib/platform";
    import { APP_SHORTCUTS } from "@/config";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import * as Kbd from "$lib/components/ui/kbd";
    import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";

    interface Props {
        headerStart?: Snippet;
        children?: Snippet;
    }

    let { headerStart, children }: Props = $props();

    /**
     * 侧边栏上下文：独立组件单测可能不包 `Sidebar.Provider`，此时 `useSidebar()`
     * 返回 `undefined`，自然退回常驻显示顶栏 Logo。
     */
    const sidebar = useSidebar();
    const logoRelayed = $derived(
        Boolean(sidebar && !sidebar.isMobile && sidebar.open),
    );

    /** 云同步关掉时整个指示点都不出现。 */
    const syncEnabled = $derived(syncConfigStore.value.enabled);
    const syncing = $derived(syncEngine.status.phase === "syncing");

    /**
     * 指示点该是什么颜色、该说什么话。
     *
     * **两样都只向引擎要，这里不再自己判一遍。**
     */
    const settledTone = $derived(toneOf(syncEngine.indicator));

    /** 指示点的三种颜色（`SyncTone` 的别名）。 */
    type Tone = SyncTone;

    /**
     * 指示点动画的显式三态：
     *   - `idle`：静止，按引擎真实颜色渲染
     *   - `running`：呼吸灯（锁定跑之前的颜色，并记住是手动还是自动触发）
     *   - `winking`：手动同步结束后的「亮一下」回执
     */
    type IndicatorAnimState =
        | { kind: "idle" }
        | { kind: "running"; trigger: "auto" | "manual"; tone: Tone }
        | { kind: "winking"; tone: Tone; succeeded: boolean };

    let anim = $state<IndicatorAnimState>({ kind: "idle" });
    let lastSettledTone: Tone = untrack(() => settledTone);
    let pendingManualTrigger = false;
    let winkTimer: ReturnType<typeof setTimeout> | null = null;

    const tone = $derived<Tone>(
        anim.kind === "running"
            ? anim.tone
            : anim.kind === "winking"
              ? anim.tone
              : settledTone,
    );
    const winking = $derived(anim.kind === "winking");
    const winkSucceeded = $derived(anim.kind === "winking" && anim.succeeded);

    /**
     * 三种状态都能点：黄 / 绿点一下是手动同步一次，红点一下去设置里处理冲突或报错。
     * 正在同步时不给点。
     */
    const clickable = $derived(syncEnabled && !syncing);

    /**
     * 每种状态对应一个主题变量，圆点、光晕、呼吸灯、变亮动画**全都读它**。
     */
    const TONE_VAR: Record<Tone, string> = {
        ok: "--success",
        pending: "--warning",
        danger: "--destructive",
    };

    /** 挂到按钮上的内联变量（圆点从它取色）。 */
    const toneStyle = $derived(`--tone-color: var(${TONE_VAR[tone]})`);

    /** 圆点等元素的类：底色读按钮上那个变量（见 `TONE_VAR`）。 */
    const TONE_CLASS = "bg-(--tone-color)";

    const HALO_CLASS =
        "shadow-[0_0_6px_var(--tone-color)] group-hover:shadow-[0_0_12px_var(--tone-color)]";

    /**
     * 点一下跑完那阵「亮一下」的时长（CSS 里 `animate-wink` 也写 700ms，两边对齐）。
     */
    const CLICK_FLASH_MS = 700;

    const indicatorLabel = $derived(labelOf(syncEngine.indicator));

    const indicatorText = $derived(
        clickable
            ? `${indicatorLabel}（${formatAppShortcut(APP_SHORTCUTS.syncNow.kbd)}）`
            : indicatorLabel,
    );

    $effect(() => {
        if (syncing) {
            if (anim.kind !== "running") {
                if (winkTimer) {
                    clearTimeout(winkTimer);
                    winkTimer = null;
                }
                const trigger = pendingManualTrigger ? "manual" : "auto";
                pendingManualTrigger = false;
                anim = { kind: "running", trigger, tone: lastSettledTone };
            }
            return;
        }
        lastSettledTone = settledTone;
        if (anim.kind === "running") {
            if (anim.trigger === "manual") {
                playClickFlash(settledTone === "ok");
            } else {
                anim = { kind: "idle" };
            }
        }
    });

    $effect(() => () => {
        if (winkTimer) clearTimeout(winkTimer);
    });

    function playClickFlash(succeeded: boolean): void {
        anim = { kind: "winking", tone: settledTone, succeeded };
        if (succeeded) {
            appSound.play("sync-succeeded");
        }
        if (winkTimer) clearTimeout(winkTimer);
        winkTimer = setTimeout(() => {
            if (anim.kind === "winking") anim = { kind: "idle" };
            winkTimer = null;
        }, CLICK_FLASH_MS + 60);
    }

    async function onClick(): Promise<void> {
        if (!clickable) return;
        const indicator = syncEngine.indicator;
        // 冲突 / 本地存储不可写无法靠重试恢复，直接打开设置并定位到云同步区。
        if (indicator.kind === "conflict" || indicator.kind === "blocked") {
            globalSettingsDialog.showSync();
            return;
        }
        // 待确认更新（点击过「稍后」）：重新弹出确认框，避免黄点变成死胡同。
        if (indicator.kind === "awaiting") {
            pendingManualTrigger = true;
            try {
                await syncEngine.reopenPendingPrompt();
            } finally {
                pendingManualTrigger = false;
            }
            return;
        }
        const wasDanger = settledTone === "danger";
        pendingManualTrigger = true;
        try {
            await syncEngine.sync();
        } finally {
            pendingManualTrigger = false;
        }
        if (wasDanger && toneOf(syncEngine.indicator) === "danger") {
            globalSettingsDialog.showSync();
        }
    }

    /**
     * ⌘Y 走**同一个** `onClick`——「红点去设置、否则同步一次」这条规则不写第二遍，
     * 快捷键与点击就不会各自漂移（判定与上下文守卫在 `sync/shortcut.ts`）。
     *
     * 窗口监听挂在这里而不是答题视图里：指示点住在这儿，而且它始终挂载
     * ——没有题库的空状态也要能按（新设备打开正是为了把云端题库拉下来）。
     * 云同步关掉时 `enabled` 为假，那次按键我们完全不碰。
     */
    function onWindowKeydown(event: KeyboardEvent): void {
        handleSyncNowShortcut(event, { enabled: syncEnabled, run: onClick });
    }

    function forwardWheelToMainScroll(event: WheelEvent): void {
        const viewport = document.querySelector<HTMLElement>(
            '[data-main-scroll-viewport="true"]',
        );
        if (!viewport) return;
        if (event.deltaX === 0 && event.deltaY === 0) return;

        viewport.scrollBy({
            left: event.deltaX,
            top: event.deltaY,
            behavior: "auto",
        });
        event.preventDefault();
    }
</script>

<div
    class="app-shell relative h-full min-h-0 [--app-shell-content-top:calc(env(safe-area-inset-top)+6rem)] sm:[--app-shell-content-top:calc(env(safe-area-inset-top)+5.25rem)]"
>
    <header
        class="pointer-events-none absolute inset-x-0 top-0 z-(--z-content-chrome) px-5 pt-[calc(env(safe-area-inset-top)+1.25rem)] sm:px-8 sm:pt-[calc(env(safe-area-inset-top)+1.5rem)]"
    >
        <div
            class="pointer-events-auto relative grid grid-cols-[2rem_minmax(0,1fr)_2rem] items-center gap-3 pb-5 sm:pb-6"
            onwheel={forwardWheelToMainScroll}
        >
            <div class="flex size-8 items-center justify-start">
                {@render headerStart?.()}
            </div>

            <div
                class={cn(
                    "text-muted-foreground mx-auto [&_svg]:h-4 [&_svg]:w-auto transition-opacity duration-200 ease-emphasized motion-reduce:transition-none",
                    logoRelayed
                        ? "pointer-events-none opacity-0"
                        : "opacity-100",
                )}
                role="img"
                aria-label="Quiz! aPP."
                aria-hidden={logoRelayed}
            >
                {@html logoRaw}
            </div>

            <div class="flex size-8 items-center justify-end">
                {#if syncEnabled}
                    <div
                        transition:scale={{
                            start: 0.75,
                            duration: prefersReducedMotion ? 0 : 160,
                            easing: EASE_OUT,
                        }}
                    >
                    <Tooltip.Root>
                        <Tooltip.Trigger>
                            {#snippet child({ props })}
                                <PointerBlurButton
                                    {...props}
                                    unstyled
                                    data-slot="sync-indicator"
                                    data-syncing={syncing ? "true" : undefined}
                                    style={toneStyle}
                                    class={cn(
                                        // 命中区域（size-8）和圆点（size-1.5）分开：点起来够大，
                                        // 看起来仍然是小圆点；relative 承接成功波纹环的居中定位
                                        "focus-visible:ring-ring/50 relative flex size-8 items-center justify-center rounded-full outline-none focus-visible:ring-2",
                                        clickable
                                            ? "group cursor-pointer"
                                            : "cursor-default",
                                    )}
                                    aria-label={indicatorText}
                                    aria-disabled={!clickable}
                                    onclick={onClick}
                                >
                                    <!--
                                        圆点：尺寸与光晕**照搬旧版**（`size-1.5` = 6px，
                                        光晕是 `box-shadow: 0 0 6px <状态色>`），
                                        也就是被换掉之前那一版的观感。这里改的只有两点：

                                          1. 「在跑」的动画（`syncing`）——旧版是 `animate-pulse`
                                             （只淡到 50%），现在用 `animate-breathe` 略强一点
                                          2. 手动点击跑完那一下 `animate-wink`（见 `flashTone`）；
                                             成功时同时响一声「答对」音效（音效开着才响）

                                        光晕必须**挂在圆点自己身上**、不能挪到按钮的伪元素上：
                                        伪元素画出来是「6px 的实心圆 + 3px 模糊」，视觉直径比
                                        `box-shadow` 大一圈，看着就是「指示灯变大了」（踩过）。
                                    -->
                                    <span
                                        data-slot="sync-indicator-dot"
                                        data-motion={syncing
                                            ? "breathing"
                                            : winking
                                              ? "winking"
                                              : "idle"}
                                        class={cn(
                                            // `brightness-100` = 常态滤镜值：`@keyframes wink` 只在中段写
                                            // `brightness(2)`，两端省略，靠它定住基线；
                                            // hover 放大走独立 `scale` 属性（不触发布局重排，也不覆盖 wink 的 `transform`）
                                            "size-1.5 rounded-full brightness-100 transition-[filter,box-shadow,scale] duration-150 ease-out motion-reduce:transition-none",
                                            TONE_CLASS,
                                            HALO_CLASS,
                                            syncing && "animate-breathe",
                                            winking && "animate-wink",
                                            // 能点的时候才吃 hover：提亮 + 光晕变强 + 稍微长大
                                            // 一点；正在同步时这些 class 根本不在
                                            clickable &&
                                                "group-hover:brightness-125 group-hover:scale-[1.333]",
                                        )}
                                    ></span>
                                    {#if winkSucceeded}
                                        <span
                                            aria-hidden="true"
                                            data-slot="sync-wink-ring"
                                            class="animate-wink-ring pointer-events-none absolute size-1.5 rounded-full border-[1.5px] border-(--tone-color)"
                                        ></span>
                                    {/if}
                                </PointerBlurButton>
                            {/snippet}
                        </Tooltip.Trigger>
                        <Tooltip.Content
                            side="bottom"
                            align="end"
                            sideOffset={-10}
                            class="relative px-2"
                        >
                            <span>{indicatorLabel}</span>
                            {#if clickable}
                                <div
                                    class={cn(
                                        "text-foreground/70 pointer-events-none",
                                        "absolute bottom-0 translate-y-full right-0 w-max",
                                        "flex items-center gap-1",
                                    )}
                                >
                                    <Kbd.Group
                                        class="*:bg-muted! *:text-muted-foreground!"
                                    >
                                        <Kbd.Root>{formatAppShortcut(APP_SHORTCUTS.syncNow.kbd)}</Kbd.Root>
                                    </Kbd.Group>{syncEngine.indicator.kind ===
                                        "conflict" ||
                                    syncEngine.indicator.kind === "blocked"
                                        ? "单击打开设置"
                                        : syncEngine.indicator.kind === "awaiting"
                                          ? "单击查看待确认更新"
                                          : settledTone === "danger"
                                            ? "单击重试同步"
                                            : "单击以立即同步"}
                                </div>
                            {/if}
                        </Tooltip.Content>
                    </Tooltip.Root>
                    </div>
                {/if}
            </div>
        </div>
    </header>

    <div class="flex h-full min-h-0 flex-col">
        {@render children?.()}
    </div>
</div>

<!-- ⌘Y：跟指示点同一个动作（云同步关着时这个监听什么都不做） -->
<svelte:window onkeydown={onWindowKeydown} />
