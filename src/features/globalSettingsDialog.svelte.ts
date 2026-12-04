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
    /** 递增序号：> 0 时请求全局设置弹窗打开后滚动定位到云同步区域。 */
    focusSyncSeq: number = $state(0);

    show(): void {
        this.open = true;
    }

    /** 打开全局设置并定位到云同步配置区。 */
    showSync(): void {
        this.focusSyncSeq += 1;
        this.open = true;
    }

    close(): void {
        this.open = false;
    }
}

export const globalSettingsDialog = new GlobalSettingsDialogStore();
