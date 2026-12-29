<script lang="ts">
  import { Label } from "$lib/components/ui/label";
  import { Switch } from "$lib/components/ui/switch";
  import * as Tooltip from "$lib/components/ui/tooltip";
  import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
  import IconCloudUpload from "@tabler/icons-svelte/icons/cloud-upload";
  import IconCloudDownload from "@tabler/icons-svelte/icons/cloud-download";
  import type { PreSyncBackupMeta } from "@/features/sync/localBackup";
  import SettingsCollapsible from "./SettingsCollapsible.svelte";
  import SyncPreSyncBackupRow from "./SyncPreSyncBackupRow.svelte";

  interface Props {
    open?: boolean;
    autoSync: boolean;
    anyBusy: boolean;
    preSyncBackup: PreSyncBackupMeta | null;
    now: number;
    onAutoSyncChange: (checked: boolean) => void;
    onRestorePreSyncBackup: () => void;
    onForceUpload: () => void;
    onForceDownload: () => void;
  }

  let {
    open = $bindable(false),
    autoSync,
    anyBusy,
    preSyncBackup,
    now,
    onAutoSyncChange,
    onRestorePreSyncBackup,
    onForceUpload,
    onForceDownload,
  }: Props = $props();
</script>

<!--
  自动同步、同步前备份与手动覆盖都收在这儿：它们不是日常动作，
  全摊在外面会让面板看上去一堆按钮。
-->
<SettingsCollapsible title="更多设置" bind:open>
  <div class="flex items-center justify-between gap-3">
    <!-- 提示直接挂在这个 label 上：不用再多一个小问号按钮 -->
    <Tooltip.Root>
      <Tooltip.Trigger>
        {#snippet child({ props })}
          <Label {...props} for="sync-auto" class="text-sm font-normal">
            自动同步
          </Label>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content side="top" align="start" class="max-w-64">
        <span class="text-xs">
          停止编辑 20 秒后自动上传；每 3 分钟同步一次。关闭后仅支持手动同步。
        </span>
      </Tooltip.Content>
    </Tooltip.Root>
    <Switch
      id="sync-auto"
      checked={autoSync}
      onCheckedChange={onAutoSyncChange}
      size="sm"
    />
  </div>

  <SyncPreSyncBackupRow
    backup={preSyncBackup}
    {now}
    disabled={anyBusy}
    onRestore={onRestorePreSyncBackup}
  />

  <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
    <span class="shrink-0 text-sm font-normal">手动管理</span>
    <div
      role="group"
      aria-label="手动管理"
      data-slot="button-group"
      class="inline-flex items-center"
    >
      <Tooltip.Root>
        <Tooltip.Trigger>
          {#snippet child({ props })}
            <ConfirmActionButton
              {...props}
              variant="outline"
              size="sm"
              class="relative shrink-0 gap-1.5 rounded-r-none! focus-visible:z-(--z-local)"
              confirmClass="z-(--z-local) ring-destructive/40 ring-2"
              idleLabel="上传云端"
              confirmLabel="确认覆盖"
              idleTitle={null}
              confirmTitle={null}
              idleAriaLabel="用本地覆盖云端"
              confirmAriaLabel="确认用本地覆盖云端"
              disabled={anyBusy}
              onConfirm={onForceUpload}
            >
              {#snippet children({ confirming })}
                <IconCloudUpload size={14} stroke={1.75} />
                {confirming ? "确认覆盖" : "上传云端"}
              {/snippet}
            </ConfirmActionButton>
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="top" align="center">
          <span class="text-xs">用本地覆盖云端</span>
        </Tooltip.Content>
      </Tooltip.Root>

      <Tooltip.Root>
        <Tooltip.Trigger>
          {#snippet child({ props })}
            <ConfirmActionButton
              {...props}
              variant="outline"
              size="sm"
              class="relative -ml-px shrink-0 gap-1.5 rounded-l-none! focus-visible:z-(--z-local)"
              confirmClass="z-(--z-local) ring-destructive/40 ring-2"
              idleLabel="覆盖本地"
              confirmLabel="确认覆盖"
              idleTitle={null}
              confirmTitle={null}
              idleAriaLabel="用云端覆盖本地"
              confirmAriaLabel="确认用云端覆盖本地"
              disabled={anyBusy}
              onConfirm={onForceDownload}
            >
              {#snippet children({ confirming })}
                <IconCloudDownload size={14} stroke={1.75} />
                {confirming ? "确认覆盖" : "覆盖本地"}
              {/snippet}
            </ConfirmActionButton>
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="top" align="center">
          <span class="text-xs">用云端覆盖本地</span>
        </Tooltip.Content>
      </Tooltip.Root>
    </div>
  </div>
</SettingsCollapsible>
