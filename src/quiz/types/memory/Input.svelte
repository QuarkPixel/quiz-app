<script lang="ts">
    import type { QuestionInputProps } from "../types";
    import RichText from "@/components/shared/RichText.svelte";
    import { cn } from "$lib/utils";

    /**
     * 记忆题型在「答案页」展示的答案卡片。
     * 支持有限 Markdown 子集（换行、加粗、斜体、删除线、代码、列表）。
     */
    let {
        question,
        showResult,
        answerTone = "neutral",
    }: QuestionInputProps = $props();
</script>

{#if showResult}
    <div
        class={cn(
            "border-border bg-muted/40 rounded-xl border px-5 py-4",
            answerTone === "warning" && "border-warning/40 bg-warning/5",
            answerTone === "destructive" &&
                "border-destructive/30 bg-destructive/5",
        )}
    >
        <RichText
            text={(question.answer as string) ?? ""}
            class="text-foreground text-base leading-7 font-normal"
        />
    </div>
{/if}
