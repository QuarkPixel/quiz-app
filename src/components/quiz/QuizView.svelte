<script lang="ts" module>
    import { LazyComponent } from "@/lib/lazyComponent.svelte";
    import { toastStore } from "@/features/toast.svelte";

    const notifyPanelError = (message: string) => {
        toastStore.show("加载失败", message, "destructive");
    };

    const poolDrawerLoader = new LazyComponent<{
        open: boolean;
        onOpenChange?: (open: boolean) => void;
    }>(() => import("./PoolDrawer.svelte"), { onError: notifyPanelError });

    const quizSettingsLoader = new LazyComponent<{
        hash: string;
        bankName: string;
    }>(() => import("../settings/Settings.svelte"), {
        onError: notifyPanelError,
    });

    const quizOverviewLoader = new LazyComponent<{
        focusId?: string | null;
        onFocusHandled?: () => void;
    }>(() => import("@/components/overview/QuizOverview.svelte"), {
        onError: notifyPanelError,
    });
</script>

<script lang="ts">
    import FlashContainer from "./FlashContainer.svelte";
    import PoolPanel from "./PoolPanel.svelte";
    import ProgressBar from "./ProgressBar.svelte";
    import QuestionBody from "./QuestionBody.svelte";
    import QuestionMeta from "./QuestionMeta.svelte";
    import QuestionActions from "./QuestionActions.svelte";
    import ViewShell from "../layout/ViewShell.svelte";
    import ToolbarIconButton from "../layout/ToolbarIconButton.svelte";
    import LazyDialog from "../shared/LazyDialog.svelte";
    import BankIdFooter from "../settings/BankIdFooter.svelte";

    import IconBook2 from "@tabler/icons-svelte/icons/book-2";
    import IconStack2 from "@tabler/icons-svelte/icons/stack-2";
    import IconSettings from "@tabler/icons-svelte/icons/settings";

    import type { QuizBank } from "@/source/types";
    import { QuizSession } from "@/quiz/session/QuizSession.svelte";
    import { provideQuizSession } from "@/quiz/session/context";
    import { provideQuizUiActions } from "@/quiz/session/uiContext";
    import { createAppKeyboardHandler } from "@/features/appShortcuts";
    import { onMount, untrack } from "svelte";
    import { subscribeStoredStateWrite } from "@/store";
    import { activeWork } from "@/features/sync/activeWork.svelte";
    import { MediaQuery } from "svelte/reactivity";
    import { COMPACT_LAYOUT_QUERY } from "@/config";
    import { appSound } from "@/sound";

    /**
     * 刷题模式的装配层：只做「把哪几块放进 `ViewShell` 的哪个槽」。
     *
     * 版面（哪块固定、哪块滚、池子在哪）全在 `ViewShell` 里，题型相关的三块
     * （`QuestionMeta` / `QuestionBody` / `QuestionActions`）各自只负责自己那一行。
     * 这个文件以前是「模板 + 版面 + 交互」三合一大杂烩，两个模式各抄一份，
     * 于是记忆模式漏了遮罩、窄屏的池子高度算了两遍。
     */
    let { bank }: { bank: QuizBank } = $props();

    let flashContainer: FlashContainer;

    // session 在挂载前构造 —— 此时 flash/toast 还未 bind，回调里走 ?. 兜底。
    // bank 在外层用 {#key bank.hash} 控制重建，所以这里把 bank 当作不变量处理。
    // svelte-ignore state_referenced_locally
    const session = new QuizSession(bank, {
        flash: (tone) => flashContainer?.flash(tone),
        toast: (title, description, variant) =>
            toastStore.show(title, description, variant),
    });
    provideQuizSession(session);

    // 同一题库被原地编辑 / 重命名时，就地同步给当前会话
    $effect(() => {
        const next = bank;
        untrack(() => session.updateBank(next));
    });

    // 同步把盘上那份改写之后，会话要重读一次（理由同记忆模式，见
    // `subscribeStoredStateWrite` 与 `QuizSession.reloadFromStorage`）。
    // 顺便把自己登记成"当前正在看的题库"：同步写本地之前会问 `activeWork.isBusy`。
    onMount(() => {
        const leave = activeWork.enter(bank.hash);
        const off = subscribeStoredStateWrite((hash) => {
            if (hash === bank.hash) session.reloadFromStorage();
        });
        return () => {
            off();
            leave();
        };
    });

    // 屏上有没有未提交的作答 = 同步"要不要先问一句"的唯一依据。
    // 刚打开、还没作答时换一道题不会打断任何人，直接落地。
    $effect(() => {
        activeWork.setBusy(bank.hash, session.hasWorkInProgress);
    });

    type OverviewModalState =
        | { kind: "closed" }
        | { kind: "open" }
        | { kind: "jump"; focusId: string | null };

    // dialog 开关：纯 UI 状态，留在容器局部
    let overviewModal = $state<OverviewModalState>({ kind: "closed" });
    let showSettings = $state(false);
    const showReview = $derived(overviewModal.kind !== "closed");
    const reviewFocusId = $derived(
        overviewModal.kind === "jump" ? overviewModal.focusId : null,
    );
    const reviewOpenedByJump = $derived(overviewModal.kind === "jump");

    function setReviewOpen(next: boolean): void {
        if (!next) {
            overviewModal = { kind: "closed" };
        } else if (overviewModal.kind === "closed") {
            overviewModal = { kind: "open" };
        }
    }

    function openReviewAt(id: string): void {
        overviewModal = { kind: "jump", focusId: id };
    }

    function clearReviewFocus(): void {
        if (overviewModal.kind === "jump") {
            overviewModal = { kind: "jump", focusId: null };
        }
    }

    const uiActions = {
        openReview: () => setReviewOpen(true),
        openReviewAt,
        toggleReview: () => setReviewOpen(!showReview),
        toggleSettings: () => {
            showSettings = !showSettings;
        },
    };

    provideQuizUiActions(uiActions);

    // ── 活动池的两种摆法（宽屏持久化偏好，窄屏瞬态抽屉） ──────────────────
    //
    //  宽版面 → `ViewShell` 右边那一列（宽度 0 ↔ 280px），读持久化偏好 `ui.showPool`
    //  窄版面 → 底部抽屉 `PoolDrawer`，纯瞬态 `poolDrawerOpen`（默认关，仅主动点击打开）
    //
    // 两者解耦：窄屏下抽屉是模态遮挡层，不该在切题库、导入备份或宽→窄缩窗时自动弹出；
    // 宽屏下则继续记住用户的侧栏展开偏好，不会被临时缩窄窗口抹掉。
    // 断点用同一个 `COMPACT_LAYOUT_QUERY`，与 `ViewShell` 内部那个 `MediaQuery` 同源。
    const compact = new MediaQuery(COMPACT_LAYOUT_QUERY);
    let poolDrawerOpen = $state(false);

    function setPoolDrawerOpen(next: boolean): void {
        if (poolDrawerOpen === next) return;
        poolDrawerOpen = next;
        appSound.play(next ? "pool-expand" : "pool-collapse");
    }

    $effect(() => {
        if (compact.current) {
            void poolDrawerLoader.load();
        } else {
            poolDrawerOpen = false;
        }
    });

    const handleKeydown = createAppKeyboardHandler(session, {
        toggleReview: uiActions.toggleReview,
        toggleSettings: uiActions.toggleSettings,
        togglePool: () => {
            if (compact.current) setPoolDrawerOpen(!poolDrawerOpen);
            else session.togglePool();
        },
    });

    session.initialize();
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
            expanded={showSettings}
            onclick={uiActions.toggleSettings}
            onPrefetch={() => void quizSettingsLoader.load()}
        />

        <ToolbarIconButton
            icon={IconBook2}
            label="总览"
            shortcut="toggleReview"
            rotateClass="hover:rotate-[10deg]"
            expanded={showReview}
            onclick={uiActions.toggleReview}
            onPrefetch={() => void quizOverviewLoader.load()}
        />
    </div>
{/snippet}

{#snippet rightControls()}
    {#if compact.current}
        <!--
            窄版面：这是一颗**打开**按钮，不是开关。抽屉有自己的关闭途径
            （下滑 / 点遮罩 / Esc），所以不需要 `pressed` 去表达状态——
            而且它开着的时候本来就被抽屉盖住了，压暗 / 变深都看不见。
        -->
        <ToolbarIconButton
            icon={IconStack2}
            label="查看活动池"
            tooltip="查看活动池"
            shortcut="togglePool"
            rotateClass="hover:-rotate-[8deg]"
            onclick={() => setPoolDrawerOpen(true)}
        />
    {:else}
        <ToolbarIconButton
            icon={IconStack2}
            label="查看活动池"
            tooltip="{session.appState.ui.showPool ? '收起' : '展开'}活动池"
            shortcut="togglePool"
            rotateClass="hover:-rotate-[8deg]"
            pressed={session.appState.ui.showPool}
            onclick={() => session.togglePool()}
        />
    {/if}
{/snippet}

{#snippet header()}
    <QuestionMeta />
{/snippet}

{#snippet actions()}
    <QuestionActions />
{/snippet}

{#snippet progress()}
    <ProgressBar
        stats={session.stats}
        learningSegments={session.learningSegments}
        focused={session.appState.ui.progressFocused}
        onToggleFocus={() => session.toggleProgressFocus()}
    />
{/snippet}

{#snippet pool()}
    <PoolPanel />
{/snippet}

<ViewShell
    {header}
    {actions}
    {progress}
    aside={pool}
    asideOpen={session.appState.ui.showPool}
    left={leftControls}
    right={rightControls}
    scrollTopButton
>
    <QuestionBody />
</ViewShell>

<!--
    窄版面的池子：底部抽屉。与 `ViewShell` 里那一列**互斥**（同一个 `compact` 判据），
    所以任何时刻只有一份池子的 DOM。开合状态使用局部瞬态 `poolDrawerOpen`，不读写
    `ui.showPool`，避免切题库、缩窗或导入备份时自动弹出打断做题。
-->
{#if compact.current && poolDrawerLoader.current}
    {@const PoolDrawer = poolDrawerLoader.current}
    <PoolDrawer
        open={poolDrawerOpen}
        onOpenChange={setPoolDrawerOpen}
    />
{/if}

<LazyDialog
    bind:open={showSettings}
    loader={quizSettingsLoader}
    title="当前题库设置"
>
    {#snippet children(Settings)}
        <Settings hash={bank.hash} bankName={bank.name} />
    {/snippet}
    {#snippet footer()}
        <BankIdFooter {bank} />
    {/snippet}
</LazyDialog>

<LazyDialog
    open={showReview}
    onOpenChange={setReviewOpen}
    loader={quizOverviewLoader}
    variant="wide"
    title="总览"
    skipOpenSound={() => reviewOpenedByJump}
>
    {#snippet headerExtra()}
        <span class="text-foreground/40 font-mono text-xs">
            {bank.hash}
        </span>
    {/snippet}
    {#snippet children(QuizOverview)}
        <QuizOverview
            focusId={reviewFocusId}
            onFocusHandled={clearReviewFocus}
        />
    {/snippet}
</LazyDialog>
