<script lang="ts">
  import { untrack } from "svelte";
  import { formatScoreNumber, questionMaxScore } from "@/features/exam/scoring";
  import { appSound } from "@/sound";
  import type { ExamGrade, ExamQuestion } from "@/types";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
  import IconCheck from "@tabler/icons-svelte/icons/check";
  import IconDots from "@tabler/icons-svelte/icons/dots";
  import IconX from "@tabler/icons-svelte/icons/x";

  interface Props {
    question: ExamQuestion;
    /** 题目在试卷中的 0-based 序号（用于无障碍标签） */
    index: number;
    grade: ExamGrade | undefined;
    onGrade: (score: number) => void;
  }

  let { question, index, grade, onGrade }: Props = $props();

  const maxScore = $derived(questionMaxScore(question));
  const isSubjective = $derived(question.type === "subjective");

  let draft = $state(
    untrack(() =>
      grade && grade.status !== "pending" ? formatScoreNumber(grade.score) : "",
    ),
  );
  let error = $state<string | null>(null);
  let menuOpen = $state(false);
  let lastSyncedScore = untrack(() =>
    grade && grade.status !== "pending" ? grade.score : null,
  );

  $effect(() => {
    const nextScore = grade && grade.status !== "pending" ? grade.score : null;
    if (nextScore === lastSyncedScore) return;
    lastSyncedScore = nextScore;
    if (nextScore === null) {
      draft = "";
      error = null;
      return;
    }
    const trimmed = draft.trim();
    const currentParsed = trimmed === "" ? NaN : Number(trimmed);
    if (
      !Number.isFinite(currentParsed) ||
      Math.abs(roundTenth(currentParsed) - nextScore) > 1e-6
    ) {
      draft = formatScoreNumber(nextScore);
    }
    error = null;
  });

  function roundTenth(value: number): number {
    return Math.round(value * 10) / 10;
  }

  function applyNumericScore(rawScore: number): boolean {
    if (!Number.isFinite(rawScore)) {
      error = "请输入有效数字";
      return false;
    }
    const clamped = Math.min(maxScore, Math.max(0, roundTenth(rawScore)));
    lastSyncedScore = clamped;
    onGrade(clamped);
    draft = formatScoreNumber(clamped);
    error = null;
    return true;
  }

  function handleLiveInput(value: string): void {
    draft = value;
    const trimmed = value.trim();
    if (trimmed === "") {
      error = null;
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      error = "请输入有效数字";
      return;
    }
    if (parsed < 0 || parsed > maxScore) {
      error = `请输入 0–${formatScoreNumber(maxScore)} 之间的分数`;
      return;
    }
    error = null;
    const rounded = roundTenth(parsed);
    if (
      lastSyncedScore === null ||
      Math.abs(lastSyncedScore - rounded) > 1e-6
    ) {
      lastSyncedScore = rounded;
      onGrade(rounded);
    }
  }

  function handleQuickGrade(score: number): void {
    if (!applyNumericScore(score)) return;
    if (score >= maxScore) {
      appSound.play("answer-correct");
    } else if (score <= 0) {
      appSound.play("answer-wrong");
    } else {
      appSound.play("setting-step");
    }
  }

  function handleMenuOpenChange(open: boolean): void {
    menuOpen = open;
    if (open) {
      draft =
        grade && grade.status !== "pending"
          ? formatScoreNumber(grade.score)
          : "";
      error = null;
    }
  }
</script>

<div
  class="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-0.5 pt-2.5 pb-1"
>
  {#if isSubjective}
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-xs font-medium text-muted-foreground">手动给分</span>
      <div class="flex items-center gap-1.5">
        <Input
          type="number"
          min="0"
          max={maxScore}
          step="0.5"
          class="h-7 w-20 text-xs tabular-nums"
          aria-label={`第 ${index + 1} 题得分`}
          placeholder={`0–${formatScoreNumber(maxScore)}`}
          value={draft}
          oninput={(e) => {
            handleLiveInput((e.currentTarget as HTMLInputElement).value);
          }}
        />
        <span class="text-xs text-muted-foreground tabular-nums">
          / {formatScoreNumber(maxScore)}
        </span>
      </div>
      {#if error}
        <span class="text-xs text-destructive">{error}</span>
      {/if}
    </div>
  {:else}
    <div class="flex items-center gap-1.5">
      <Button
        variant={grade?.status === "correct" ? "success" : "outline"}
        size="sm"
        onclick={() => handleQuickGrade(maxScore)}
      >
        <IconCheck stroke={1.75} class="size-3.5" />
        <span>判对</span>
      </Button>
      <Button
        variant={grade?.status === "wrong" ? "destructive" : "outline"}
        size="sm"
        onclick={() => handleQuickGrade(0)}
      >
        <IconX stroke={1.75} class="size-3.5" />
        <span>判错</span>
      </Button>
    </div>

    <DropdownMenu.Root open={menuOpen} onOpenChange={handleMenuOpenChange}>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            size="icon-sm"
            aria-label={`第 ${index + 1} 题手动给分`}
          >
            <IconDots stroke={1.75} class="size-4" />
          </Button>
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end" class="w-56 p-3">
        <DropdownMenu.Label class="px-0 pt-0 text-xs text-muted-foreground">
          手动给分（0–{formatScoreNumber(maxScore)} 分）
        </DropdownMenu.Label>
        <div class="mt-1.5 flex items-center gap-1.5 pb-0.5">
          <Input
            type="number"
            min="0"
            max={maxScore}
            step="0.5"
            class="h-7 flex-1 text-xs tabular-nums"
            aria-label={`第 ${index + 1} 题手动给分`}
            value={draft}
            oninput={(e) => {
              handleLiveInput((e.currentTarget as HTMLInputElement).value);
            }}
            onkeydown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                if (!error) {
                  menuOpen = false;
                }
              } else if (e.key !== "Escape") {
                e.stopPropagation();
              }
            }}
          />
          <span class="text-xs text-muted-foreground tabular-nums">
            / {formatScoreNumber(maxScore)}
          </span>
        </div>
        {#if error}
          <p class="mt-1 text-xs text-destructive">{error}</p>
        {/if}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  {/if}
</div>
