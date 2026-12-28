<script lang="ts">
  import type { QuestionReviewProps } from "../types";

  let { question }: QuestionReviewProps = $props();
</script>

<div class="flex items-center gap-1.5">
  <span class="text-xs text-muted-foreground">答案</span>
  <span class="text-sm font-semibold text-success">
    {(question.answer as boolean) ? "正确" : "错误"}
  </span>
</div>
