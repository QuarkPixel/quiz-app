<script lang="ts">
  import type { QuestionReviewProps } from "../types";
  import RichText from "@/components/shared/RichText.svelte";
  import { cn } from "$lib/utils";

  let { question, onSpeakText, activeSpeakKey }: QuestionReviewProps = $props();

  const answerText = $derived((question.answer as string) ?? "");
  const isSpeaking = $derived(activeSpeakKey === "answer");

  function handleSpeakClick(e: MouseEvent): void {
    if (!onSpeakText) return;
    e.stopPropagation();
    onSpeakText(answerText, "answer");
  }

  function handleSpeakKeydown(e: KeyboardEvent): void {
    if (!onSpeakText) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      onSpeakText(answerText, "answer");
    }
  }
</script>

<div class="flex items-start gap-2">
  <span class="mt-0.5 shrink-0 text-xs text-muted-foreground">答案</span>
  {#if onSpeakText}
    <div
      role="button"
      tabindex="0"
      onclick={handleSpeakClick}
      onkeydown={handleSpeakKeydown}
      class={cn(
        "flex-1 cursor-pointer rounded px-1.5 py-0.5 transition-colors outline-none select-text hover:bg-success/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        isSpeaking && "bg-primary/10 ring-1 ring-primary/30 ring-inset",
      )}
    >
      <RichText text={answerText} class="text-sm/relaxed text-success" />
    </div>
  {:else}
    <RichText text={answerText} class="flex-1 text-sm/relaxed text-success" />
  {/if}
</div>
