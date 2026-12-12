<script lang="ts">
    import { onDestroy, tick } from "svelte";
    import { CARD_HIGHLIGHT_MS } from "@/config";
    import { useMemorySession } from "@/features/memory/context";
    import { studyDay } from "@/features/memory/algorithm";
    import {
        createMemoryFilterState,
        createMemorySortState,
        describeMemoryScope,
        hasMemoryScope,
        matchesMemoryFilter,
        sortMemoryRows,
        type MemoryFilterState,
        type MemoryLearningStatus,
        type MemorySortKey,
        type MemorySortState,
    } from "@/features/memory/filters";
    import { useQuizSource } from "@/source/context";
    import { exportFilteredAsNewBank } from "@/features/overview/exportBank";
    import {
        applyQuestionDelete,
        applyQuestionSave,
    } from "@/features/overview/questionEditor";
    import { toastStore } from "@/features/toast.svelte";
    import { appSound } from "@/sound";
    import { cn } from "$lib/utils";
    import { Button } from "$lib/components/ui/button";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import IconPencil from "@tabler/icons-svelte/icons/pencil";
    import type {
        FilterGroupDef,
        SortGroupDef,
    } from "@/components/shared/FilterBar.svelte";
    import type { QuestionGroup } from "./list/types";
    import type { MemoryQuestion, Question } from "@/types";
    import QuestionPreview from "@/components/quiz/QuestionPreview.svelte";
    import CopyQuestionButton from "@/components/quiz/CopyQuestionButton.svelte";
    import { QuestionCopyStatusStore } from "@/components/quiz/useQuestionCopyStatus.svelte";
    import MemoryMasteryButton from "@/components/memory/MemoryMasteryButton.svelte";
    import MemoryOverviewCards from "@/components/overview/MemoryOverviewCards.svelte";
    import OverviewDialog from "./OverviewDialog.svelte";
    import QuestionEditorDialog from "./QuestionEditorDialog.svelte";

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
        open: boolean;
        onOpenChange: (open: boolean) => void;
        /**
         * 打开后直接跳到这张卡（首页热力图点击走这里）。
         * `null` = 没有待处理的跳转。
         */
        focusId?: string | null;
        /** 跳转已经交给列表，调用方可以把 `focusId` 清掉。 */
        onFocusHandled?: () => void;
        /**
         * 这次打开是首页热力图的跳转（swipe 已经响过）：窗口开合音要静音，
         * 否则两声响在同一帧会叠成一个怪音。
         *
         * 由调用方在 `open` 变 true 之前同步置位，**不要**在这里从 `focusId`
         * 现推——`focusId` 会被下面的 effect 立刻清掉，那时窗口的 effect
         * 可能还没跑，推出来就是 false。
         */
        openedByJump?: boolean;
    }

    let {
        open,
        onOpenChange,
        focusId = null,
        onFocusHandled,
        openedByJump = false,
    }: Props = $props();

    const session = useMemorySession();
    const source = useQuizSource();

    type EditorModalState =
        | { kind: "closed" }
        | { kind: "create" }
        | { kind: "edit"; question: MemoryQuestion };

    let filter = $state<MemoryFilterState>(createMemoryFilterState());
    let sort = $state<MemorySortState>(createMemorySortState());
    let filterOpen = $state(false);
    let selectedIds = $state<Set<string>>(new Set());
    let searchTerm = $state("");
    /** 交给虚拟列表去收敛的跳转目标（`null` = 当前没有待处理的跳转） */
    let jumpTargetId = $state<string | null>(null);
    let editorModal = $state<EditorModalState>({ kind: "closed" });

    // 关掉总览就丢掉筛选、排序、勾选与搜索词（与刷题模式同一行为）
    $effect(() => {
        if (!open) {
            searchTerm = "";
            filter = createMemoryFilterState();
            sort = createMemorySortState();
            filterOpen = false;
            selectedIds = new Set();
            editorModal = { kind: "closed" };
        }
    });

    $effect(() => {
        if (!filterOpen && selectedIds.size > 0) {
            selectedIds = new Set();
        }
    });

    /** 点热力图的小方块时，把列表里对应那道卡滚动到视野中央并高亮一下 */
    let highlightedId = $state<string | null>(null);
    let highlightTimer: ReturnType<typeof setTimeout> | null = null;
    onDestroy(() => {
        if (highlightTimer) clearTimeout(highlightTimer);
    });

    const copy = new QuestionCopyStatusStore(session);

    // 必须用 session.now：它带调试的「时间修改」偏移，
    // 否则调试里加一天之后「N 天后复习」不会变。
    // 用 studyDay 而不是 startOfDay：一天从凌晨 5 点开始算。
    const today = $derived(studyDay(session.now));

    const rows = $derived.by(() =>
        session.questions.map((question) => ({
            question,
            item: session.progress[question.id],
        })),
    );

    const filteredRows = $derived(
        sortMemoryRows(
            rows.filter((row) =>
                matchesMemoryFilter({
                    filter,
                    searchTerm,
                    item: row.item,
                    id: row.question.id,
                    question: row.question.question,
                    answer: row.question.answer as string,
                }),
            ),
            sort,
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
    const scopeApplied = $derived(hasMemoryScope(filter, searchTerm));

    const filterGroups = $derived<FilterGroupDef[]>([
        {
            label: "卡片状态",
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
     * 跳转前先清掉筛选与搜索词：虚拟列表只认识「当前结果里的题」，
     * 目标要是被筛掉了就永远滚不到。
     */
    async function jumpToCard(id: string): Promise<void> {
        searchTerm = "";
        filter = createMemoryFilterState();
        highlightedId = id;
        if (highlightTimer) clearTimeout(highlightTimer);
        highlightTimer = setTimeout(() => (highlightedId = null), CARD_HIGHLIGHT_MS);

        // 等清筛选后的列表渲染出来，再把目标交给虚拟列表去收敛
        await tick();
        jumpTargetId = id;
    }

    function onJumpHandled(): void {
        jumpTargetId = null;
    }

    /**
     * 首页热力图点了一格：先把总览打开，再把那张卡滚到眼前。
     *
     * 只在 `open` 为真时处理；`onFocusHandled` 立刻把父层的 `focusId` 清掉，
     * 由 `jumpTargetId` 自己走完「等筛选清空 → 交给虚拟列表」的两步。
     */
    $effect(() => {
        const id = focusId;
        if (!open || id === null) return;
        void jumpToCard(id);
        onFocusHandled?.();
    });

    /**
     * 把当前筛选结果另存为一份新的记忆题库。
     *
     * 只写 `mode` 与 `questions`，不带 `state`——另存出来的是一份纯题目集合，
     * 不继承原题库的进度。题库名带上筛选描述，方便在侧边栏一眼看出是哪一批卡。
     */
    const selectedVisibleQuestions = $derived(
        filteredRows
            .filter((row) => selectedIds.has(row.question.id))
            .map((row) => row.question),
    );
    const selectedCount = $derived(selectedVisibleQuestions.length);
    const allSelected = $derived(
        filteredRows.length > 0 && selectedCount === filteredRows.length,
    );

    function toggleSelectCard(id: string): void {
        const next = new Set(selectedIds);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        selectedIds = next;
    }

    function toggleSelectAll(): void {
        if (allSelected) {
            selectedIds = new Set();
        } else {
            selectedIds = new Set(filteredRows.map((row) => row.question.id));
        }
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

    function saveCard(originalId: string | null, next: Question): string | null {
        const memoryCard = next as MemoryQuestion;
        const mutated = applyQuestionSave(
            session.questions,
            originalId,
            memoryCard,
        );
        if (!mutated.ok) return mutated.error;

        const persisted = source.updateBankQuestions(
            session.bank.hash,
            mutated.questions,
        );
        if (!persisted.ok) {
            appSound.play("action-failed");
            if (persisted.kind === "quota") return "浏览器存储空间不足，无法保存。";
            if (persisted.kind === "invalid") return persisted.errors.join("；");
            return "未找到当前题库。";
        }
        appSound.play("bank-renamed");
        toastStore.show(
            originalId === null ? "已添加卡片" : "已保存修改",
            `卡片 ${memoryCard.id} 已更新。`,
            "success",
        );
        return null;
    }

    function deleteCard(id: string): string | null {
        const mutated = applyQuestionDelete(session.questions, id);
        if (!mutated.ok) return mutated.error;

        const persisted = source.updateBankQuestions(
            session.bank.hash,
            mutated.questions,
        );
        if (!persisted.ok) {
            appSound.play("action-failed");
            if (persisted.kind === "quota") return "浏览器存储空间不足，无法删除。";
            if (persisted.kind === "invalid") return persisted.errors.join("；");
            return "未找到当前题库。";
        }
        if (highlightedId === id) highlightedId = null;
        appSound.play("bank-deleted");
        toastStore.show("已删除卡片", `卡片 ${id} 已从题库移除。`, "success");
        return null;
    }
</script>

<OverviewDialog
    {open}
    {onOpenChange}
    hash={session.bank.hash}
    skipOpenSound={() => openedByJump}
    filter={{
        subject: "展示卡片",
        searchTerm,
        onSearchChange: (value) => (searchTerm = value),
        searchPlaceholder: "搜索 编号、题干、答案",
        searchLabel: "搜索卡片",
        groups: filterGroups,
        sort: sortGroup,
        scopeApplied,
        expanded: filterOpen,
        onExpandedChange: (next) => (filterOpen = next),
        selectedCount,
        allSelected,
        onToggleSelectAll: toggleSelectAll,
        onCreate: () => (editorModal = { kind: "create" }),
        createLabel: "添加卡片",
        onExport: exportAsNewBank,
        resultCount: filteredRows.length,
    }}
    list={{
        groups: grouped,
        withHeaders: false,
        jumpTarget: jumpTargetId,
        onJumpHandled,
        highlightId: highlightedId,
        emptyText: "当前筛选条件下没有卡片",
    }}
>
    <!-- 顶部那一排卡片：两张统计卡 + 热力图，都在同一个文件里（与首页共用） -->
    {#snippet cards()}
        <MemoryOverviewCards onJump={jumpToCard} />
    {/snippet}

    {#snippet row({ question, highlight })}
        {@const item = session.progress[question.id]}
        {@const memoryQuestion = question as MemoryQuestion}
        <!-- data-review-question-id 是虚拟滚动跳转时认行的标记，
             自定义行必须自己打上 -->
        <QuestionPreview
            question={memoryQuestion}
            selectable={filterOpen}
            checked={selectedIds.has(question.id)}
            onToggleSelect={() => toggleSelectCard(question.id)}
            data-review-question-id={question.id}
            class={cn(
                "transition-shadow duration-300",
                highlight && "ring-2 ring-foreground/20",
            )}
        >
            {#snippet action()}
                <CopyQuestionButton
                    status={copy.get(question.id)}
                    onclick={(e) => copy.copy(e, question)}
                />
            {/snippet}
            {#snippet trailing()}
                <!-- 状态文字本身就是「标熟」按钮：点两下确认 -->
                <MemoryMasteryButton
                    {item}
                    {today}
                    onMaster={() => session.masterQuestion(question.id)}
                />
                <span class="text-muted-foreground font-mono text-xs">
                    {question.id}
                </span>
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
            {/snippet}
        </QuestionPreview>
    {/snippet}
</OverviewDialog>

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
