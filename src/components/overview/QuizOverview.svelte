<script lang="ts">
    import { onDestroy, tick } from "svelte";
    import { SvelteSet } from "svelte/reactivity";
    import type { Question, QuestionType } from "@/types";
    import { getRequiredStreak } from "@/features/quiz";
    import { getAvailableQuestionTypes } from "@/features/quiz/filters";
    import type {
        Correctness,
        LearningStatus,
    } from "@/features/quiz/questionClassification";
    import { toBoundedInt } from "$lib/utils";
    import { getMaxLearningLevel } from "@/features/quiz/learningProgress";
    import {
        applyReviewScope,
        createReviewFilterState,
        describeReviewScope,
        type ReviewFilterState,
    } from "@/features/quiz/reviewFilters";
    import { useQuizSource } from "@/source/context";
    import { useQuizSession } from "@/quiz/session/context";
    import {
        deserializeQuizFilter,
        serializeQuizFilter,
        uiStateStore,
    } from "@/features/uiState/uiStateStore";
    import {
        QUESTION_TYPES,
        QUESTION_TYPE_ORDER,
    } from "@/quiz/types/registry";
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
    import BankVersionImportDialog from "@/components/overview/BankVersionImportDialog.svelte";
    import type {
        FilterGroupDef,
        OverviewPanelMode,
    } from "@/components/shared/FilterBar.svelte";
    import type {
        QuestionGroup,
        ReviewIndicator,
    } from "@/components/overview/list/types";
    import OverviewLayout from "@/components/overview/OverviewLayout.svelte";
    import QuizOverviewRow from "@/components/overview/QuizOverviewRow.svelte";
    import QuizOverviewCards from "@/components/overview/QuizOverviewCards.svelte";
    import QuestionEditorDialog from "@/components/overview/QuestionEditorDialog.svelte";
    import { OVERVIEW_CARD_HIGHLIGHT_MS } from "@/components/overview/constants";
    import { QuestionCopyStatusStore } from "../quiz/useQuestionCopyStatus.svelte";

    /**
     * 刷题模式的总览：只准备数据 + 画每一行。
     *
     * 版面（横向 rail、卡片、筛选栏、虚拟列表）全在
     * `components/overview/OverviewLayout.svelte` 那一份共享版面里（弹窗外壳由
     * `LazyDialog` 承担）；顶部那一排卡片是 `QuizOverviewCards.svelte`
     * （记忆模式对应 `MemoryOverviewCards.svelte`，两边同一套规格）。
     */
    interface Props {
        /**
         * 打开后直接跳到这道题（完成页热力图点击走这里）。
         * `null` = 没有待处理的跳转。
         */
        focusId?: string | null;
        /** 跳转已经交给列表，调用方可以把 `focusId` 清掉。 */
        onFocusHandled?: () => void;
    }

    let { focusId = null, onFocusHandled }: Props = $props();

    const session = useQuizSession();
    const source = useQuizSource();

    type EditorModalState =
        | { kind: "closed" }
        | { kind: "create" }
        | { kind: "edit"; question: Question };

    const initialUi = uiStateStore.getBankState(session.bank.id);
    let filter = $state<ReviewFilterState>(
        initialUi.quizOverviewFilter
            ? deserializeQuizFilter(initialUi.quizOverviewFilter)
            : createReviewFilterState(),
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
    const selection = new OverviewSelection();
    const expandedIds = new SvelteSet<string>();
    let searchTerm = $state(initialUi.overviewSearch ?? "");

    function toggleExpandQuestion(id: string): void {
        if (expandedIds.has(id)) expandedIds.delete(id);
        else expandedIds.add(id);
    }

    $effect(() => {
        uiStateStore.updateBankState(session.bank.id, {
            overviewSearch: searchTerm,
            overviewFilterOpen: panelMode === "filter",
            quizOverviewFilter: serializeQuizFilter(filter),
        });
    });
    let selectedQuestionId = $state<string | null>(null);
    let highlightTimer: ReturnType<typeof setTimeout> | null = null;
    onDestroy(() => {
        if (highlightTimer) clearTimeout(highlightTimer);
    });
    let jumpTargetId = $state<string | null>(null);
    let editorModal = $state<EditorModalState>({ kind: "closed" });

    // 收起管理面板时同步清空勾选，避免隐藏态下残留已选项
    $effect(() => {
        if (!manageOpen) {
            selection.clear();
        }
    });

    const masteredSet = $derived(new Set(session.appState.masteredIds));
    const activePoolById = $derived(
        new Map(session.appState.activePool.map((item) => [item.id, item])),
    );
    const maxLearningLevel = $derived(getMaxLearningLevel(session.appState));

    const filteredQuestions = $derived(
        applyReviewScope(
            session.questions,
            filter,
            session.appState,
            searchTerm,
        ),
    );

    const scopeApplied = $derived(
        filteredQuestions.length < session.questions.length,
    );

    const grouped = $derived.by<QuestionGroup[]>(() =>
        QUESTION_TYPE_ORDER.map((type) => ({
            type,
            items: filteredQuestions
                .filter((q: Question) => q.type === type)
                .map((q) => ({ question: q })),
        })).filter((g) => g.items.length > 0),
    );

    const availableTypes = $derived(getAvailableQuestionTypes(session.questions));

    const filterGroups = $derived<FilterGroupDef[]>([
        {
            label: "学习进度",
            values: [...filter.learning],
            onChange: (values) =>
                (filter = {
                    ...filter,
                    learning: new Set(values as LearningStatus[]),
                }),
            items: [
                { value: "mastered", label: "已掌握" },
                { value: "learning", label: "学习中" },
                { value: "unlearned", label: "未学习" },
            ],
        },
        {
            label: "答题正误",
            values: [...filter.correctness],
            onChange: (values) =>
                (filter = {
                    ...filter,
                    correctness: new Set(values as Correctness[]),
                }),
            items: [
                { value: "correct", label: "正确" },
                { value: "incorrect", label: "错误" },
            ],
        },
        // 只有一种题型时这一组没有意义，直接不显示
        ...(availableTypes.length > 1
            ? [
                  {
                      label: "题目类型",
                      values: [...filter.types],
                      onChange: (values: string[]) =>
                          (filter = {
                              ...filter,
                              types: new Set(values as QuestionType[]),
                          }),
                      items: availableTypes.map((type) => {
                          const def = QUESTION_TYPES[type];
                          return {
                              value: def.id,
                              label: def.shortName,
                              name: def.name,
                              icon: def.icon,
                          };
                      }),
                  },
              ]
            : []),
    ]);

    const copy = new QuestionCopyStatusStore(session);

    function getQuestionIndicator(question: Question): ReviewIndicator | null {
        const activeItem = activePoolById.get(question.id);
        if (activeItem) {
            return {
                item: activeItem,
                requiredStreak: getRequiredStreak(activeItem, session.appState),
                maxLevel: maxLearningLevel,
            };
        }

        if (!masteredSet.has(question.id)) return null;

        const hasEverMistaken =
            session.appState.masteredMistakes[question.id] === true;
        const requiredStreak = toBoundedInt(
            hasEverMistaken
                ? session.appState.settings.correctStreakAfterMistake
                : session.appState.settings.correctStreakToMaster,
            1,
            1,
            Number.MAX_SAFE_INTEGER,
        );

        return {
            item: {
                id: question.id,
                consecutiveCorrect: requiredStreak,
                hasEverMistaken,
                hasBeenShown: true,
                lastSelectedRound: session.appState.currentRound,
            },
            requiredStreak,
            maxLevel: maxLearningLevel,
        };
    }

    async function jumpToQuestion(id: string): Promise<void> {
        // 跳转前先清筛选：虚拟列表只认识「当前结果里的题」，
        // 目标要是被筛掉了就永远滚不到
        searchTerm = "";
        filter = createReviewFilterState();
        // 当前正在作答且尚未提交的题目：跳转过来保持收起，避免提前剧透答案
        const isCurrentUnanswered =
            session.currentQuestion?.id === id && !session.showResult;
        if (isCurrentUnanswered) {
            expandedIds.delete(id);
        } else {
            expandedIds.add(id);
        }
        selectedQuestionId = id;
        if (highlightTimer) clearTimeout(highlightTimer);
        highlightTimer = setTimeout(
            () => (selectedQuestionId = null),
            OVERVIEW_CARD_HIGHLIGHT_MS,
        );
        await tick();
        jumpTargetId = id;
    }

    function onJumpHandled(): void {
        jumpTargetId = null;
    }

    $effect(() => {
        const id = focusId;
        if (id === null) return;
        void jumpToQuestion(id);
        onFocusHandled?.();
    });

    /**
     * 把当前筛选结果另存为一份新的题库。
     *
     * 只写 `mode` 与 `questions`，不带 `state`：另存出来的是一份纯题目集合，
     * 不继承原题库的进度（进度按题目 hash 存，本来也对不上）。
     */
    const selectedVisibleQuestions = $derived(
        selection.selectedFrom(filteredQuestions),
    );
    const selectedCount = $derived(selectedVisibleQuestions.length);
    const allSelected = $derived(selection.allSelected(filteredQuestions));

    function toggleSelectQuestion(id: string): void {
        selection.toggle(id);
    }

    function toggleSelectAll(): void {
        selection.toggleAll(filteredQuestions);
    }

    async function exportAsNewBank(): Promise<void> {
        if (selectedVisibleQuestions.length === 0) return;
        await exportFilteredAsNewBank({
            source,
            bankName: session.bank.name,
            mode: session.bank.mode,
            description: describeReviewScope(filter, searchTerm),
            questions: selectedVisibleQuestions,
        });
    }

    function batchMasterQuestions(): void {
        const ids = selectedVisibleQuestions.map((q) => q.id);
        if (ids.length === 0) return;
        session.masterQuestions(ids);
        selection.clear();
    }

    function batchUnmasterQuestions(): void {
        const ids = selectedVisibleQuestions.map((q) => q.id);
        if (ids.length === 0) return;
        session.unmasterQuestions(ids);
        selection.clear();
    }

    function batchDeleteQuestions(): void {
        const ids = selectedVisibleQuestions.map((q) => q.id);
        if (ids.length === 0) return;
        const error = deleteOverviewQuestions({
            source,
            bankId: session.bank.id,
            questions: session.questions,
            ids,
            noun: "题目",
        });
        if (error === null) {
            if (selectedQuestionId && ids.includes(selectedQuestionId)) {
                selectedQuestionId = null;
            }
            selection.clear();
        }
    }

    function saveQuestion(originalId: string | null, next: Question): string | null {
        return saveOverviewQuestion({
            source,
            bankId: session.bank.id,
            questions: session.questions,
            originalId,
            next,
            noun: "题目",
        });
    }

    function deleteQuestion(id: string): string | null {
        const error = deleteOverviewQuestion({
            source,
            bankId: session.bank.id,
            questions: session.questions,
            id,
            noun: "题目",
        });
        if (error === null && selectedQuestionId === id) {
            selectedQuestionId = null;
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
            noun: "题目",
            backupOriginal: options.backupOriginal,
        });
        if (error === null) {
            selectedQuestionId = null;
            selection.clear();
        }
        return error;
    }
</script>

<OverviewLayout
    filter={{
        subject: "展示题目",
        searchTerm,
        onSearchChange: (value) => (searchTerm = value),
        searchPlaceholder: "搜索 编号、题干、正确答案",
        searchLabel: "搜索题目",
        groups: filterGroups,
        scopeApplied,
        panelMode,
        onPanelModeChange: (next) => (panelMode = next),
        manageLabel: "管理题目",
        selectedCount,
        allSelected,
        onToggleSelectAll: toggleSelectAll,
        onClearSelection: () => selection.clear(),
        onCreate: () => (editorModal = { kind: "create" }),
        createLabel: "添加题目",
        onBatchEdit: () => (versionImportOpen = true),
        onExport: exportAsNewBank,
        onBatchMaster: batchMasterQuestions,
        onBatchUnmaster: batchUnmasterQuestions,
        onBatchDelete: batchDeleteQuestions,
        resultCount: filteredQuestions.length,
    }}
    list={{
        groups: grouped,
        withHeaders: true,
        jumpTarget: jumpTargetId,
        onJumpHandled,
        highlightId: selectedQuestionId,
        emptyText: "当前筛选条件下没有题目",
    }}
>
    <!-- 顶部那一排卡片：三张统计卡 + 热力图，都在同一个文件里 -->
    {#snippet cards()}
        <QuizOverviewCards onJump={jumpToQuestion} />
    {/snippet}

    {#snippet row({ question, highlight })}
        <QuizOverviewRow
            {question}
            indicator={getQuestionIndicator(question)}
            mastered={masteredSet.has(question.id)}
            selected={selectedQuestionId === question.id}
            copyStatus={copy.get(question.id)}
            onCopy={(e, q) => copy.copy(e, q)}
            onEdit={(q) => (editorModal = { kind: "edit", question: q })}
            onDelete={(id) => {
                deleteQuestion(id);
            }}
            canDelete={session.questions.length > 1}
            onMaster={(id) => session.markAsMastered(id)}
            onUnmaster={(id) => session.unmasterQuestion(id)}
            selectable={manageOpen}
            checked={selection.has(question.id)}
            onToggleSelect={() => toggleSelectQuestion(question.id)}
            expanded={expandedIds.has(question.id)}
            onToggleExpand={() => toggleExpandQuestion(question.id)}
            class={highlight ? "ring-2 ring-foreground/20" : undefined}
        />
    {/snippet}
</OverviewLayout>

<QuestionEditorDialog
    open={editorModal.kind !== "closed"}
    onOpenChange={(nextOpen) => {
        if (!nextOpen) editorModal = { kind: "closed" };
    }}
    mode="quiz"
    question={editorModal.kind === "edit" ? editorModal.question : null}
    existingQuestions={session.questions}
    canDelete={session.questions.length > 1}
    onSave={saveQuestion}
    onDelete={deleteQuestion}
/>

<BankVersionImportDialog
    open={versionImportOpen}
    onOpenChange={(nextOpen) => (versionImportOpen = nextOpen)}
    mode="quiz"
    bankTitle={session.bank.name}
    currentQuestions={session.questions}
    currentState={versionImportState}
    onConfirmImport={importNewVersion}
/>
