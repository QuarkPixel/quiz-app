<script lang="ts" module>
    import { LazyComponent } from "@/lib/lazyComponent.svelte";
    import IconListDetails from "@tabler/icons-svelte/icons/list-details";
    import IconHistory from "@tabler/icons-svelte/icons/history";
    import IconCopyPlus from "@tabler/icons-svelte/icons/copy-plus";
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
    import * as Sidebar from "$lib/components/ui/sidebar";
    import * as Dialog from "$lib/components/ui/dialog";
    import * as ContextMenu from "$lib/components/ui/context-menu";
    import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
    import { Button } from "$lib/components/ui/button";
    import { Input } from "$lib/components/ui/input";
    import { Label } from "$lib/components/ui/label";
    import { Kbd, KbdGroup } from "$lib/components/ui/kbd";
    import { formatAppShortcut } from "$lib/platform";
    import iconMonoRaw from "/assets/icons/icon-mono.svg?raw";
    import logoRaw from "/assets/icons/logo.svg?raw";
    import { cn } from "$lib/utils";
    import IconExport from "@tabler/icons-svelte/icons/upload";
    import IconAddSquare from "@tabler/icons-svelte/icons/code-variable-plus";
    import IconClipboard from "@tabler/icons-svelte/icons/clipboard";
    import IconFileImport from "@tabler/icons-svelte/icons/file-import";
    import IconPromptCopy from "@tabler/icons-svelte/icons/message-circle-share";
    import IconDots from "@tabler/icons-svelte/icons/dots";
    import IconEdit from "@tabler/icons-svelte/icons/edit";
    import IconTrash from "@tabler/icons-svelte/icons/trash";
    import IconArrowUp from "@tabler/icons-svelte/icons/arrow-big-up-lines";
    import IconAdjustments from "@tabler/icons-svelte/icons/adjustments";
    import { appSound, attachOverlaySound } from "@/sound";
    import { bankImportBridge } from "@/features/bankImportBridge";

    $effect(() =>
        bankImportBridge.register({
            openFileImport,
            importFromClipboard,
            copyPrompt,
        }),
    );
    import { syncEngine } from "@/features/sync/engine.svelte";
    import { labelOf, toneOf } from "@/features/sync/indicator";
    import { globalSettingsDialog } from "@/features/globalSettingsDialog.svelte";
    import { handleGlobalSettingsShortcut } from "@/features/globalSettingsShortcut";
    import { APP_SHORTCUTS } from "@/config";
    import { syncConfigStore } from "@/features/sync/config.svelte";
    import {
        exportBanks,
        BankImportSession,
        type ImportResolveChoice,
    } from "@/features/bankFiles";
    import { isUntouchedStoredState, loadStoredState } from "@/store";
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
        loadBankPrompt,
    } from "@/features/bankPrompts";
    import { BANK_MODE_META } from "@/features/bankModeMeta";
    import type { BankMode } from "@/types";
    import {
        reconcileSidebarSelection,
        selectSidebarItem,
        selectSidebarItemFromContextMenu,
    } from "@/features/sidebarSelection";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import LazyDialog from "@/components/shared/LazyDialog.svelte";
    import type { QuizSource } from "@/source/types";
    import { useRouter } from "@/features/routing/context";

    let { source }: { source: QuizSource } = $props();
    const router = useRouter();
    const sidebar = Sidebar.useSidebar();
    const showSidebarLogo = $derived(sidebar.isMobile || sidebar.open);
    let aboutOpen = $state(false);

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
        | { kind: "delete"; hashes: string[]; names: string[] }
        | {
              kind: "export";
              hashes: string[];
              names: string[];
              hasProgress: boolean;
          };

    let bankDialog = $state<BankDialogState>({ kind: "none" });
    let renameInput = $state("");
    let exportIncludeQuestions = $state(true);
    let exportIncludeProgress = $state(true);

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
        router.setActiveBank(hash);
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

    function startExport(hashes: string[]): void {
        closeMenus(true);
        const hasProgress = hashes.some(
            (hash) => !isUntouchedStoredState(loadStoredState(hash)),
        );
        exportIncludeQuestions = true;
        exportIncludeProgress = hasProgress;
        bankDialog = {
            kind: "export",
            hashes,
            names: namesForHashes(hashes),
            hasProgress,
        };
    }

    async function commitExport(): Promise<void> {
        if (bankDialog.kind !== "export") return;
        const { hashes, hasProgress } = bankDialog;
        const includeQuestions = exportIncludeQuestions;
        const includeProgress = hasProgress && exportIncludeProgress;
        if (!includeQuestions && !includeProgress) return;
        muteCloseSound();
        bankDialog = { kind: "none" };
        const result = await exportBanks(source, hashes, {
            includeQuestions,
            includeProgress,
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

    function exportActionLabel(hash: string): string {
        return hasMultiSelection(hash)
            ? `导出已选 ${selectedHashes.length} 个题库…`
            : "导出…";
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
    {@const Menu = kind === "dropdown" ? DropdownMenu : ContextMenu}
    {#if shouldShowSelectionLabel(bank.hash)}
        <Menu.Label>
            已选 {selectedHashes.length} 个题库
        </Menu.Label>
        <Menu.Separator />
    {/if}

    {#if shouldShowSingleBankDetails(bank.hash)}
        <Menu.Item onSelect={() => startRename(bank.hash, bank.name)}>
            <IconEdit size={14} stroke={1.75} />
            <span>重命名</span>
        </Menu.Item>
        <Menu.Item onSelect={() => startExport(selectionScopeFor(bank.hash))}>
            <IconExport size={14} stroke={1.75} />
            <span>{exportActionLabel(bank.hash)}</span>
        </Menu.Item>
        <Menu.Separator />
        <Menu.Label
            class="text-muted-foreground/60 font-mono text-[11px] font-normal"
        >
            {bank.hash}
        </Menu.Label>
        <Menu.Separator />
    {:else}
        <Menu.Item onSelect={() => startExport(selectionScopeFor(bank.hash))}>
            <IconExport size={14} stroke={1.75} />
            <span>{exportActionLabel(bank.hash)}</span>
        </Menu.Item>
        <Menu.Separator />
    {/if}

    <Menu.Item onSelect={() => moveSelectionToTop(bank.hash)}>
        <IconArrowUp size={14} stroke={1.75} />
        <span>{moveToTopActionLabel(bank.hash)}</span>
    </Menu.Item>
    <Menu.Item
        variant="destructive"
        onSelect={() => startDelete(selectionScopeFor(bank.hash))}
    >
        <IconTrash size={14} stroke={1.75} />
        <span>{deleteActionLabel(bank.hash)}</span>
    </Menu.Item>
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
                        ? "opacity-100"
                        : "pointer-events-none opacity-0",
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
        viewportClass="flex flex-col gap-0 overflow-x-hidden select-none"
        viewportProps={{
            "data-slot": "sidebar-content",
            "data-sidebar": "content",
        }}
    >
        {#if banks.length > 0}
            <Sidebar.Group>
                <Sidebar.GroupLabel>题库</Sidebar.GroupLabel>
                <DropdownMenu.Root>
                    <DropdownMenu.Trigger disabled={importInFlight}>
                        {#snippet child({ props })}
                            <Sidebar.GroupAction {...props} title="导入题库">
                                <IconAddSquare size={16} stroke={1.75} />
                                <span class="sr-only">导入题库</span>
                            </Sidebar.GroupAction>
                        {/snippet}
                    </DropdownMenu.Trigger>
                    {@render importMenuContent()}
                </DropdownMenu.Root>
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
                                                isActive={bank.hash ===
                                                    activeHash}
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
                                                            <span
                                                                class="sr-only"
                                                            >
                                                                操作
                                                            </span>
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
                    <span class="group-data-[collapsible=icon]:hidden">
                        全局设置
                    </span>
                </Sidebar.MenuButton>
            </Sidebar.MenuItem>
        </Sidebar.Menu>
    </Sidebar.Footer>

    <Sidebar.Rail />
</Sidebar.Root>

<LazyDialog
    bind:open={globalSettingsDialog.open}
    loader={globalSettingsLoader}
    title="全局设置"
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

<Dialog.Root
    open={bankDialog.kind === "rename"}
    onOpenChange={(open) => {
        if (!open && bankDialog.kind === "rename")
            bankDialog = { kind: "none" };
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
            >
                取消
            </Button>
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
        if (!open && bankDialog.kind === "delete")
            bankDialog = { kind: "none" };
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
            >
                取消
            </Button>
            <Button variant="destructive" onclick={commitDelete}>删除</Button>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>

<Dialog.Root
    open={bankDialog.kind === "export"}
    onOpenChange={(open) => {
        if (!open && bankDialog.kind === "export")
            bankDialog = { kind: "none" };
    }}
>
    <Dialog.Content class="max-w-sm">
        <form
            class="flex flex-col gap-4"
            onsubmit={(e) => {
                e.preventDefault();
                void commitExport();
            }}
        >
            <Dialog.Header>
                <Dialog.Title>导出题库</Dialog.Title>
                <Dialog.Description>
                    {#if bankDialog.kind === "export" && bankDialog.hashes.length > 1}
                        已选 {bankDialog.hashes.length} 个题库，将依次导出为 JSON
                        文件。
                    {:else if bankDialog.kind === "export"}
                        将「{bankDialog.names[0]}」导出为 JSON 文件。
                    {/if}
                </Dialog.Description>
            </Dialog.Header>

            {#if bankDialog.kind === "export"}
                {@const canExport =
                    exportIncludeQuestions ||
                    (bankDialog.hasProgress && exportIncludeProgress)}
                <div class="flex flex-col gap-3 py-1">
                    <Label
                        for="export-include-questions"
                        class="flex cursor-pointer items-start gap-2.5 text-sm font-normal"
                    >
                        <input
                            id="export-include-questions"
                            type="checkbox"
                            bind:checked={exportIncludeQuestions}
                            class="accent-primary mt-0.5 size-4 shrink-0 rounded"
                        />
                        <span class="flex flex-col gap-0.5">
                            <span
                                class="inline-flex items-center gap-1.5 font-medium"
                            >
                                <IconListDetails
                                    size={15}
                                    stroke={1.75}
                                    class="text-muted-foreground"
                                />
                                题目
                            </span>
                            <span class="text-muted-foreground text-xs">
                                导出完整题目内容；取消勾选时仅导出进度，导入前需已有对应题库。
                            </span>
                        </span>
                    </Label>

                    <Label
                        for="export-include-progress"
                        class={cn(
                            "flex items-start gap-2.5 text-sm font-normal",
                            bankDialog.hasProgress
                                ? "cursor-pointer"
                                : "cursor-not-allowed opacity-60",
                        )}
                    >
                        <input
                            id="export-include-progress"
                            type="checkbox"
                            bind:checked={exportIncludeProgress}
                            disabled={!bankDialog.hasProgress}
                            class="accent-primary mt-0.5 size-4 shrink-0 rounded"
                        />
                        <span class="flex flex-col gap-0.5">
                            <span
                                class="inline-flex items-center gap-1.5 font-medium"
                            >
                                <IconHistory
                                    size={15}
                                    stroke={1.75}
                                    class="text-muted-foreground"
                                />
                                学习进度
                            </span>
                            <span class="text-muted-foreground text-xs">
                                {#if bankDialog.hasProgress}
                                    附带当前学习进度；仅勾选此项时导出进度备份文件。
                                {:else}
                                    当前尚无学习进度。
                                {/if}
                            </span>
                        </span>
                    </Label>
                </div>

                <Dialog.Footer>
                    <Button
                        type="button"
                        variant="outline"
                        onclick={() => (bankDialog = { kind: "none" })}
                    >
                        取消
                    </Button>
                    <Button type="submit" disabled={!canExport}>导出</Button>
                </Dialog.Footer>
            {/if}
        </form>
    </Dialog.Content>
</Dialog.Root>

<Dialog.Root
    open={overwriteRequest !== null}
    onOpenChange={(open) => {
        if (!open) void answerOverwrite({ kind: "cancel" });
    }}
>
    <Dialog.Content class="max-w-md">
        {#if overwriteRequest}
            {@const isCreateNew = selectedOverwriteTarget === CREATE_NEW_CHOICE}
            {@const chosenMatch = overwriteRequest.matches.find(
                (m) => m.hash === selectedOverwriteTarget,
            )}
            <Dialog.Header>
                <Dialog.Title>选择导入方式</Dialog.Title>
                <Dialog.Description>
                    检测到题目相同的既有题库，请选择要覆盖进度的目标题库，或新建一份题库。
                </Dialog.Description>
            </Dialog.Header>

            <div class="flex flex-col gap-3 py-1">
                <Label
                    for="import-target-create-new"
                    class="flex cursor-pointer items-start gap-2.5 text-sm font-normal"
                >
                    <input
                        id="import-target-create-new"
                        type="radio"
                        name="import-overwrite-target"
                        value={CREATE_NEW_CHOICE}
                        bind:group={selectedOverwriteTarget}
                        class="accent-primary mt-0.5 size-4 shrink-0"
                    />
                    <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span
                            class="inline-flex items-center gap-1.5 font-medium"
                        >
                            <IconCopyPlus
                                size={15}
                                stroke={1.75}
                                class="text-muted-foreground"
                            />
                            新建题库
                        </span>
                        <span class="text-muted-foreground text-xs">
                            保留已有题库不变，复制一份新题库并写入导入进度。
                        </span>
                    </span>
                </Label>

                {#each overwriteRequest.matches as match (match.hash)}
                    <Label
                        for={`import-target-${match.hash}`}
                        class="flex cursor-pointer items-start gap-2.5 text-sm font-normal"
                    >
                        <input
                            id={`import-target-${match.hash}`}
                            type="radio"
                            name="import-overwrite-target"
                            value={match.hash}
                            bind:group={selectedOverwriteTarget}
                            class="accent-primary mt-0.5 size-4 shrink-0"
                        />
                        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span class="truncate font-medium">
                                {match.name}
                            </span>
                            <span class="text-muted-foreground text-xs">
                                {match.hasProgress
                                    ? "覆盖该题库现有的学习进度。"
                                    : "该题库尚无进度，直接写入导入进度。"}
                            </span>
                        </span>
                    </Label>
                {/each}
            </div>

            <Dialog.Footer>
                <Button
                    variant="outline"
                    onclick={() => void answerOverwrite({ kind: "cancel" })}
                >
                    取消
                </Button>
                <Button
                    variant={!isCreateNew && chosenMatch?.hasProgress
                        ? "destructive"
                        : "default"}
                    disabled={!selectedOverwriteTarget}
                    onclick={() =>
                        void answerOverwrite(
                            isCreateNew
                                ? { kind: "create-new" }
                                : {
                                      kind: "overwrite",
                                      targetHash: selectedOverwriteTarget,
                                  },
                        )}
                >
                    {isCreateNew
                        ? "新建题库"
                        : chosenMatch?.hasProgress
                          ? "覆盖进度"
                          : "写入进度"}
                </Button>
            </Dialog.Footer>
        {/if}
    </Dialog.Content>
</Dialog.Root>
