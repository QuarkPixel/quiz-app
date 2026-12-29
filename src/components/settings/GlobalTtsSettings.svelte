<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { fade } from "svelte/transition";
  import { Label } from "$lib/components/ui/label";
  import * as Slider from "$lib/components/ui/slider";
  import * as ToggleGroup from "$lib/components/ui/toggle-group";
  import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
  import AnimatedNumber from "$lib/components/AnimatedNumber.svelte";
  import IconDownload from "@tabler/icons-svelte/icons/download";
  import IconVolume from "@tabler/icons-svelte/icons/volume";
  import IconPlayerStop from "@tabler/icons-svelte/icons/player-stop";
  import IconLoader2 from "@tabler/icons-svelte/icons/loader-2";
  import IconChevronDown from "@tabler/icons-svelte/icons/chevron-down";
  import IconCheck from "@tabler/icons-svelte/icons/check";
  import { EASE_OUT } from "@/config/motion";
  import { cn, prefersReducedMotion } from "$lib/utils";
  import { globalSettingsStore } from "@/features/globalSettings.svelte";
  import { toastStore } from "@/features/toast.svelte";
  import { playSettingChoice, playSettingStep } from "@/sound";
  import {
    LOCAL_EN_MODELS,
    LOCAL_EN_VOICES,
    LOCAL_ZH_VOICES,
    TTS_SPEED_BOUNDS,
    TTS_VOLUME_BOUNDS,
    appTts,
    formatSystemVoiceName,
    getTtsSampleText,
    isSystemTtsSupported,
    listSystemVoices,
    resolveSystemVoice,
    resolveTtsEngineKey,
  } from "@/tts";
  import type {
    GlobalTtsSettings,
    TtsChineseVoice,
    TtsEnglishModel,
    TtsLanguage,
    TtsProvider,
  } from "@/types";

  const settings = globalSettingsStore;
  const tts = $derived(settings.value.tts);
  const status = $derived(appTts.status);

  const SPEED_FORMAT: Intl.NumberFormatOptions = {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  };

  let selectedProvider = $state<TtsProvider>(
    untrack(() => settings.value.tts.provider),
  );
  $effect(() => {
    selectedProvider = settings.value.tts.provider;
  });

  let zhSystemVoices = $state<SpeechSynthesisVoice[]>([]);
  let enSystemVoices = $state<SpeechSynthesisVoice[]>([]);

  function refreshSystemVoices(): void {
    zhSystemVoices = listSystemVoices("zh");
    enSystemVoices = listSystemVoices("en");
  }

  onMount(() => {
    void appTts.refreshCacheStatus();
    refreshSystemVoices();
    if (!isSystemTtsSupported()) return;
    const synth = window.speechSynthesis;
    synth.addEventListener?.("voiceschanged", refreshSystemVoices);
    return () => {
      synth.removeEventListener?.("voiceschanged", refreshSystemVoices);
    };
  });

  function updateTts(patch: Partial<GlobalTtsSettings>): void {
    settings.update({ tts: { ...settings.value.tts, ...patch } });
  }

  function setProvider(value: string): void {
    if (value !== "local" && value !== "system") {
      selectedProvider = tts.provider;
      return;
    }
    if (value === tts.provider) return;
    appTts.stop();
    updateTts({ provider: value });
    playSettingChoice();
  }

  function setLocalChineseVoice(voice: TtsChineseVoice): void {
    if (voice === tts.chineseVoice) return;
    appTts.stop();
    updateTts({ chineseVoice: voice });
    playSettingChoice();
  }

  function setLocalEnglishModel(model: TtsEnglishModel): void {
    if (model === tts.englishModel) return;
    appTts.stop();
    updateTts({ englishModel: model });
    playSettingChoice();
  }

  function setLocalEnglishVoice(voice: number): void {
    if (voice === tts.englishVoice) return;
    appTts.stop();
    updateTts({ englishVoice: voice });
    playSettingChoice();
  }

  function setSystemVoice(language: TtsLanguage, voiceUri: string): void {
    appTts.stop();
    if (language === "zh") {
      if (voiceUri === tts.systemVoiceZh) return;
      updateTts({ systemVoiceZh: voiceUri });
    } else {
      if (voiceUri === tts.systemVoiceEn) return;
      updateTts({ systemVoiceEn: voiceUri });
    }
    playSettingChoice();
  }

  function setSpeed(value: number): void {
    const rounded = Math.round(value * 10) / 10;
    if (rounded === tts.speed) return;
    updateTts({ speed: rounded });
    playSettingStep(Math.round((rounded - TTS_SPEED_BOUNDS.min) * 10));
  }

  function setVolume(value: number): void {
    const rounded = Math.round(value * 100) / 100;
    if (rounded === tts.volume) return;
    updateTts({ volume: rounded });
    appTts.setVolume(rounded);
  }

  function isDownloading(lang: TtsLanguage): boolean {
    const key = resolveTtsEngineKey(lang, tts);
    return status.kind === "loading" && status.engine === key;
  }

  function downloadProgressPct(lang: TtsLanguage): number {
    const key = resolveTtsEngineKey(lang, tts);
    if (status.kind === "loading" && status.engine === key) {
      return Math.round(status.progress * 100);
    }
    return 0;
  }

  function isPlayingSample(lang: TtsLanguage): boolean {
    return (
      status.kind === "playing" &&
      status.requestId === `global-tts-sample:${lang}`
    );
  }

  function isBusySample(lang: TtsLanguage): boolean {
    return (
      (status.kind === "loading" || status.kind === "synthesizing") &&
      status.requestId === `global-tts-sample:${lang}`
    );
  }

  async function handleDownload(lang: TtsLanguage): Promise<void> {
    const ok = await appTts.downloadModel(lang, tts, {
      onError: (msg) => toastStore.show("模型下载失败", msg, "destructive"),
    });
    if (ok) {
      toastStore.show(
        "模型下载完成",
        lang === "zh"
          ? "中文语音模型已缓存在本地，可直接试听。"
          : "英文语音模型已缓存在本地，可直接试听。",
        "success",
      );
    }
  }

  function handleSampleSpeak(lang: TtsLanguage): void {
    if (tts.provider === "local" && !appTts.isModelDownloaded(lang, tts)) {
      toastStore.show(
        "当前模型需先下载",
        lang === "zh"
          ? "请先点击下载中文语音模型后再试听。"
          : "请先点击下载英文语音模型后再试听。",
        "default",
      );
      return;
    }
    void appTts.toggleSpeak(
      getTtsSampleText(lang),
      lang,
      `global-tts-sample:${lang}`,
      {
        onError: (msg) => toastStore.show("语音试听失败", msg, "destructive"),
      },
    );
  }

  const isLocal = $derived(tts.provider === "local");
  const zhNeedsDownload = $derived(
    isLocal && !appTts.isModelDownloaded("zh", tts),
  );
  const enNeedsDownload = $derived(
    isLocal && !appTts.isModelDownloaded("en", tts),
  );

  const zhLocalVoiceMeta = $derived(
    LOCAL_ZH_VOICES.find((v) => v.id === tts.chineseVoice) ??
      LOCAL_ZH_VOICES[0],
  );
  const enLocalVoiceMeta = $derived(
    LOCAL_EN_VOICES.find((v) => v.index === tts.englishVoice) ??
      LOCAL_EN_VOICES[0],
  );
  const enModelSpec = $derived(LOCAL_EN_MODELS[tts.englishModel]);
  const enModelShort = $derived(enModelSpec.shortLabel);
  const enSizeLabel = $derived(enModelSpec.totalSizeLabel);

  const zhResolvedVoice = $derived.by(() => {
    void zhSystemVoices;
    return resolveSystemVoice("zh", tts.systemVoiceZh);
  });
  const enResolvedVoice = $derived.by(() => {
    void enSystemVoices;
    return resolveSystemVoice("en", tts.systemVoiceEn);
  });
  const zhSystemSubtitle = $derived(
    zhResolvedVoice ? formatSystemVoiceName(zhResolvedVoice) : "系统语音",
  );
  const enSystemSubtitle = $derived(
    enResolvedVoice ? formatSystemVoiceName(enResolvedVoice) : "系统语音",
  );

  const overlayFade = {
    duration: prefersReducedMotion ? 0 : 160,
    easing: EASE_OUT,
  };
</script>

<section class="flex flex-col gap-3">
  <div class="flex items-center justify-between gap-3">
    <span id="global-tts-provider-label" class="text-sm font-normal">
      语音朗读
    </span>
    <ToggleGroup.Root
      id="global-tts-provider"
      type="single"
      aria-labelledby="global-tts-provider-label"
      bind:value={selectedProvider}
      onValueChange={setProvider}
      variant="outline"
      size="sm"
    >
      <ToggleGroup.Item
        value="local"
        aria-label="端侧离线模型"
        class="h-7 px-2.5 text-xs"
      >
        端侧模型
      </ToggleGroup.Item>
      <ToggleGroup.Item
        value="system"
        aria-label="系统内置语音"
        class="h-7 px-2.5 text-xs"
      >
        系统语音
      </ToggleGroup.Item>
    </ToggleGroup.Root>
  </div>

  <!-- 中 / 英平行双试听卡片（端侧未下载时卡片内容模糊并浮出下载提示层；右上角统一提供音色下拉菜单） -->
  <div class="grid grid-cols-2 gap-2.5">
    <!-- 左卡：中文试听 -->
    <div
      class="relative overflow-hidden rounded-[10px] border border-border/60"
    >
      <button
        type="button"
        disabled={zhNeedsDownload}
        onclick={() => handleSampleSpeak("zh")}
        class={cn(
          "flex min-h-15 w-full cursor-pointer flex-col items-start justify-center gap-0.5 bg-secondary/80 px-3.5 py-2.5 text-left transition-[background-color,filter,opacity] duration-150 hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          (isLocal || zhSystemVoices.length > 0) && "pr-14",
          zhNeedsDownload &&
            "pointer-events-none opacity-55 blur-[2.5px] select-none",
          isPlayingSample("zh") && "bg-secondary ring-1 ring-foreground/20",
        )}
      >
        <span
          class="flex items-center gap-1.5 text-xs font-medium text-foreground"
        >
          {#if isBusySample("zh")}
            <IconLoader2 size={14} stroke={1.75} class="animate-spin" />
          {:else if isPlayingSample("zh")}
            <IconPlayerStop size={14} stroke={1.75} />
          {:else}
            <IconVolume size={14} stroke={1.75} />
          {/if}
          {isPlayingSample("zh") ? "停止试听" : "中文试听"}
        </span>
        <span
          class="max-w-full truncate text-[11px] font-normal text-muted-foreground"
        >
          {isLocal ? `mili · ${zhLocalVoiceMeta.label}` : zhSystemSubtitle}
        </span>
      </button>

      {#if zhNeedsDownload}
        <button
          type="button"
          transition:fade={overlayFade}
          disabled={isDownloading("zh")}
          onclick={() => handleDownload("zh")}
          class="absolute inset-0 flex cursor-pointer flex-col items-start justify-center gap-0.5 bg-background/60 px-3.5 pr-14 text-left backdrop-blur-[1px] transition-colors hover:bg-background/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-wait"
        >
          <span
            class="flex items-center gap-1 text-xs font-medium text-foreground"
          >
            {#if isDownloading("zh")}
              <IconLoader2 size={13} stroke={1.75} class="animate-spin" />
              正在下载 {downloadProgressPct("zh")}%
            {:else}
              <IconDownload size={13} stroke={1.75} />
              需先下载再使用
            {/if}
          </span>
          <span class="max-w-full truncate text-[10px] text-muted-foreground">
            {isDownloading("zh")
              ? "完成后将缓存至本地"
              : `${zhLocalVoiceMeta.label} · 约 10.5 MB`}
          </span>
        </button>
      {/if}

      {#if isLocal}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <button
                {...props}
                type="button"
                aria-label="选择中文端侧音色"
                class="absolute top-1.5 right-1.5 inline-flex h-5 cursor-pointer items-center gap-0.5 rounded-md border border-border/60 bg-background/85 px-1.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                音色
                <IconChevronDown size={11} stroke={1.75} />
              </button>
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" class="w-44">
            <DropdownMenu.Label
              class="text-[11px] font-normal text-muted-foreground"
            >
              mili-tts（约 10.5 MB）
            </DropdownMenu.Label>
            {#each LOCAL_ZH_VOICES as voice (voice.id)}
              <DropdownMenu.Item
                class="flex items-center justify-between gap-2 text-xs"
                onclick={() => setLocalChineseVoice(voice.id)}
              >
                <span>{voice.label}（{voice.gender}）</span>
                {#if tts.chineseVoice === voice.id}
                  <IconCheck size={13} stroke={2} class="shrink-0" />
                {/if}
              </DropdownMenu.Item>
            {/each}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      {:else if zhSystemVoices.length > 0}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <button
                {...props}
                type="button"
                aria-label="选择中文系统音色"
                class="absolute top-1.5 right-1.5 inline-flex h-5 cursor-pointer items-center gap-0.5 rounded-md border border-border/60 bg-background/85 px-1.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                音色
                <IconChevronDown size={11} stroke={1.75} />
              </button>
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content
            align="end"
            class="max-h-60 w-52 overflow-y-auto"
          >
            <DropdownMenu.Item
              class="flex items-center justify-between gap-2 text-xs"
              onclick={() => setSystemVoice("zh", "")}
            >
              <span>自动选择</span>
              {#if !tts.systemVoiceZh}
                <IconCheck size={13} stroke={2} class="shrink-0" />
              {/if}
            </DropdownMenu.Item>
            <DropdownMenu.Separator />
            {#each zhSystemVoices as voice (voice.voiceURI)}
              <DropdownMenu.Item
                class="flex items-center justify-between gap-2 text-xs"
                onclick={() => setSystemVoice("zh", voice.voiceURI)}
              >
                <span class="truncate" title={voice.name}>
                  {formatSystemVoiceName(voice)}
                </span>
                {#if tts.systemVoiceZh === voice.voiceURI}
                  <IconCheck size={13} stroke={2} class="shrink-0" />
                {/if}
              </DropdownMenu.Item>
            {/each}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      {/if}
    </div>

    <!-- 右卡：英文试听 -->
    <div
      class="relative overflow-hidden rounded-[10px] border border-border/60"
    >
      <button
        type="button"
        disabled={enNeedsDownload}
        onclick={() => handleSampleSpeak("en")}
        class={cn(
          "flex min-h-15 w-full cursor-pointer flex-col items-start justify-center gap-0.5 bg-secondary/80 px-3.5 py-2.5 text-left transition-[background-color,filter,opacity] duration-150 hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          (isLocal || enSystemVoices.length > 0) && "pr-14",
          enNeedsDownload &&
            "pointer-events-none opacity-55 blur-[2.5px] select-none",
          isPlayingSample("en") && "bg-secondary ring-1 ring-foreground/20",
        )}
      >
        <span
          class="flex items-center gap-1.5 text-xs font-medium text-foreground"
        >
          {#if isBusySample("en")}
            <IconLoader2 size={14} stroke={1.75} class="animate-spin" />
          {:else if isPlayingSample("en")}
            <IconPlayerStop size={14} stroke={1.75} />
          {:else}
            <IconVolume size={14} stroke={1.75} />
          {/if}
          {isPlayingSample("en") ? "停止试听" : "英文试听"}
        </span>
        <span
          class="max-w-full truncate text-[11px] font-normal text-muted-foreground"
        >
          {isLocal
            ? `${enModelShort} · ${enLocalVoiceMeta.code} ${enLocalVoiceMeta.style}`
            : enSystemSubtitle}
        </span>
      </button>

      {#if enNeedsDownload}
        <button
          type="button"
          transition:fade={overlayFade}
          disabled={isDownloading("en")}
          onclick={() => handleDownload("en")}
          class="absolute inset-0 flex cursor-pointer flex-col items-start justify-center gap-0.5 bg-background/60 px-3.5 pr-14 text-left backdrop-blur-[1px] transition-colors hover:bg-background/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-wait"
        >
          <span
            class="flex items-center gap-1 text-xs font-medium text-foreground"
          >
            {#if isDownloading("en")}
              <IconLoader2 size={13} stroke={1.75} class="animate-spin" />
              正在下载 {downloadProgressPct("en")}%
            {:else}
              <IconDownload size={13} stroke={1.75} />
              需先下载再使用
            {/if}
          </span>
          <span class="max-w-full truncate text-[10px] text-muted-foreground">
            {isDownloading("en")
              ? "完成后将缓存至本地"
              : `${enModelShort}模型 · 约 ${enSizeLabel}`}
          </span>
        </button>
      {/if}

      {#if isLocal}
        <div
          class="absolute top-1/2 right-1.5 flex -translate-y-1/2 flex-col items-end gap-1"
        >
          <!-- 音色下拉框 -->
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <button
                  {...props}
                  type="button"
                  aria-label="选择英文端侧音色"
                  class="inline-flex h-5 cursor-pointer items-center gap-0.5 rounded-md border border-border/60 bg-background/85 px-1.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  音色
                  <IconChevronDown size={11} stroke={1.75} />
                </button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" class="w-48">
              <DropdownMenu.Label
                class="text-[11px] font-normal text-muted-foreground"
              >
                英文音色（8 音色共享模型）
              </DropdownMenu.Label>
              {#each LOCAL_EN_VOICES as voice (voice.index)}
                <DropdownMenu.Item
                  class="flex items-center justify-between gap-2 text-xs"
                  onclick={() => setLocalEnglishVoice(voice.index)}
                >
                  <span>{voice.code} · {voice.style}（{voice.gender}）</span>
                  {#if tts.englishVoice === voice.index}
                    <IconCheck size={13} stroke={2} class="shrink-0" />
                  {/if}
                </DropdownMenu.Item>
              {/each}
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          <!-- 模型质量下拉框 -->
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <button
                  {...props}
                  type="button"
                  aria-label="选择英文端侧模型质量"
                  class="inline-flex h-5 cursor-pointer items-center gap-0.5 rounded-md border border-border/60 bg-background/85 px-1.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  质量
                  <IconChevronDown size={11} stroke={1.75} />
                </button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" class="w-44">
              <DropdownMenu.Label
                class="text-[11px] font-normal text-muted-foreground"
              >
                模型质量
              </DropdownMenu.Label>
              <DropdownMenu.Item
                class="flex items-center justify-between gap-2 text-xs"
                onclick={() => setLocalEnglishModel("micro")}
              >
                <span>精简版（16 MB）</span>
                {#if tts.englishModel === "micro"}
                  <IconCheck size={13} stroke={2} class="shrink-0" />
                {/if}
              </DropdownMenu.Item>
              <DropdownMenu.Item
                class="flex items-center justify-between gap-2 text-xs"
                onclick={() => setLocalEnglishModel("tiny")}
              >
                <span>完整版（25 MB）</span>
                {#if tts.englishModel === "tiny"}
                  <IconCheck size={13} stroke={2} class="shrink-0" />
                {/if}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        </div>
      {:else if enSystemVoices.length > 0}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <button
                {...props}
                type="button"
                aria-label="选择英文系统音色"
                class="absolute top-1.5 right-1.5 inline-flex h-5 cursor-pointer items-center gap-0.5 rounded-md border border-border/60 bg-background/85 px-1.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                音色
                <IconChevronDown size={11} stroke={1.75} />
              </button>
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content
            align="end"
            class="max-h-60 w-52 overflow-y-auto"
          >
            <DropdownMenu.Item
              class="flex items-center justify-between gap-2 text-xs"
              onclick={() => setSystemVoice("en", "")}
            >
              <span>自动选择</span>
              {#if !tts.systemVoiceEn}
                <IconCheck size={13} stroke={2} class="shrink-0" />
              {/if}
            </DropdownMenu.Item>
            <DropdownMenu.Separator />
            {#each enSystemVoices as voice (voice.voiceURI)}
              <DropdownMenu.Item
                class="flex items-center justify-between gap-2 text-xs"
                onclick={() => setSystemVoice("en", voice.voiceURI)}
              >
                <span class="truncate" title={voice.name}>
                  {formatSystemVoiceName(voice)}
                </span>
                {#if tts.systemVoiceEn === voice.voiceURI}
                  <IconCheck size={13} stroke={2} class="shrink-0" />
                {/if}
              </DropdownMenu.Item>
            {/each}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      {/if}
    </div>
  </div>

  <div class="flex items-center justify-between gap-3">
    <Label
      for="global-tts-speed"
      class="text-xs font-normal text-muted-foreground"
    >
      语速
    </Label>
    <div class="flex items-center gap-2">
      <Slider.Root
        type="single"
        min={TTS_SPEED_BOUNDS.min}
        max={TTS_SPEED_BOUNDS.max}
        step={TTS_SPEED_BOUNDS.step}
        value={tts.speed}
        onValueChange={setSpeed}
        class="w-28 sm:w-32"
      >
        {#snippet children({ thumbs })}
          <span
            data-orientation="horizontal"
            class="relative grow overflow-hidden rounded-full bg-muted data-[orientation=horizontal]:h-1.5 data-[orientation=horizontal]:w-full"
          >
            <Slider.Range />
          </span>
          {#each thumbs as thumb (thumb)}
            <Slider.Thumb
              id="global-tts-speed"
              index={thumb}
              aria-label="朗读语速"
            />
          {/each}
        {/snippet}
      </Slider.Root>
      <span
        class="w-9 text-right font-display-accent text-xs tracking-normal text-foreground/70 tabular-nums"
      >
        <AnimatedNumber value={tts.speed} format={SPEED_FORMAT} />×
      </span>
    </div>
  </div>

  <div class="flex items-center justify-between gap-3">
    <Label
      for="global-tts-volume"
      class="text-xs font-normal text-muted-foreground"
    >
      音量
    </Label>
    <div class="flex items-center gap-2">
      <Slider.Root
        type="single"
        min={TTS_VOLUME_BOUNDS.min}
        max={TTS_VOLUME_BOUNDS.max}
        step={TTS_VOLUME_BOUNDS.step}
        value={tts.volume}
        onValueChange={setVolume}
        class="w-28 sm:w-32"
      >
        {#snippet children({ thumbs })}
          <span
            data-orientation="horizontal"
            class="relative grow overflow-hidden rounded-full bg-muted data-[orientation=horizontal]:h-1.5 data-[orientation=horizontal]:w-full"
          >
            <Slider.Range />
          </span>
          {#each thumbs as thumb (thumb)}
            <Slider.Thumb
              id="global-tts-volume"
              index={thumb}
              aria-label="朗读音量"
            />
          {/each}
        {/snippet}
      </Slider.Root>
      <span
        class="w-9 text-right font-display-accent text-xs tracking-normal text-foreground/70 tabular-nums"
      >
        <AnimatedNumber value={Math.round(tts.volume * 100)} />%
      </span>
    </div>
  </div>
</section>
