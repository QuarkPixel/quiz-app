import { beforeEach, describe, expect, it } from "vitest";
import { globalSettingsDialog } from "../src/features/globalSettingsDialog.svelte";
import { ViewModalController } from "../src/features/viewModal.svelte";

describe("ViewModalController", () => {
    beforeEach(() => {
        globalSettingsDialog.close();
    });

    it("同键开关：打开后再次切换会关闭且不跳过关闭音", () => {
        const modal = new ViewModalController();

        modal.toggleOverview();
        expect(modal.showOverview).toBe(true);
        expect(modal.showSettings).toBe(false);

        modal.toggleOverview();
        expect(modal.showOverview).toBe(false);
        expect(modal.skipOverviewCloseSound()).toBe(false);

        modal.toggleSettings();
        expect(modal.showSettings).toBe(true);

        modal.toggleSettings();
        expect(modal.showSettings).toBe(false);
        expect(modal.skipSettingsCloseSound()).toBe(false);
    });

    it("设置 ↔ 总览直接切换时互斥，并跳过被关闭面板的关闭音", () => {
        const modal = new ViewModalController();

        modal.toggleSettings();
        expect(modal.showSettings).toBe(true);

        modal.toggleOverview();
        expect(modal.showSettings).toBe(false);
        expect(modal.showOverview).toBe(true);
        expect(modal.skipSettingsCloseSound()).toBe(true);
        expect(modal.skipOverviewCloseSound()).toBe(false);

        modal.toggleSettings();
        expect(modal.showSettings).toBe(true);
        expect(modal.showOverview).toBe(false);
        expect(modal.skipOverviewCloseSound()).toBe(true);
        expect(modal.skipSettingsCloseSound()).toBe(false);
    });

    it("与全局设置互切时互斥，并只抑制被关闭面板的关闭音", () => {
        const modal = new ViewModalController();

        // 视图面板 → 全局设置
        modal.toggleSettings();
        globalSettingsDialog.show();
        modal.syncWithGlobalSettings();
        expect(modal.showSettings).toBe(false);
        expect(globalSettingsDialog.open).toBe(true);
        expect(modal.skipSettingsCloseSound()).toBe(true);

        // 全局设置 → 总览
        modal.toggleOverview();
        expect(globalSettingsDialog.open).toBe(false);
        expect(modal.showOverview).toBe(true);
        expect(globalSettingsDialog.consumeSkipCloseSound()).toBe(true);
        // 消费一次后归零
        expect(globalSettingsDialog.consumeSkipCloseSound()).toBe(false);
    });

    it("openOverviewAt 会关闭全局设置并记录跳转目标", () => {
        const modal = new ViewModalController();
        globalSettingsDialog.show();

        modal.openOverviewAt("q-42");
        expect(globalSettingsDialog.open).toBe(false);
        expect(globalSettingsDialog.consumeSkipCloseSound()).toBe(true);
        expect(modal.showOverview).toBe(true);
        expect(modal.overviewOpenedByJump).toBe(true);
        expect(modal.overviewFocusId).toBe("q-42");

        modal.clearOverviewFocus();
        expect(modal.overviewFocusId).toBeNull();
        expect(modal.overviewOpenedByJump).toBe(true);
    });
});
