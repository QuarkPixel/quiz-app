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

export type ViewModalState =
    | { kind: "closed" }
    | { kind: "settings" }
    | { kind: "overview" }
    | { kind: "overview-jump"; focusId: string | null };

export class ViewModalController {
    #state = $state<ViewModalState>({ kind: "closed" });

    readonly showSettings = $derived(this.#state.kind === "settings");
    readonly showOverview = $derived(
        this.#state.kind === "overview" || this.#state.kind === "overview-jump",
    );
    readonly overviewFocusId = $derived(
        this.#state.kind === "overview-jump" ? this.#state.focusId : null,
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
        if (globalSettingsDialog.open) {
            this.#state = { kind: "closed" };
        }
    }

    setOverviewOpen(next: boolean): void {
        if (!next) {
            if (this.showOverview) this.#state = { kind: "closed" };
        } else if (!this.showOverview) {
            globalSettingsDialog.closeForSwitch();
            this.#state = { kind: "overview" };
        }
    }

    setSettingsOpen(next: boolean): void {
        if (!next) {
            if (this.showSettings) this.#state = { kind: "closed" };
        } else if (!this.showSettings) {
            globalSettingsDialog.closeForSwitch();
            this.#state = { kind: "settings" };
        }
    }

    openOverviewAt(id: string): void {
        globalSettingsDialog.closeForSwitch();
        this.#state = { kind: "overview-jump", focusId: id };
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
