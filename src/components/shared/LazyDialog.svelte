<script lang="ts" module>
    export type LazyDialogVariant = "panel" | "wide" | "compact" | "about";
</script>

<script lang="ts" generics="P extends Record<string, unknown>">
    import { untrack, type Component, type Snippet } from "svelte";
    import { fade } from "svelte/transition";
    import { EASE_OUT } from "@/config/motion";
    import { prefersReducedMotion } from "$lib/utils";
    import * as Dialog from "$lib/components/ui/dialog";
    import { Button } from "$lib/components/ui/button";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import type { ShortcutId } from "@/config";
    import type { LazyComponent } from "@/lib/lazyComponent.svelte";
    import { attachOverlaySound } from "@/sound";
    import IconLoader2 from "@tabler/icons-svelte/icons/loader-2";
    import IconRefresh from "@tabler/icons-svelte/icons/refresh";

    /**
     * 懒加载弹窗的统一常驻外壳（随首屏主包下发）。
     *
     * 只把弹窗的框体、标题栏、开合音效与加载/错误反馈留在主包，实际业务内容
     * 仍按需从独立 chunk 拉取：
     *   - 点击入口或触发快捷键时，弹窗与 `dialog-open` 音效立即响应，不再干等远程模块；
     *   - 模块未就绪时在框内展示「正在加载内容…」，失败时提供就地重试按钮；
     *   - 模块已缓存（再次打开或悬停预热命中）时首帧直接渲染内容，无加载闪烁；
     *   - 关闭弹窗后内容随 `Dialog.Content` 卸载，局部瞬态自然归零。
     */
    interface Props {
        open?: boolean;
        onOpenChange?: (open: boolean) => void;
        loader: LazyComponent<P>;
        /** 标题栏主标题，弹窗打开首帧即可展示 */
        title: string;
        /** 标题栏紧跟主标题后的附加内容（如总览的题库 hash） */
        headerExtra?: Snippet;
        /** 钉在弹窗最底部的固定底栏（如题库设置窗口的 ID / Hash 铭牌栏） */
        footer?: Snippet;
        /** 仅 `compact` 形态使用，显示在标题下方 */
        description?: string;
        /**
         * 弹窗版面形态：
         *   - `panel`（默认）：设置类弹窗，窄屏全屏、`max-w-md`、内容区走 `ScrollFade`
         *   - `wide`：总览类弹窗，窄屏全屏、`max-w-3xl`、定高非滚动外框
         *   - `compact`：轻量提示弹窗（非全屏、`max-w-md`）
         *   - `about`：关于 / 说明类弹窗，窄屏全屏、`max-w-2xl`、内容区走无内边距 `ScrollFade`（便于顶部全宽横幅与正文一同滚动）
         */
        variant?: LazyDialogVariant;
        /** 本次打开已有前置动作音（如热力图跳转），不再叠加 `dialog-open` */
        skipOpenSound?: () => boolean;
        /** 本次关闭紧跟结果音，不再叠加 `dialog-close` */
        skipCloseSound?: () => boolean;
        /** 绑定该弹窗的开关快捷键；传入后允许在焦点位于此弹窗内时用面板快捷键关闭或切换。 */
        shortcutId?: ShortcutId;
        /** 模块加载就绪后，由调用方渲染具体内容组件 */
        children: Snippet<[Component<P>]>;
    }

    let {
        open = $bindable(false),
        onOpenChange,
        loader,
        title,
        headerExtra,
        footer,
        description,
        variant = "panel",
        skipOpenSound,
        skipCloseSound,
        shortcutId,
        children,
    }: Props = $props();

    const isFullscreenOnMobile = $derived(variant !== "compact");

    const contentClass = $derived.by(() => {
        switch (variant) {
            case "panel":
                return "bg-card flex flex-col gap-0 overflow-hidden p-0 sm:max-h-[calc(100vh-4rem)] sm:w-[calc(100vw-2rem)] sm:max-w-md sm:p-0";
            case "wide":
                return "bg-card flex flex-col gap-0 overflow-hidden p-0 sm:h-[calc(100vh-2rem)] sm:w-[calc(100vw-2rem)] sm:max-w-3xl sm:p-0";
            case "compact":
                return "max-w-md";
            case "about":
                return "bg-card flex flex-col gap-0 overflow-hidden p-0 sm:max-h-[calc(100vh-4rem)] sm:w-[calc(100vw-2rem)] sm:max-w-2xl sm:p-0";
        }
    });

    const headerClass = $derived.by(() => {
        switch (variant) {
            case "panel":
            case "about":
                return "border-b px-5 py-3.5";
            case "wide":
                return "flex flex-row items-center justify-between gap-3 border-b px-5 py-3";
            case "compact":
                return "";
        }
    });

    // 开合音效挂在常驻外壳上：打开瞬间立即反馈，不必等远程 chunk 下载完。
    attachOverlaySound(() => open, {
        skipOpen: () => skipOpenSound?.() === true,
        skipClose: () => skipCloseSound?.() === true,
    });

    // 弹窗打开时自动触发按需加载（已就绪 / 加载中时 `loader.load()` 幂等复用）。
    // 用 `untrack` 包裹：避免 `loader.load()` 内部读取 `phase` 把错误态拖进依赖，
    // 否则失败切到 `error` 时会立即重跑 `$effect` 形成死循环重试。
    $effect(() => {
        if (open) untrack(() => void loader.load());
    });
</script>

{#snippet statusBody()}
    {#if loader.error}
        <div
            class="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center {variant === 'compact' ? 'py-6' : 'min-h-48 py-10'}"
            role="alert"
        >
            <p class="text-muted-foreground text-sm">{loader.error}</p>
            <Button
                variant="outline"
                size="sm"
                onclick={() => void loader.load()}
            >
                <IconRefresh size={14} stroke={1.75} />
                重试
            </Button>
        </div>
    {:else}
        <div
            class="text-muted-foreground flex flex-1 items-center justify-center gap-2 px-6 text-sm {variant === 'compact' ? 'py-6' : 'min-h-48 py-10'}"
            role="status"
            aria-live="polite"
        >
            <IconLoader2 size={16} stroke={1.75} class="animate-spin" />
            <span>正在加载内容…</span>
        </div>
    {/if}
{/snippet}

<Dialog.Root bind:open {onOpenChange}>
    <Dialog.Content
        mobileFullscreen={isFullscreenOnMobile}
        data-dialog-shortcut={shortcutId}
        onOpenAutoFocus={(e) => {
            // 设置与总览均不把焦点自动丢给第一个可聚焦元素（如修改名称输入框或关闭按钮）；
            // 总览的搜索框聚焦由内容挂载后按设备指针类型自行处理。
            if (variant !== "compact") e.preventDefault();
        }}
        class={contentClass}
    >
        <Dialog.Header class={headerClass}>
            {#if headerExtra}
                <div class="flex items-baseline gap-2">
                    <Dialog.Title class="text-base font-semibold">{title}</Dialog.Title>
                    {@render headerExtra()}
                </div>
            {:else}
                <Dialog.Title
                    class={variant === "compact"
                        ? undefined
                        : "text-base font-semibold"}
                >{title}</Dialog.Title>
            {/if}
            {#if description && variant === "compact"}
                <Dialog.Description>{description}</Dialog.Description>
            {/if}
        </Dialog.Header>

        {#if loader.current}
            {@const Loaded = loader.current}
            <div
                class="flex min-h-0 flex-1 flex-col"
                in:fade={{
                    duration: prefersReducedMotion ? 0 : 150,
                    easing: EASE_OUT,
                }}
            >
                {#if variant === "panel"}
                    <!-- 滚动只发生在内容区：标题栏钉在原地，与外层 overflow-hidden 成对 -->
                    <ScrollFade
                        class="min-h-0 flex-1"
                        viewportClass="px-5 py-4"
                        contentClass="flex flex-col gap-4"
                    >
                        {@render children(Loaded)}
                    </ScrollFade>
                {:else if variant === "about"}
                    <!-- 关于页顶部横幅需贴边占满窗口宽度，由内容组件自行管理正文内边距 -->
                    <ScrollFade
                        class="min-h-0 flex-1"
                        viewportClass="p-0"
                        contentClass="flex flex-col"
                    >
                        {@render children(Loaded)}
                    </ScrollFade>
                {:else}
                    {@render children(Loaded)}
                {/if}
            </div>
        {:else}
            {@render statusBody()}
        {/if}

        {#if footer}
            <div class="bg-muted/60 border-t px-5 py-2.5">
                {@render footer()}
            </div>
        {/if}
    </Dialog.Content>
</Dialog.Root>
