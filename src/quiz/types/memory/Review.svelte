<script lang="ts">
    import type { QuestionReviewProps } from "../types";
    import RichText from "@/components/shared/RichText.svelte";

    let { question }: QuestionReviewProps = $props();
</script>

<div class="flex items-start gap-2">
    <span class="text-muted-foreground mt-0.5 shrink-0 text-xs">答案</span>
    <RichText
        text={(question.answer as string) ?? ""}
        class="text-success flex-1 text-sm leading-relaxed font-semibold"
    />
</div>
