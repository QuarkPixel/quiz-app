<script lang="ts" module>
    import type { Snippet } from "svelte";
    import { LazyComponent } from "@/lib/lazyComponent.svelte";
    import { toastStore } from "@/features/toast.svelte";

    const notifyPanelError = (message: string) => {
        toastStore.show("加载失败", message, "destructive");
    };

    const poolDrawerLoader = new LazyComponent<{
        open: boolean;
        title?: string;
        onOpenChange?: (open: boolean) => void;
        children: Snippet<[{ viewport: HTMLElement | null }]>;
    }>(() => import("../shared/PoolDrawer.svelte"), {
        onError: notifyPanelError,
    });

    const memorySettingsLoader = new LazyComponent<{
        bankId: string;
        bankName: string;
    }>(() => import("../settings/MemorySettings.svelte"), {
        onError: notifyPanelError,
    });

    const memoryOverviewLoader = new LazyComponent<{
        focusId?: string | null;
        focusExpand?: boolean;
        onFocusHandled?: () => void;
    }>(() => import("@/components/overview/MemoryOverview.svelte"), {
        onError: notifyPanelError,
    });
</script>

<script lang="ts">
    import type { MemoryBank } from "@/source/types";
    import { onMount, untrack } from "svelte";
    import { subscribeStoredStateWrite } from "@/store";
    import { activeWork } from "@/features/sync/activeWork.svelte";
    import { MemorySession } from "@/features/memory/MemorySession.svelte";
    import { provideMemorySession } from "@/features/memory/context";
    import FlashContainer from "../quiz/FlashContainer.svelte";
    import MemoryHome from "./MemoryHome.svelte";
    import MemoryQuestionBody from "./MemoryQuestionBody.svelte";
    import MemoryQuestionMeta from "./MemoryQuestionMeta.svelte";
    import MemoryQuestionActions from "./MemoryQuestionActions.svelte";
    import MemoryRoundActions from "./MemoryRoundActions.svelte";
    import MemoryProgressBar from "./MemoryProgressBar.svelte";
    import MemoryPoolPanel from "./MemoryPoolPanel.svelte";
    import ViewShell from "../layout/ViewShell.svelte";
    import SwapFade from "../shared/SwapFade.svelte";
    import LazyDialog from "../shared/LazyDialog.svelte";
    import IdLabel from "../shared/IdLabel.svelte";
    import BankIdFooter from "../settings/BankIdFooter.svelte";
    import { swapIn } from "@/lib/transitions/swap";
    import ToolbarIconButton from "../layout/ToolbarIconButton.svelte";
    import { COMPACT_LAYOUT_QUERY, SWAP_MS } from "@/config";
    import { MediaQuery } from "svelte/reactivity";
    import { appSound } from "@/sound";
    import { prefersReducedMotion } from "$lib/utils";
    import IconSettings from "@tabler/icons-svelte/icons/settings";
    import IconBook2 from "@tabler/icons-svelte/icons/book-2";
    import IconStack2 from "@tabler/icons-svelte/icons/stack-2";
    import { createAppKeyboardHandler } from "@/features/appShortcuts";
    import { ViewModalController } from "@/features/viewModal.svelte";
    import { useRouter } from "@/features/routing/context";

    /**
     * 记忆模式的装配层：版面与 `QuizView` **完全同构**（同一个 `ViewShell`，
     * 同样三块固定 + 一块滚动），差别只在内容：
     *
     *   固定顶栏  → 本轮操作（退出 / 结束本轮）+ 题号那一行
     *   滚动区    → 题干 + 答案卡片（没有进行中的一轮时是首页）
     *   固定底栏  → 忘记 / 模糊 / 知道（或降级入口）+ 本轮进度条
     *   工具栏    → 设置 / 总览（没有活动池）
     *
     * 记忆模式当初就是因为「照着刷题模式抄一份」而漏掉遮罩、漏掉键盘表里的一堆键，
     * 所以这里凡是共性的东西一律走共享组件，这个文件只做装配与路由。
     */
    let { bank }: { bank: MemoryBank } = $props();

    let flashContainer: FlashContainer;

    // bank 在外层用 {#key bank.hash} 控制重建，这里把它当作不变量处理。
    // svelte-ignore state_referenced_locally
    // session 在挂载前构造 —— 此时 flash/toast 还未 bind，回调里走 ?. 兜底
    const session = new MemorySession(bank, {
        flash: (tone) => flashContainer?.flash(tone),
        toast: (title, description, variant) =>
            toastStore.show(title, description, variant),
    });
    provideMemorySession(session);

    // 同一题库被原地编辑 / 重命名时，就地同步给当前会话
    $effect(() => {
        const next = bank;
        untrack(() => session.updateBank(next));
    });

    /**
     * 同步把**这个题库**的状态写进 localStorage 之后，会话要重读一次。
     *
     * 不重读的后果就是线上那条：手机上复习到 1 / 10，电脑同步成功、盘上也已经是
     * 1 / 10，但屏上还是构造时那份「今天没开过复习」→ 点「复习」按旧快照新建
     * 一轮（今天到期 9 道）→ 0 / 9，还顺手把 1 / 10 覆盖回盘上。
     *
     * 这条通知让内存跟上盘上，不依赖任何"整页刷新"（那条路已经删了，见
     * `@/lib/storageBus`）。顺便把自己登记成"当前正在看的题库"，同步在写本地
     * 之前会问 `activeWork.isBusy`。
     */
    onMount(() => {
        const leave = activeWork.enter(bank.id);
        const off = subscribeStoredStateWrite((bankId) => {
            if (bankId === bank.id) session.reloadFromStorage();
        });
        return () => {
            off();
            leave();
        };
    });

    // 屏上有没有"已经投入过"的东西 = 同步"要不要先问一句"的唯一依据。
    // 首页（idle）换一份进度不会打断任何东西，直接落地。
    $effect(() => {
        activeWork.setBusy(bank.id, session.hasWorkInProgress);
    });

    // 会话时钟：每分钟让 `session.now` 重新求值一次。
    // 页面一直开着跨过凌晨 5 点时，首页的「今日待复习 / 今天学过」、
    // 总览里的「今天 / 明天复习」不能停在昨天。
    $effect(() => {
        const timer = setInterval(() => session.refreshClock(), 60_000);
        return () => clearInterval(timer);
    });

    /**
     * 子路径 ←→ 会话，两个方向都在下面两个 `$effect` 里。
     *
     * 这一层是「刷新之后别把我踢回首页」的全部实现：`/learn`、`/review` 落在 URL 上，
     * 刷新回来 `syncModeToSession()` 照着它把会话重新开起来（学到一半的一轮、
     * 今天复习了几道都落盘了，见 `MemorySession` 的两条流）。
     */
    const router = useRouter();

    // svelte-ignore state_referenced_locally
    const modal = new ViewModalController(bank.id);

    // 全局设置打开时收起视图内面板，避免两层弹窗叠在一起
    $effect(() => {
        modal.syncWithGlobalSettings();
    });

    const inSession = $derived(session.run !== "idle");

    // ── 活动池的两种摆法（与刷题模式同构：宽屏持久化偏好，窄屏瞬态抽屉） ──
    const compact = new MediaQuery(COMPACT_LAYOUT_QUERY);
    let poolDrawerOpen = $state(false);

    function setPoolDrawerOpen(next: boolean): void {
        if (poolDrawerOpen === next) return;
        poolDrawerOpen = next;
        appSound.play(next ? "pool-expand" : "pool-collapse");
    }

    $effect(() => {
        if (compact.current && inSession) {
            void poolDrawerLoader.load();
        } else {
            poolDrawerOpen = false;
        }
    });

    function openPoolQuestion(id: string, mastered: boolean): void {
        setPoolDrawerOpen(false);
        modal.openOverviewAt(id, { expand: mastered });
    }

    const handleKeydown = createAppKeyboardHandler(session, {
        toggleReview: () => modal.toggleOverview(),
        toggleSettings: () => modal.toggleSettings(),
        togglePool: () => {
            if (!inSession) return;
            if (compact.current) setPoolDrawerOpen(!poolDrawerOpen);
            else session.togglePool();
        },
    });

    // ── 子路径 ←→ 会话 ─────────────────────────────────────────────────

    /**
     * 会话 → URL。
     *
     * 会话自己开始（首页那颗按钮）会走到这里；会话自己结束（学完一轮 / Esc）由
     * `if (previousRun !== "idle" && mode !== "home")` 那一支收尾。
     *
     * **反过来「URL 写着 /learn 但会话还没开起来」时绝不能在这里纠正**：应用打开的
     * 那一刻会话必然是 `idle`，而下面那个 effect 还要照着 URL 把它开起来。
     * 早期版本无条件写 `run → mode`，于是挂载顺序一换就把 `/learn` 冲成首页，
     * 「刷新后继续学」整个失效（`tests/memoryRouting.test.ts` 钉住了这一条）。
     */
    let previousRun = session.run;
    $effect(() => {
        if (router.activeBank !== bank.id) return;
        const mode = untrack(() => router.mode);
        if (session.run === "idle") {
            // 会话已经收尾，URL 还停在子路径上 → 跟回首页
            if (previousRun !== "idle" && mode !== "home") router.setMode("home");
            previousRun = "idle";
            return;
        }
        const wanted = session.run === "learning" ? "learn" : "review";
        previousRun = session.run;
        if (mode !== wanted) router.setMode(wanted);
    });

    /**
     * URL → 会话：刷新 / 从别处打开 `/learn`、`/review` 时把会话重新开起来。
     *
     * 只认**这一轮还在不在**，不认「URL 是刚变的还是刷新前就在」：
     *   - `/learn`：学到一半的一轮（池子里还有卡）→ `startLearning()` 接着学；
     *     没有半轮可续（池子被「结束本轮」清空了）→ 回首页，而不是硬开一轮新的；
     *   - `/review`：`startReview()` 自己会把今天到期 + 还没补完连对的那批重新排上，
     *     今天没有要复习的就什么都不做 → 回首页（它会自己弹一句「今天没有需要复习的题目」）。
     *
     * `session.run` 用 `untrack` 读：这个 effect 只该在**路由变化**时动会话，
     * 否则会话自然收尾（`run` 由 learning 变回 idle）的那一刻会被它当成
     * 「URL 还写着 /learn」又开一轮。
     */
    $effect(() => {
        if (router.activeBank !== bank.id) return;
        const mode = router.mode;
        const run = untrack(() => session.run);

        switch (mode) {
            case "home":
                if (run !== "idle") session.exitSession({ silent: true });
                return;
            case "learn":
                if (run === "learning") return;
                if (run !== "idle") session.exitSession({ silent: true });
                if (session.hasOngoingRound) session.startLearning({ silent: true });
                if (session.run === "idle") router.setMode("home");
                return;
            case "review":
                if (run === "reviewing") return;
                if (run !== "idle") session.exitSession({ silent: true });
                session.startReview({ silent: true });
                if (session.run === "idle") router.setMode("home");
                return;
        }
    });

    /** 底部那几行的进场时长（和换屏同一个值，`SwapFade` 内部也是这个口径） */
    const swapMs = $derived(prefersReducedMotion ? 0 : SWAP_MS);
</script>

<svelte:window onkeydown={handleKeydown} />
<FlashContainer bind:this={flashContainer} />

{#snippet leftControls()}
    <div class="flex items-center gap-1">
        <ToolbarIconButton
            icon={IconSettings}
            label="当前题库设置"
            shortcut="toggleSettings"
            rotateClass="hover:rotate-[30deg]"
            expanded={modal.showSettings}
            onclick={() => modal.toggleSettings()}
            onPrefetch={() => void memorySettingsLoader.load()}
        />

        <ToolbarIconButton
            icon={IconBook2}
            label="总览"
            shortcut="toggleReview"
            rotateClass="hover:rotate-[10deg]"
            expanded={modal.showOverview}
            onclick={() => modal.toggleOverview()}
            onPrefetch={() => void memoryOverviewLoader.load()}
        />
    </div>
{/snippet}

{#snippet headerSlot()}
    <!-- 本轮操作是「会话级」的：没有进行中的一轮就没有它（首页那两行按钮自己说话） -->
    {#if inSession}
        <div in:swapIn={{ duration: swapMs }}>
            <MemoryRoundActions />
            <MemoryQuestionMeta onJump={(id) => modal.openOverviewAt(id)} />
        </div>
    {/if}
{/snippet}

{#snippet actionsSlot()}
    {#if inSession}
        <div in:swapIn={{ duration: swapMs }}>
            <MemoryQuestionActions />
        </div>
    {/if}
{/snippet}

{#snippet progressSlot()}
    {#if session.run === "learning"}
        {@const progress = session.learningRoundProgress}
        <!-- 本轮学习进度：左边已掌握数，中间「3/5」，右边目标数；已见过未掌握显示中间色带 -->
        <div in:swapIn={{ duration: swapMs }}>
            <MemoryProgressBar
                done={progress.done}
                learning={progress.seen}
                learningSegments={progress.segments}
                total={progress.total}
                label="{progress.done}/{progress.total}"
                ariaLabel="本轮学习进度"
            />
        </div>
    {:else if session.run === "reviewing"}
        {@const progress = session.reviewRoundProgress}
        <!-- 复习进度：首次即过直接变绿，模糊/忘记进入中间色带 -->
        <div in:swapIn={{ duration: swapMs }}>
            <MemoryProgressBar
                done={progress.done}
                learning={progress.seen}
                learningSegments={progress.segments}
                total={progress.total}
                ariaLabel="本轮复习进度"
            />
        </div>
    {/if}
{/snippet}

<!--
    **`ViewShell` 不参与换屏过渡，只有滚动区里那层内容参与。**

    以前是把整个 `ViewShell` 塞进 `SwapFade`：首页 ↔ 学习 / 复习切换时，连底部工具栏
    （设置 / 总览）也跟着缩放淡出。可它在动画前后是同一个东西、同一个位置，只是被
    两层各画了一遍（一层 95%、一层 100%），看着就是「图标抖了一下」——纯属自找的
    怪异。所以现在外壳常驻、只有内容层换。

    另外三行（题号行 / 操作条 / 进度条）确实只在会话里有，所以它们各自带一个
    `in:swapIn` 淡入；**只写 `in` 不写 `out`**：退场时如果让它们淡出，这两百毫秒里
    它们还占着高度，等淡完一收，刚居中的首页内容又得跳一下——不如干脆利落地消失。
-->
{#snippet rightControls()}
    {#if inSession}
        <div in:swapIn={{ duration: swapMs }}>
            {#if compact.current}
                <ToolbarIconButton
                    icon={IconStack2}
                    label="查看本轮题目"
                    tooltip="查看本轮题目"
                    shortcut="togglePool"
                    rotateClass="hover:-rotate-[8deg]"
                    onclick={() => setPoolDrawerOpen(true)}
                />
            {:else}
                <ToolbarIconButton
                    icon={IconStack2}
                    label="查看本轮题目"
                    tooltip="{session.appState.ui.showPool ? '收起' : '展开'}本轮题目"
                    shortcut="togglePool"
                    rotateClass="hover:-rotate-[8deg]"
                    pressed={session.appState.ui.showPool}
                    onclick={() => session.togglePool()}
                />
            {/if}
        </div>
    {/if}
{/snippet}

{#snippet poolSlot()}
    {#if inSession}
        <MemoryPoolPanel
            visible={!compact.current && session.appState.ui.showPool}
            onSelectQuestion={openPoolQuestion}
        />
    {/if}
{/snippet}

<ViewShell
    header={headerSlot}
    actions={actionsSlot}
    progress={progressSlot}
    aside={poolSlot}
    asideOpen={inSession && session.appState.ui.showPool}
    left={leftControls}
    right={rightControls}
>
    <SwapFade
        seq={inSession}
        class="flex min-h-0 flex-1 flex-col"
        itemClass="flex min-h-0 flex-1 flex-col"
    >
        {#if inSession}
            <MemoryQuestionBody />
        {:else}
            <div class="my-auto w-full">
                <MemoryHome
                    name={bank.name}
                    onJump={(id) => modal.openOverviewAt(id)}
                />
            </div>
        {/if}
    </SwapFade>
</ViewShell>

{#if compact.current && inSession && poolDrawerLoader.current}
    {@const PoolDrawer = poolDrawerLoader.current}
    <PoolDrawer
        open={poolDrawerOpen}
        title="本轮题目"
        onOpenChange={setPoolDrawerOpen}
    >
        {#snippet children({ viewport })}
            <MemoryPoolPanel
                visible={poolDrawerOpen}
                externalViewport={viewport}
                onSelectQuestion={openPoolQuestion}
            />
        {/snippet}
    </PoolDrawer>
{/if}

<LazyDialog
    open={modal.showSettings}
    onOpenChange={(next) => modal.setSettingsOpen(next)}
    loader={memorySettingsLoader}
    shortcutId="toggleSettings"
    title="当前题库设置"
    skipCloseSound={modal.skipSettingsCloseSound}
>
    {#snippet children(MemorySettings)}
        <MemorySettings bankId={bank.id} bankName={bank.name} />
    {/snippet}
    {#snippet footer()}
        <BankIdFooter {bank} />
    {/snippet}
</LazyDialog>

<LazyDialog
    open={modal.showOverview}
    onOpenChange={(next) => modal.setOverviewOpen(next)}
    loader={memoryOverviewLoader}
    shortcutId="toggleReview"
    variant="wide"
    title="总览"
    skipOpenSound={() => modal.overviewOpenedByJump}
    skipCloseSound={modal.skipOverviewCloseSound}
>
    {#snippet headerExtra()}
        <IdLabel label="ID" value={bank.id} />
    {/snippet}
    {#snippet children(MemoryOverview)}
        <MemoryOverview
            focusId={modal.overviewFocusId}
            focusExpand={modal.overviewFocusExpand}
            onFocusHandled={() => modal.clearOverviewFocus()}
        />
    {/snippet}
</LazyDialog>
