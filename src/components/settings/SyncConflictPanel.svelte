<script lang="ts">
    import { onMount } from "svelte";
    import { flip } from "svelte/animate";
    import { slide } from "svelte/transition";
    import { EASE_EMPHASIZED, EASE_OUT } from "@/config/motion";
    import { prefersReducedMotion } from "$lib/utils";
    import { Button } from "$lib/components/ui/button";
    import { formatAbsoluteTime, formatRelativeTime } from "$lib/time";
    import { syncEngine } from "@/features/sync/engine.svelte";
    import type { ConflictResolution, SyncConflict } from "@/features/sync/types";

    /**
     * 「这个题库两边都改过，保留哪边」——**设置面板与弹窗共用这一份**。
     *
     * 以前这块内联在 `SyncSettings` 里。需要弹窗时如果另写一份按钮，两处的
     * 时间口径（冲突发生时间 / 上传时间）与文案就会各演化各的——那正是这个
     * 项目里反复出现的问题。所以只留一个组件，两处都渲染它。
     *
     * 数据来自 `syncEngine.status.conflicts`，支持逐题库独立裁决
     * （`resolveConflict`）与多库时的批量快捷按钮（`keepLocal` / `keepRemote`）。
     */
    interface Props {
        conflicts: SyncConflict[];
        /** 弹窗里用：少一点内边距，按钮占满宽度（默认就是占满）。 */
        compact?: boolean;
    }

    let { conflicts, compact = false }: Props = $props();

    // 相对时间要"现在"才准（"3 分钟前"过一分钟就该是 4 分钟）。
    let now = $state(Date.now());
    onMount(() => {
        const timer = setInterval(() => (now = Date.now()), 1000);
        return () => clearInterval(timer);
    });

    /**
     * **本地那行用 `detectedAt`（第一次看到冲突的时间），不是 `localAt`**：
     * 冲突发生后用户往往还在继续改，mtime 会一直往前跑，显示的永远是「刚刚」。
     * 云端那行是 Gist 的 `updated_at`（整条 Gist 的最后改动时间），取不到时退到
     * `lastSyncAt`——上一次真的同步成功的时间。
     */
    function detectedAtOf(conflict: SyncConflict): number {
        return conflict.detectedAt ?? conflict.localAt ?? 0;
    }

    function remoteAtOf(conflict: SyncConflict): number {
        return conflict.remoteAt || syncEngine.status.lastSyncAt;
    }

    /** 冲突侧的小字：`3 分钟前`；时间点不明时退回「未知」。 */
    function timeText(at: number): string {
        return at ? formatRelativeTime(at, now) : "未知";
    }

    /** 悬停给绝对时间；没有时间点时不挂 title。 */
    function timeTitle(at: number): string | undefined {
        return at ? formatAbsoluteTime(at) : undefined;
    }

    let busy = $state(false);

    async function resolveOne(
        bankId: string,
        kind: ConflictResolution,
    ): Promise<void> {
        if (busy) return;
        busy = true;
        try {
            await syncEngine.resolveConflict(bankId, kind);
        } finally {
            busy = false;
        }
    }

    async function resolveAll(kind: ConflictResolution): Promise<void> {
        if (busy) return;
        busy = true;
        try {
            await (kind === "keepLocal"
                ? syncEngine.keepLocal()
                : syncEngine.keepRemote());
        } finally {
            busy = false;
        }
    }
</script>

<div
    class="border-warning/40 bg-warning/5 flex flex-col gap-2 rounded-lg border {compact
        ? 'p-2'
        : 'p-2.5'}"
>
    <p class="text-xs font-medium tabular-nums">
        {conflicts.length} 个题库两边都改过，请选择保留哪一边：
    </p>
    <ul
        class="flex max-h-64 flex-col gap-2 overflow-y-auto"
        data-slot="sync-conflict-list"
    >
        {#each conflicts as conflict (conflict.bankId)}
            {@const detectedAt = detectedAtOf(conflict)}
            {@const remoteAt = remoteAtOf(conflict)}
            {@const localIsNewer = detectedAt >= remoteAt}
            <li
                animate:flip={{
                    duration: prefersReducedMotion ? 0 : 200,
                    easing: EASE_EMPHASIZED,
                }}
                out:slide={{
                    duration: prefersReducedMotion ? 0 : 160,
                    easing: EASE_OUT,
                }}
                class="border-warning/20 bg-background/50 flex flex-col gap-1.5 rounded-md border p-2"
                data-slot="sync-conflict-row"
                data-bank-id={conflict.bankId}
            >
                <div class="text-muted-foreground truncate text-[11px]">
                    <span class="text-foreground font-medium"
                        >{conflict.name}</span
                    >
                    <span class="text-muted-foreground/60 font-mono"
                        >{conflict.bankId.slice(0, 8)}</span
                    >
                    {#if conflict.detail}
                        <span class="text-muted-foreground/70"
                            >· {conflict.detail}</span
                        >
                    {/if}
                </div>
                <div class="flex items-start gap-2">
                    <div class="flex flex-1 flex-col gap-1">
                        <Button
                            variant={localIsNewer ? "default" : "outline"}
                            size="sm"
                            class="w-full"
                            data-recommended={localIsNewer ? "true" : "false"}
                            disabled={busy}
                            onclick={() =>
                                void resolveOne(conflict.bankId, "keepLocal")}
                        >
                            保留本地
                        </Button>
                        <p
                            class="text-muted-foreground text-left text-[10px] leading-tight"
                            title={timeTitle(detectedAt)}
                        >
                            冲突发生时间：{timeText(detectedAt)}
                        </p>
                    </div>
                    <div class="flex flex-1 flex-col gap-1">
                        <Button
                            variant={localIsNewer ? "outline" : "default"}
                            size="sm"
                            class="w-full"
                            data-recommended={!localIsNewer ? "true" : "false"}
                            disabled={busy}
                            onclick={() =>
                                void resolveOne(conflict.bankId, "keepRemote")}
                        >
                            保留云端
                        </Button>
                        <p
                            class="text-muted-foreground text-left text-[10px] leading-tight"
                            title={timeTitle(remoteAt)}
                        >
                            上传时间：{timeText(remoteAt)}
                        </p>
                    </div>
                </div>
            </li>
        {/each}
    </ul>
    {#if conflicts.length > 1}
        <div
            class="border-warning/20 flex items-center gap-2 border-t pt-2"
            data-slot="sync-conflict-batch"
        >
            <Button
                variant="outline"
                size="sm"
                class="flex-1"
                disabled={busy}
                onclick={() => void resolveAll("keepLocal")}
            >
                全部保留本地
            </Button>
            <Button
                variant="outline"
                size="sm"
                class="flex-1"
                disabled={busy}
                onclick={() => void resolveAll("keepRemote")}
            >
                全部保留云端
            </Button>
        </div>
    {/if}
</div>
