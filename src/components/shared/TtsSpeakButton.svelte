<script lang="ts">
  import * as Tooltip from "$lib/components/ui/tooltip";
  import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
  import IconVolume from "@tabler/icons-svelte/icons/volume";
  import IconPlayerStop from "@tabler/icons-svelte/icons/player-stop";
  import IconLoader2 from "@tabler/icons-svelte/icons/loader-2";
  import { cn } from "$lib/utils";
  import {
    appTts,
    deriveTtsControlState,
    toggleTtsWithErrorHandler,
  } from "@/tts";
  import { toastStore } from "@/features/toast.svelte";
  import type { TtsLanguage } from "@/types";

  interface Props {
    /** 待朗读文本 */
    text: string;
    /** 朗读语言（中文 / 英文） */
    language: TtsLanguage;
    /** 请求标识（用于区分当前哪一颗按钮正在播放/加载） */
    requestId: string;
    class?: string;
  }

  let { text, language, requestId, class: className }: Props = $props();

  const control = $derived(
    deriveTtsControlState(appTts.status, requestId, appTts.canPlay(language)),
  );

  function handleClick(event: MouseEvent): void {
    event.stopPropagation();
    void toggleTtsWithErrorHandler({ text, language, requestId }, (message) => {
      toastStore.show("语音朗读失败", message, "destructive");
    });
  }
</script>

{#if control.canPlay}
  <Tooltip.Root delayDuration={250}>
    <Tooltip.Trigger>
      {#snippet child({ props })}
        <PointerBlurButton
          {...props}
          unstyled
          type="button"
          aria-label={control.label}
          class={cn(
            "inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
            (control.isPlaying || control.isBusy) &&
              "bg-foreground/10 text-foreground",
            className,
          )}
          onclick={handleClick}
        >
          {#if control.isBusy}
            <IconLoader2
              size={15}
              stroke={1.75}
              class="shrink-0 animate-spin"
            />
          {:else if control.isPlaying}
            <IconPlayerStop size={15} stroke={1.75} class="shrink-0" />
          {:else}
            <IconVolume size={15} stroke={1.75} class="shrink-0" />
          {/if}
        </PointerBlurButton>
      {/snippet}
    </Tooltip.Trigger>
    <Tooltip.Content side="top" align="center">
      <span>{control.label}</span>
    </Tooltip.Content>
  </Tooltip.Root>
{/if}
