/**
 * 答题视图内「当前题库设置 / 总览」两个面板的互斥状态机。
 *
 * 刷题模式（`QuizView`）与记忆模式（`MemoryView`）共用这一份：
 *   - 两个面板用单判别联合表达，结构上不允许同时打开；
 *   - 与全局单例 `globalSettingsDialog` 保持互斥；
 *   - 面板间直接切换时跳过被关闭面板的 `dialog-close`，只响新面板的 `dialog-open`，
 *     避免两声在同一帧叠加。
 */

import { globalSettingsDialog } from "@/features/globalSettingsDialog.svelte";
import { uiStateStore } from "@/features/uiState/uiStateStore";

export type ViewModalState =
    | { kind: "closed" }
    | { kind: "settings" }
    | { kind: "overview" }
    | { kind: "overview-jump"; focusId: string | null; focusExpand?: boolean };

function restoreModalState(bankId?: string): ViewModalState {
    if (!bankId) return { kind: "closed" };
    // 全局设置打开时不恢复视图内弹层，保持互斥
    if (globalSettingsDialog.open) return { kind: "closed" };
    const saved = uiStateStore.getBankState(bankId).modal;
    if (saved === "settings") return { kind: "settings" };
    if (saved === "overview") return { kind: "overview" };
    return { kind: "closed" };
}

export class ViewModalController {
    readonly #bankId?: string;
    #state = $state<ViewModalState>({ kind: "closed" });

    constructor(bankId?: string) {
        this.#bankId = bankId;
        this.#state = restoreModalState(bankId);
    }

    #persist(state: ViewModalState): void {
        if (!this.#bankId) return;
        const modal =
            state.kind === "settings"
                ? "settings"
                : state.kind === "overview" || state.kind === "overview-jump"
                  ? "overview"
                  : "closed";
        uiStateStore.updateBankState(this.#bankId, { modal });
    }

    #setState(next: ViewModalState, persist = true): void {
        this.#state = next;
        if (persist) this.#persist(next);
    }

    readonly showSettings = $derived(this.#state.kind === "settings");
    readonly showOverview = $derived(
        this.#state.kind === "overview" || this.#state.kind === "overview-jump",
    );
    readonly overviewFocusId = $derived(
        this.#state.kind === "overview-jump" ? this.#state.focusId : null,
    );
    readonly overviewFocusExpand = $derived(
        this.#state.kind === "overview-jump"
            ? this.#state.focusExpand
            : undefined,
    );
    readonly overviewOpenedByJump = $derived(
        this.#state.kind === "overview-jump",
    );

    /** 当前题库设置关闭时，若是因为切到了总览或全局设置，则不再补一声 `dialog-close`。 */
    readonly skipSettingsCloseSound = (): boolean =>
        this.showOverview || globalSettingsDialog.open;

    /** 总览关闭时，若是因为切到了当前题库设置或全局设置，则不再补一声 `dialog-close`。 */
    readonly skipOverviewCloseSound = (): boolean =>
        this.showSettings || globalSettingsDialog.open;

    /** 供视图内的 `$effect` 调用：全局设置打开时收起视图内面板。 */
    syncWithGlobalSettings(): void {
        if (globalSettingsDialog.open && this.#state.kind !== "closed") {
            this.#setState({ kind: "closed" }, false);
        }
    }

    setOverviewOpen(next: boolean): void {
        if (!next) {
            if (this.showOverview) this.#setState({ kind: "closed" });
        } else if (!this.showOverview) {
            globalSettingsDialog.closeForSwitch();
            this.#setState({ kind: "overview" });
        }
    }

    setSettingsOpen(next: boolean): void {
        if (!next) {
            if (this.showSettings) this.#setState({ kind: "closed" });
        } else if (!this.showSettings) {
            globalSettingsDialog.closeForSwitch();
            this.#setState({ kind: "settings" });
        }
    }

    openOverviewAt(id: string, options?: { expand?: boolean }): void {
        globalSettingsDialog.closeForSwitch();
        this.#setState({
            kind: "overview-jump",
            focusId: id,
            ...(options?.expand !== undefined
                ? { focusExpand: options.expand }
                : {}),
        });
    }

    clearOverviewFocus(): void {
        if (this.#state.kind === "overview-jump") {
            this.#state = { kind: "overview-jump", focusId: null };
        }
    }

    toggleOverview(): void {
        this.setOverviewOpen(!this.showOverview);
    }

    toggleSettings(): void {
        this.setSettingsOpen(!this.showSettings);
    }
}
