<script lang="ts">
  import type { QuestionReviewProps } from "./types";
  import RichText from "@/components/shared/RichText.svelte";
  import { cn } from "$lib/utils";
  import IconCheck from "@tabler/icons-svelte/icons/check";

  let { question, onSpeakText, activeSpeakKey }: QuestionReviewProps = $props();

  function handleOptionClick(
    e: MouseEvent,
    text: string,
    itemKey: string,
  ): void {
    if (!onSpeakText) return;
    e.stopPropagation();
    onSpeakText(text, itemKey);
  }

  function handleOptionKeydown(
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

{#if question.options}
  {@const correctIndices = question.answer as number[]}
  <div class="flex flex-col gap-1">
    {#each question.options as opt, i}
      {@const isCorrect = correctIndices.includes(i)}
      {@const itemKey = `opt-${i}`}
      {@const isSpeaking = activeSpeakKey === itemKey}
      {#if onSpeakText}
        <div
          role="button"
          tabindex="0"
          onclick={(e) => handleOptionClick(e, opt.text, itemKey)}
          onkeydown={(e) => handleOptionKeydown(e, opt.text, itemKey)}
          class={cn(
            "flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 transition-colors outline-none select-text focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            isCorrect
              ? "bg-success/8 hover:bg-success/14"
              : "hover:bg-foreground/6",
            isSpeaking && "bg-primary/10 ring-1 ring-primary/30 ring-inset",
          )}
        >
          <span
            class={cn(
              "mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full font-display-accent text-[10px] font-semibold tracking-normal",
              isCorrect
                ? "bg-success text-success-foreground"
                : "bg-muted text-muted-foreground",
            )}
          >
            {String.fromCharCode(65 + i)}
          </span>
          <RichText
            text={opt.text}
            inline
            class={cn(
              "flex-1 text-sm",
              isCorrect
                ? "font-semibold text-success"
                : "text-muted-foreground",
            )}
          />
          {#if isCorrect}
            <IconCheck
              size={14}
              stroke={2.25}
              class="mt-0.5 shrink-0 text-success"
            />
          {/if}
        </div>
      {:else}
        <div
          class={cn(
            "flex items-start gap-2 rounded px-1.5 py-1",
            isCorrect && "bg-success/8",
          )}
        >
          <span
            class={cn(
              "mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full font-display-accent text-[10px] font-semibold tracking-normal",
              isCorrect
                ? "bg-success text-success-foreground"
                : "bg-muted text-muted-foreground",
            )}
          >
            {String.fromCharCode(65 + i)}
          </span>
          <RichText
            text={opt.text}
            inline
            class={cn(
              "flex-1 text-sm",
              isCorrect
                ? "font-semibold text-success"
                : "text-muted-foreground",
            )}
          />
          {#if isCorrect}
            <IconCheck
              size={14}
              stroke={2.25}
              class="mt-0.5 shrink-0 text-success"
            />
          {/if}
        </div>
      {/if}
    {/each}
  </div>
{/if}
