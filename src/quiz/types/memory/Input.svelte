<script lang="ts">
    import type { QuestionInputProps } from "../types";
    import RichText from "@/components/shared/RichText.svelte";
    import ToneSurface from "@/components/shared/ToneSurface.svelte";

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
    <ToneSurface
        tone={answerTone}
        settleSuccess
        dotCorner="bottom-right"
        data-answer-tone={answerTone}
        class="surface-translucent rounded-2xl px-6 py-5 sm:px-7 sm:py-6"
    >
        <RichText
            text={(question.answer as string) ?? ""}
            class="text-foreground/90 gap-3 text-[15px] leading-[1.85] tracking-[0.015em] font-normal sm:text-base [&_li]:leading-[1.8] [&_ol]:space-y-1.5 [&_strong]:font-semibold [&_strong]:text-foreground [&_ul]:space-y-1.5 [&_ul]:marker:text-muted-foreground/70 [&_ol]:marker:text-muted-foreground/70"
        />
    </ToneSurface>
{/if}
