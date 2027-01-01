<script lang="ts">
  import { onDestroy } from "svelte";
  import { useExamSession } from "@/features/exam/context";
  import {
    buildExamAiGradingClipboardText,
    parseAiGradesJson,
  } from "@/features/exam/exportData";
  import { toastStore } from "@/features/toast.svelte";
  import { attachOverlaySound, appSound } from "@/sound";
  import type { ExamRecord } from "@/types";
  import * as Dialog from "$lib/components/ui/dialog";
  import { Button } from "$lib/components/ui/button";
  import ScrollFade from "@/components/shared/ScrollFade.svelte";
  import IconAlertCircle from "@tabler/icons-svelte/icons/alert-circle";
  import IconCheck from "@tabler/icons-svelte/icons/check";
  import IconCopy from "@tabler/icons-svelte/icons/copy";
  import IconX from "@tabler/icons-svelte/icons/x";

  interface Props {
    open: boolean;
    /** 试卷标题（用于构造剪贴板答卷 Markdown）。 */
    title: string;
    /** 历史记录 ID（写入对应历史记录）。 */
    recordId?: string;
    /** 当前正在查看的历史答卷记录（用于复制答卷与 AI 批改 Prompt）。 */
    record?: ExamRecord | null;
    onOpenChange: (open: boolean) => void;
  }

  let { open, title, recordId, record, onOpenChange }: Props = $props();

  const session = useExamSession();

  let skipNextCloseSound = false;

  attachOverlaySound(() => open, {
    skipClose: () => {
      const skip = skipNextCloseSound;
      skipNextCloseSound = false;
      return skip;
    },
  });

  let rawText = $state("");
  let error = $state<string | null>(null);
  let copied = $state(false);
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  onDestroy(() => {
    if (copyTimer) clearTimeout(copyTimer);
  });

  const targetRecord = $derived.by<ExamRecord | null>(() => {
    if (record) return record;
    if (recordId) {
      return session.records.find((r) => r.id === recordId) ?? null;
    }
    return null;
  });

  const hasInput = $derived(rawText.trim().length > 0);

  $effect(() => {
    if (!open) return;
    rawText = "";
    error = null;
    if (copyTimer) {
      clearTimeout(copyTimer);
      copyTimer = null;
    }
    copied = false;
  });

  function resetInput(): void {
    rawText = "";
    error = null;
  }

  async function copyGradingPrompt(): Promise<void> {
    if (!targetRecord) {
      appSound.play("action-failed");
      toastStore.show("复制失败", "未找到可导出的答卷记录。", "destructive");
      return;
    }
    try {
      const text = buildExamAiGradingClipboardText({
        title,
        questions: session.questions,
        attempt: targetRecord,
        summary: session.summarizeRecord(targetRecord),
      });
      const clipboard = await import("clipboard-polyfill");
      await clipboard.writeText(text);
      appSound.play("clipboard-copy");
      copied = true;
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copied = false;
      }, 1800);
      toastStore.show(
        "已复制答卷 Markdown 与批改指令",
        "可直接发送给 AI 进行评分。",
        "success",
      );
    } catch {
      appSound.play("action-failed");
      toastStore.show(
        "复制失败",
        "无法写入剪贴板，请检查浏览器权限。",
        "destructive",
      );
    }
  }

  function handleImport(): void {
    const result = parseAiGradesJson(rawText, session.questions);
    if (!result.ok) {
      error = result.error;
      appSound.play("action-failed");
      return;
    }
    const targetRecordId = targetRecord?.id ?? recordId;
    if (!targetRecordId) {
      error = "未找到可更新的答卷记录。";
      appSound.play("action-failed");
      return;
    }
    const updatedCount = session.applyGradesBatch(
      result.scores,
      targetRecordId,
    );
    if (updatedCount === 0) {
      error = "未找到可更新的答卷记录或题目。";
      appSound.play("action-failed");
      return;
    }
    const skippedHint =
      result.skipped.length > 0
        ? `，已跳过 ${result.skipped.length} 个未匹配题号`
        : "";
    toastStore.show(
      "导入成功",
      `已更新 ${updatedCount} 题得分${skippedHint}。`,
      "success",
    );
    appSound.play("round-complete");
    // 导入成功已播放结果音，本次关闭跳过 dialog-close 避免叠音
    skipNextCloseSound = true;
    onOpenChange(false);
  }
</script>

<Dialog.Root {open} {onOpenChange}>
  <Dialog.Content
    mobileFullscreen
    class="flex flex-col gap-0 overflow-hidden bg-card p-0 sm:max-h-[calc(100vh-4rem)] sm:w-[calc(100vw-2rem)] sm:max-w-xl sm:p-0"
  >
    <Dialog.Header class="border-b px-5 py-3.5">
      <Dialog.Title class="text-base font-semibold">外部批改</Dialog.Title>
      <Dialog.Description class="text-xs">
        复制答卷 Markdown 与批改指令交给 AI 评分，粘贴返回的 JSON 即可更新成绩。
      </Dialog.Description>
    </Dialog.Header>

    <ScrollFade
      class="min-h-0 flex-1"
      viewportClass="px-5 py-4"
      contentClass="flex flex-col gap-4"
    >
      <!-- 步骤 1：复制答卷 Markdown 与批改指令 -->
      <section class="flex flex-col gap-2">
        <div class="flex items-center gap-2">
          <span
            class="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-foreground tabular-nums"
          >
            1
          </span>
          <span class="text-xs font-medium">复制答卷 Markdown 与批改指令</span>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="default"
          class="w-full justify-center gap-2"
          disabled={!targetRecord}
          onclick={() => void copyGradingPrompt()}
        >
          {#if copied}
            <IconCheck size={16} stroke={1.9} />
            <span>
              已复制答卷 Markdown 与 AI 批改指令（{session.questions.length} 道题）
            </span>
          {:else}
            <IconCopy size={16} stroke={1.75} />
            <span>
              复制答卷 Markdown 与 AI 批改指令（{session.questions.length} 道题）
            </span>
          {/if}
        </Button>
      </section>

      <!-- 步骤 2：AI 批改 -->
      <section class="flex flex-col gap-1.5">
        <div class="flex items-center gap-2">
          <span
            class="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-foreground tabular-nums"
          >
            2
          </span>
          <span class="text-xs font-medium">AI 批改</span>
        </div>
        <p class="text-xs/relaxed text-muted-foreground">
          发给任意 AI 完成评分，保持题目 ID 与返回的 JSON 结构不变。
        </p>
      </section>

      <!-- 步骤 3：粘贴批改结果 -->
      <section class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span
              class="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-foreground tabular-nums"
            >
              3
            </span>
            <label for="exam-ai-import-input" class="text-xs font-medium">
              粘贴批改结果
            </label>
          </div>
          {#if hasInput}
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onclick={resetInput}
              class="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <IconX size={13} stroke={1.75} />
              清空
            </Button>
          {/if}
        </div>

        <textarea
          id="exam-ai-import-input"
          bind:value={rawText}
          aria-label="AI 批改结果 JSON"
          placeholder="按 ⌘V / Ctrl+V 直接粘贴批改结果 JSON（支持 Markdown 代码块）"
          spellcheck="false"
          class="h-40 w-full resize-none overflow-y-auto rounded-lg border border-input bg-transparent px-3 py-2.5 font-mono text-xs/5 outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          oninput={() => {
            if (error) error = null;
          }}></textarea>

        {#if error}
          <div
            role="alert"
            class="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-xs/relaxed text-destructive"
          >
            <IconAlertCircle size={15} stroke={1.75} class="mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        {/if}
      </section>
    </ScrollFade>

    <Dialog.Footer
      class="mx-0 mb-0 flex shrink-0 flex-row items-center justify-end gap-2 rounded-b-xl border-t bg-muted/50 px-5 py-3.5"
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        onclick={() => onOpenChange(false)}
      >
        取消
      </Button>
      <Button
        type="button"
        size="sm"
        disabled={!hasInput}
        onclick={handleImport}
      >
        确认导入
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
