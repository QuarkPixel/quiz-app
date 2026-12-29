<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
  import { formatAbsoluteTime, formatRelativeTime } from "$lib/time";
  import type { PreSyncBackupMeta } from "@/features/sync/localBackup";
  import IconHistory from "@tabler/icons-svelte/icons/history";

  interface Props {
    backup: PreSyncBackupMeta | null;
    now: number;
    disabled?: boolean;
    onRestore: () => void;
  }

  let { backup, now, disabled = false, onRestore }: Props = $props();
</script>

<div class="flex items-center justify-between gap-3">
  <div class="flex min-w-0 flex-col">
    <span class="text-sm font-normal">恢复同步前存档</span>
    <span
      class="truncate text-xs text-muted-foreground tabular-nums"
      title={backup ? formatAbsoluteTime(backup.savedAt) : undefined}
    >
      {#if backup}
        {`${formatRelativeTime(backup.savedAt, now)} · ${backup.bankCount} 个题库`}
      {:else}
        仅在云端覆盖本地前留档
      {/if}
    </span>
  </div>
  {#if backup}
    <ConfirmActionButton
      variant="outline"
      size="sm"
      class="shrink-0 gap-1.5"
      confirmClass="ring-destructive/40 ring-2"
      idleLabel="恢复同步前存档"
      confirmLabel="再次点击以覆盖当前本地数据"
      idleTitle={formatAbsoluteTime(backup.savedAt)}
      {disabled}
      onConfirm={onRestore}
    >
      {#snippet children({ confirming })}
        <IconHistory size={14} stroke={1.75} />
        {confirming ? "确认恢复" : "恢复备份"}
      {/snippet}
    </ConfirmActionButton>
  {:else}
    <Button variant="outline" size="sm" class="shrink-0 gap-1.5" disabled>
      <IconHistory size={14} stroke={1.75} />
      恢复备份
    </Button>
  {/if}
</div>
