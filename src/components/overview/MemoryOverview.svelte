<script lang="ts" module>
    import type { ComponentProps } from "svelte";
    import { LazyComponent } from "$lib/lazyComponent.svelte";
    import { toastStore } from "@/features/toast.svelte";
    import type BankVersionImportDialogType from "./BankVersionImportDialog.svelte";

    const bankVersionImportDialogLoader = new LazyComponent<
        ComponentProps<typeof BankVersionImportDialogType>
    >(() => import("./BankVersionImportDialog.svelte"), {
        onError: (message) => toastStore.show("加载失败", message, "destructive"),
    });
</script>

<script lang="ts">
    import { onDestroy, untrack } from "svelte";
    import { useMemorySession } from "@/features/memory/context";
    import { studyDay } from "@/features/memory/algorithm";
    import {
        createMemoryFilterState,
        createMemorySortState,
        describeMemoryScope,
        matchesMemoryFilter,
        sortMemoryRows,
        type MemoryFilterState,
        type MemoryLearningStatus,
        type MemorySortKey,
        type MemorySortState,
    } from "@/features/memory/filters";
    import { useQuizSource } from "@/source/context";
    import {
        deserializeMemoryFilter,
        serializeMemoryFilter,
        uiStateStore,
    } from "@/features/uiState/uiStateStore";
    import { exportFilteredAsNewBank } from "@/features/overview/exportBank";
    import {
        applyBankVersionImport,
        type BankVersionAnalysis,
    } from "@/features/overview/bankVersionImport";
    import {
        deleteOverviewQuestion,
        deleteOverviewQuestions,
        saveOverviewQuestion,
    } from "@/features/overview/questionMutations";
    import { loadStoredState } from "@/store";
    import { OverviewSelection } from "@/features/overview/useOverviewSelection.svelte";
    import { Button } from "$lib/components/ui/button";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
    import IconPencil from "@tabler/icons-svelte/icons/pencil";
    import IconTrash from "@tabler/icons-svelte/icons/trash";
    import type {
        FilterGroupDef,
        OverviewPanelMode,
        SortGroupDef,
    } from "@/components/shared/FilterBar.svelte";
    import type { QuestionGroup } from "./list/types";
    import type { MemoryQuestion, Question } from "@/types";
    import QuestionPreview from "@/components/quiz/QuestionPreview.svelte";
    import CopyQuestionButton from "@/components/quiz/CopyQuestionButton.svelte";
    import { QuestionCopyStatusStore } from "@/components/quiz/useQuestionCopyStatus.svelte";
    import MemoryMasteryButton from "@/components/memory/MemoryMasteryButton.svelte";
    import MemoryOverviewCards from "@/components/overview/MemoryOverviewCards.svelte";
    import OverviewLayout from "./OverviewLayout.svelte";
    import QuestionEditorDialog from "./QuestionEditorDialog.svelte";
    import { OverviewFocusController } from "./useOverviewFocus.svelte";

    /**
     * 记忆模式的总览：只准备数据 + 画每一行。
     *
     * 与 `QuizOverview.svelte` 是同一个外壳的两个调用方——版面、卡片、筛选栏、
     * 虚拟列表全部共享。记忆模式的差别只有三处：
     *   - 筛选口径（学习进度 / 复习进度，见 `features/memory/filters.ts`）
     *   - 每一行是「题干 + 复制 + 状态（可点两下标熟）+ 题号」，没有连对圆点
     *   - 列表不带题型分组头（只有一种题型）
     */
    interface Props {
        /**
         * 打开后直接跳到这张卡（首页热力图 / 活动池点击走这里）。
         * `null` = 没有待处理的跳转。
         */
        focusId?: string | null;
        /**
         * 跳转后是否展开该卡答案；省略时沿用默认防剧透规则
         * （当前未揭晓答案的题收起，其余展开）。
         */
        focusExpand?: boolean;
        /** 跳转已经交给列表，调用方可以把 `focusId` 清掉。 */
        onFocusHandled?: () => void;
    }

    let { focusId = null, focusExpand, onFocusHandled }: Props = $props();

    const session = useMemorySession();
    const source = useQuizSource();

    type EditorModalState =
        | { kind: "closed" }
        | { kind: "create" }
        | { kind: "edit"; question: MemoryQuestion };

    const initialUi = uiStateStore.getBankState(session.bank.id);
    let filter = $state<MemoryFilterState>(
        initialUi.memoryOverviewFilter
            ? deserializeMemoryFilter(initialUi.memoryOverviewFilter)
            : createMemoryFilterState(),
    );
    let sort = $state<MemorySortState>(
        initialUi.memoryOverviewSort ?? createMemorySortState(),
    );
    let panelMode = $state<OverviewPanelMode>(
        initialUi.overviewFilterOpen ? "filter" : "none",
    );
    const manageOpen = $derived(panelMode === "manage");
    let versionImportOpen = $state(false);
    const versionImportState = $derived.by(() => {
        void versionImportOpen;
        return loadStoredState(session.bank.id);
    });
    const selection = new OverviewSelection<MemoryQuestion>();
    let searchTerm = $state(initialUi.overviewSearch ?? "");

    const focus = new OverviewFocusController({
        onBeforeJump: () => {
            searchTerm = "";
            filter = createMemoryFilterState();
        },
        isCurrentUnanswered: (id) =>
            session.currentQuestion?.id === id && !session.showResult,
    });
    onDestroy(() => focus.destroy());

    $effect(() => {
        uiStateStore.updateBankState(session.bank.id, {
            overviewSearch: searchTerm,
            overviewFilterOpen: panelMode === "filter",
            memoryOverviewFilter: serializeMemoryFilter(filter),
            memoryOverviewSort: sort,
        });
    });
    let editorModal = $state<EditorModalState>({ kind: "closed" });

    // 收起管理面板时同步清空勾选；筛选或题库变更收窄可见集合时裁掉不可见/已失效 ID
    $effect(() => {
        if (!manageOpen) {
            selection.clear();
            return;
        }
        selection.prune(visibleQuestions.map((q) => q.id));
    });

    const copy = new QuestionCopyStatusStore(session);

    // 必须用 session.now：它带调试的「时间修改」偏移，
    // 否则调试里加一天之后「N 天后复习」不会变。
    // 用 studyDay 而不是 startOfDay：一天从凌晨 5 点开始算。
    const today = $derived(studyDay(session.now));
    const schedule = $derived(session.schedule);

    const activeLearningIds = $derived(session.activeLearningIds);

    const rows = $derived.by(() =>
        session.questions.map((question) => ({
            question,
            item: session.progress[question.id],
            inActiveRound: activeLearningIds.has(question.id),
        })),
    );

    const filteredRows = $derived(
        sortMemoryRows(
            rows.filter((row) =>
                matchesMemoryFilter({
                    filter,
                    searchTerm,
                    item: row.item,
                    inActiveRound: row.inActiveRound,
                    id: row.question.id,
                    question: row.question.question,
                    answer: row.question.answer as string,
                }),
            ),
            sort,
            schedule,
        ),
    );

    /**
     * 虚拟列表的输入。记忆模式只有一种题型，所以最多一组；列表也不画分组头。
     * 结果为空时给空数组——列表据此显示「没有卡片」，而不是一片空白。
     */
    const grouped = $derived<QuestionGroup[]>(
        filteredRows.length === 0
            ? []
            : [
                  {
                      type: "memory",
                      items: filteredRows.map((row) => ({
                          question: row.question,
                      })),
                  },
              ],
    );

    /** 是否收窄了卡片范围：导出按钮只在收窄后才有意义（与刷题模式同一判定） */
    const defaultSort = createMemorySortState();
    const scopeApplied = $derived(
        filteredRows.length < session.questions.length ||
            sort.key !== defaultSort.key ||
            sort.direction !== defaultSort.direction,
    );

    const filterGroups = $derived<FilterGroupDef[]>([
        {
            label: "筛选方式",
            values: [...filter.learning],
            onChange: (values) =>
                (filter = {
                    ...filter,
                    learning: new Set(values as MemoryLearningStatus[]),
                }),
            items: [
                { value: "mastered", label: "已掌握" },
                { value: "reviewing", label: "复习中" },
                { value: "learning", label: "学习中" },
                { value: "unlearned", label: "未学习" },
            ],
        },
    ]);

    const sortGroup = $derived<SortGroupDef>({
        label: "排序方式",
        value: sort.key,
        direction: sort.direction,
        onChange: (value) => {
            sort = { ...sort, key: value as MemorySortKey };
        },
        onToggleDirection: () => {
            sort = {
                ...sort,
                direction: sort.direction === "asc" ? "desc" : "asc",
            };
        },
        items: [
            { value: "id", label: "题号" },
            { value: "nextDue", label: "下次复习" },
            { value: "mastery", label: "掌握程度" },
        ],
    });

    /**
     * 首页热力图点了一格：先把总览打开，再把那张卡滚到眼前。
     * `onFocusHandled` 立刻把父层的 `focusId` 清掉，由 `focus` 控制器走完清筛选与定位。
     */
    $effect(() => {
        const id = focusId;
        if (id === null) return;
        const expand = focusExpand;
        void focus.jumpTo(id, expand !== undefined ? { expand } : undefined);
        onFocusHandled?.();
    });

    /**
     * 把当前筛选结果另存为一份新的记忆题库。
     *
     * 只写 `mode` 与 `questions`，不带 `state`——另存出来的是一份纯题目集合，
     * 不继承原题库的进度。题库名带上筛选描述，方便在侧边栏一眼看出是哪一批卡。
     */
    const visibleQuestions = $derived(filteredRows.map((row) => row.question));
    const selectedVisibleQuestions = $derived(
        selection.selectedFrom(visibleQuestions),
    );
    const selectedCount = $derived(selectedVisibleQuestions.length);
    const allSelected = $derived(selection.allSelected(visibleQuestions));

    function toggleSelectCard(id: string): void {
        selection.toggle(id);
    }

    function toggleSelectAll(): void {
        selection.toggleAll(visibleQuestions);
    }

    async function exportAsNewBank(): Promise<void> {
        if (selectedVisibleQuestions.length === 0) return;
        await exportFilteredAsNewBank({
            source,
            bankName: session.bank.name,
            mode: session.bank.mode,
            description: describeMemoryScope(filter, searchTerm),
            questions: selectedVisibleQuestions,
        });
    }

    function batchMasterCards(): void {
        const ids = selectedVisibleQuestions.map((q) => q.id);
        if (ids.length === 0) return;
        session.masterQuestions(ids);
        selection.clear();
    }

    function batchUnmasterCards(): void {
        const ids = selectedVisibleQuestions.map((q) => q.id);
        if (ids.length === 0) return;
        session.unmasterQuestions(ids);
        selection.clear();
    }

    function batchDeleteCards(): void {
        const ids = selectedVisibleQuestions.map((q) => q.id);
        if (ids.length === 0) return;
        const error = deleteOverviewQuestions({
            source,
            bankId: session.bank.id,
            questions: session.questions,
            ids,
            noun: "卡片",
        });
        if (error === null) {
            focus.prune(ids);
            selection.clear();
        }
    }

    function saveCard(originalId: string | null, next: Question): string | null {
        const error = saveOverviewQuestion({
            source,
            bankId: session.bank.id,
            questions: session.questions,
            originalId,
            next: next as MemoryQuestion,
            noun: "卡片",
        });
        if (error === null && originalId !== null && originalId !== next.id) {
            selection.replaceId(originalId, next.id);
        }
        return error;
    }

    function deleteCard(id: string): string | null {
        const error = deleteOverviewQuestion({
            source,
            bankId: session.bank.id,
            questions: session.questions,
            id,
            noun: "卡片",
        });
        if (error === null) {
            focus.prune([id]);
            selection.remove(id);
        }
        return error;
    }

    async function importNewVersion(
        analysis: Extract<BankVersionAnalysis, { ok: true }>,
        options: { backupOriginal: boolean },
    ): Promise<string | null> {
        const error = await applyBankVersionImport({
            source,
            bankId: session.bank.id,
            analysis,
            noun: "卡片",
            backupOriginal: options.backupOriginal,
        });
        if (error === null) {
            focus.reset();
            selection.clear();
        }
        return error;
    }
    $effect(() => {
        if (versionImportOpen) {
            untrack(() => void bankVersionImportDialogLoader.load());
        }
    });
</script>

<OverviewLayout
    filter={{
        subject: "展示卡片",
        searchTerm,
        onSearchChange: (value) => (searchTerm = value),
        searchPlaceholder: "搜索 编号、题干、答案",
        searchLabel: "搜索卡片",
        groups: filterGroups,
        sort: sortGroup,
        scopeApplied,
        panelMode,
        onPanelModeChange: (next) => (panelMode = next),
        manageLabel: "管理卡片",
        selectedCount,
        allSelected,
        onToggleSelectAll: toggleSelectAll,
        onClearSelection: () => selection.clear(),
        onCreate: () => (editorModal = { kind: "create" }),
        createLabel: "添加卡片",
        onBatchEdit: () => (versionImportOpen = true),
        onExport: exportAsNewBank,
        onBatchMaster: batchMasterCards,
        onBatchUnmaster: batchUnmasterCards,
        onBatchDelete: batchDeleteCards,
        resultCount: filteredRows.length,
    }}
    list={{
        groups: grouped,
        expandedIds: focus.expandedIds,
        withHeaders: false,
        jumpTarget: focus.jumpTargetId,
        onJumpHandled: focus.onJumpHandled,
        highlightId: focus.highlightedId,
        emptyText: "当前筛选条件下没有卡片",
    }}
>
    <!-- 顶部那一排卡片：两张统计卡 + 热力图，都在同一个文件里（与首页共用） -->
    {#snippet cards()}
        <MemoryOverviewCards onJump={(id) => void focus.jumpTo(id)} />
    {/snippet}

    {#snippet row({ question, highlight })}
        {@const item = session.progress[question.id]}
        {@const memoryQuestion = question as MemoryQuestion}
        <!-- data-review-question-id 标记卡片行身份（便于定位与测试断言） -->
        <QuestionPreview
            question={memoryQuestion}
            selectable={manageOpen}
            checked={selection.has(question.id)}
            onToggleSelect={() => toggleSelectCard(question.id)}
            collapsible
            expanded={focus.expandedIds.has(question.id)}
            onToggleExpand={() => focus.toggleExpand(question.id)}
            highlighted={highlight}
            data-review-question-id={question.id}
        >
            {#snippet status()}
                <!-- 状态文字本身就是「标熟 / 重学」按钮：点两下确认 -->
                <MemoryMasteryButton
                    {item}
                    inActiveRound={activeLearningIds.has(question.id)}
                    scheduledOffset={schedule.offsetOf(question.id)}
                    {today}
                    readonly={manageOpen}
                    onMaster={() => session.masterQuestion(question.id)}
                    onUnmaster={() => session.unmasterQuestion(question.id)}
                />
            {/snippet}
            {#snippet actions()}
                {#if !manageOpen}
                    <CopyQuestionButton
                        status={copy.get(question.id)}
                        onclick={(e) => copy.copy(e, question)}
                    />
                {/if}
                {#if manageOpen}
                    <Tooltip.Root>
                        <Tooltip.Trigger>
                            {#snippet child({ props })}
                                <Button
                                    {...props}
                                    variant="ghost"
                                    size="icon-xs"
                                    onclick={() =>
                                        (editorModal = {
                                            kind: "edit",
                                            question: memoryQuestion,
                                        })}
                                    aria-label="编辑卡片"
                                    class="text-muted-foreground hover:text-foreground shrink-0"
                                >
                                    <IconPencil size={14} stroke={1.75} />
                                </Button>
                            {/snippet}
                        </Tooltip.Trigger>
                        <Tooltip.Content side="top">
                            <span>编辑卡片</span>
                        </Tooltip.Content>
                    </Tooltip.Root>
                    <ConfirmActionButton
                        variant="ghost"
                        size="icon-xs"
                        disabled={session.questions.length <= 1}
                        class="text-muted-foreground hover:text-destructive shrink-0"
                        confirmClass="bg-destructive text-destructive-foreground hover:bg-destructive hover:text-destructive-foreground px-1.5 w-auto text-[11px]"
                        idleTitle={session.questions.length > 1
                            ? "删除卡片"
                            : "题库至少保留一张卡片"}
                        confirmTitle="再次点击确认删除"
                        idleAriaLabel="删除卡片"
                        confirmAriaLabel="再次点击确认删除卡片"
                        onConfirm={() => {
                            deleteCard(question.id);
                        }}
                    >
                        {#snippet children({ confirming })}
                            {#if confirming}
                                确认删除
                            {:else}
                                <IconTrash size={14} stroke={1.75} />
                            {/if}
                        {/snippet}
                    </ConfirmActionButton>
                {/if}
            {/snippet}
        </QuestionPreview>
    {/snippet}
</OverviewLayout>

<QuestionEditorDialog
    open={editorModal.kind !== "closed"}
    onOpenChange={(nextOpen) => {
        if (!nextOpen) editorModal = { kind: "closed" };
    }}
    mode="memory"
    question={editorModal.kind === "edit" ? editorModal.question : null}
    existingQuestions={session.questions}
    canDelete={session.questions.length > 1}
    onSave={saveCard}
    onDelete={deleteCard}
/>

{#if bankVersionImportDialogLoader.current}
    {@const BankVersionImportDialog = bankVersionImportDialogLoader.current}
    <BankVersionImportDialog
        open={versionImportOpen}
        onOpenChange={(nextOpen) => (versionImportOpen = nextOpen)}
        mode="memory"
        bankTitle={session.bank.name}
        currentQuestions={session.questions}
        currentState={versionImportState}
        onConfirmImport={importNewVersion}
    />
{/if}
