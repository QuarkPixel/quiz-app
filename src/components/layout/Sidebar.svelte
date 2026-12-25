<script lang="ts" module>
    import { LazyComponent } from "@/lib/lazyComponent.svelte";
    import SidebarRenameDialog, {
        type RenameRequest,
    } from "./SidebarRenameDialog.svelte";
    import SidebarDeleteDialog, {
        type DeleteRequest,
    } from "./SidebarDeleteDialog.svelte";
    import SidebarExportDialog, {
        type ExportConfirmPayload,
        type ExportRequest,
    } from "./SidebarExportDialog.svelte";
    import SidebarOverwriteDialog from "./SidebarOverwriteDialog.svelte";
    import { toastStore } from "@/features/toast.svelte";

    /**
     * 全局设置对话框是**按需加载**的（内含设置 + 云同步两块重 UI）。
     * 仅在悬停/聚焦入口按钮或打开对话框时拉取，不在首屏空闲时无条件预热。
     */
    const globalSettingsLoader = new LazyComponent<{ onClose?: () => void }>(
        () => import("../settings/GlobalSettings.svelte"),
        {
            onError: (message) => {
                toastStore.show("加载失败", message, "destructive");
            },
        },
    );

    const aboutDialogLoader = new LazyComponent<Record<string, never>>(
        () => import("../about/AboutDialog.svelte"),
        {
            onError: (message) => {
                toastStore.show("加载失败", message, "destructive");
            },
        },
    );
</script>

<script lang="ts">
    import { onDestroy, untrack } from "svelte";
    import * as Sidebar from "$lib/components/ui/sidebar";
    import { Kbd, KbdGroup } from "$lib/components/ui/kbd";
    import { formatAppShortcut } from "$lib/platform";
    import iconMonoRaw from "/assets/icons/icon-mono.svg?raw";
    import logoRaw from "/assets/icons/logo.svg?raw";
    import { cn } from "$lib/utils";
    import IconAdjustments from "@tabler/icons-svelte/icons/adjustments";
    import { appSound, attachOverlaySound } from "@/sound";
    import { bankImportBridge } from "@/features/bankImportBridge";
    import { syncEngine } from "@/features/sync/engine.svelte";
    import { labelOf, toneOf } from "@/features/sync/indicator";
    import { globalSettingsDialog } from "@/features/globalSettingsDialog.svelte";
    import { handleGlobalSettingsShortcut } from "@/features/globalSettingsShortcut";
    import { APP_SHORTCUTS } from "@/config";
    import { syncConfigStore } from "@/features/sync/config.svelte";
    import {
        computeBankProgressPercent,
        exportBanks,
        BankImportSession,
        type ImportResolveChoice,
    } from "@/features/bankFiles";
    import {
        isUntouchedStoredState,
        loadStoredState,
        subscribeLocalStateSave,
        subscribeStoredStateWrite,
    } from "@/store";
    import { devDayOffset, devNow } from "@/features/memory/devClock";
    import {
        filterSidebarBanks,
        getBankSidebarBadge,
        readBankQuestions,
        type BankSidebarBadge,
        type SidebarModeFilter,
    } from "./sidebarBankSummary";
    import {
        importIdle,
        importReading,
        importReport,
        isImportInFlight,
        overwriteRequestOf,
        promptState,
        reportMessageOf,
        startAnswering,
        stopAnswering,
        type ImportUiState,
    } from "./sidebarState";
    import {
        BANK_PROMPT_META,
        loadBankPrompt,
    } from "@/features/bankPrompts";
    import type { BankMode } from "@/types";
    import {
        reconcileSidebarSelection,
        selectSidebarItem,
        selectSidebarItemFromContextMenu,
    } from "@/features/sidebarSelection";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import LazyDialog from "@/components/shared/LazyDialog.svelte";
    import DotPattern from "@/components/shared/DotPattern.svelte";
    import SidebarBankItem from "./SidebarBankItem.svelte";
    import SidebarFilterBar from "./SidebarFilterBar.svelte";
    import SidebarImportMenu from "./SidebarImportMenu.svelte";
    import SidebarImportReportDialog from "./SidebarImportReportDialog.svelte";
    import type { QuizSource } from "@/source/types";
    import { useRouter } from "@/features/routing/context";
    import { uiStateStore } from "@/features/uiState/uiStateStore";

    let { source }: { source: QuizSource } = $props();
    const router = useRouter();
    const sidebar = Sidebar.useSidebar();
    const showSidebarLogo = $derived(sidebar.isMobile || sidebar.open);
    const initialGlobalUi = uiStateStore.getGlobalState();
    let aboutOpen = $state(false);

    $effect(() =>
        bankImportBridge.register({
            openFileImport,
            importFromClipboard,
            copyPrompt,
        }),
    );

    /**
     * 侧边栏开合的声音。
     *
     * 三个入口（rail、页头按钮、⌘B）做的都是同一件事：改 `sidebar.open`
     * （移动端是 `openMobile`）。所以声音盯状态，而不是给每个入口各挂一次
     * 点击监听——多一个入口就漏一次。初值就是当前状态，首帧不响。
     */
    let sidebarWasExpanded = sidebar.state === "expanded";
    $effect(() => {
        const expanded = sidebar.state === "expanded";
        if (expanded === sidebarWasExpanded) return;
        sidebarWasExpanded = expanded;
        appSound.play(expanded ? "sidebar-expand" : "sidebar-collapse");
    });

    // 移动端是抽屉（`openMobile`），桌面端的 `state` 不会跟着变。
    let mobileWasOpen = sidebar.openMobile;
    $effect(() => {
        if (sidebar.openMobile === mobileWasOpen) return;
        mobileWasOpen = sidebar.openMobile;
        appSound.play(mobileWasOpen ? "sidebar-expand" : "sidebar-collapse");
    });

    // 初始读取 + subscribe；source 自身是稳定引用
    // svelte-ignore state_referenced_locally
    let banks = $state(source.listBanks());
    // svelte-ignore state_referenced_locally
    let activeId = $state(source.getActiveBank()?.id ?? null);

    function computeAllBankBadges(
        list: readonly (typeof banks)[number][],
    ): Map<string, BankSidebarBadge> {
        const now = devNow(devDayOffset());
        const map = new Map<string, BankSidebarBadge>();
        for (const bank of list) {
            map.set(bank.id, getBankSidebarBadge(bank, now));
        }
        return map;
    }

    let bankBadges = $state<Map<string, BankSidebarBadge>>(
        untrack(() => computeAllBankBadges(banks)),
    );

    function refreshAllBadges(): void {
        bankBadges = computeAllBankBadges(banks);
    }

    function refreshBankBadge(bankId: string): void {
        const target = banks.find((bank) => bank.id === bankId);
        if (!target) return;
        const next = new Map(bankBadges);
        next.set(bankId, getBankSidebarBadge(target, devNow(devDayOffset())));
        bankBadges = next;
    }

    let searchQuery = $state(initialGlobalUi.sidebarSearch ?? "");
    let modeFilter = $state<SidebarModeFilter>(
        initialGlobalUi.sidebarModeFilter ?? "all",
    );

    $effect(() => {
        uiStateStore.updateGlobalState({
            sidebarSearch: searchQuery,
            sidebarModeFilter: modeFilter,
        });
    });
    const hasQuizBank = $derived(banks.some((bank) => bank.mode === "quiz"));
    const hasMemoryBank = $derived(
        banks.some((bank) => bank.mode === "memory"),
    );
    const SIDEBAR_FILTER_MIN_BANKS = 5;
    const showSidebarFilters = $derived(
        banks.length >= SIDEBAR_FILTER_MIN_BANKS,
    );
    const showModeFilter = $derived(
        showSidebarFilters && hasQuizBank && hasMemoryBank,
    );
    const effectiveSearchQuery = $derived(showSidebarFilters ? searchQuery : "");
    const effectiveModeFilter = $derived<SidebarModeFilter>(
        showModeFilter ? modeFilter : "all",
    );
    const filteredBanks = $derived(
        filterSidebarBanks(banks, effectiveSearchQuery, effectiveModeFilter),
    );
    const hasActiveFilter = $derived(
        effectiveSearchQuery.trim().length > 0 || effectiveModeFilter !== "all",
    );

    function clearFilters(): void {
        searchQuery = "";
        modeFilter = "all";
    }

    function isSameBankSummaryList(
        prev: readonly (typeof banks)[number][],
        next: readonly (typeof banks)[number][],
    ): boolean {
        if (prev.length !== next.length) return false;
        for (let i = 0; i < prev.length; i++) {
            const a = prev[i];
            const b = next[i];
            if (
                a.id !== b.id ||
                a.name !== b.name ||
                a.mode !== b.mode ||
                a.count !== b.count ||
                a.addedAt !== b.addedAt
            ) {
                return false;
            }
        }
        return true;
    }

    $effect(() => {
        const unsubscribe = source.subscribe(() => {
            const nextBanks = source.listBanks();
            const nextActiveId = source.getActiveBank()?.id ?? null;
            const listUnchanged = isSameBankSummaryList(banks, nextBanks);
            const activeChanged = nextActiveId !== activeId;
            banks = nextBanks;
            activeId = nextActiveId;
            // 仅切换当前题库时列表与进度均未变动，避免全量解析所有题库重算进度条
            if (!(listUnchanged && activeChanged)) {
                bankBadges = computeAllBankBadges(nextBanks);
            }
            applySelection(
                reconcileSidebarSelection(
                    {
                        selectedIds,
                        anchorId: selectionAnchorId,
                    },
                    nextBanks.map((bank) => bank.id),
                ),
            );
        });
        return unsubscribe;
    });

    $effect(() => {
        const visibleIds = filteredBanks.map((bank) => bank.id);
        untrack(() => {
            if (selectedIds.length === 0 && selectionAnchorId === null) return;
            const next = reconcileSidebarSelection(
                {
                    selectedIds,
                    anchorId: selectionAnchorId,
                },
                visibleIds,
            );
            if (
                next.anchorId !== selectionAnchorId ||
                next.selectedIds.length !== selectedIds.length ||
                next.selectedIds.some((id, index) => id !== selectedIds[index])
            ) {
                applySelection(next);
            }
        });
    });

    $effect(() => {
        const offLocal = subscribeLocalStateSave((bankId) => {
            refreshBankBadge(bankId);
        });
        const offExternal = subscribeStoredStateWrite((bankId) => {
            refreshBankBadge(bankId);
        });
        return () => {
            offLocal();
            offExternal();
        };
    });

    $effect(() => {
        let lastRefreshAt = 0;
        const refreshOnWake = () => {
            const now = Date.now();
            if (now - lastRefreshAt < 100) return;
            lastRefreshAt = now;
            refreshAllBadges();
        };
        const onVisibilityChange = () => {
            if (document.visibilityState === "visible") refreshOnWake();
        };
        window.addEventListener("focus", refreshOnWake);
        document.addEventListener("visibilitychange", onVisibilityChange);
        return () => {
            window.removeEventListener("focus", refreshOnWake);
            document.removeEventListener(
                "visibilitychange",
                onVisibilityChange,
            );
        };
    });

    $effect(() => {
        if (supportsMultiSelection()) return;
        if (selectedIds.length === 0 && selectionAnchorId === null) return;
        clearSelection();
    });

    const CREATE_NEW_CHOICE = "__create_new__";
    let fileInput: HTMLInputElement | null = $state(null);
    let selectedOverwriteTarget = $state("");

    /**
     * 导入进程此刻走到哪一步。四个字段（是否在读、会话、覆盖询问、汇总）原本
     * 是并列的，现在只剩这一个判别联合，非法组合在类型上构造不出来。
     */
    let importState = $state<ImportUiState>(importIdle());
    /** 这一轮导入还没收尾：菜单里的导入项禁用、拖拽提示不亮。 */
    const importInFlight = $derived(isImportInFlight(importState));
    /** 覆盖询问与结果汇总都是 `importState` 的投影，不是另立的字段。 */
    const overwriteRequest = $derived(overwriteRequestOf(importState));
    const importMessage = $derived(reportMessageOf(importState));

    /** dragenter / dragleave 计数，避免在子元素间移动时闪烁 */
    let dragDepth = $state(0);
    /** 正有文件被拖到窗口上（用于显示投放提示）：计数非零且此刻不忙 */
    const isDraggingFile = $derived(dragDepth > 0 && !importInFlight);

    /**
     * 需要用户操心的同步问题：**有冲突**或**同步报错**时在「全局设置」上点一个红点
     * （不然用户根本不知道要去看）。点那个按钮本来就是打开全局设置，正好对上。
     *
     * 「离线」不算问题（联网后自己会好）；总开关关掉就一律不显示——关掉云同步之后
     * 引擎也已经把内存里的冲突 / 错误状态清空了，这里再按 `enabled` 兜一道，
     * 免得出现「云同步都关了还在提示待处理」。
     */
    const syncIssue = $derived.by(() => {
        if (!syncConfigStore.value.enabled) return "";
        const indicator = syncEngine.indicator;
        if (toneOf(indicator) !== "danger") return "";
        return `云同步：${labelOf(indicator)}`;
    });

    type MenuOverlayState =
        | { kind: "closed" }
        | { kind: "open"; menuKind: "dropdown" | "context"; bankId: string }
        | { kind: "dismissing" };

    let selectedIds = $state<string[]>([]);
    let selectionAnchorId = $state<string | null>(null);
    let menuOverlay = $state<MenuOverlayState>({ kind: "closed" });
    let menuDismissTimer: ReturnType<typeof setTimeout> | null = null;
    let closeSoundTimer: ReturnType<typeof setTimeout> | null = null;
    type BankDialogState =
        | { kind: "none" }
        | ({ kind: "rename" } & RenameRequest)
        | ({ kind: "delete" } & DeleteRequest)
        | ({ kind: "export" } & ExportRequest);

    let bankDialog = $state<BankDialogState>({ kind: "none" });
    const renameRequest = $derived<RenameRequest | null>(
        bankDialog.kind === "rename"
            ? { bankId: bankDialog.bankId, name: bankDialog.name }
            : null,
    );
    const deleteRequest = $derived<DeleteRequest | null>(
        bankDialog.kind === "delete"
            ? { bankIds: bankDialog.bankIds, names: bankDialog.names }
            : null,
    );
    const exportRequest = $derived<ExportRequest | null>(
        bankDialog.kind === "export"
            ? {
                  bankIds: bankDialog.bankIds,
                  names: bankDialog.names,
                  hasProgress: bankDialog.hasProgress,
                  defaultPercent: bankDialog.defaultPercent,
              }
            : null,
    );

    /**
     * 侧边栏自己的四张对话框（重命名 / 导入汇总 / 删除确认 / 覆盖询问）共用
     * 一套开合音：同一刻最多只有一张在屏上，分开挂只会得到四份重复逻辑。
     */
    const anyDialogOpen = $derived(
        bankDialog.kind !== "none" ||
            importMessage !== null ||
            overwriteRequest !== null,
    );

    /**
     * 关闭的瞬间已经有结果音（删除成功 / 重命名保存）：不再叠一声 dialog-close。
     * 标记在同一个 flush 的 effect 里被读到，定时器随后清掉。
     */
    let closeSoundHandled = false;
    function muteCloseSound(): void {
        closeSoundHandled = true;
        if (closeSoundTimer !== null) clearTimeout(closeSoundTimer);
        closeSoundTimer = setTimeout(() => {
            closeSoundHandled = false;
            closeSoundTimer = null;
        }, 0);
    }

    onDestroy(() => {
        if (menuDismissTimer !== null) clearTimeout(menuDismissTimer);
        if (closeSoundTimer !== null) clearTimeout(closeSoundTimer);
    });

    attachOverlaySound(() => anyDialogOpen, {
        skipClose: () => closeSoundHandled,
    });

    function orderedIds(): string[] {
        return filteredBanks.map((bank) => bank.id);
    }

    function applySelection(selection: {
        selectedIds: string[];
        anchorId: string | null;
    }): void {
        selectedIds = selection.selectedIds;
        selectionAnchorId = selection.anchorId;
    }

    function clearSelection(): void {
        applySelection({ selectedIds: [], anchorId: null });
    }

    function clearMenuDismissTimer(): void {
        if (menuDismissTimer !== null) {
            clearTimeout(menuDismissTimer);
            menuDismissTimer = null;
        }
    }

    function closeMenus(useDismissGuard: boolean = false): void {
        clearMenuDismissTimer();
        if (useDismissGuard) {
            menuOverlay = { kind: "dismissing" };
            menuDismissTimer = setTimeout(() => {
                if (menuOverlay.kind === "dismissing") {
                    menuOverlay = { kind: "closed" };
                }
                menuDismissTimer = null;
            }, 0);
        } else {
            menuOverlay = { kind: "closed" };
        }
    }

    function supportsMultiSelection(): boolean {
        return sidebar.state !== "collapsed";
    }

    function selectOnly(bankId: string): void {
        applySelection({
            selectedIds: [bankId],
            anchorId: bankId,
        });
    }

    function isSelected(bankId: string): boolean {
        return selectedIds.includes(bankId);
    }

    function selectionScopeFor(bankId: string): string[] {
        return isSelected(bankId) && selectedIds.length > 0
            ? selectedIds
            : [bankId];
    }

    function namesForIds(bankIds: readonly string[]): string[] {
        const namesById = new Map(
            banks.map((bank) => [bank.id, bank.name]),
        );
        return bankIds
            .map((bankId) => namesById.get(bankId))
            .filter((name): name is string => name !== undefined);
    }

    function hasMultiSelection(bankId: string): boolean {
        return isSelected(bankId) && selectedIds.length > 1;
    }

    function deleteActionLabel(bankId: string): string {
        return hasMultiSelection(bankId) ? `删除所选题库` : "删除";
    }

    function moveToTopActionLabel(bankId: string): string {
        return hasMultiSelection(bankId)
            ? `将所选题库移到最上方`
            : "移动到最上方";
    }

    /** 复制指定模式的题库生成 Prompt（两个入口在导入菜单的「复制 Prompt」子菜单）。 */
    async function copyPrompt(mode: BankMode): Promise<void> {
        try {
            const [prompt, { writeText }] = await Promise.all([
                loadBankPrompt(mode),
                import("clipboard-polyfill"),
            ]);
            await writeText(prompt);
            toastStore.show(
                `已复制「${BANK_PROMPT_META[mode].label}」Prompt`,
                "粘贴到 AI 对话中，并附上原始内容",
                "success",
            );
            appSound.play("clipboard-copy");
        } catch {
            toastStore.show(
                "复制失败",
                "剪贴板不可用，请检查权限",
                "destructive",
            );
            appSound.play("action-failed");
        }
    }

    /** 走一次导入会话：文件选择与拖拽投放共用同一套逻辑。 */
    async function importFiles(files: File[]): Promise<void> {
        if (files.length === 0 || isImportInFlight(importState)) return;

        importState = importReading();
        try {
            const session = await BankImportSession.create(source, files);
            importState = promptState(session, session.currentPrompt());
        } finally {
            // 读文件中途抛错：状态还停在 reading，得自己收回 idle
            if (importState.kind === "reading") importState = importIdle();
        }
    }

    async function onFileChosen(e: Event): Promise<void> {
        const input = e.currentTarget as HTMLInputElement;
        const files = Array.from(input.files ?? []);
        input.value = "";
        await importFiles(files);
    }

    // ── 拖入文件导入 ──────────────────────────────────────────────────
    // 监听挂在 window 上：拖到应用任意位置都能导入，不要求命中某个 UI。

    function hasDraggedFiles(event: DragEvent): boolean {
        const types = event.dataTransfer?.types;
        return types ? Array.from(types).includes("Files") : false;
    }

    function onWindowDragEnter(event: DragEvent): void {
        if (!hasDraggedFiles(event)) return;
        dragDepth += 1;
    }

    function onWindowDragOver(event: DragEvent): void {
        if (!hasDraggedFiles(event)) return;
        // 必须 preventDefault，否则浏览器会直接打开文件
        event.preventDefault();
        if (event.dataTransfer) {
            event.dataTransfer.dropEffect = "copy";
        }
    }

    function onWindowDragLeave(event: DragEvent): void {
        // 拖出窗口时 relatedTarget 为 null，直接清零（有些浏览器此时 types 已清空）
        if (event.relatedTarget === null) {
            dragDepth = 0;
            return;
        }
        if (!hasDraggedFiles(event)) return;
        dragDepth = Math.max(0, dragDepth - 1);
    }

    async function onWindowDrop(event: DragEvent): Promise<void> {
        if (!hasDraggedFiles(event)) return;
        event.preventDefault();
        dragDepth = 0;
        await importFiles(Array.from(event.dataTransfer?.files ?? []));
    }

    $effect(() => {
        if (overwriteRequest) {
            selectedOverwriteTarget = CREATE_NEW_CHOICE;
        }
    });

    async function answerOverwrite(choice: ImportResolveChoice): Promise<void> {
        const state = importState;
        if (state.kind !== "asking" || state.busy) return;

        importState = startAnswering(state);
        try {
            const prompt = await state.session.resolveOverwrite(choice);
            importState = promptState(state.session, prompt);
        } finally {
            importState = stopAnswering(importState);
        }
    }

    function openFileImport(): void {
        if (isImportInFlight(importState)) return;
        fileInput?.click();
    }

    async function importFromClipboard(): Promise<void> {
        if (isImportInFlight(importState)) return;

        importState = importReading();
        try {
            const session = await BankImportSession.createFromClipboard(source);
            importState = promptState(session, session.currentPrompt());
        } finally {
            if (importState.kind === "reading") importState = importIdle();
        }
    }

    function startRename(bankId: string, name: string): void {
        closeMenus(true);
        bankDialog = { kind: "rename", bankId, name };
    }

    async function duplicateBank(bankId: string): Promise<void> {
        closeMenus(true);
        const result = await source.duplicateBank(bankId);
        if (result.kind === "ok") {
            appSound.play("data-imported");
            return;
        }
        appSound.play("action-failed");
        if (result.kind === "quota") {
            importState = importReport({
                title: "创建副本失败",
                text: "浏览器存储空间不足，无法创建副本。",
            });
            return;
        }
        importState = importReport({
            title: "创建副本失败",
            text: result.errors.join("；"),
        });
    }

    function commitRename(bankId: string, nextName: string): void {
        if (bankDialog.kind !== "rename") return;
        const trimmed = nextName.trim();
        if (trimmed && trimmed !== bankDialog.name) {
            source.renameBank(bankId, trimmed);
            // 结果音自己会响：这次关闭就不再补 dialog-close
            muteCloseSound();
            appSound.play("bank-renamed");
        }
        bankDialog = { kind: "none" };
    }

    function startDelete(bankIds: string[]): void {
        closeMenus(true);
        bankDialog = {
            kind: "delete",
            bankIds,
            names: namesForIds(bankIds),
        };
    }

    function commitDelete(bankIds: string[]): void {
        if (bankDialog.kind !== "delete") return;
        // 删除结果音会盖住退场音，这一下不再补 dialog-close
        muteCloseSound();
        bankDialog = { kind: "none" };
        closeMenus(true);
        const deleted = new Set(bankIds);
        selectedIds = selectedIds.filter((bankId) => !deleted.has(bankId));
        if (selectionAnchorId !== null && deleted.has(selectionAnchorId)) {
            selectionAnchorId = null;
        }
        for (const bankId of bankIds) {
            source.removeBank(bankId);
        }
        appSound.play("bank-deleted");
    }

    function pickBank(bankId: string): void {
        // 点的是当前题库：什么都不做，也不该响（否则每次点当前项都有一声）。
        if (source.getActiveBank()?.id === bankId) return;
        router.setActiveBank(bankId);
        appSound.play("bank-switch");
    }

    function handleBankClick(event: MouseEvent, bankId: string): void {
        if (!supportsMultiSelection()) {
            clearSelection();
            pickBank(bankId);
            return;
        }

        applySelection(
            selectSidebarItem(
                {
                    selectedIds,
                    anchorId: selectionAnchorId,
                },
                orderedIds(),
                bankId,
                {
                    shiftKey: event.shiftKey,
                    metaKey: event.metaKey,
                },
            ),
        );
        pickBank(bankId);
    }

    function prepareContextMenu(bankId: string): void {
        if (!supportsMultiSelection()) {
            selectOnly(bankId);
        } else {
            applySelection(
                selectSidebarItemFromContextMenu(
                    {
                        selectedIds,
                        anchorId: selectionAnchorId,
                    },
                    orderedIds(),
                    bankId,
                ),
            );
        }
    }

    function prepareDropdownMenu(bankId: string): void {
        prepareContextMenu(bankId);
    }

    function isMenuOpen(kind: "dropdown" | "context", bankId: string): boolean {
        return (
            menuOverlay.kind === "open" &&
            menuOverlay.menuKind === kind &&
            menuOverlay.bankId === bankId
        );
    }

    function handleMenuOpenChange(
        kind: "dropdown" | "context",
        bankId: string,
        open: boolean,
    ): void {
        if (open) {
            clearMenuDismissTimer();
            menuOverlay = { kind: "open", menuKind: kind, bankId };
        } else if (
            menuOverlay.kind === "open" &&
            menuOverlay.menuKind === kind &&
            menuOverlay.bankId === bankId
        ) {
            menuOverlay = { kind: "closed" };
        }
    }

    function moveSelectionToTop(bankId: string): void {
        closeMenus(true);
        source.moveBanksToTop(selectionScopeFor(bankId));
        appSound.play("banks-moved");
    }

    function startExport(bankIds: string[]): void {
        closeMenus(true);
        const hasProgress = bankIds.some(
            (bankId) => !isUntouchedStoredState(loadStoredState(bankId)),
        );
        let defaultPercent = 0;
        if (bankIds.length === 1) {
            const targetId = bankIds[0];
            const summary = banks.find((b) => b.id === targetId);
            const questions = readBankQuestions(targetId);
            if (summary && questions) {
                defaultPercent = computeBankProgressPercent(
                    summary.mode,
                    questions,
                    loadStoredState(targetId),
                );
            }
        }
        bankDialog = {
            kind: "export",
            bankIds,
            names: namesForIds(bankIds),
            hasProgress,
            defaultPercent,
        };
    }

    async function commitExport(payload: ExportConfirmPayload): Promise<void> {
        if (bankDialog.kind !== "export") return;
        muteCloseSound();
        bankDialog = { kind: "none" };
        const result = await exportBanks(source, payload.bankIds, {
            includeQuestions: payload.includeQuestions,
            includeProgress: payload.includeProgress,
            ...(payload.filename === undefined
                ? {}
                : { filename: payload.filename }),
        });
        if (!result.ok) {
            importState = importReport(result.message);
        } else if (result.warning) {
            importState = importReport({
                title: "题库已导出",
                text: result.warning,
            });
        } else {
            appSound.play("bank-exported");
        }
    }

    function exportActionLabel(bankId: string): string {
        return hasMultiSelection(bankId)
            ? `导出已选 ${selectedIds.length} 个题库…`
            : "导出…";
    }

    function shouldShowSelectionLabel(bankId: string): boolean {
        return hasMultiSelection(bankId);
    }

    function shouldShowSingleBankDetails(bankId: string): boolean {
        return !hasMultiSelection(bankId);
    }
</script>

<svelte:window
    onkeydown={handleGlobalSettingsShortcut}
    ondragenter={onWindowDragEnter}
    ondragover={onWindowDragOver}
    ondragleave={onWindowDragLeave}
    ondrop={onWindowDrop}
/>

{#if isDraggingFile}
    <!-- 拖入文件时的投放提示：纯提示层，不拦截鼠标事件 -->
    <div
        class="pointer-events-none fixed inset-0 z-(--z-blocker) flex items-center justify-center bg-background/70 backdrop-blur-[2px]"
    >
        <div class="text-center">
            <p class="text-foreground text-lg font-semibold">松开以导入题库</p>
            <p class="text-muted-foreground mt-1 text-sm">可一次拖入多个文件</p>
        </div>
    </div>
{/if}

<Sidebar.Root collapsible="icon">
    <DotPattern
        variant="corner"
        corner="bottom-left"
        class="text-muted -z-1 transition-opacity duration-200 ease-emphasized motion-reduce:transition-none group-data-[collapsible=icon]:opacity-0"
    />
    {#if menuOverlay.kind !== "closed"}
        <button
            type="button"
            class="fixed inset-0 z-(--z-dialog) cursor-default bg-transparent"
            aria-label="关闭菜单"
            onclick={() => closeMenus()}
        ></button>
    {/if}

    <Sidebar.Header class="pt-3.5 pb-2.5">
        <button
            type="button"
            class="group/about focus-visible:ring-sidebar-ring flex h-10 w-full cursor-pointer items-center gap-3 overflow-hidden rounded-md text-left outline-none select-none focus-visible:ring-2"
            aria-label="关于 Quiz! aPP."
            title="关于 Quiz! aPP."
            onclick={() => (aboutOpen = true)}
            onpointerenter={() => void aboutDialogLoader.load()}
            onfocus={() => void aboutDialogLoader.load()}
        >
            <div
                class="text-sidebar-foreground flex size-8 shrink-0 items-center justify-center transition-transform duration-200 group-hover/about:-rotate-[8deg] motion-reduce:transition-none [&_svg]:size-6.5"
                aria-hidden="true"
            >
                {@html iconMonoRaw}
            </div>
            <div
                class={cn(
                    "text-sidebar-foreground flex shrink-0 items-center [&_svg]:h-4.5 [&_svg]:w-auto transition-[opacity,translate] duration-200 ease-emphasized group-hover/about:-translate-x-1 motion-reduce:transition-none",
                    showSidebarLogo
                        ? "translate-x-0 opacity-100 delay-50"
                        : "pointer-events-none -translate-x-2 opacity-0 duration-150 delay-0",
                )}
                aria-hidden="true"
            >
                {@html logoRaw}
            </div>
        </button>
    </Sidebar.Header>

    <!--
        题库多到装不下时（展开态与收起后的图标栏均支持纵向滚动），上下两端各留一段渐变，
        提示「这边还有」。由通用 `<ScrollFade>` 经 `mask-image` 擦淡，露出来的是侧边栏真实底色。
    -->
    <ScrollFade
        class="min-h-0 flex-1"
        hideScrollbar
        viewportClass="flex flex-col gap-0 select-none"
        viewportProps={{
            "data-slot": "sidebar-content",
            "data-sidebar": "content",
        }}
    >
        {#if banks.length > 0}
            <Sidebar.Group>
                <Sidebar.GroupLabel>题库</Sidebar.GroupLabel>
                <SidebarImportMenu
                    disabled={importInFlight}
                    onImportFile={openFileImport}
                    onImportClipboard={() => void importFromClipboard()}
                    onCopyPrompt={(mode) => void copyPrompt(mode)}
                />
                <Sidebar.GroupContent>
                    <SidebarFilterBar
                        showFilters={showSidebarFilters}
                        {showModeFilter}
                        bind:searchQuery
                        {effectiveModeFilter}
                        showEmptyState={filteredBanks.length === 0 &&
                            hasActiveFilter}
                        onModeFilterChange={(next) => (modeFilter = next)}
                        onClearFilters={clearFilters}
                    />
                    <Sidebar.Menu class="gap-1">
                        {#each filteredBanks as bank (bank.id)}
                            <SidebarBankItem
                                {bank}
                                badge={bankBadges.get(bank.id)}
                                isActive={bank.id === activeId}
                                isSelected={isSelected(bank.id)}
                                selectedCount={selectedIds.length}
                                showSelectionLabel={shouldShowSelectionLabel(
                                    bank.id,
                                )}
                                showSingleBankDetails={shouldShowSingleBankDetails(
                                    bank.id,
                                )}
                                exportLabel={exportActionLabel(bank.id)}
                                moveToTopLabel={moveToTopActionLabel(bank.id)}
                                deleteLabel={deleteActionLabel(bank.id)}
                                contextMenuOpen={isMenuOpen("context", bank.id)}
                                dropdownMenuOpen={isMenuOpen(
                                    "dropdown",
                                    bank.id,
                                )}
                                onBankClick={(event) =>
                                    handleBankClick(event, bank.id)}
                                onPrepareContextMenu={() =>
                                    prepareContextMenu(bank.id)}
                                onPrepareDropdownMenu={() =>
                                    prepareDropdownMenu(bank.id)}
                                onContextMenuOpenChange={(open) =>
                                    handleMenuOpenChange(
                                        "context",
                                        bank.id,
                                        open,
                                    )}
                                onDropdownMenuOpenChange={(open) =>
                                    handleMenuOpenChange(
                                        "dropdown",
                                        bank.id,
                                        open,
                                    )}
                                onRename={() =>
                                    startRename(bank.id, bank.name)}
                                onDuplicate={() => void duplicateBank(bank.id)}
                                onExport={() =>
                                    startExport(selectionScopeFor(bank.id))}
                                onMoveToTop={() => moveSelectionToTop(bank.id)}
                                onDelete={() =>
                                    startDelete(selectionScopeFor(bank.id))}
                            />
                        {/each}
                    </Sidebar.Menu>
                </Sidebar.GroupContent>
            </Sidebar.Group>
        {/if}
    </ScrollFade>

    <Sidebar.Footer>
        <Sidebar.Menu>
            <Sidebar.MenuItem>
                <Sidebar.MenuButton
                    onclick={() => globalSettingsDialog.show()}
                    onpointerenter={() => void globalSettingsLoader.load()}
                    onfocus={() => void globalSettingsLoader.load()}
                >
                    {#snippet tooltipContent()}
                        <span>{syncIssue || "全局设置"}</span>
                        <!-- 侧边栏收成图标栏时只剩这条 tooltip，快捷键只在这儿露出来 -->
                        <KbdGroup>
                            <Kbd>
                                {formatAppShortcut(
                                    APP_SHORTCUTS.toggleGlobalSettings.kbd,
                                )}
                            </Kbd>
                        </KbdGroup>
                    {/snippet}
                    <span class="relative inline-flex">
                        <IconAdjustments size={18} stroke={1.75} />
                        {#if syncIssue}
                            <span
                                class="bg-destructive absolute -end-0.5 -top-0.5 size-2 rounded-full"
                                aria-hidden="true"
                            ></span>
                        {/if}
                    </span>
                    <span
                        class="whitespace-nowrap transition-[opacity,translate] duration-200 delay-50 ease-emphasized motion-reduce:transition-none group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:-translate-x-1.5 group-data-[collapsible=icon]:opacity-0 group-data-[collapsible=icon]:duration-150 group-data-[collapsible=icon]:delay-0"
                    >
                        全局设置
                    </span>
                </Sidebar.MenuButton>
            </Sidebar.MenuItem>
        </Sidebar.Menu>
    </Sidebar.Footer>

    <Sidebar.Rail />
</Sidebar.Root>

<LazyDialog
    open={globalSettingsDialog.open}
    onOpenChange={(next) =>
        next ? globalSettingsDialog.show() : globalSettingsDialog.close()}
    loader={globalSettingsLoader}
    shortcutId="toggleGlobalSettings"
    title="全局设置"
    skipCloseSound={() => globalSettingsDialog.consumeSkipCloseSound()}
>
    {#snippet children(GlobalSettings)}
        <GlobalSettings onClose={() => globalSettingsDialog.close()} />
    {/snippet}
</LazyDialog>

<LazyDialog
    bind:open={aboutOpen}
    loader={aboutDialogLoader}
    variant="about"
    title="关于"
>
    {#snippet children(AboutDialog)}
        <AboutDialog />
    {/snippet}
</LazyDialog>

<input
    bind:this={fileInput}
    type="file"
    accept="application/json,.json,.txt,text/plain"
    multiple
    class="hidden"
    onchange={onFileChosen}
/>

<SidebarRenameDialog
    request={renameRequest}
    onClose={() => (bankDialog = { kind: "none" })}
    onConfirm={commitRename}
/>

<SidebarImportReportDialog
    message={importMessage}
    onClose={() => (importState = importIdle())}
/>

<SidebarDeleteDialog
    request={deleteRequest}
    onClose={() => (bankDialog = { kind: "none" })}
    onConfirm={commitDelete}
/>

<SidebarExportDialog
    request={exportRequest}
    onClose={() => (bankDialog = { kind: "none" })}
    onConfirm={commitExport}
/>

<SidebarOverwriteDialog
    request={overwriteRequest}
    createNewValue={CREATE_NEW_CHOICE}
    bind:selectedTarget={selectedOverwriteTarget}
    onAnswer={answerOverwrite}
/>
