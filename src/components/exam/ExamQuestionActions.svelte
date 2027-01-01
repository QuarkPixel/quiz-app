<script lang="ts">
  import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
  import { useExamSession } from "@/features/exam/context";
  import { appSound } from "@/sound";
  import IconChevronLeft from "@tabler/icons-svelte/icons/chevron-left";
  import IconChevronRight from "@tabler/icons-svelte/icons/chevron-right";

  /**
   * 考试模式底部固定区的操作行（`ViewShell.actions` 槽）：
   * 右对齐的「上一题 / 下一题」（「交卷」已置于题头 `ExamQuestionMeta` 右侧）。
   */
  const session = useExamSession();

  const hasQuestion = $derived(session.currentQuestion !== null);
  const currentIdx = $derived(session.currentIndex);
  const totalCount = $derived(session.questions.length);
  const isFirst = $derived(currentIdx <= 0);
  const isLast = $derived(currentIdx < 0 || currentIdx >= totalCount - 1);

  function goPrev(): void {
    if (isFirst) return;
    appSound.play("prev-question");
    session.goToPrevQuestion();
  }

  function goNext(): void {
    if (isLast) return;
    appSound.play("next-question");
    session.goToNextQuestion();
  }
</script>

{#if hasQuestion}
  <div class="flex min-h-11 flex-wrap items-center justify-end gap-2">
    <PointerBlurButton
      variant="outline"
      size="lg"
      disabled={isFirst}
      onclick={goPrev}
    >
      <IconChevronLeft size={16} stroke={1.75} />
      上一题
    </PointerBlurButton>
    <PointerBlurButton
      variant="outline"
      size="lg"
      disabled={isLast}
      onclick={goNext}
    >
      下一题
      <IconChevronRight size={16} stroke={1.75} />
    </PointerBlurButton>
  </div>
{/if}
