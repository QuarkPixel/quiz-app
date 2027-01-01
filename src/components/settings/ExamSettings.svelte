<script lang="ts">
  import { untrack } from "svelte";
  import { useExamSession } from "@/features/exam/context";
  import { formatScoreNumber, totalRawScore } from "@/features/exam/scoring";
  import {
    parseDurationMinutesInput,
    parseTargetMaxScoreInput,
  } from "@/features/exam/settings";
  import { playSettingStep, playSettingToggle } from "@/sound";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import { Separator } from "$lib/components/ui/separator";
  import { formatModCombo } from "$lib/platform";
  import { Switch } from "$lib/components/ui/switch";
  import * as Tooltip from "$lib/components/ui/tooltip";
  import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
  import BankNameSetting from "./BankNameSetting.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import ShortcutHelp from "./ShortcutHelp.svelte";
  import IconInfoCircle from "@tabler/icons-svelte/icons/info-circle";
  import IconTrash from "@tabler/icons-svelte/icons/trash";

  interface Props {
    /** 当前题库 ID（用于修改名称） */
    bankId: string;
    /** 当前题库名称 */
    bankName: string;
  }

  let { bankId, bankName }: Props = $props();

  const session = useExamSession();

  const rawTotal = $derived(totalRawScore(session.questions));
  const recordCount = $derived(session.records.length);

  const initialConfig = untrack(() => session.defaultConfig);
  const untimed = $derived(session.defaultConfig.durationMinutes === null);
  let durationDraft = $state<string | number | null>(
    initialConfig.durationMinutes !== null
      ? String(initialConfig.durationMinutes)
      : "60",
  );
  let targetScoreDraft = $state<string | number | null>(
    initialConfig.targetMaxScore !== null
      ? formatScoreNumber(initialConfig.targetMaxScore)
      : "",
  );

  $effect(() => {
    const cfg = session.defaultConfig;
    if (cfg.durationMinutes !== null) {
      durationDraft = String(cfg.durationMinutes);
    }
    targetScoreDraft =
      cfg.targetMaxScore !== null ? formatScoreNumber(cfg.targetMaxScore) : "";
  });

  function commitDuration(): void {
    if (untimed) {
      session.updateDefaultConfig({ durationMinutes: null });
      return;
    }
    const parsed = parseDurationMinutesInput(String(durationDraft ?? ""));
    if (parsed === null) {
      durationDraft = String(session.defaultConfig.durationMinutes ?? 60);
      return;
    }
    durationDraft = String(parsed);
    session.updateDefaultConfig({ durationMinutes: parsed });
    playSettingStep();
  }

  function handleUntimedChange(checked: boolean): void {
    if (checked) {
      session.updateDefaultConfig({ durationMinutes: null });
    } else {
      const parsed = parseDurationMinutesInput(String(durationDraft ?? ""));
      const fallback = parsed ?? 60;
      durationDraft = String(fallback);
      session.updateDefaultConfig({ durationMinutes: fallback });
    }
    playSettingToggle(checked);
  }

  function commitTargetScore(): void {
    const trimmed = String(targetScoreDraft ?? "").trim();
    if (!trimmed) {
      session.updateDefaultConfig({ targetMaxScore: null });
      playSettingStep();
      return;
    }
    const parsed = parseTargetMaxScoreInput(trimmed);
    if (parsed === null) {
      targetScoreDraft =
        session.defaultConfig.targetMaxScore !== null
          ? formatScoreNumber(session.defaultConfig.targetMaxScore)
          : "";
      return;
    }
    targetScoreDraft = formatScoreNumber(parsed);
    session.updateDefaultConfig({ targetMaxScore: parsed });
    playSettingStep();
  }
</script>

<BankNameSetting {bankId} name={bankName} />

<SettingsSection title="考试默认配置">
  <div class="flex items-center justify-between gap-3">
    <Label for="exam-settings-untimed" class="text-sm font-normal">
      不限时
    </Label>
    <Switch
      id="exam-settings-untimed"
      checked={untimed}
      size="sm"
      onCheckedChange={handleUntimedChange}
    />
  </div>

  <div class="flex items-center justify-between gap-3">
    <Label for="exam-settings-duration" class="text-sm font-normal">
      默认考试时长（分钟）
    </Label>
    <Input
      id="exam-settings-duration"
      type="number"
      min="1"
      step="1"
      disabled={untimed}
      placeholder={untimed ? "—" : "60"}
      bind:value={durationDraft}
      onchange={commitDuration}
      class="h-7 w-20 text-center tabular-nums"
    />
  </div>

  <div class="flex items-center justify-between gap-3">
    <Label for="exam-settings-target-score" class="text-sm font-normal">
      默认目标满分
    </Label>
    <Input
      id="exam-settings-target-score"
      type="number"
      min="1"
      step="any"
      placeholder={formatScoreNumber(rawTotal)}
      bind:value={targetScoreDraft}
      onchange={commitTargetScore}
      class="h-7 w-20 text-center tabular-nums"
    />
  </div>
</SettingsSection>

<Separator />

<SettingsSection title="答题行为">
  <div class="flex items-center justify-between gap-3">
    <Label
      for="exam-settings-auto-next"
      class="flex items-center gap-1 text-sm font-normal"
    >
      自动下一题
      <Tooltip.Root>
        <Tooltip.Trigger>
          {#snippet child({ props })}
            <button
              {...props}
              type="button"
              class="inline-flex items-center justify-center text-muted-foreground hover:text-foreground"
              aria-label="自动下一题说明"
            >
              <IconInfoCircle size={14} stroke={1.5} />
            </button>
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="top" align="center">
          <span class="max-w-56 text-pretty">
            单选 / 判断题选择答案后自动跳到下一题
          </span>
        </Tooltip.Content>
      </Tooltip.Root>
    </Label>
    <Switch
      id="exam-settings-auto-next"
      checked={session.autoNextOnSelection}
      size="sm"
      onCheckedChange={(checked) => {
        session.setAutoNextOnSelection(checked);
        playSettingToggle(checked);
      }}
    />
  </div>
</SettingsSection>

<Separator />

<ShortcutHelp
  answerRows={[
    { label: "选择 / 切换选项", keys: ["A–Z", "1–9"] },
    { label: "下一题", keys: ["Enter", "Space", "→"] },
    {
      label: "上一题",
      keys: [formatModCombo("Enter"), formatModCombo("Space"), "←"],
    },
    { label: "返回首页", keys: ["Esc"] },
  ]}
/>

<Separator />

<ConfirmActionButton
  variant="destructive"
  size="sm"
  class="w-full"
  disabled={recordCount === 0}
  confirmClass="ring-destructive/40 ring-2"
  onConfirm={() => session.clearRecords()}
>
  {#snippet children({ confirming })}
    <IconTrash size={14} stroke={1.75} />
    {#if confirming}
      再次点击以确认
    {:else if recordCount > 0}
      清空已考记录（{recordCount} 条）
    {:else}
      暂无已考记录
    {/if}
  {/snippet}
</ConfirmActionButton>
