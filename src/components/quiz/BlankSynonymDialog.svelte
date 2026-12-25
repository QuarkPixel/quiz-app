<script lang="ts">
    import { slide } from "svelte/transition";
    import { EASE_OUT } from "@/config/motion";
    import { prefersReducedMotion } from "$lib/utils";
    import * as Dialog from "$lib/components/ui/dialog";
    import * as Alert from "$lib/components/ui/alert";
    import { Button } from "$lib/components/ui/button";
    import {
        buildBlankSynonymUpdate,
        type BlankQuestion,
    } from "@/features/quiz/blankSynonym";
    import { attachOverlaySound } from "@/sound";
    import IconAlertCircle from "@tabler/icons-svelte/icons/alert-circle";

    interface Props {
        open: boolean;
        onOpenChange: (open: boolean) => void;
        question: BlankQuestion | null;
        userInputs: readonly string[];
        /** 确认保存回调：返回错误文案则保留弹窗并展示，返回 null 表示成功 */
        onConfirm: (nextQuestion: BlankQuestion) => string | null;
        /** 继续编辑回调：关闭确认弹窗并带着已追加的草稿打开题目编辑器 */
        onContinueEdit: (draftQuestion: BlankQuestion) => void;
    }

    let {
        open,
        onOpenChange,
        question,
        userInputs,
        onConfirm,
        onContinueEdit,
    }: Props = $props();

    let skipNextCloseSound = false;
    attachOverlaySound(() => open, {
        skipClose: () => {
            const skip = skipNextCloseSound;
            skipNextCloseSound = false;
            return skip;
        },
    });

    // 关闭动画期间 `question` 可能已变为 null，保留最近一次快照以免内容中途闪空
    let snapshot = $state<{
        question: BlankQuestion;
        userInputs: readonly string[];
    } | null>(null);

    $effect(() => {
        if (question) {
            snapshot = { question, userInputs };
        }
    });

    const active = $derived(
        question ? { question, userInputs } : snapshot,
    );
    const isMulti = $derived(
        active ? Array.isArray(active.question.answer) : false,
    );
    const preview = $derived(
        active
            ? buildBlankSynonymUpdate(active.question, active.userInputs)
            : null,
    );

    let errorMessage = $state<string | null>(null);

    $effect(() => {
        if (open) errorMessage = null;
    });

    function handleConfirm(): void {
        if (!preview || !preview.changed) {
            onOpenChange(false);
            return;
        }
        const err = onConfirm(preview.nextQuestion);
        if (err !== null) {
            errorMessage = err;
            return;
        }
        // 确认后由外部播放结果音（视作正确 / 保存成功），避免与 dialog-close 叠音
        skipNextCloseSound = true;
        onOpenChange(false);
    }

    function handleContinueEdit(): void {
        if (!preview) return;
        // 即将切换打开题目编辑器，跳过本弹窗的关闭音以免与编辑器打开音重叠
        skipNextCloseSound = true;
        onContinueEdit(preview.nextQuestion);
    }
</script>

<Dialog.Root {open} {onOpenChange}>
    <Dialog.Content class="bg-card sm:max-w-md">
        <Dialog.Header>
            <Dialog.Title class="text-base font-semibold">
                将作答加为等价答案
            </Dialog.Title>
            <Dialog.Description class="text-sm">
                将以 <code class="bg-muted rounded px-1 py-0.5 font-mono text-xs">=</code> 追加到题目
                <span class="font-mono">{active?.question.id ?? ""}</span> 的答案末尾。
            </Dialog.Description>
        </Dialog.Header>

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

        {#if preview && preview.additions.length > 0}
            <div class="flex flex-col gap-2">
                {#each preview.additions as item (item.index)}
                    <div
                        class="bg-muted/50 flex flex-col gap-1 rounded-lg border px-3 py-2 text-xs"
                    >
                        {#if isMulti}
                            <span class="text-muted-foreground font-medium">
                                第 {item.index + 1} 空
                            </span>
                        {/if}
                        <div class="break-words font-mono leading-5">
                            <span class="text-muted-foreground">{item.existing}</span><span class="text-foreground whitespace-pre">{" = "}</span><span class="text-success font-medium">{item.added}</span>
                        </div>
                    </div>
                {/each}
            </div>
        {/if}

        <Dialog.Footer class="flex-row justify-end gap-2 sm:justify-end">
            <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!preview}
                onclick={handleContinueEdit}
            >
                继续编辑
            </Button>
            <Button
                type="button"
                size="sm"
                disabled={!preview?.changed}
                onclick={handleConfirm}
            >
                确认
            </Button>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>
