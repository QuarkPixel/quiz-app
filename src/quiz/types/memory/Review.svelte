<script lang="ts">
    import type { QuestionReviewProps } from "../types";
    import RichText from "@/components/shared/RichText.svelte";

    let { question }: QuestionReviewProps = $props();
</script>

<div class="flex items-start gap-1.5">
    <span class="text-muted-foreground text-xs">答案</span>
    <RichText
        text={(question.answer as string) ?? ""}
        class="text-success flex-1 text-sm leading-snug font-semibold"
    />
</div>
