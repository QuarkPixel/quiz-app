<script lang="ts">
  import type { QuestionInputProps } from "../types";
  import BlankField from "@/components/quiz/BlankField.svelte";
  import TtsSpeakButton from "@/components/shared/TtsSpeakButton.svelte";
  import { smoothCaret } from "@/lib/smoothCaret";
  import { appTts, normalizeSpeechText } from "@/tts";
  import { computeBlankDiff } from "./diff";
  import {
    findNextEmptyBlankIndex,
    getBlankAnswers,
    isBlankItemCorrect,
  } from "./logic";

  /**
   * 填空题的作答区：每个空一条下划线（`BlankField`）。
   *
   * 答错时，错的空换成只读的 diff（多打的划掉、漏掉的补灰）——**位置和字号都不变**，
   * 所以「我写的」和「错在哪」在同一个位置，不需要用户在两块 UI 之间来回看。
   * 多空题按空独立标绿 / 标红，答对的空保留原样并标绿。
   */
  let {
    question,
    showResult,
    isCorrect,
    readonlyDisplayMode = "answer",
    autoSubmitOnSelection: _autoSubmitOnSelection,
    blankAnswerInputs,
    onBlankAnswerInputsChange,
    ttsSettings,
    ttsRequestId,
  }: QuestionInputProps = $props();

  const previewSpeakable = $derived(
    readonlyDisplayMode === "preview"
      ? appTts.resolveSpeakable(question, ttsSettings)
      : null,
  );

  const answers = $derived(getBlankAnswers(question));
  const hasAnswer = $derived(question.answer !== undefined);

  // 仅整题答错（非预览）且存在标准答案时逐空判分，用于按空决定绿线/红线与是否算 diff。
  const itemCorrectness = $derived(
    showResult && readonlyDisplayMode !== "preview" && !isCorrect && hasAnswer
      ? answers.map((ans, i) =>
          isBlankItemCorrect(ans, blankAnswerInputs[i] ?? ""),
        )
      : null,
  );

  // 仅答错的空算 diff；为 null 的空回退到普通（禁用的）下划线。
  const diffs = $derived(
    itemCorrectness
      ? answers.map((ans, i) =>
          itemCorrectness[i]
            ? null
            : computeBlankDiff(blankAnswerInputs[i] ?? "", ans),
        )
      : answers.map(() => null),
  );

  /**
   * 逐空下划线的颜色档位：
   * - 未提交：neutral
   * - 预览态：warning（与其它题型的预览同一套口径）
   * - 整题正确（含手动「当作正确」）：全标 success
   * - 整题答错：按空分别判分，对的标 success、错的标 destructive
   */
  const tones = $derived.by<
    ("neutral" | "success" | "warning" | "destructive")[]
  >(() => {
    if (!showResult) return answers.map(() => "neutral");
    if (readonlyDisplayMode === "preview") {
      return answers.map(() => "warning");
    }
    if (isCorrect) return answers.map(() => "success");
    return answers.map((_, i) =>
      itemCorrectness?.[i] ? "success" : "destructive",
    );
  });

  // 多空题才标序号；单空题（含长度为 1 的数组）保持原样
  const numbered = $derived(answers.length > 1);

  let containerEl = $state<HTMLDivElement | null>(null);

  function setAt(i: number, value: string): void {
    const next = blankAnswerInputs.slice();
    next[i] = value;
    onBlankAnswerInputsChange?.(next);
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (
      showResult ||
      answers.length <= 1 ||
      event.key !== "Enter" ||
      event.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !containerEl) return;
    const inputs = Array.from(
      containerEl.querySelectorAll<HTMLInputElement>(
        ".blank-input:not(:disabled)",
      ),
    );
    const currentIndex = inputs.indexOf(target);
    if (currentIndex === -1) return;

    const nextEmpty = findNextEmptyBlankIndex(
      answers.length,
      currentIndex,
      blankAnswerInputs,
    );
    if (nextEmpty === null) return;

    const nextInput = inputs[nextEmpty];
    if (!nextInput) return;

    event.preventDefault();
    event.stopPropagation();
    nextInput.focus();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={containerEl}
  use:smoothCaret
  class="flex flex-col gap-1.5"
  onkeydown={handleKeyDown}
>
  {#each answers as _, i}
    {#if diffs[i]}
      <BlankField
        tone={tones[i]}
        index={numbered ? i + 1 : undefined}
        ariaLabel="你的作答与答案的差异"
        disabled
      >
        <span>
          {#each diffs[i]! as seg}
            {#if seg.type === "extra"}
              <span class="text-destructive line-through">{seg.text}</span>
            {:else if seg.type === "missing"}
              <span
                class="text-muted-foreground/70 underline decoration-dotted underline-offset-2"
              >
                {seg.text}
              </span>
            {:else}
              <span>{seg.text}</span>
            {/if}
          {/each}
        </span>
      </BlankField>
    {:else}
      {@const previewSpeechText = previewSpeakable
        ? normalizeSpeechText(answers[i] ?? "", previewSpeakable.language)
        : ""}
      <BlankField
        tone={tones[i]}
        value={blankAnswerInputs[i] ?? ""}
        onInput={(value) => setAt(i, value)}
        index={numbered ? i + 1 : undefined}
        placeholder={numbered ? undefined : "填空答案"}
        ariaLabel={numbered ? `第 ${i + 1} 空` : "填空答案"}
        disabled={showResult}
      >
        {#snippet trailing()}
          {#if previewSpeakable && previewSpeechText}
            <TtsSpeakButton
              text={previewSpeechText}
              language={previewSpeakable.language}
              requestId={`${ttsRequestId ?? `preview:${question.id}`}:${i}`}
            />
          {/if}
        {/snippet}
      </BlankField>
    {/if}
  {/each}
</div>
