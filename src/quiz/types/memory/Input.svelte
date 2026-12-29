<script lang="ts">
  import type { QuestionInputProps } from "../types";
  import RichText from "@/components/shared/RichText.svelte";
  import ToneSurface from "@/components/shared/ToneSurface.svelte";
  import TtsSpeakButton from "@/components/shared/TtsSpeakButton.svelte";
  import { cn } from "$lib/utils";
  import { extractAnswerSpeechText, appTts } from "@/tts";

  /**
   * 记忆题型在「答案页」展示的答案卡片。
   * 支持有限 Markdown 子集（换行、加粗、斜体、删除线、代码、列表）。
   */
  let {
    question,
    showResult,
    answerTone = "neutral",
    ttsSettings,
    ttsRequestId,
  }: QuestionInputProps = $props();

  const speechText = $derived(
    ttsSettings?.enabled
      ? extractAnswerSpeechText(question, ttsSettings.language)
      : "",
  );
  const showSpeakButton = $derived(
    Boolean(
      ttsSettings?.enabled &&
      speechText &&
      appTts.canPlay(ttsSettings.language),
    ),
  );
</script>

{#if showResult}
  <ToneSurface
    tone={answerTone}
    settleSuccess
    dotCorner="bottom-right"
    data-answer-tone={answerTone}
    class="surface-translucent relative rounded-2xl px-6 py-5 sm:px-7 sm:py-6"
  >
    {#if showSpeakButton && ttsSettings}
      <TtsSpeakButton
        text={speechText}
        language={ttsSettings.language}
        requestId={ttsRequestId ?? `memory:${question.id}`}
        class="absolute top-3 right-3"
      />
    {/if}
    <RichText
      text={(question.answer as string) ?? ""}
      class={cn(
        "gap-3 text-[15px] leading-[1.85] font-normal tracking-[0.015em] text-foreground/90 sm:text-base [&_li]:leading-[1.8] [&_ol]:space-y-1.5 [&_ol]:marker:text-muted-foreground/70 [&_strong]:font-semibold [&_strong]:text-foreground [&_ul]:space-y-1.5 [&_ul]:marker:text-muted-foreground/70",
        showSpeakButton && "pr-9",
      )}
    />
  </ToneSurface>
{/if}
