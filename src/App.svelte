<script lang="ts">
    import { onMount } from "svelte";
    import "./app.css";

    import AppShell from "./components/layout/AppShell.svelte";
    import AlertToast from "./components/layout/AlertToast.svelte";
    import Sidebar from "./components/layout/Sidebar.svelte";
    import HeaderSidebarTrigger from "./components/layout/HeaderSidebarTrigger.svelte";
    import * as SidebarUI from "$lib/components/ui/sidebar";
    import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
    import { Button } from "$lib/components/ui/button";

    import { createSource } from "./source";
    import { provideQuizSource } from "./source/context";
    import type { Bank, MemoryBank, QuizBank } from "./source/types";
    import { provideRouter, router } from "./features/routing/context";
    import { uiStateStore } from "./features/uiState/uiStateStore";
    import { applyFontFamily } from "./globalSettings";
    import { globalSettingsStore } from "./features/globalSettings.svelte";
    import { globalSettingsDialog } from "./features/globalSettingsDialog.svelte";
    import { bankImportBridge } from "./features/bankImportBridge";
    import { BANK_PROMPT_META, BANK_PROMPT_MODES } from "./features/bankPrompts";
    import { syncEngine } from "./features/sync/engine.svelte";
    import { appSound } from "./sound";
    import { LazyComponent } from "./lib/lazyComponent.svelte";
    import LazyDialog from "./components/shared/LazyDialog.svelte";
    import SwapFade from "./components/shared/SwapFade.svelte";
    import { SWAP_MS } from "./config";
    import IconFishBoneFilled from "@tabler/icons-svelte/icons/fish-bone-filled";
    import IconFileImport from "@tabler/icons-svelte/icons/file-import";
    import IconClipboard from "@tabler/icons-svelte/icons/clipboard";
    import IconCloud from "@tabler/icons-svelte/icons/cloud";
    import IconPromptCopy from "@tabler/icons-svelte/icons/message-circle-share";
    import IconRefresh from "@tabler/icons-svelte/icons/refresh";
    import IconLoader2 from "@tabler/icons-svelte/icons/loader-2";

    const quizViewLoader = new LazyComponent<{ bank: QuizBank }>(
        () => import("./components/quiz/QuizView.svelte"),
    );
    const memoryViewLoader = new LazyComponent<{ bank: MemoryBank }>(
        () => import("./components/memory/MemoryView.svelte"),
    );
    const syncPromptLoader = new LazyComponent(
        () => import("./components/settings/SyncPromptDialog.svelte"),
    );

    const source = createSource();
    provideQuizSource(source);
    provideRouter(router);

    /**
     * 全局音效偏好 → 播放器。只在应用级同步这一处：
     *
     *   - 开关关掉时要**立刻**静音（服务里先 stopAll 再 setEnabled(false)），
     *     不能等下一次 play 才发现；
     *   - 音量 / 开关也可能被云同步从另一台设备写回来（`GlobalSettingsStore.reload`），
     *     所以盯的是 store 本身，而不是某个面板的提交事件。
     */
    $effect(() => {
        appSound.applyPreferences({
            soundEnabled: globalSettingsStore.value.soundEnabled,
            soundVolume: globalSettingsStore.value.soundVolume,
        });
    });

    // 全局字体风格 → 文档根节点：首屏同步套用一次避免闪烁，后续由 $effect 跟踪
    // （涵盖面板切换、本地备份恢复与云同步写回）。
    applyFontFamily(globalSettingsStore.value.fontFamily);
    $effect(() => {
        applyFontFamily(globalSettingsStore.value.fontFamily);
    });

    // 打开页面先把 URL 与本地记录对一次账：必须在读取 `activeBank` 之前执行。
    // 否则当 URL 指名题库 A、本地记着题库 B 时，`router.start()` 会把 `source`
    // 切到 A，但 `App` 尚未订阅 `source`，会导致 `App` 停留在 B 而后挂载的
    // `Sidebar` 高亮 A。
    router.start(source);

    const initialBank = source.getActiveBank();
    let activeBank = $state<Bank | null>(initialBank);

    // 当前题库变化有两条路（见 `features/routing/router.svelte.ts`）：
    //   - 路由（URL 启动 / 前进后退 / 侧边栏点击）→ 落到 `source` 上，这里跟着读
    //   - 仓库自变（导入 / 删除 / 云同步）→ `source` 变化后通知路由补齐 URL
    onMount(() => {
        const unsubscribe = source.subscribe(() => {
            activeBank = source.getActiveBank();
            router.syncFromSource();
        });
        activeBank = source.getActiveBank();
        return () => {
            unsubscribe();
            router.stop();
        };
    });

    // 同步触发当前模式的视图 chunk 加载，不等首次 $effect 微任务。
    const initialMode = initialBank?.mode;
    if (initialMode === "quiz") void quizViewLoader.load();
    else if (initialMode === "memory") void memoryViewLoader.load();

    // 按题库模式收窄：quiz 走刷题模式答题流；memory 走记忆模式的卡片流。
    const quizBank = $derived(activeBank?.mode === "quiz" ? activeBank : null);
    const memoryBank = $derived(
        activeBank?.mode === "memory" ? activeBank : null,
    );

    $effect(() => {
        if (quizBank) void quizViewLoader.load();
        if (memoryBank) void memoryViewLoader.load();
    });

    const syncPrompt = $derived(syncEngine.prompt);

    const syncPromptMeta = $derived.by(() => {
        if (!syncPrompt) return { title: "", description: "" };
        if (syncPrompt.kind === "conflict") {
            return {
                title: "题库冲突",
                description:
                    "这些题库本机和云端改的不是同一份内容，需要你决定保留哪一边。",
            };
        }
        switch (syncPrompt.operation) {
            case "merge":
                return {
                    title: "云端存在新进度",
                    description: `「${syncPrompt.name}」在云端存在本机缺失的新进度。合并会将结果写回本地，当前轮次将重新载入。`,
                };
            case "remove":
                return {
                    title: "题库已在云端删除",
                    description: `「${syncPrompt.name}」已在其他设备删除。继续同步将同时删除本地副本及其进度。`,
                };
            case "replace":
                return {
                    title: "云端存在更新内容",
                    description: `「${syncPrompt.name}」在云端存在比本机更新的进度。更新将覆盖本地数据，当前轮次将重新载入。`,
                };
        }
    });

    /**
     * 「换一屏」的标识：换题库 / 换模式 / 回到空状态都算。
     *
     * 它同时替掉了原来的 `{#key bank.hash}`——key 变了就整棵子树重建（新 session），
     * 只是现在这次重建是带着缩放 + 淡入淡出的（`SwapFade`），不再硬切。
     */
    const viewKey = $derived(
        activeBank ? `${activeBank.mode}:${activeBank.id}` : "empty",
    );
</script>

{#snippet headerStart()}
    <HeaderSidebarTrigger />
{/snippet}

{#snippet lazyFallback(loader: LazyComponent<any>)}
    {#if loader.error}
        <div class="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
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
    {:else if loader.isSlowLoading}
        <div class="text-muted-foreground flex flex-1 items-center justify-center gap-2 px-6 text-sm">
            <IconLoader2 size={16} stroke={1.75} class="animate-spin" />
            <span>正在加载…</span>
        </div>
    {/if}
{/snippet}

{#snippet bankView()}
    {#if quizBank}
        {#if quizViewLoader.current}
            {@const QuizView = quizViewLoader.current}
            <QuizView bank={quizBank} />
        {:else}
            {@render lazyFallback(quizViewLoader)}
        {/if}
    {:else if memoryBank}
        {#if memoryViewLoader.current}
            {@const MemoryView = memoryViewLoader.current}
            <MemoryView bank={memoryBank} />
        {:else}
            {@render lazyFallback(memoryViewLoader)}
        {/if}
    {:else}
        <div class="flex flex-1 flex-col items-center justify-center px-6">
            <div class="flex max-w-md flex-col items-center gap-5 text-center">
                <IconFishBoneFilled
                    size={56}
                    class="text-muted-foreground"
                />
                <div class="flex flex-col gap-1.5">
                    <p class="text-foreground text-lg font-medium">还没有题库</p>
                    <p class="text-muted-foreground text-sm leading-relaxed">
                        导入 JSON 题库文件，或将文件直接拖入窗口任意位置即可开始。
                    </p>
                </div>

                <div class="flex w-full flex-col items-center gap-4">
                    <div class="flex flex-wrap items-center justify-center gap-2">
                        <Button
                            size="sm"
                            onclick={() => bankImportBridge.openFileImport()}
                        >
                            <IconFileImport size={15} stroke={1.75} />
                            从文件导入
                        </Button>
                        <Button
                            variant="outline"
                            size="sm"
                            onclick={() =>
                                void bankImportBridge.importFromClipboard()}
                        >
                            <IconClipboard size={15} stroke={1.75} />
                            从剪贴板导入
                        </Button>
                    </div>

                    <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                            {#snippet child({ props })}
                                <Button
                                    {...props}
                                    variant="ghost"
                                    size="sm"
                                    class="text-muted-foreground hover:text-foreground text-xs"
                                >
                                    <IconPromptCopy size={14} stroke={1.75} />
                                    复制 AI 题库生成 Prompt
                                </Button>
                            {/snippet}
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="center" class="w-56">
                            {#each BANK_PROMPT_MODES as mode (mode)}
                                {@const meta = BANK_PROMPT_META[mode]}
                                <DropdownMenu.Item
                                    class="gap-2"
                                    onSelect={() =>
                                        void bankImportBridge.copyPrompt(mode)}
                                >
                                    <meta.icon size={14} stroke={1.75} />
                                    <span class="flex min-w-0 flex-col">
                                        <span>{meta.label}</span>
                                        <span
                                            class="text-muted-foreground text-[11px]"
                                        >
                                            {meta.description}
                                        </span>
                                    </span>
                                </DropdownMenu.Item>
                            {/each}
                        </DropdownMenu.Content>
                    </DropdownMenu.Root>

                    <!--
                        云同步不是「往本地导一份」的一步，而是另一类事（把题库挂到
                        别的设备上），所以与上面三个入口隔开：单独一行、上方一条线。
                    -->
                    <div
                        class="flex w-full max-w-64 flex-col items-center border-t pt-4"
                    >
                        <Button
                            variant="ghost"
                            size="sm"
                            class="text-muted-foreground hover:text-foreground text-xs"
                            onclick={() => globalSettingsDialog.showSync()}
                        >
                            <IconCloud size={14} stroke={1.75} />
                            配置云同步
                        </Button>
                    </div>
                </div>
            </div>
        </div>
    {/if}
{/snippet}

{#snippet contentBody()}
    <AppShell {headerStart}>
        <SwapFade
            seq={viewKey}
            duration={SWAP_MS}
            class="flex min-h-0 flex-1 flex-col"
            itemClass="flex min-h-0 flex-1 flex-col"
        >
            {@render bankView()}
        </SwapFade>
    </AppShell>
{/snippet}

<SidebarUI.Provider
    open={uiStateStore.getGlobalState().sidebarOpen ?? false}
    onOpenChange={(next) =>
        uiStateStore.updateGlobalState({ sidebarOpen: next })}
>
    <Sidebar {source} />
    <SidebarUI.Inset>
        {@render contentBody()}
    </SidebarUI.Inset>
</SidebarUI.Provider>

<!-- 全局提示：整个应用只有这一份（挂在弹窗之外，所以不会被 Dialog 夹住） -->
<AlertToast />

<!--
    同步唯一会打断用户的地方：冲突裁决 / 正在做题时的云端覆盖确认。
    挂在应用级而不是某个视图里——同步可能在首页、设置面板或任何地方跑完。
    按需加载：绝大多数时候没有待处理提示，不必打进首屏主包。
-->
<LazyDialog
    open={syncPrompt !== null}
    onOpenChange={(open) => {
        if (!open) syncEngine.dismissPrompt();
    }}
    loader={syncPromptLoader}
    variant="compact"
    title={syncPromptMeta.title}
    description={syncPromptMeta.description}
>
    {#snippet children(SyncPromptDialog)}
        <SyncPromptDialog />
    {/snippet}
</LazyDialog>
