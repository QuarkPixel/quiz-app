/**
 * 全局设置对话框的开关。
 *
 * 入口分属不同的组件树分支：
 *   - 侧边栏左下角的「全局设置」按钮（`Sidebar.svelte`）
 *   - 页头那颗云同步指示点——有冲突或报错时点一下直接送到设置（`AppShell.svelte`）
 *   - 空状态的「配置云同步」按钮（`App.svelte`）
 *
 * 所以这个开关不能留在某一个组件里，做成响应式单例多处共用。
 * 对话框本身仍然由 `Sidebar.svelte` 渲染（它是 `<GlobalSettings>` 的宿主）。
 */

class GlobalSettingsDialogStore {
    open: boolean = $state(false);
    /** 为真时请求全局设置弹窗内容挂载后滚动定位到云同步区域。 */
    focusSyncPending: boolean = $state(false);

    show(): void {
        this.open = true;
    }

    /** 打开全局设置并定位到云同步配置区。 */
    showSync(): void {
        this.focusSyncPending = true;
        this.open = true;
    }

    /** 消费一次云同步定位请求，避免下次常规打开重复滚动。 */
    consumeFocusSync(): void {
        this.focusSyncPending = false;
    }

    close(): void {
        this.open = false;
        this.focusSyncPending = false;
    }
}

export const globalSettingsDialog = new GlobalSettingsDialogStore();
