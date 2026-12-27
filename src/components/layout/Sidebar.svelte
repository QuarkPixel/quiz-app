<script lang="ts" module>
    import type { ComponentProps } from "svelte";
    import { LazyComponent } from "@/lib/lazyComponent.svelte";
    import type SidebarRenameDialogType from "./SidebarRenameDialog.svelte";
    import type { RenameRequest } from "./SidebarRenameDialog.svelte";
    import type SidebarDeleteDialogType from "./SidebarDeleteDialog.svelte";
    import type { DeleteRequest } from "./SidebarDeleteDialog.svelte";
    import type SidebarExportDialogType from "./SidebarExportDialog.svelte";
    import type {
        ExportConfirmPayload,
        ExportRequest,
    } from "./SidebarExportDialog.svelte";
    import type SidebarOverwriteDialogType from "./SidebarOverwriteDialog.svelte";
    import { toastStore } from "@/features/toast.svelte";

    const lazyErrorHandler = {
        onError: (message: string) => {
            toastStore.show("加载失败", message, "destructive");
        },
    };

    /**
     * 全局设置对话框是**按需加载**的（内含设置 + 云同步两块重 UI）。
     * 仅在悬停/聚焦入口按钮或打开对话框时拉取，不在首屏空闲时无条件预热。
     */
    const globalSettingsLoader = new LazyComponent<{ onClose?: () => void }>(
        () => import("../settings/GlobalSettings.svelte"),
        lazyErrorHandler,
    );

    const aboutDialogLoader = new LazyComponent<Record<string, never>>(
        () => import("../about/AboutDialog.svelte"),
        lazyErrorHandler,
    );

    const renameDialogLoader = new LazyComponent<
        ComponentProps<typeof SidebarRenameDialogType>
    >(() => import("./SidebarRenameDialog.svelte"), lazyErrorHandler);

    const deleteDialogLoader = new LazyComponent<
        ComponentProps<typeof SidebarDeleteDialogType>
    >(() => import("./SidebarDeleteDialog.svelte"), lazyErrorHandler);

    const exportDialogLoader = new LazyComponent<
        ComponentProps<typeof SidebarExportDialogType>
    >(() => import("./SidebarExportDialog.svelte"), lazyErrorHandler);

    const overwriteDialogLoader = new LazyComponent<
        ComponentProps<typeof SidebarOverwriteDialogType>
    >(() => import("./SidebarOverwriteDialog.svelte"), lazyErrorHandler);
</script>

<script lang="ts">
    import { onDestroy, untrack } from "svelte";
    import { fade } from "svelte/transition";
    import { EASE_IN, EASE_OUT } from "@/config/motion";
    import { cn, prefersReducedMotion } from "$lib/utils";
    import * as Sidebar from "$lib/components/ui/sidebar";
    import { Kbd, KbdGroup } from "$lib/components/ui/kbd";
    import { formatAppShortcut } from "$lib/platform";
    import iconMonoRaw from "/assets/icons/icon-mono.svg?raw";
    import logoRaw from "/assets/icons/logo.svg?raw";
    import IconAdjustments from "@tabler/icons-svelte/icons/adjustments";
    import { appSound, attachOverlaySound } from "@/sound";
    import { bankImportBridge } from "@/features/bankImportBridge";
    import { syncEngine } from "@/features/sync/engine.svelte";
    import { labelOf, toneOf } from "@/features/sync/indicator";
    import { globalSettingsDialog } from "@/features/globalSettingsDialog.svelte";
    import { handleGlobalSettingsShortcut } from "@/features/globalSettingsShortcut";
    import { APP_SHORTCUTS } from "@/config";
    import { syncConfigStore } from "@/features/sync/config.svelte";
    import { computeBankProgressPercent, exportBanks } from "@/features/bankFiles";
    import { isUntouchedStoredState, loadStoredState } from "@/store";
    import { readBankQuestions } from "./sidebarBankSummary";
    import {
        CREATE_NEW_CHOICE,
        SidebarImportController,
    } from "./sidebarImportController.svelte";
    import { SidebarBanksController } from "./sidebarBanksController.svelte";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import LazyDialog from "@/components/shared/LazyDialog.svelte";
    import DotPattern from "@/components/shared/DotPattern.svelte";
    import SidebarBankItem from "./SidebarBankItem.svelte";
    import SidebarFilterBar from "./SidebarFilterBar.svelte";
    import SidebarImportMenu from "./SidebarImportMenu.svelte";
    import SidebarImportReportDialog from "./SidebarImportReportDialog.svelte";
    import type { QuizSource } from "@/source/types";
    import { useRouter } from "@/features/routing/context";

    let { source }: { source: QuizSource } = $props();
    const router = useRouter();
    const sidebar = Sidebar.useSidebar();
    const showSidebarLogo = $derived(sidebar.isMobile || sidebar.open);
    let aboutOpen = $state(false);
    let fileInput: HTMLInputElement | null = $state(null);

    const importCtrl = untrack(() => new SidebarImportController(source));
    const banksCtrl = untrack(
        () =>
            new SidebarBanksController(
                source,
                (bankId) => router.setActiveBank(bankId),
                () => sidebar.state !== "collapsed",
            ),
    );

    $effect(() => {
        importCtrl.bindFileInput(fileInput);
    });

    $effect(() => {
        importCtrl.syncOverwriteDefault();
    });

    $effect(() =>
        bankImportBridge.register({
            openFileImport: importCtrl.openFileImport,
            importFromClipboard: importCtrl.importFromClipboard,
            copyPrompt: importCtrl.copyPrompt,
        }),
    );

    /**
     * 侧边栏开合的声音：三个入口（rail、页头按钮、⌘B）统一改 `sidebar.open`
     * （移动端是 `openMobile`），首帧不响。
     */
    let sidebarWasExpanded = sidebar.state === "expanded";
    $effect(() => {
        const expanded = sidebar.state === "expanded";
        if (expanded === sidebarWasExpanded) return;
        sidebarWasExpanded = expanded;
        appSound.play(expanded ? "sidebar-expand" : "sidebar-collapse");
    });

    let mobileWasOpen = sidebar.openMobile;
    $effect(() => {
        if (sidebar.openMobile === mobileWasOpen) return;
        mobileWasOpen = sidebar.openMobile;
        // 因打开弹窗（全局设置 / 关于 / 题库操作 / 导入报告 / 覆盖确认）而联动收起抽屉时，
        // 新弹窗自身的 `dialog-open` 已发声，不再叠加 `sidebar-collapse`。
        if (!mobileWasOpen && untrack(() => anyOverlayOpen)) return;
        appSound.play(mobileWasOpen ? "sidebar-expand" : "sidebar-collapse");
    });

    $effect(() => banksCtrl.subscribeSource());
    $effect(() => banksCtrl.subscribeStateWrites());
    $effect(() => banksCtrl.subscribeWindowWake());
    $effect(() => banksCtrl.persistFilterState());
    $effect(() => banksCtrl.reconcileVisibleSelection());
    $effect(() => banksCtrl.reconcileCollapsedSelection());

    const syncIssue = $derived.by(() => {
        if (!syncConfigStore.value.enabled) return "";
        const indicator = syncEngine.indicator;
        if (toneOf(indicator) !== "danger") return "";
        return `云同步：${labelOf(indicator)}`;
    });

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

    $effect(() => {
        if (renameRequest) untrack(() => void renameDialogLoader.load());
    });
    $effect(() => {
        if (deleteRequest) untrack(() => void deleteDialogLoader.load());
    });
    $effect(() => {
        if (exportRequest) untrack(() => void exportDialogLoader.load());
    });
    $effect(() => {
        if (importCtrl.overwriteRequest) {
            untrack(() => void overwriteDialogLoader.load());
        }
    });

    const anyDialogOpen = $derived(
        bankDialog.kind !== "none" ||
            importCtrl.importMessage !== null ||
            importCtrl.overwriteRequest !== null,
    );
    const anyOverlayOpen = $derived(
        anyDialogOpen || globalSettingsDialog.open || aboutOpen,
    );

    function dismissMobileDrawer(): void {
        if (sidebar.openMobile) sidebar.setOpenMobile(false);
    }

    // 移动端抽屉层级（--z-drawer）高于 Dialog（--z-dialog），
    // 任意弹窗（含异步触发的导入报告 / 覆盖确认）打开时立即收起抽屉，避免遮挡。
    $effect(() => {
        if (anyOverlayOpen) {
            untrack(() => dismissMobileDrawer());
        }
    });

    let closeSoundHandled = false;
    let closeSoundTimer: ReturnType<typeof setTimeout> | null = null;
    function muteCloseSound(): void {
        closeSoundHandled = true;
        if (closeSoundTimer !== null) clearTimeout(closeSoundTimer);
        closeSoundTimer = setTimeout(() => {
            closeSoundHandled = false;
            closeSoundTimer = null;
        }, 0);
    }

    onDestroy(() => {
        banksCtrl.dispose();
        if (closeSoundTimer !== null) clearTimeout(closeSoundTimer);
    });

    attachOverlaySound(() => anyDialogOpen, {
        skipClose: () => closeSoundHandled,
    });

    function startRename(bankId: string, name: string): void {
        banksCtrl.closeMenus(true);
        dismissMobileDrawer();
        bankDialog = { kind: "rename", bankId, name };
    }

    function commitRename(bankId: string, nextName: string): void {
        if (bankDialog.kind !== "rename") return;
        const trimmed = nextName.trim();
        if (trimmed && trimmed !== bankDialog.name) {
            source.renameBank(bankId, trimmed);
            muteCloseSound();
            appSound.play("bank-renamed");
        }
        bankDialog = { kind: "none" };
    }

    async function duplicateBank(bankId: string): Promise<void> {
        banksCtrl.closeMenus(true);
        const result = await source.duplicateBank(bankId);
        if (result.kind === "ok") {
            appSound.play("data-imported");
            return;
        }
        appSound.play("action-failed");
        if (result.kind === "quota") {
            importCtrl.showReport({
                title: "创建副本失败",
                text: "浏览器存储空间不足，无法创建副本。",
            });
            return;
        }
        importCtrl.showReport({
            title: "创建副本失败",
            text: result.errors.join("；"),
        });
    }

    function startDelete(bankIds: string[]): void {
        banksCtrl.closeMenus(true);
        dismissMobileDrawer();
        bankDialog = {
            kind: "delete",
            bankIds,
            names: banksCtrl.namesForIds(bankIds),
        };
    }

    function commitDelete(bankIds: string[]): void {
        if (bankDialog.kind !== "delete") return;
        muteCloseSound();
        bankDialog = { kind: "none" };
        banksCtrl.closeMenus(true);
        banksCtrl.pruneDeletedSelection(bankIds);
        for (const bankId of bankIds) {
            source.removeBank(bankId);
        }
        appSound.play("bank-deleted");
    }

    function moveSelectionToTop(bankId: string): void {
        banksCtrl.closeMenus(true);
        source.moveBanksToTop(banksCtrl.selectionScopeFor(bankId));
        appSound.play("banks-moved");
    }

    function startExport(bankIds: string[]): void {
        banksCtrl.closeMenus(true);
        dismissMobileDrawer();
        const hasProgress = bankIds.some(
            (bankId) => !isUntouchedStoredState(loadStoredState(bankId)),
        );
        let defaultPercent = 0;
        if (bankIds.length === 1) {
            const targetId = bankIds[0];
            const summary = banksCtrl.banks.find((b) => b.id === targetId);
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
            names: banksCtrl.namesForIds(bankIds),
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
            importCtrl.showReport(result.message);
        } else if (result.warning) {
            importCtrl.showReport({
                title: "题库已导出",
                text: result.warning,
            });
        } else {
            appSound.play("bank-exported");
        }
    }
</script>

<svelte:window
    onkeydown={handleGlobalSettingsShortcut}
    ondragenter={importCtrl.onWindowDragEnter}
    ondragover={importCtrl.onWindowDragOver}
    ondragleave={importCtrl.onWindowDragLeave}
    ondrop={importCtrl.onWindowDrop}
/>

{#if importCtrl.isDraggingFile}
    <!-- 拖入文件时的投放提示：纯提示层，不拦截鼠标事件 -->
    <div
        in:fade={{
            duration: prefersReducedMotion ? 0 : 160,
            easing: EASE_OUT,
        }}
        out:fade={{
            duration: prefersReducedMotion ? 0 : 120,
            easing: EASE_IN,
        }}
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
    {#if banksCtrl.menuOverlay.kind !== "closed"}
        <button
            type="button"
            class="fixed inset-0 z-(--z-dialog) cursor-default bg-transparent"
            aria-label="关闭菜单"
            onclick={() => banksCtrl.closeMenus()}
        ></button>
    {/if}

    <Sidebar.Header class="pt-3.5 pb-2.5">
        <button
            type="button"
            class="group/about focus-visible:ring-sidebar-ring flex h-10 w-full cursor-pointer items-center gap-3 overflow-hidden rounded-md text-left outline-none select-none focus-visible:ring-2"
            aria-label="关于 Quiz! aPP."
            title="关于 Quiz! aPP."
            onclick={() => {
                dismissMobileDrawer();
                aboutOpen = true;
            }}
            onpointerenter={() => void aboutDialogLoader.load()}
            onfocus={() => void aboutDialogLoader.load()}
        >
            <div
                class="text-sidebar-foreground flex size-8 shrink-0 items-center justify-center transition-transform duration-200 ease-emphasized group-hover/about:-rotate-[8deg] motion-reduce:transition-none [&_svg]:size-6.5"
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

    <ScrollFade
        class="min-h-0 flex-1"
        hideScrollbar
        viewportClass="flex flex-col gap-0 select-none"
        viewportProps={{
            "data-slot": "sidebar-content",
            "data-sidebar": "content",
        }}
    >
        {#if banksCtrl.banks.length > 0}
            <Sidebar.Group>
                <Sidebar.GroupLabel>题库</Sidebar.GroupLabel>
                <SidebarImportMenu
                    disabled={importCtrl.importInFlight}
                    onImportFile={importCtrl.openFileImport}
                    onImportClipboard={() => void importCtrl.importFromClipboard()}
                    onCopyPrompt={(mode) => void importCtrl.copyPrompt(mode)}
                />
                <Sidebar.GroupContent>
                    <SidebarFilterBar
                        showFilters={banksCtrl.showSidebarFilters}
                        showModeFilter={banksCtrl.showModeFilter}
                        bind:searchQuery={banksCtrl.searchQuery}
                        effectiveModeFilter={banksCtrl.effectiveModeFilter}
                        showEmptyState={banksCtrl.filteredBanks.length === 0 &&
                            banksCtrl.hasActiveFilter}
                        onModeFilterChange={(next) =>
                            (banksCtrl.modeFilter = next)}
                        onClearFilters={banksCtrl.clearFilters}
                    />
                    <Sidebar.Menu class="gap-1">
                        {#each banksCtrl.filteredBanks as bank (bank.id)}
                            <SidebarBankItem
                                {bank}
                                badge={banksCtrl.bankBadges.get(bank.id)}
                                isActive={bank.id === banksCtrl.activeId}
                                isSelected={banksCtrl.isSelected(bank.id)}
                                selectedCount={banksCtrl.selectedIds.length}
                                showSelectionLabel={banksCtrl.shouldShowSelectionLabel(
                                    bank.id,
                                )}
                                showSingleBankDetails={banksCtrl.shouldShowSingleBankDetails(
                                    bank.id,
                                )}
                                exportLabel={banksCtrl.exportActionLabel(
                                    bank.id,
                                )}
                                moveToTopLabel={banksCtrl.moveToTopActionLabel(
                                    bank.id,
                                )}
                                deleteLabel={banksCtrl.deleteActionLabel(
                                    bank.id,
                                )}
                                contextMenuOpen={banksCtrl.isMenuOpen(
                                    "context",
                                    bank.id,
                                )}
                                dropdownMenuOpen={banksCtrl.isMenuOpen(
                                    "dropdown",
                                    bank.id,
                                )}
                                onBankClick={(event) =>
                                    banksCtrl.handleBankClick(event, bank.id)}
                                onPrepareContextMenu={() =>
                                    banksCtrl.prepareContextMenu(bank.id)}
                                onPrepareDropdownMenu={() =>
                                    banksCtrl.prepareDropdownMenu(bank.id)}
                                onContextMenuOpenChange={(open) =>
                                    banksCtrl.handleMenuOpenChange(
                                        "context",
                                        bank.id,
                                        open,
                                    )}
                                onDropdownMenuOpenChange={(open) =>
                                    banksCtrl.handleMenuOpenChange(
                                        "dropdown",
                                        bank.id,
                                        open,
                                    )}
                                onRename={() =>
                                    startRename(bank.id, bank.name)}
                                onDuplicate={() => void duplicateBank(bank.id)}
                                onExport={() =>
                                    startExport(
                                        banksCtrl.selectionScopeFor(bank.id),
                                    )}
                                onMoveToTop={() => moveSelectionToTop(bank.id)}
                                onDelete={() =>
                                    startDelete(
                                        banksCtrl.selectionScopeFor(bank.id),
                                    )}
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
                    onclick={() => {
                        dismissMobileDrawer();
                        globalSettingsDialog.show();
                    }}
                    onpointerenter={() => void globalSettingsLoader.load()}
                    onfocus={() => void globalSettingsLoader.load()}
                >
                    {#snippet tooltipContent()}
                        <span>{syncIssue || "全局设置"}</span>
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
    onchange={importCtrl.onFileChosen}
/>

{#if renameDialogLoader.current}
    {@const SidebarRenameDialog = renameDialogLoader.current}
    <SidebarRenameDialog
        request={renameRequest}
        onClose={() => (bankDialog = { kind: "none" })}
        onConfirm={commitRename}
    />
{/if}

<SidebarImportReportDialog
    message={importCtrl.importMessage}
    onClose={() => importCtrl.clearReport()}
/>

{#if deleteDialogLoader.current}
    {@const SidebarDeleteDialog = deleteDialogLoader.current}
    <SidebarDeleteDialog
        request={deleteRequest}
        onClose={() => (bankDialog = { kind: "none" })}
        onConfirm={commitDelete}
    />
{/if}

{#if exportDialogLoader.current}
    {@const SidebarExportDialog = exportDialogLoader.current}
    <SidebarExportDialog
        request={exportRequest}
        onClose={() => (bankDialog = { kind: "none" })}
        onConfirm={commitExport}
    />
{/if}

{#if overwriteDialogLoader.current}
    {@const SidebarOverwriteDialog = overwriteDialogLoader.current}
    <SidebarOverwriteDialog
        request={importCtrl.overwriteRequest}
        createNewValue={CREATE_NEW_CHOICE}
        bind:selectedTarget={importCtrl.selectedOverwriteTarget}
        onAnswer={importCtrl.answerOverwrite}
    />
{/if}
