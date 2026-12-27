import { untrack } from "svelte";
import { devDayOffset, devNow } from "@/features/memory/devClock";
import {
  reconcileSidebarSelection,
  selectSidebarItem,
  selectSidebarItemFromContextMenu,
} from "@/features/sidebarSelection";
import { uiStateStore } from "@/features/uiState/uiStateStore";
import { appSound } from "@/sound";
import type { BankSummary, QuizSource } from "@/source/types";
import { subscribeLocalStateSave, subscribeStoredStateWrite } from "@/store";
import {
  filterSidebarBanks,
  getBankSidebarBadge,
  type BankSidebarBadge,
  type SidebarModeFilter,
} from "./sidebarBankSummary";

const SIDEBAR_FILTER_MIN_BANKS = 5;

export type MenuOverlayState =
  | { kind: "closed" }
  | { kind: "open"; menuKind: "dropdown" | "context"; bankId: string }
  | { kind: "dismissing" };

function computeAllBankBadges(
  list: readonly BankSummary[],
): Map<string, BankSidebarBadge> {
  const now = devNow(devDayOffset());
  const map = new Map<string, BankSidebarBadge>();
  for (const bank of list) {
    map.set(bank.id, getBankSidebarBadge(bank, now));
  }
  return map;
}

function isSameBankSummaryList(
  prev: readonly BankSummary[],
  next: readonly BankSummary[],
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

/**
 * 侧边栏题库列表、徽章缓存、筛选、多选与菜单遮罩状态控制器。
 */
export class SidebarBanksController {
  banks = $state<BankSummary[]>([]);
  activeId = $state<string | null>(null);
  bankBadges = $state<Map<string, BankSidebarBadge>>(new Map());

  searchQuery = $state("");
  modeFilter = $state<SidebarModeFilter>("all");

  selectedIds = $state<string[]>([]);
  selectionAnchorId = $state<string | null>(null);
  menuOverlay = $state<MenuOverlayState>({ kind: "closed" });
  private menuDismissTimer: ReturnType<typeof setTimeout> | null = null;

  readonly hasQuizBank = $derived(
    this.banks.some((bank) => bank.mode === "quiz"),
  );
  readonly hasMemoryBank = $derived(
    this.banks.some((bank) => bank.mode === "memory"),
  );
  readonly showSidebarFilters = $derived(
    this.banks.length >= SIDEBAR_FILTER_MIN_BANKS,
  );
  readonly showModeFilter = $derived(
    this.showSidebarFilters && this.hasQuizBank && this.hasMemoryBank,
  );
  readonly effectiveSearchQuery = $derived(
    this.showSidebarFilters ? this.searchQuery : "",
  );
  readonly effectiveModeFilter = $derived<SidebarModeFilter>(
    this.showModeFilter ? this.modeFilter : "all",
  );
  readonly filteredBanks = $derived(
    filterSidebarBanks(
      this.banks,
      this.effectiveSearchQuery,
      this.effectiveModeFilter,
    ),
  );
  readonly hasActiveFilter = $derived(
    this.effectiveSearchQuery.trim().length > 0 ||
      this.effectiveModeFilter !== "all",
  );

  constructor(
    private readonly source: QuizSource,
    private readonly onSwitchBank: (bankId: string) => void,
    private readonly supportsMultiSelection: () => boolean,
  ) {
    const initialGlobalUi = uiStateStore.getGlobalState();
    this.searchQuery = initialGlobalUi.sidebarSearch ?? "";
    this.modeFilter = initialGlobalUi.sidebarModeFilter ?? "all";

    const initialBanks = source.listBanks();
    this.banks = initialBanks;
    this.activeId = source.getActiveBank()?.id ?? null;
    this.bankBadges = computeAllBankBadges(initialBanks);
  }

  dispose(): void {
    this.clearMenuDismissTimer();
  }

  clearFilters = (): void => {
    this.searchQuery = "";
    this.modeFilter = "all";
  };

  refreshAllBadges(): void {
    this.bankBadges = computeAllBankBadges(this.banks);
  }

  refreshBankBadge(bankId: string): void {
    const target = this.banks.find((bank) => bank.id === bankId);
    if (!target) return;
    const next = new Map(this.bankBadges);
    next.set(bankId, getBankSidebarBadge(target, devNow(devDayOffset())));
    this.bankBadges = next;
  }

  subscribeSource(): () => void {
    return this.source.subscribe(() => {
      const nextBanks = this.source.listBanks();
      const nextActiveId = this.source.getActiveBank()?.id ?? null;
      const listUnchanged = isSameBankSummaryList(this.banks, nextBanks);
      const activeChanged = nextActiveId !== this.activeId;
      this.banks = nextBanks;
      this.activeId = nextActiveId;
      // 仅切换当前题库时列表与进度均未变动，避免全量解析所有题库重算进度条
      if (!(listUnchanged && activeChanged)) {
        this.bankBadges = computeAllBankBadges(nextBanks);
      }
      this.applySelection(
        reconcileSidebarSelection(
          {
            selectedIds: this.selectedIds,
            anchorId: this.selectionAnchorId,
          },
          nextBanks.map((bank) => bank.id),
        ),
      );
    });
  }

  subscribeStateWrites(): () => void {
    const offLocal = subscribeLocalStateSave((bankId) => {
      this.refreshBankBadge(bankId);
    });
    const offExternal = subscribeStoredStateWrite((bankId) => {
      this.refreshBankBadge(bankId);
    });
    return () => {
      offLocal();
      offExternal();
    };
  }

  subscribeWindowWake(): () => void {
    let lastRefreshAt = 0;
    const refreshOnWake = () => {
      const now = Date.now();
      if (now - lastRefreshAt < 100) return;
      lastRefreshAt = now;
      this.refreshAllBadges();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refreshOnWake();
    };
    window.addEventListener("focus", refreshOnWake);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", refreshOnWake);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }

  persistFilterState(): void {
    uiStateStore.updateGlobalState({
      sidebarSearch: this.searchQuery,
      sidebarModeFilter: this.modeFilter,
    });
  }

  reconcileVisibleSelection(): void {
    const visibleIds = this.filteredBanks.map((bank) => bank.id);
    untrack(() => {
      if (this.selectedIds.length === 0 && this.selectionAnchorId === null) {
        return;
      }
      const next = reconcileSidebarSelection(
        {
          selectedIds: this.selectedIds,
          anchorId: this.selectionAnchorId,
        },
        visibleIds,
      );
      if (
        next.anchorId !== this.selectionAnchorId ||
        next.selectedIds.length !== this.selectedIds.length ||
        next.selectedIds.some((id, index) => id !== this.selectedIds[index])
      ) {
        this.applySelection(next);
      }
    });
  }

  reconcileCollapsedSelection(): void {
    if (this.supportsMultiSelection()) return;
    if (this.selectedIds.length === 0 && this.selectionAnchorId === null) {
      return;
    }
    this.clearSelection();
  }

  pruneDeletedSelection(bankIds: readonly string[]): void {
    const deleted = new Set(bankIds);
    this.selectedIds = this.selectedIds.filter(
      (bankId) => !deleted.has(bankId),
    );
    if (
      this.selectionAnchorId !== null &&
      deleted.has(this.selectionAnchorId)
    ) {
      this.selectionAnchorId = null;
    }
  }

  private orderedIds(): string[] {
    return this.filteredBanks.map((bank) => bank.id);
  }

  private applySelection(selection: {
    selectedIds: string[];
    anchorId: string | null;
  }): void {
    this.selectedIds = selection.selectedIds;
    this.selectionAnchorId = selection.anchorId;
  }

  clearSelection(): void {
    this.applySelection({ selectedIds: [], anchorId: null });
  }

  private selectOnly(bankId: string): void {
    this.applySelection({
      selectedIds: [bankId],
      anchorId: bankId,
    });
  }

  private clearMenuDismissTimer(): void {
    if (this.menuDismissTimer !== null) {
      clearTimeout(this.menuDismissTimer);
      this.menuDismissTimer = null;
    }
  }

  closeMenus(useDismissGuard: boolean = false): void {
    this.clearMenuDismissTimer();
    if (useDismissGuard) {
      this.menuOverlay = { kind: "dismissing" };
      this.menuDismissTimer = setTimeout(() => {
        if (this.menuOverlay.kind === "dismissing") {
          this.menuOverlay = { kind: "closed" };
        }
        this.menuDismissTimer = null;
      }, 0);
    } else {
      this.menuOverlay = { kind: "closed" };
    }
  }

  isSelected(bankId: string): boolean {
    return this.selectedIds.includes(bankId);
  }

  selectionScopeFor(bankId: string): string[] {
    return this.isSelected(bankId) && this.selectedIds.length > 0
      ? this.selectedIds
      : [bankId];
  }

  namesForIds(bankIds: readonly string[]): string[] {
    const namesById = new Map(this.banks.map((bank) => [bank.id, bank.name]));
    return bankIds
      .map((bankId) => namesById.get(bankId))
      .filter((name): name is string => name !== undefined);
  }

  hasMultiSelection(bankId: string): boolean {
    return this.isSelected(bankId) && this.selectedIds.length > 1;
  }

  exportActionLabel(bankId: string): string {
    return this.hasMultiSelection(bankId)
      ? `导出已选 ${this.selectedIds.length} 个题库…`
      : "导出…";
  }

  moveToTopActionLabel(bankId: string): string {
    return this.hasMultiSelection(bankId)
      ? "将所选题库移到最上方"
      : "移动到最上方";
  }

  deleteActionLabel(bankId: string): string {
    return this.hasMultiSelection(bankId) ? "删除所选题库" : "删除";
  }

  shouldShowSelectionLabel(bankId: string): boolean {
    return this.hasMultiSelection(bankId);
  }

  shouldShowSingleBankDetails(bankId: string): boolean {
    return !this.hasMultiSelection(bankId);
  }

  pickBank(bankId: string): void {
    if (this.source.getActiveBank()?.id === bankId) return;
    this.onSwitchBank(bankId);
    appSound.play("bank-switch");
  }

  handleBankClick(event: MouseEvent, bankId: string): void {
    if (!this.supportsMultiSelection()) {
      this.clearSelection();
      this.pickBank(bankId);
      return;
    }

    this.applySelection(
      selectSidebarItem(
        {
          selectedIds: this.selectedIds,
          anchorId: this.selectionAnchorId,
        },
        this.orderedIds(),
        bankId,
        {
          shiftKey: event.shiftKey,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
        },
      ),
    );
    this.pickBank(bankId);
  }

  prepareContextMenu(bankId: string): void {
    if (!this.supportsMultiSelection()) {
      this.selectOnly(bankId);
    } else {
      this.applySelection(
        selectSidebarItemFromContextMenu(
          {
            selectedIds: this.selectedIds,
            anchorId: this.selectionAnchorId,
          },
          this.orderedIds(),
          bankId,
        ),
      );
    }
  }

  prepareDropdownMenu(bankId: string): void {
    this.prepareContextMenu(bankId);
  }

  isMenuOpen(kind: "dropdown" | "context", bankId: string): boolean {
    return (
      this.menuOverlay.kind === "open" &&
      this.menuOverlay.menuKind === kind &&
      this.menuOverlay.bankId === bankId
    );
  }

  handleMenuOpenChange(
    kind: "dropdown" | "context",
    bankId: string,
    open: boolean,
  ): void {
    if (open) {
      this.clearMenuDismissTimer();
      this.menuOverlay = { kind: "open", menuKind: kind, bankId };
    } else if (
      this.menuOverlay.kind === "open" &&
      this.menuOverlay.menuKind === kind &&
      this.menuOverlay.bankId === bankId
    ) {
      this.menuOverlay = { kind: "closed" };
    }
  }
}
