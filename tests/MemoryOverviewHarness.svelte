<script lang="ts" module>
    import { LazyComponent } from "@/lib/lazyComponent.svelte";
    import MemoryOverview from "@/components/overview/MemoryOverview.svelte";

    const memoryOverviewLoader = new LazyComponent<{
        focusId?: string | null;
        onFocusHandled?: () => void;
    }>(() => Promise.resolve({ default: MemoryOverview }));
    void memoryOverviewLoader.load();
</script>

<script lang="ts">
    /**
     * 记忆总览（`MemoryOverview.svelte` + `LazyDialog`）的测试外壳。
     *
     * 按 `MemoryView` 的真实装配方式，用 `LazyDialog` 包裹 `MemoryOverview` 并提供
     * `MemorySession` / `QuizSource` 上下文，同时暴露 `setOpen` 验证关闭卸载重置与静音跳转。
     */
    import { untrack } from "svelte";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import LazyDialog from "@/components/shared/LazyDialog.svelte";
    import { provideMemorySession } from "@/features/memory/context";
    import { provideQuizSource } from "@/source/context";
    import type { MemorySession } from "@/features/memory/MemorySession.svelte";
    import type { QuizSource } from "@/source/types";

    interface Props {
        session: MemorySession;
        source: QuizSource;
        /** 首页热力图点击后要跳到的卡（模拟 MemoryView 传下来的 focusId） */
        focusId?: string | null;
        onFocusHandled?: () => void;
        /** 这次打开来自首页热力图跳转（窗口开合音静音） */
        openedByJump?: boolean;
    }

    let {
        session,
        source,
        focusId = null,
        onFocusHandled,
        openedByJump = false,
    }: Props = $props();

    provideMemorySession(untrack(() => session));
    provideQuizSource(untrack(() => source));

    let open = $state(true);

    /** 供测试开关总览；`MemoryView` 里对应的是工具栏上的「总览」按钮 */
    export function setOpen(value: boolean): void {
        open = value;
    }
</script>

<!-- bits-ui 的 Tooltip.Root 没有 Provider 会直接抛错，与 App.svelte 的层级一致 -->
<Tooltip.Provider delayDuration={0}>
    <LazyDialog
        {open}
        onOpenChange={(value) => (open = value)}
        loader={memoryOverviewLoader}
        variant="wide"
        title="总览"
        skipOpenSound={() => openedByJump}
    >
        {#snippet headerExtra()}
            <span class="text-foreground/40 font-mono text-xs">
                {session.bank.hash}
            </span>
        {/snippet}
        {#snippet children(Overview)}
            <Overview {focusId} {onFocusHandled} />
        {/snippet}
    </LazyDialog>
</Tooltip.Provider>
