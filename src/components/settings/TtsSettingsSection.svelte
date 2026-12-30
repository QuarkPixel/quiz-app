<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { slide } from "svelte/transition";
  import { Switch } from "$lib/components/ui/switch";
  import { Label } from "$lib/components/ui/label";
  import * as ToggleGroup from "$lib/components/ui/toggle-group";
  import * as Tooltip from "$lib/components/ui/tooltip";
  import SettingsSection from "./SettingsSection.svelte";
  import { EASE_OUT } from "@/config/motion";
  import { cn, prefersReducedMotion } from "$lib/utils";
  import { globalSettingsStore } from "@/features/globalSettings.svelte";
  import { globalSettingsDialog } from "@/features/globalSettingsDialog.svelte";
  import { toastStore } from "@/features/toast.svelte";
  import { playSettingChoice, playSettingToggle } from "@/sound";
  import { appTts } from "@/tts";
  import type { BankTtsSettings, TtsLanguage } from "@/types";

  interface Props {
    settings: BankTtsSettings;
    onUpdate: (patch: Partial<BankTtsSettings>) => void;
  }

  let { settings, onUpdate }: Props = $props();

  const globalTts = $derived(globalSettingsStore.value.tts);
  const isLocal = $derived(globalTts.provider === "local");
  const zhAvailable = $derived(
    !isLocal || appTts.isModelDownloaded("zh", globalTts),
  );
  const enAvailable = $derived(
    !isLocal || appTts.isModelDownloaded("en", globalTts),
  );
  const anyAvailable = $derived(zhAvailable || enAvailable);

  let selectedLanguage = $state<TtsLanguage>(untrack(() => settings.language));
  $effect(() => {
    selectedLanguage = settings.language;
  });

  onMount(() => {
    void appTts.refreshCacheStatus();
  });

  // 已开启朗读且端侧仅缓存了单一语言时，若当前题库仍指向未下载语言，自动切到唯一可用的语言
  $effect(() => {
    if (!settings.enabled || !isLocal || !appTts.cacheStatusLoaded) return;
    if (zhAvailable && !enAvailable && settings.language !== "zh") {
      onUpdate({ language: "zh" });
    } else if (!zhAvailable && enAvailable && settings.language !== "en") {
      onUpdate({ language: "en" });
    }
  });

  const availabilityNote = $derived.by(() => {
    if (!isLocal) return "";
    if (!anyAvailable) return "当前尚未下载端侧语音模型。";
    if (zhAvailable && !enAvailable) return "当前仅缓存中文模型。";
    if (!zhAvailable && enAvailable) return "当前仅缓存英文模型。";
    return "";
  });

  function promptDownload(lang: TtsLanguage): void {
    const label = lang === "zh" ? "中文" : "英文";
    toastStore.show(
      `${label}语音模型尚未下载`,
      `请先前往全局设置下载${label}语音模型。`,
      "default",
      {
        label: "前往设置",
        onClick: () => {
          globalSettingsDialog.show();
        },
      },
    );
  }

  function setEnabled(checked: boolean): void {
    if (checked && !anyAvailable) {
      toastStore.show(
        "尚未下载语音模型",
        "请先前往全局设置下载语音模型，或切换为系统语音。",
        "default",
        {
          label: "前往设置",
          onClick: () => {
            globalSettingsDialog.show();
          },
        },
      );
      return;
    }

    if (checked) {
      // 开启时若当前记录的语言尚未下载，自动落到已下载的那一种语言
      const nextLanguage: TtsLanguage =
        settings.language === "zh" && !zhAvailable && enAvailable
          ? "en"
          : settings.language === "en" && !enAvailable && zhAvailable
            ? "zh"
            : settings.language;
      onUpdate({ enabled: true, language: nextLanguage });
    } else {
      onUpdate({ enabled: false });
      appTts.stop();
    }
    playSettingToggle(checked);
  }

  function setLanguage(value: string): void {
    if (value !== "zh" && value !== "en") {
      selectedLanguage = settings.language;
      return;
    }
    if (value === "zh" && !zhAvailable) {
      selectedLanguage = settings.language;
      promptDownload("zh");
      return;
    }
    if (value === "en" && !enAvailable) {
      selectedLanguage = settings.language;
      promptDownload("en");
      return;
    }
    if (value === settings.language) return;
    appTts.stop();
    onUpdate({ language: value });
    playSettingChoice();
  }

  function setAutoRead(checked: boolean): void {
    onUpdate({ autoRead: checked });
    playSettingToggle(checked);
  }
</script>

<SettingsSection title="语音朗读">
  <div class="flex items-center justify-between gap-3">
    <Label
      for="bank-tts-enabled"
      class={cn(
        "text-sm font-normal",
        !anyAvailable && "text-muted-foreground",
      )}
    >
      开启朗读
    </Label>
    {#if !anyAvailable}
      <Tooltip.Root delayDuration={200}>
        <Tooltip.Trigger>
          {#snippet child({ props })}
            <span {...props} class="inline-flex">
              <Switch
                id="bank-tts-enabled"
                checked={false}
                disabled
                size="sm"
              />
            </span>
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="top" align="end">
          <span>请先在全局设置中下载语音模型</span>
        </Tooltip.Content>
      </Tooltip.Root>
    {:else}
      <Switch
        id="bank-tts-enabled"
        checked={settings.enabled}
        onCheckedChange={setEnabled}
        size="sm"
      />
    {/if}
  </div>

  {#if settings.enabled && anyAvailable}
    <div
      class="flex flex-col gap-3 pt-0.5"
      transition:slide={{
        duration: prefersReducedMotion ? 0 : 180,
        easing: EASE_OUT,
      }}
    >
      <div class="flex items-center justify-between gap-3">
        <span
          id="bank-tts-language-label"
          class="text-xs font-normal text-muted-foreground"
        >
          朗读语言
        </span>
        <ToggleGroup.Root
          id="bank-tts-language"
          type="single"
          aria-labelledby="bank-tts-language-label"
          bind:value={selectedLanguage}
          onValueChange={setLanguage}
          variant="outline"
          size="sm"
        >
          <ToggleGroup.Item
            value="zh"
            aria-label={zhAvailable ? "中文" : "中文（未下载）"}
            class={cn(
              "h-7 px-3 text-xs",
              !zhAvailable && "text-muted-foreground/45",
            )}
          >
            中文
          </ToggleGroup.Item>
          <ToggleGroup.Item
            value="en"
            aria-label={enAvailable ? "英文" : "英文（未下载）"}
            class={cn(
              "h-7 px-3 text-xs",
              !enAvailable && "text-muted-foreground/45",
            )}
          >
            英文
          </ToggleGroup.Item>
        </ToggleGroup.Root>
      </div>

      <div class="flex items-center justify-between gap-3">
        <Label
          for="bank-tts-auto-read"
          class="text-xs font-normal text-muted-foreground"
        >
          回答后自动朗读
        </Label>
        <Switch
          id="bank-tts-auto-read"
          checked={settings.autoRead}
          onCheckedChange={setAutoRead}
          size="sm"
        />
      </div>
    </div>
  {/if}

  <p class="text-[11px] text-muted-foreground">
    语音引擎、模型下载、语速与音量请在
    <button
      type="button"
      class="cursor-pointer underline underline-offset-2 hover:text-foreground"
      onclick={() => globalSettingsDialog.show()}
    >
      全局设置
    </button>
    中调整。点击反馈条或答案卡片即可朗读。{#if availabilityNote}
      {availabilityNote}{/if}
  </p>
</SettingsSection>
