<script lang="ts">
    import { onMount, type Component } from "svelte";
    import * as Sidebar from "$lib/components/ui/sidebar";
    import * as Dialog from "$lib/components/ui/dialog";
    import * as ContextMenu from "$lib/components/ui/context-menu";
    import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
    import { Button } from "$lib/components/ui/button";
    import { Input } from "$lib/components/ui/input";
    import { Kbd, KbdGroup } from "$lib/components/ui/kbd";
    import { modKeyLabel } from "$lib/platform";
    import { writeText } from "clipboard-polyfill";
    import IconExport from "@tabler/icons-svelte/icons/upload";
    import IconAdd from "@tabler/icons-svelte/icons/circle-dashed-plus";
    import IconAddSquare from "@tabler/icons-svelte/icons/code-variable-plus";
    import IconClipboard from "@tabler/icons-svelte/icons/clipboard";
    import IconFileImport from "@tabler/icons-svelte/icons/file-import";
    import IconPromptCopy from "@tabler/icons-svelte/icons/message-circle-share";
    import IconDots from "@tabler/icons-svelte/icons/dots";
    import IconEdit from "@tabler/icons-svelte/icons/edit";
    import IconTrash from "@tabler/icons-svelte/icons/trash";
    import IconArrowUp from "@tabler/icons-svelte/icons/arrow-big-up-lines";
    import IconBooks from "@tabler/icons-svelte/icons/books";
    import IconAdjustments from "@tabler/icons-svelte/icons/adjustments";
    import { toastStore } from "@/features/toast.svelte";
    import { appSound, attachOverlaySound } from "@/sound";

    /**
     * 全局设置对话框是**按需加载**的。
     *
     * 它一直挂在侧边栏上（哪怕从没打开过），而里面是「设置 + 云同步」两整块 UI。
     * 现在改成：首屏之后空闲时预热一次（不跟首屏抢带宽），真要用（点齿轮 / 快捷键）
     * 时确保它在加载——通常预热早就完成了，所以打开时感觉不到等待。
     */
    let SettingsDialog = $state<Component<{ open: boolean }> | null>(null);
    let loadingDialog = false;

    function loadSettingsDialog(): void {
        if (loadingDialog || SettingsDialog !== null) return;
        loadingDialog = true;
        void import("../settings/GlobalSettings.svelte").then((module) => {
            SettingsDialog = module.default;
        });
    }

    $effect(() => {
        if (globalSettingsDialog.open) loadSettingsDialog();
    });

    onMount(() => {
        // 空闲了再拉：不抢首屏带宽，但用户点齿轮时基本已经就绪
        if (typeof requestIdleCallback === "function") {
            const handle = requestIdleCallback(() => loadSettingsDialog());
            return () => cancelIdleCallback(handle);
        }
        const timer = setTimeout(loadSettingsDialog, IDLE_PREFETCH_MS);
        return () => clearTimeout(timer);
    });
    import { syncEngine } from "@/features/sync/engine.svelte";
    import { labelOf, toneOf } from "@/features/sync/indicator";
    import { globalSettingsDialog } from "@/features/globalSettingsDialog.svelte";
    import { handleGlobalSettingsShortcut } from "@/features/globalSettingsShortcut";
    import { IDLE_PREFETCH_MS, SHORTCUTS } from "@/config";
    import { syncConfigStore } from "@/features/sync/config.svelte";
    import { exportBank, BankImportSession } from "@/features/bankFiles";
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
        BANK_PROMPT_MODES,
        getBankPrompt,
    } from "@/features/bankPrompts";
    import { BANK_MODE_META } from "@/features/bankModeMeta";
    import type { BankMode } from "@/types";
    import {
        reconcileSidebarSelection,
        selectSidebarItem,
        selectSidebarItemFromContextMenu,
    } from "@/features/sidebarSelection";
    import type { QuizSource } from "@/source/types";

    let { source }: { source: QuizSource } = $props();
    const sidebar = Sidebar.useSidebar();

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
    let activeHash = $state(source.getActiveBank()?.hash ?? null);

    $effect(() => {
        const unsubscribe = source.subscribe(() => {
            const nextBanks = source.listBanks();
            banks = nextBanks;
            activeHash = source.getActiveBank()?.hash ?? null;
            applySelection(
                reconcileSidebarSelection(
                    {
                        selectedHashes,
                        anchorHash: selectionAnchorHash,
                    },
                    nextBanks.map((bank) => bank.hash),
                ),
            );
        });
        return unsubscribe;
    });

    $effect(() => {
        if (supportsMultiSelection()) return;
        if (selectedHashes.length === 0 && selectionAnchorHash === null) return;
        clearSelection();
    });

    let fileInput: HTMLInputElement | null = $state(null);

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

    let selectedHashes = $state<string[]>([]);
    let selectionAnchorHash = $state<string | null>(null);
    let activeMenu = $state<{
        kind: "dropdown" | "context";
        hash: string;
    } | null>(null);
    let menuDismissGuard = $state(false);
    let menuDismissTimer: ReturnType<typeof setTimeout> | null = null;
    type BankDialogState =
        | { kind: "none" }
        | { kind: "rename"; hash: string; name: string }
        | { kind: "delete"; hashes: string[]; names: string[] };

    let bankDialog = $state<BankDialogState>({ kind: "none" });
    let renameInput = $state("");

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
        setTimeout(() => (closeSoundHandled = false), 0);
    }

    attachOverlaySound(() => anyDialogOpen, {
        skipClose: () => closeSoundHandled,
    });

    function orderedHashes(): string[] {
        return banks.map((bank) => bank.hash);
    }

    function applySelection(selection: {
        selectedHashes: string[];
        anchorHash: string | null;
    }): void {
        selectedHashes = selection.selectedHashes;
        selectionAnchorHash = selection.anchorHash;
    }

    function clearSelection(): void {
        applySelection({ selectedHashes: [], anchorHash: null });
    }

    function armMenuDismissGuard(): void {
        if (menuDismissTimer !== null) {
            clearTimeout(menuDismissTimer);
        }

        menuDismissGuard = true;
        menuDismissTimer = setTimeout(() => {
            menuDismissGuard = false;
            menuDismissTimer = null;
        }, 0);
    }

    function closeMenus(useDismissGuard: boolean = false): void {
        activeMenu = null;
        if (useDismissGuard) {
            armMenuDismissGuard();
        }
    }

    function supportsMultiSelection(): boolean {
        return sidebar.state !== "collapsed";
    }

    function selectOnly(hash: string): void {
        applySelection({
            selectedHashes: [hash],
            anchorHash: hash,
        });
    }

    function isSelected(hash: string): boolean {
        return selectedHashes.includes(hash);
    }

    function selectionScopeFor(hash: string): string[] {
        return isSelected(hash) && selectedHashes.length > 0
            ? selectedHashes
            : [hash];
    }

    function namesForHashes(hashes: readonly string[]): string[] {
        const namesByHash = new Map(
            banks.map((bank) => [bank.hash, bank.name]),
        );
        return hashes
            .map((hash) => namesByHash.get(hash))
            .filter((name): name is string => name !== undefined);
    }

    function hasMultiSelection(hash: string): boolean {
        return isSelected(hash) && selectedHashes.length > 1;
    }

    function deleteActionLabel(hash: string): string {
        return hasMultiSelection(hash) ? `删除所选题库` : "删除";
    }

    function moveToTopActionLabel(hash: string): string {
        return hasMultiSelection(hash)
            ? `将所选题库移到最上方`
            : "移动到最上方";
    }

    function deleteDialogTitle(): string {
        if (bankDialog.kind !== "delete") return "删除题库";
        return bankDialog.hashes.length > 1
            ? `删除 ${bankDialog.hashes.length} 个题库`
            : "删除题库";
    }

    function deleteDialogDescription(): string {
        if (bankDialog.kind !== "delete") return "";
        if (bankDialog.hashes.length === 1) {
            return `确定删除「${bankDialog.names[0]}」？该题库的题目内容和学习进度都会被清除，无法撤销。`;
        }

        return `确定删除已选中的 ${bankDialog.hashes.length} 个题库？这些题库的题目内容和学习进度都会被清除，无法撤销。`;
    }

    /** 复制指定模式的题库生成 Prompt（两个入口在导入菜单的「复制 Prompt」子菜单）。 */
    async function copyPrompt(mode: BankMode): Promise<void> {
        const prompt = getBankPrompt(mode);
        try {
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

    async function answerOverwrite(overwrite: boolean): Promise<void> {
        const state = importState;
        if (state.kind !== "asking" || state.busy) return;

        importState = startAnswering(state);
        try {
            const prompt = await state.session.resolveOverwrite(overwrite);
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

    function startRename(hash: string, name: string): void {
        closeMenus(true);
        bankDialog = { kind: "rename", hash, name };
        renameInput = name;
    }

    function commitRename(): void {
        if (bankDialog.kind !== "rename") return;
        const trimmed = renameInput.trim();
        if (trimmed && trimmed !== bankDialog.name) {
            source.renameBank(bankDialog.hash, trimmed);
            // 结果音自己会响：这次关闭就不再补 dialog-close
            muteCloseSound();
            appSound.play("bank-renamed");
        }
        bankDialog = { kind: "none" };
    }

    function startDelete(hashes: string[]): void {
        closeMenus(true);
        bankDialog = {
            kind: "delete",
            hashes,
            names: namesForHashes(hashes),
        };
    }

    function commitDelete(): void {
        if (bankDialog.kind !== "delete") return;
        const hashes = bankDialog.hashes;
        // 删除结果音会盖住退场音，这一下不再补 dialog-close
        muteCloseSound();
        bankDialog = { kind: "none" };
        closeMenus(true);
        const deleted = new Set(hashes);
        selectedHashes = selectedHashes.filter((hash) => !deleted.has(hash));
        if (selectionAnchorHash !== null && deleted.has(selectionAnchorHash)) {
            selectionAnchorHash = null;
        }
        for (const hash of hashes) {
            source.removeBank(hash);
        }
        appSound.play("bank-deleted");
    }

    function pickBank(hash: string): void {
        // 点的是当前题库：什么都不做，也不该响（否则每次点当前项都有一声）。
        if (source.getActiveBank()?.hash === hash) return;
        source.setActiveBank(hash);
        appSound.play("bank-switch");
    }

    function handleBankClick(event: MouseEvent, hash: string): void {
        if (!supportsMultiSelection()) {
            clearSelection();
            pickBank(hash);
            return;
        }

        applySelection(
            selectSidebarItem(
                {
                    selectedHashes,
                    anchorHash: selectionAnchorHash,
                },
                orderedHashes(),
                hash,
                {
                    shiftKey: event.shiftKey,
                    metaKey: event.metaKey,
                },
            ),
        );
        pickBank(hash);
    }

    function prepareContextMenu(hash: string): void {
        if (!supportsMultiSelection()) {
            selectOnly(hash);
        } else {
            applySelection(
                selectSidebarItemFromContextMenu(
                    {
                        selectedHashes,
                        anchorHash: selectionAnchorHash,
                    },
                    orderedHashes(),
                    hash,
                ),
            );
        }
    }

    function prepareDropdownMenu(hash: string): void {
        prepareContextMenu(hash);
    }

    function isMenuOpen(kind: "dropdown" | "context", hash: string): boolean {
        return activeMenu?.kind === kind && activeMenu.hash === hash;
    }

    function handleMenuOpenChange(
        kind: "dropdown" | "context",
        hash: string,
        open: boolean,
    ): void {
        if (open) {
            if (menuDismissTimer !== null) {
                clearTimeout(menuDismissTimer);
                menuDismissTimer = null;
            }
            menuDismissGuard = false;
        }
        activeMenu = open ? { kind, hash } : null;
    }

    function moveSelectionToTop(hash: string): void {
        closeMenus(true);
        source.moveBanksToTop(selectionScopeFor(hash));
        appSound.play("banks-moved");
    }

    async function handleExport(hash: string): Promise<void> {
        closeMenus(true);
        const result = await exportBank(source, hash);
        if (!result.ok) {
            // 失败会摊一张对话框，开合音已经是反馈，别再叠 error
            importState = importReport(result.message);
        } else if (result.warning) {
            importState = importReport({
                title: "题库已导出",
                text: result.warning,
            });
        } else {
            // 纯成功没有对话框：这一声是唯一的反馈
            appSound.play("bank-exported");
        }
    }

    function shouldShowSelectionLabel(hash: string): boolean {
        return hasMultiSelection(hash);
    }

    function shouldShowSingleBankDetails(hash: string): boolean {
        return !hasMultiSelection(hash);
    }
</script>

{#snippet bankActionItems(
    bank: (typeof banks)[number],
    kind: "dropdown" | "context",
)}
    {#if shouldShowSelectionLabel(bank.hash)}
        {#if kind === "dropdown"}
            <DropdownMenu.Label>
                已选 {selectedHashes.length} 个题库
            </DropdownMenu.Label>
            <DropdownMenu.Separator />
        {:else}
            <ContextMenu.Label>
                已选 {selectedHashes.length} 个题库
            </ContextMenu.Label>
            <ContextMenu.Separator />
        {/if}
    {/if}

    {#if shouldShowSingleBankDetails(bank.hash)}
        {#if kind === "dropdown"}
            <DropdownMenu.Item
                onSelect={() => startRename(bank.hash, bank.name)}
            >
                <IconEdit size={14} stroke={1.75} />
                <span>重命名</span>
            </DropdownMenu.Item>
            <DropdownMenu.Item onSelect={() => handleExport(bank.hash)}>
                <IconExport size={14} stroke={1.75} />
                <span>导出</span>
            </DropdownMenu.Item>
            <DropdownMenu.Separator />
            <DropdownMenu.Label
                class="text-muted-foreground/60 font-mono text-[11px] font-normal"
            >
                {bank.hash}
            </DropdownMenu.Label>
            <DropdownMenu.Separator />
        {:else}
            <ContextMenu.Item
                onSelect={() => startRename(bank.hash, bank.name)}
            >
                <IconEdit size={14} stroke={1.75} />
                <span>重命名</span>
            </ContextMenu.Item>
            <ContextMenu.Item onSelect={() => handleExport(bank.hash)}>
                <IconExport size={14} stroke={1.75} />
                <span>导出</span>
            </ContextMenu.Item>
            <ContextMenu.Separator />
            <ContextMenu.Label
                class="text-muted-foreground/60 font-mono text-[11px] font-normal"
            >
                {bank.hash}
            </ContextMenu.Label>
            <ContextMenu.Separator />
        {/if}
    {/if}

    {#if kind === "dropdown"}
        <DropdownMenu.Item onSelect={() => moveSelectionToTop(bank.hash)}>
            <IconArrowUp size={14} stroke={1.75} />
            <span>{moveToTopActionLabel(bank.hash)}</span>
        </DropdownMenu.Item>
        <DropdownMenu.Item
            variant="destructive"
            onSelect={() => startDelete(selectionScopeFor(bank.hash))}
        >
            <IconTrash size={14} stroke={1.75} />
            <span>{deleteActionLabel(bank.hash)}</span>
        </DropdownMenu.Item>
    {:else}
        <ContextMenu.Item onSelect={() => moveSelectionToTop(bank.hash)}>
            <IconArrowUp size={14} stroke={1.75} />
            <span>{moveToTopActionLabel(bank.hash)}</span>
        </ContextMenu.Item>
        <ContextMenu.Item
            variant="destructive"
            onSelect={() => startDelete(selectionScopeFor(bank.hash))}
        >
            <IconTrash size={14} stroke={1.75} />
            <span>{deleteActionLabel(bank.hash)}</span>
        </ContextMenu.Item>
    {/if}
{/snippet}

{#snippet importMenuContent()}
    <DropdownMenu.Content side="right" align="start" class="w-60">
        <DropdownMenu.Item
            disabled={importInFlight}
            onSelect={() => openFileImport()}
        >
            <IconFileImport size={14} stroke={1.75} />
            <span>从文件导入</span>
        </DropdownMenu.Item>
        <DropdownMenu.Item
            disabled={importInFlight}
            onSelect={() => void importFromClipboard()}
        >
            <IconClipboard size={14} stroke={1.75} />
            <span>从剪贴板导入</span>
        </DropdownMenu.Item>
        <DropdownMenu.Separator />
        <DropdownMenu.Sub>
            <DropdownMenu.SubTrigger
                class="text-muted-foreground justify-end text-right text-xs"
                disabled={importInFlight}
            >
                <span>复制 Prompt</span>
                <IconPromptCopy size={12} stroke={1.75} />
            </DropdownMenu.SubTrigger>
            <DropdownMenu.SubContent class="w-56">
                {#each BANK_PROMPT_MODES as mode (mode)}
                    {@const meta = BANK_PROMPT_META[mode]}
                    <DropdownMenu.Item
                        class="gap-2"
                        onSelect={() => void copyPrompt(mode)}
                    >
                        <meta.icon size={14} stroke={1.75} />
                        <span class="flex min-w-0 flex-col">
                            <span>{meta.label}</span>
                            <span class="text-muted-foreground text-[11px]">
                                {meta.description}
                            </span>
                        </span>
                    </DropdownMenu.Item>
                {/each}
            </DropdownMenu.SubContent>
        </DropdownMenu.Sub>
    </DropdownMenu.Content>
{/snippet}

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
    {#if activeMenu !== null || menuDismissGuard}
        <button
            type="button"
            class="fixed inset-0 z-(--z-dialog) cursor-default bg-transparent"
            aria-label="关闭菜单"
            onclick={() => closeMenus()}
        ></button>
    {/if}

    <Sidebar.Header>
        <Sidebar.Menu>
            <Sidebar.MenuItem>
                <Sidebar.MenuButton
                    size="lg"
                    class="cursor-default data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
                >
                    {#snippet child({ props })}
                        <div {...props}>
                            <div
                                class="bg-sidebar-primary text-sidebar-primary-foreground flex aspect-square size-8 items-center justify-center rounded-lg"
                            >
                                <IconBooks size={18} stroke={1.75} />
                            </div>
                            <div
                                class="grid flex-1 text-left text-sm leading-tight"
                            >
                                <span class="truncate font-semibold"
                                    >Quiz! bANK.</span
                                >
                                <span class="truncate text-xs opacity-70"
                                    >题库</span
                                >
                            </div>
                        </div>
                    {/snippet}
                </Sidebar.MenuButton>
            </Sidebar.MenuItem>
        </Sidebar.Menu>
    </Sidebar.Header>

    <Sidebar.Content class="select-none">
        <Sidebar.Group>
            <Sidebar.GroupLabel>题库</Sidebar.GroupLabel>
            {#if banks.length != 0}
                <DropdownMenu.Root>
                    <DropdownMenu.Trigger
                        disabled={importInFlight}
                    >
                        {#snippet child({ props })}
                            <Sidebar.GroupAction {...props} title="导入题库">
                                <IconAddSquare size={16} stroke={1.75} />
                                <span class="sr-only">导入题库</span>
                            </Sidebar.GroupAction>
                        {/snippet}
                    </DropdownMenu.Trigger>
                    {@render importMenuContent()}
                </DropdownMenu.Root>
            {/if}
            <Sidebar.GroupContent>
                <Sidebar.Menu class="gap-1">
                    {#each banks as bank (bank.hash)}
                        {@const modeMeta = BANK_MODE_META[bank.mode]}
                        <ContextMenu.Root
                            open={isMenuOpen("context", bank.hash)}
                            onOpenChange={(open) =>
                                handleMenuOpenChange(
                                    "context",
                                    bank.hash,
                                    open,
                                )}
                        >
                            <ContextMenu.Trigger>
                                {#snippet child({ props })}
                                    <Sidebar.MenuItem
                                        {...props}
                                        oncontextmenucapture={() =>
                                            prepareContextMenu(bank.hash)}
                                    >
                                        <Sidebar.MenuButton
                                            isActive={bank.hash === activeHash}
                                            class={[
                                                "group/btn",
                                                isSelected(bank.hash)
                                                    ? "ring-sidebar-ring/50 bg-sidebar-accent/60 text-sidebar-accent-foreground ring-1"
                                                    : undefined,
                                            ]}
                                            onclick={(event) =>
                                                handleBankClick(
                                                    event,
                                                    bank.hash,
                                                )}
                                            tooltipContent={bank.name}
                                        >
                                            <span
                                                class="hidden group-data-[collapsible=icon]:inline-flex"
                                                aria-hidden="true"
                                            >
                                                <!-- 收起态：首字母 + 右下角模式小图标 -->
                                                <span
                                                    class="relative inline-flex size-4 items-center justify-center text-sm font-medium"
                                                >
                                                    {bank.name.charAt(0)}
                                                    <modeMeta.icon
                                                        stroke={2.25}
                                                        class="text-sidebar-foreground absolute left-0 top-0 size-8! group-hover/btn:opacity-10 opacity-0 duration-300"
                                                    />
                                                </span>
                                            </span>
                                            <!-- 展开态：模式前缀图标 -->
                                            <modeMeta.icon
                                                size={14}
                                                stroke={1.75}
                                                class="text-muted-foreground shrink-0 group-data-[collapsible=icon]:hidden"
                                            />
                                            <span
                                                class="flex-1 truncate text-left group-data-[collapsible=icon]:hidden"
                                            >
                                                {bank.name}
                                                <span
                                                    class="text-sidebar-foreground/50 ml-1 text-[11px] font-normal tabular-nums"
                                                >
                                                    {bank.count}
                                                </span>
                                            </span>
                                        </Sidebar.MenuButton>

                                        <DropdownMenu.Root
                                            open={isMenuOpen(
                                                "dropdown",
                                                bank.hash,
                                            )}
                                            onOpenChange={(open) =>
                                                handleMenuOpenChange(
                                                    "dropdown",
                                                    bank.hash,
                                                    open,
                                                )}
                                        >
                                            <DropdownMenu.Trigger>
                                                {#snippet child({ props })}
                                                    <Sidebar.MenuAction
                                                        {...props}
                                                        onclick={() =>
                                                            prepareDropdownMenu(
                                                                bank.hash,
                                                            )}
                                                        showOnHover
                                                    >
                                                        <IconDots
                                                            size={14}
                                                            stroke={1.75}
                                                        />
                                                        <span class="sr-only"
                                                            >操作</span
                                                        >
                                                    </Sidebar.MenuAction>
                                                {/snippet}
                                            </DropdownMenu.Trigger>
                                            <DropdownMenu.Content
                                                side="right"
                                                align="start"
                                                class="w-52"
                                            >
                                                {@render bankActionItems(
                                                    bank,
                                                    "dropdown",
                                                )}
                                            </DropdownMenu.Content>
                                        </DropdownMenu.Root>
                                    </Sidebar.MenuItem>
                                {/snippet}
                            </ContextMenu.Trigger>
                            <ContextMenu.Content
                                side="right"
                                align="start"
                                class="w-48"
                            >
                                {@render bankActionItems(bank, "context")}
                            </ContextMenu.Content>
                        </ContextMenu.Root>
                    {:else}
                        <Sidebar.MenuItem>
                            <DropdownMenu.Root>
                                <DropdownMenu.Trigger
                                    disabled={importInFlight}
                                >
                                    {#snippet child({ props })}
                                        <Sidebar.MenuButton
                                            {...props}
                                            class="text-sidebar-foreground/70 justify-center"
                                        >
                                            <IconAdd size={16} stroke={1.75} />
                                            <span class="sr-only">导入题库</span
                                            >
                                        </Sidebar.MenuButton>
                                    {/snippet}
                                </DropdownMenu.Trigger>
                                {@render importMenuContent()}
                            </DropdownMenu.Root>
                        </Sidebar.MenuItem>
                    {/each}
                </Sidebar.Menu>
            </Sidebar.GroupContent>
        </Sidebar.Group>
    </Sidebar.Content>

    <Sidebar.Footer>
        <Sidebar.Menu>
            <Sidebar.MenuItem>
                <Sidebar.MenuButton
                    onclick={() => globalSettingsDialog.show()}
                >
                    {#snippet tooltipContent()}
                        <span>{syncIssue || "全局设置"}</span>
                        <!-- 侧边栏收成图标栏时只剩这条 tooltip，快捷键只在这儿露出来 -->
                        <KbdGroup>
                            <Kbd>{modKeyLabel}</Kbd>
                            <Kbd>⇧</Kbd>
                            <Kbd
                                >{SHORTCUTS.toggleGlobalSettings.toUpperCase()}</Kbd
                            >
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
                    <span class="group-data-[collapsible=icon]:hidden"
                        >全局设置</span
                    >
                </Sidebar.MenuButton>
            </Sidebar.MenuItem>
        </Sidebar.Menu>
    </Sidebar.Footer>

    <Sidebar.Rail />
</Sidebar.Root>

{#if SettingsDialog}
    <SettingsDialog bind:open={globalSettingsDialog.open} />
{/if}


<input
    bind:this={fileInput}
    type="file"
    accept="application/json,.json"
    multiple
    class="hidden"
    onchange={onFileChosen}
/>

<Dialog.Root
    open={bankDialog.kind === "rename"}
    onOpenChange={(open) => {
        if (!open && bankDialog.kind === "rename") bankDialog = { kind: "none" };
    }}
>
    <Dialog.Content class="max-w-sm">
        <Dialog.Header>
            <Dialog.Title>重命名题库</Dialog.Title>
        </Dialog.Header>
        <Input
            bind:value={renameInput}
            placeholder="题库名称"
            onkeydown={(e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    commitRename();
                }
            }}
        />
        <Dialog.Footer>
            <Button
                variant="outline"
                onclick={() => (bankDialog = { kind: "none" })}
                >取消</Button
            >
            <Button onclick={commitRename}>保存</Button>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>

<Dialog.Root
    open={importMessage !== null}
    onOpenChange={(open) => {
        if (!open) importState = importIdle();
    }}
>
    <Dialog.Content class="max-w-sm">
        <Dialog.Header>
            <Dialog.Title>{importMessage?.title}</Dialog.Title>
            <Dialog.Description class="whitespace-pre-wrap">
                {importMessage?.text}
            </Dialog.Description>
        </Dialog.Header>
        <Dialog.Footer>
            <Button onclick={() => (importState = importIdle())}>知道了</Button>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>

<Dialog.Root
    open={bankDialog.kind === "delete"}
    onOpenChange={(open) => {
        if (!open && bankDialog.kind === "delete") bankDialog = { kind: "none" };
    }}
>
    <Dialog.Content class="max-w-sm">
        <Dialog.Header>
            <Dialog.Title>{deleteDialogTitle()}</Dialog.Title>
            <Dialog.Description>
                {deleteDialogDescription()}
            </Dialog.Description>
        </Dialog.Header>
        <Dialog.Footer>
            <Button
                variant="outline"
                onclick={() => (bankDialog = { kind: "none" })}
                >取消</Button
            >
            <Button variant="destructive" onclick={commitDelete}>删除</Button>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>

<Dialog.Root
    open={overwriteRequest !== null}
    onOpenChange={(open) => {
        if (!open) void answerOverwrite(false);
    }}
>
    <Dialog.Content class="max-w-sm">
        <Dialog.Header>
            <Dialog.Title>题库已存在</Dialog.Title>
            <Dialog.Description>
                「{overwriteRequest?.bankName}」已经在列表里，导入文件「{overwriteRequest?.fileName}」附带了进度备份。是否用文件中的进度替换当前进度？替换后无法撤销。
            </Dialog.Description>
        </Dialog.Header>
        <Dialog.Footer>
            <Button variant="outline" onclick={() => answerOverwrite(false)}
                >保留当前进度</Button
            >
            <Button variant="destructive" onclick={() => answerOverwrite(true)}
                >替换进度</Button
            >
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>
