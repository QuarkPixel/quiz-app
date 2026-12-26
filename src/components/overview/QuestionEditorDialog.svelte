<script lang="ts">
    import { untrack } from "svelte";
    import type { BankMode, Question, QuizQuestionType } from "@/types";
    import * as Dialog from "$lib/components/ui/dialog";
    import * as Alert from "$lib/components/ui/alert";
    import * as ToggleGroup from "$lib/components/ui/toggle-group";
    import * as Tooltip from "$lib/components/ui/tooltip";
    import { Button } from "$lib/components/ui/button";
    import { Input } from "$lib/components/ui/input";
    import { Label } from "$lib/components/ui/label";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
    import {
        QUESTION_TYPES,
        QUESTION_TYPE_ORDER,
    } from "@/quiz/types/registry";
    import {
        createDraftFromQuestion,
        createEmptyDraft,
        draftToQuestion,
        generateNextQuestionId,
        type QuestionDraft,
    } from "@/features/overview/questionEditor";
    import { attachOverlaySound } from "@/sound";
    import { fade, slide } from "svelte/transition";
    import { EASE_OUT } from "@/config/motion";
    import { cn, prefersReducedMotion } from "$lib/utils";
    import IconAlertCircle from "@tabler/icons-svelte/icons/alert-circle";
    import IconCheck from "@tabler/icons-svelte/icons/check";
    import IconPlus from "@tabler/icons-svelte/icons/plus";
    import IconTrash from "@tabler/icons-svelte/icons/trash";
    import IconX from "@tabler/icons-svelte/icons/x";

    interface Props {
        open: boolean;
        onOpenChange: (open: boolean) => void;
        mode: BankMode;
        /** `null` 表示新建题目；非空表示编辑已有题目 */
        question: Question | null;
        /** 当前题库全部题目（用于生成默认新编号） */
        existingQuestions: readonly { id: string }[];
        /** 是否允许删除（题库只剩 1 题时禁止删除） */
        canDelete: boolean;
        /** 保存回调：返回错误文案则保留弹窗并展示，返回 null 表示保存成功 */
        onSave: (originalId: string | null, next: Question) => string | null;
        /** 删除回调：返回错误文案则展示，返回 null 表示删除成功 */
        onDelete?: (id: string) => string | null;
    }

    let {
        open,
        onOpenChange,
        mode,
        question,
        existingQuestions,
        canDelete,
        onSave,
        onDelete,
    }: Props = $props();

    let skipNextCloseSound = false;
    attachOverlaySound(() => open, {
        skipClose: () => {
            const skip = skipNextCloseSound;
            skipNextCloseSound = false;
            return skip;
        },
    });

    const isEditing = $derived(question !== null);
    const subjectLabel = $derived(mode === "memory" ? "卡片" : "题目");

    const TEXTAREA_CLASS =
        "dark:bg-input/30 border-input focus-visible:border-ring focus-visible:ring-ring/50 placeholder:text-muted-foreground w-full min-w-0 resize-none overflow-y-auto rounded-lg border bg-transparent px-2.5 py-2 text-sm leading-6 transition-colors outline-none focus-visible:ring-3 disabled:pointer-events-none disabled:opacity-50";

    /**
     * 自适应高度 action：默认单行，随内容增长至最多 6 行，超出后内部滚动。
     * 避免手动拖拽右下角手柄破坏弹窗版面。
     */
    function autoGrow(node: HTMLTextAreaElement, value: string) {
        const MAX_LINES = 6;
        const resize = () => {
            const styles = getComputedStyle(node);
            const lineHeight = Number.parseFloat(styles.lineHeight) || 24;
            const paddingY =
                (Number.parseFloat(styles.paddingTop) || 0) +
                (Number.parseFloat(styles.paddingBottom) || 0);
            const borderY =
                (Number.parseFloat(styles.borderTopWidth) || 0) +
                (Number.parseFloat(styles.borderBottomWidth) || 0);
            const minHeight = lineHeight + paddingY + borderY;
            const maxHeight = lineHeight * MAX_LINES + paddingY + borderY;

            node.style.height = "auto";
            const nextHeight = Math.min(
                Math.max(node.scrollHeight + borderY, minHeight),
                maxHeight,
            );
            node.style.height = `${nextHeight}px`;
            node.style.overflowY =
                node.scrollHeight + borderY > maxHeight ? "auto" : "hidden";
        };

        void value;
        resize();
        node.addEventListener("input", resize);

        return {
            update(nextValue: string) {
                void nextValue;
                resize();
            },
            destroy() {
                node.removeEventListener("input", resize);
            },
        };
    }

    let draft = $state<QuestionDraft>(createEmptyDraft("quiz", "q1"));
    let errorMessage = $state<string | null>(null);

    // 每次打开弹窗或切换目标题目时重置表单草稿
    $effect(() => {
        if (!open) return;
        errorMessage = null;
        draft = question
            ? createDraftFromQuestion(question)
            : createEmptyDraft(
                  mode,
                  untrack(() => generateNextQuestionId(existingQuestions, mode)),
              );
    });

    function handleQuizTypeChange(value: string): void {
        if (!value) return;
        const nextType = value as QuizQuestionType;
        if (draft.type === nextType) return;

        let nextChoiceAnswer = draft.choiceAnswer;
        if (nextType === "single") {
            nextChoiceAnswer = [draft.choiceAnswer[0] ?? 0];
        } else if (nextType === "multiple" && nextChoiceAnswer.length === 0) {
            nextChoiceAnswer = [0];
        }

        draft = {
            ...draft,
            type: nextType,
            choiceAnswer: nextChoiceAnswer,
        };
        errorMessage = null;
    }

    function toggleOptionAnswer(index: number): void {
        if (draft.type === "single") {
            draft = { ...draft, choiceAnswer: [index] };
        } else if (draft.type === "multiple") {
            const exists = draft.choiceAnswer.includes(index);
            const next = exists
                ? draft.choiceAnswer.filter((i) => i !== index)
                : [...draft.choiceAnswer, index].sort((a, b) => a - b);
            draft = { ...draft, choiceAnswer: next };
        }
        errorMessage = null;
    }

    function updateOptionText(index: number, value: string): void {
        const next = [...draft.options];
        next[index] = value;
        draft = { ...draft, options: next };
        errorMessage = null;
    }

    function addOption(): void {
        draft = { ...draft, options: [...draft.options, ""] };
    }

    function removeOption(index: number): void {
        if (draft.options.length <= 2) return;
        const nextOptions = draft.options.filter((_, i) => i !== index);
        const nextAnswer = draft.choiceAnswer
            .filter((i) => i !== index)
            .map((i) => (i > index ? i - 1 : i));
        draft = {
            ...draft,
            options: nextOptions,
            choiceAnswer:
                nextAnswer.length > 0
                    ? nextAnswer
                    : draft.type === "single"
                      ? [0]
                      : [],
        };
        errorMessage = null;
    }

    function updateBlankAnswer(index: number, value: string): void {
        const next = [...draft.blankAnswers];
        next[index] = value;
        draft = { ...draft, blankAnswers: next };
        errorMessage = null;
    }

    function addBlankAnswer(): void {
        draft = { ...draft, blankAnswers: [...draft.blankAnswers, ""] };
    }

    function removeBlankAnswer(index: number): void {
        if (draft.blankAnswers.length <= 1) return;
        draft = {
            ...draft,
            blankAnswers: draft.blankAnswers.filter((_, i) => i !== index),
        };
        errorMessage = null;
    }

    function handleSubmit(event: SubmitEvent): void {
        event.preventDefault();
        const built = draftToQuestion(draft);
        if (!built.ok) {
            errorMessage = built.error;
            return;
        }
        const err = onSave(question?.id ?? null, built.question);
        if (err !== null) {
            errorMessage = err;
            return;
        }
        skipNextCloseSound = true;
        onOpenChange(false);
    }

    function handleDelete(): void {
        if (!question || !onDelete) return;
        const err = onDelete(question.id);
        if (err !== null) {
            errorMessage = err;
            return;
        }
        skipNextCloseSound = true;
        onOpenChange(false);
    }
</script>

<Dialog.Root bind:open {onOpenChange}>
    <Dialog.Content
        mobileFullscreen
        class="bg-card flex flex-col gap-0 overflow-hidden p-0 sm:max-h-[calc(100vh-4rem)] sm:w-[calc(100vw-2rem)] sm:max-w-lg sm:p-0"
    >
        <Dialog.Header class="border-b px-5 py-3.5">
            <Dialog.Title class="text-base font-semibold">
                {isEditing ? `编辑${subjectLabel}` : `添加${subjectLabel}`}
            </Dialog.Title>
        </Dialog.Header>

        <form
            onsubmit={handleSubmit}
            class="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
            <ScrollFade
                class="min-h-0 flex-1"
                viewportClass="px-5 py-4"
                contentClass="flex flex-col gap-4"
            >
                {#if errorMessage}
                    <div
                        transition:slide={{
                            duration: prefersReducedMotion ? 0 : 180,
                            easing: EASE_OUT,
                        }}
                    >
                        <Alert.Root variant="destructive">
                            <IconAlertCircle size={16} stroke={1.75} />
                            <Alert.Description>{errorMessage}</Alert.Description>
                        </Alert.Root>
                    </div>
                {/if}

                <div class="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                    <div class="flex flex-col gap-1.5">
                        <Label for="question-editor-id" class="text-xs">
                            编号
                        </Label>
                        <Input
                            id="question-editor-id"
                            bind:value={draft.id}
                            placeholder="例如 q1"
                            class="font-mono text-xs"
                        />
                    </div>

                    {#if mode === "quiz"}
                        <div class="flex flex-col gap-1.5">
                            <Label class="text-xs">题型</Label>
                            <ToggleGroup.Root
                                type="single"
                                variant="outline"
                                size="sm"
                                value={draft.type}
                                onValueChange={handleQuizTypeChange}
                                aria-label="选择题型"
                            >
                                {#each QUESTION_TYPE_ORDER as type (type)}
                                    {@const def = QUESTION_TYPES[type]}
                                    <ToggleGroup.Item
                                        value={type}
                                        aria-label={def.name}
                                    >
                                        <def.icon size={14} stroke={1.75} />
                                        <span>{def.shortName}</span>
                                    </ToggleGroup.Item>
                                {/each}
                            </ToggleGroup.Root>
                        </div>
                    {/if}
                </div>

                <div class="flex flex-col gap-1.5">
                    <Label for="question-editor-stem" class="text-xs">
                        题干
                    </Label>
                    <textarea
                        id="question-editor-stem"
                        rows={1}
                        bind:value={draft.question}
                        use:autoGrow={draft.question}
                        placeholder="输入题干内容"
                        class={cn(TEXTAREA_CLASS)}
                    ></textarea>
                </div>

                {#if draft.type === "judgment"}
                    <div
                        class="flex flex-col gap-1.5"
                        in:fade={{
                            duration: prefersReducedMotion ? 0 : 150,
                            easing: EASE_OUT,
                        }}
                    >
                        <Label class="text-xs">正确答案</Label>
                        <ToggleGroup.Root
                            type="single"
                            variant="outline"
                            size="sm"
                            value={draft.judgmentAnswer ? "true" : "false"}
                            onValueChange={(value) => {
                                if (!value) return;
                                draft = {
                                    ...draft,
                                    judgmentAnswer: value === "true",
                                };
                            }}
                            aria-label="判断题答案"
                            class="w-fit"
                        >
                            <ToggleGroup.Item value="true">正确</ToggleGroup.Item>
                            <ToggleGroup.Item value="false">错误</ToggleGroup.Item>
                        </ToggleGroup.Root>
                    </div>
                {:else if draft.type === "single" || draft.type === "multiple"}
                    <div
                        class="flex flex-col gap-2"
                        in:fade={{
                            duration: prefersReducedMotion ? 0 : 150,
                            easing: EASE_OUT,
                        }}
                    >
                        <div class="flex items-center justify-between">
                            <Label class="text-xs">
                                选项与正确答案（{draft.type === "single"
                                    ? "单选"
                                    : "可多选"}）
                            </Label>
                            <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onclick={addOption}
                            >
                                <IconPlus size={14} stroke={1.75} />
                                添加选项
                            </Button>
                        </div>
                        <div class="flex flex-col gap-2">
                            {#each draft.options as optText, index (index)}
                                {@const letter = String.fromCharCode(65 + index)}
                                {@const selected =
                                    draft.choiceAnswer.includes(index)}
                                <div
                                    class="flex items-center gap-2"
                                    transition:slide={{
                                        duration: prefersReducedMotion ? 0 : 160,
                                        easing: EASE_OUT,
                                    }}
                                >
                                    <Button
                                        type="button"
                                        variant={selected
                                            ? "success"
                                            : "outline"}
                                        size="icon-sm"
                                        onclick={() =>
                                            toggleOptionAnswer(index)}
                                        aria-label={`将选项 ${letter} 设为正确答案`}
                                        aria-pressed={selected}
                                        class="shrink-0 font-mono text-xs"
                                    >
                                        {#if selected}
                                            <IconCheck size={14} stroke={2} />
                                        {:else}
                                            {letter}
                                        {/if}
                                    </Button>
                                    <textarea
                                        rows={1}
                                        value={optText}
                                        use:autoGrow={optText}
                                        oninput={(e) =>
                                            updateOptionText(
                                                index,
                                                e.currentTarget.value,
                                            )}
                                        placeholder={`选项 ${letter}`}
                                        class={cn(TEXTAREA_CLASS, "flex-1")}
                                    ></textarea>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        disabled={draft.options.length <= 2}
                                        onclick={() => removeOption(index)}
                                        aria-label={`删除选项 ${letter}`}
                                        class="text-muted-foreground shrink-0"
                                    >
                                        <IconX size={14} stroke={1.75} />
                                    </Button>
                                </div>
                            {/each}
                        </div>
                    </div>
                {:else if draft.type === "blank"}
                    <div class="flex flex-col gap-2">
                        <div class="flex items-center justify-between">
                            <Label class="text-xs">
                                填空答案
                            </Label>
                            <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onclick={addBlankAnswer}
                            >
                                <IconPlus size={14} stroke={1.75} />
                                添加空位
                            </Button>
                        </div>
                        <div class="flex flex-col gap-2">
                            {#each draft.blankAnswers as blankText, index (index)}
                                <div
                                    class="flex items-center gap-2"
                                    transition:slide={{
                                        duration: prefersReducedMotion ? 0 : 160,
                                        easing: EASE_OUT,
                                    }}
                                >
                                    <span class="text-muted-foreground w-6 shrink-0 text-right font-mono text-xs">
                                        {index + 1}.
                                    </span>
                                    <Input
                                        value={blankText}
                                        oninput={(e) =>
                                            updateBlankAnswer(
                                                index,
                                                e.currentTarget.value,
                                            )}
                                        placeholder={`第 ${index + 1} 空答案`}
                                        class="flex-1"
                                    />
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        disabled={draft.blankAnswers.length <= 1}
                                        onclick={() => removeBlankAnswer(index)}
                                        aria-label={`删除第 ${index + 1} 空`}
                                        class="text-muted-foreground shrink-0"
                                    >
                                        <IconX size={14} stroke={1.75} />
                                    </Button>
                                </div>
                            {/each}
                        </div>
                    </div>
                {:else if draft.type === "memory"}
                    <div class="flex flex-col gap-1.5">
                        <Label for="question-editor-memory-answer" class="text-xs">
                            答案
                        </Label>
                        <textarea
                            id="question-editor-memory-answer"
                            rows={1}
                            bind:value={draft.memoryAnswer}
                            use:autoGrow={draft.memoryAnswer}
                            placeholder="输入卡片答案"
                            class={cn(TEXTAREA_CLASS)}
                        ></textarea>
                    </div>
                {/if}
            </ScrollFade>

            <Dialog.Footer
                class="bg-muted/50 mx-0 mb-0 flex shrink-0 flex-row items-center justify-between gap-2 rounded-b-xl border-t px-5 py-3.5 sm:justify-between"
            >
                <div>
                    {#if isEditing && onDelete}
                        <Tooltip.Root>
                            <Tooltip.Trigger>
                                {#snippet child({ props })}
                                    <span {...props} class="inline-flex">
                                        <ConfirmActionButton
                                            variant="destructive"
                                            size="sm"
                                            disabled={!canDelete}
                                            onConfirm={handleDelete}
                                            idleLabel={`删除${subjectLabel}`}
                                            confirmLabel="确认删除"
                                        >
                                            {#snippet children({ confirming })}
                                                <IconTrash
                                                    size={14}
                                                    stroke={1.75}
                                                />
                                                <span>
                                                    {confirming
                                                        ? "确认删除"
                                                        : `删除${subjectLabel}`}
                                                </span>
                                            {/snippet}
                                        </ConfirmActionButton>
                                    </span>
                                {/snippet}
                            </Tooltip.Trigger>
                            {#if !canDelete}
                                <Tooltip.Content side="top">
                                    <span>题库至少需要保留一道{subjectLabel}</span>
                                </Tooltip.Content>
                            {/if}
                        </Tooltip.Root>
                    {/if}
                </div>

                <div class="flex items-center gap-2">
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onclick={() => onOpenChange(false)}
                    >
                        取消
                    </Button>
                    <Button type="submit" size="sm">
                        {isEditing ? "保存修改" : `添加${subjectLabel}`}
                    </Button>
                </div>
            </Dialog.Footer>
        </form>
    </Dialog.Content>
</Dialog.Root>
