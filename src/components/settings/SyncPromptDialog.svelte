<script lang="ts">
    import * as Dialog from "$lib/components/ui/dialog";
    import { Button } from "$lib/components/ui/button";
    import { syncEngine } from "@/features/sync/engine.svelte";
    import SyncConflictPanel from "./SyncConflictPanel.svelte";

    /**
     * 同步提示弹窗的内容区（外层 Dialog 壳、标题与说明由 `App.svelte` 的 `LazyDialog` 承担）：
     *
     *   - `conflict`：复用 `SyncConflictPanel`（设置面板里也是它）让用户决定保留哪一边；
     *   - `remote-write`：提供「稍后 / 立即合并·更新·删除」操作按钮。
     */
    const prompt = $derived(syncEngine.prompt);

    const confirmLabel = $derived.by(() => {
        if (prompt?.kind !== "remote-write") return "";
        switch (prompt.operation) {
            case "merge":
                return "现在合并";
            case "remove":
                return "现在删除";
            case "replace":
                return "现在更新";
        }
    });
</script>

{#if prompt?.kind === "conflict"}
    <SyncConflictPanel conflicts={prompt.conflicts} compact />
    <Dialog.Footer>
        <Button variant="ghost" onclick={() => syncEngine.dismissPrompt()}>
            稍后处理
        </Button>
    </Dialog.Footer>
{:else if prompt?.kind === "remote-write"}
    <Dialog.Footer>
        <Button variant="outline" onclick={() => syncEngine.dismissPrompt()}>
            稍后
        </Button>
        <Button onclick={() => void syncEngine.acceptRemoteWrite()}>
            {confirmLabel}
        </Button>
    </Dialog.Footer>
{/if}
