<script lang="ts">
  import type { QuestionInputProps } from "../types";
  import RichText from "@/components/shared/RichText.svelte";

  let {
    question,
    showResult,
    blankAnswerInputs,
    onBlankAnswerInputsChange,
  }: QuestionInputProps = $props();

  const value = $derived(blankAnswerInputs[0] ?? "");
  const charCount = $derived(value.length);
  const referenceAnswer = $derived(
    typeof question.answer === "string" ? question.answer.trim() : "",
  );

  function handleInput(e: Event): void {
    if (showResult || !onBlankAnswerInputsChange) return;
    const next = (e.currentTarget as HTMLTextAreaElement).value;
    onBlankAnswerInputsChange([next]);
  }
</script>

<div class="flex flex-col gap-3">
  <div class="flex flex-col gap-1.5">
    <textarea
      class="surface-translucent h-40 w-full resize-none overflow-y-auto rounded-lg border border-border bg-background/60 px-4 py-3 text-base/relaxed text-foreground transition-colors outline-none select-text placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-default disabled:bg-muted/40"
      placeholder="在此输入作答内容……"
      disabled={showResult}
      {value}
      oninput={handleInput}></textarea>
    <div class="flex justify-end text-xs text-muted-foreground tabular-nums">
      <span>{charCount} 字</span>
    </div>
  </div>

  {#if showResult && referenceAnswer}
    <div class="rounded-lg border border-border/60 bg-muted/40 px-4 py-3">
      <div class="mb-1.5 text-xs font-medium text-muted-foreground">
        参考答案
      </div>
      <RichText
        text={referenceAnswer}
        class="text-sm/relaxed text-foreground/90"
      />
    </div>
  {/if}
</div>
