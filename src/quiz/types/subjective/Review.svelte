<script lang="ts">
  import type { QuestionReviewProps } from "../types";
  import RichText from "@/components/shared/RichText.svelte";

  let { question }: QuestionReviewProps = $props();

  const answerText = $derived(
    typeof question.answer === "string" ? question.answer.trim() : "",
  );
</script>

{#if answerText}
  <div class="flex items-start gap-2">
    <span class="mt-0.5 shrink-0 text-xs text-muted-foreground">参考答案</span>
    <RichText
      text={answerText}
      class="flex-1 text-sm/relaxed text-foreground/85"
    />
  </div>
{/if}
