<script lang="ts">
  import type { QuestionReviewProps } from "../types";
  import { cn } from "$lib/utils";

  let { question, onSpeakText, activeSpeakKey }: QuestionReviewProps = $props();

  const hasAnswer = $derived(
    question.answer !== undefined &&
      (Array.isArray(question.answer)
        ? question.answer.length > 0
        : String(question.answer).trim().length > 0),
  );

  const items = $derived(
    !hasAnswer
      ? []
      : Array.isArray(question.answer)
        ? (question.answer as string[])
        : [String(question.answer)],
  );

  function handleSpeakClick(
    e: MouseEvent,
    text: string,
    itemKey: string,
  ): void {
    if (!onSpeakText) return;
    e.stopPropagation();
    onSpeakText(text, itemKey);
  }

  function handleSpeakKeydown(
    e: KeyboardEvent,
    text: string,
    itemKey: string,
  ): void {
    if (!onSpeakText) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      onSpeakText(text, itemKey);
    }
  }
</script>

{#if hasAnswer}
  <div class="flex flex-wrap items-center gap-1.5">
    <span class="text-xs text-muted-foreground">答案</span>
    {#if onSpeakText}
      <span
        class="flex flex-wrap items-center gap-1 text-sm font-semibold text-success"
      >
        {#each items as item, i}
          {@const itemKey = `blank-${i}`}
          {#if i > 0}
            <span class="text-muted-foreground/60 select-none">|</span>
          {/if}
          <span
            role="button"
            tabindex="0"
            onclick={(e) => handleSpeakClick(e, item, itemKey)}
            onkeydown={(e) => handleSpeakKeydown(e, item, itemKey)}
            class={cn(
              "cursor-pointer rounded px-1 py-0.5 transition-colors outline-none select-text hover:bg-success/12 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              activeSpeakKey === itemKey &&
                "bg-primary/12 ring-1 ring-primary/30 ring-inset",
            )}
          >
            {item}
          </span>
        {/each}
      </span>
    {:else}
      <span class="text-sm font-semibold text-success">
        {items.join(" | ")}
      </span>
    {/if}
  </div>
{/if}
