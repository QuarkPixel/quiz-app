<script lang="ts">
    import { onDestroy } from "svelte";
    import * as Dialog from "$lib/components/ui/dialog";
    import * as Alert from "$lib/components/ui/alert";
    import * as Tabs from "$lib/components/ui/tabs";
    import { Button } from "$lib/components/ui/button";
    import ConfirmActionButton from "$lib/components/ConfirmActionButton.svelte";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import { buildBankEditClipboardText } from "@/features/bankPrompts";
    import {
        analyzeBankVersionImport,
        type BankVersionAnalysis,
    } from "@/features/overview/bankVersionImport";
    import { toastStore } from "@/features/toast.svelte";
    import { attachOverlaySound, appSound } from "@/sound";
    import { cn } from "$lib/utils";
    import type {
        BankMode,
        MemoryQuestion,
        Question,
        StoredState,
    } from "@/types";
    import IconAlertCircle from "@tabler/icons-svelte/icons/alert-circle";
    import IconCheck from "@tabler/icons-svelte/icons/check";
    import IconCopy from "@tabler/icons-svelte/icons/copy";
    import IconFileCheck from "@tabler/icons-svelte/icons/file-check";
    import IconX from "@tabler/icons-svelte/icons/x";

    type DiffTab = "added" | "kept" | "removed";

    type ImportInputSource =
        | { kind: "text"; text: string }
        | { kind: "file"; filename: string; size: number; text: string };

    interface Props {
        open: boolean;
        onOpenChange: (open: boolean) => void;
        mode: BankMode;
        bankTitle: string;
        currentQuestions: readonly (Question | MemoryQuestion)[];
        currentState: StoredState;
        /** 确认导入回调：返回错误文案则保留弹窗并展示，返回 null 表示成功 */
        onConfirmImport: (
            analysis: Extract<BankVersionAnalysis, { ok: true }>,
            options: { backupOriginal: boolean },
        ) => string | null | Promise<string | null>;
    }

    let {
        open,
        onOpenChange,
        mode,
        bankTitle,
        currentQuestions,
        currentState,
        onConfirmImport,
    }: Props = $props();

    let skipNextCloseSound = false;

    attachOverlaySound(() => open, {
        skipClose: () => {
            const skip = skipNextCloseSound;
            skipNextCloseSound = false;
            return skip;
        },
    });

    const subjectLabel = $derived(mode === "memory" ? "卡片" : "题目");

    let inputSource = $state<ImportInputSource>({ kind: "text", text: "" });
    let submitError = $state<string | null>(null);
    let isDragging = $state(false);
    let activeTab = $state<DiffTab | null>(null);
    let backupOriginal = $state(true);
    let isSubmitting = $state(false);
    let copied = $state(false);
    let copyTimer: ReturnType<typeof setTimeout> | null = null;

    onDestroy(() => {
        if (copyTimer) clearTimeout(copyTimer);
    });

    const rawText = $derived(inputSource.text);
    const hasInput = $derived(rawText.trim().length > 0);

    const analysis = $derived<BankVersionAnalysis | null>(
        hasInput
            ? analyzeBankVersionImport({
                  mode,
                  currentQuestions,
                  currentState,
                  rawText,
              })
            : null,
    );

    const effectiveTab = $derived.by<DiffTab>(() => {
        if (activeTab !== null) return activeTab;
        if (!analysis || !analysis.ok) return "added";
        if (analysis.removed.length > 0) return "removed";
        if (analysis.added.length > 0) return "added";
        return "kept";
    });

    const similarityBarClass = $derived.by(() => {
        if (!analysis || !analysis.ok) return "bg-muted-foreground";
        if (analysis.similarity >= 80) return "bg-success";
        if (analysis.similarity >= 50) return "bg-warning";
        return "bg-destructive";
    });

    $effect(() => {
        if (!open) return;
        inputSource = { kind: "text", text: "" };
        submitError = null;
        isDragging = false;
        activeTab = null;
        backupOriginal = true;
        isSubmitting = false;
        copied = false;
    });

    function formatFileSize(bytes: number): string {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    function resetInput(): void {
        inputSource = { kind: "text", text: "" };
        submitError = null;
        activeTab = null;
    }

    async function copyCurrentBank(): Promise<void> {
        try {
            const text = await buildBankEditClipboardText({
                mode,
                title: bankTitle,
                questions: [...currentQuestions] as
                    | Question[]
                    | MemoryQuestion[],
                includePrompt: true,
            });
            await navigator.clipboard.writeText(text);
            appSound.play("clipboard-copy");
            copied = true;
            if (copyTimer) clearTimeout(copyTimer);
            copyTimer = setTimeout(() => {
                copied = false;
            }, 1800);
            toastStore.show(
                "已复制当前题库",
                "已附带字段说明，可直接发送给 AI 或自行编辑。",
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

    async function readDroppedFile(file: File): Promise<void> {
        try {
            const text = await file.text();
            inputSource = {
                kind: "file",
                filename: file.name,
                size: file.size,
                text,
            };
            submitError = null;
            activeTab = null;
        } catch {
            appSound.play("action-failed");
            submitError = "读取文件失败，请确认文件为 UTF-8 文本格式。";
        }
    }

    function handleDrop(event: DragEvent): void {
        event.preventDefault();
        isDragging = false;
        const file = event.dataTransfer?.files?.[0];
        if (file) {
            void readDroppedFile(file);
            return;
        }
        const text = event.dataTransfer?.getData("text/plain");
        if (text) {
            inputSource = { kind: "text", text };
            submitError = null;
            activeTab = null;
        }
    }

    async function handleConfirm(): Promise<void> {
        if (!analysis || !analysis.ok || isSubmitting) return;
        isSubmitting = true;
        try {
            const error = await onConfirmImport(analysis, { backupOriginal });
            if (error !== null) {
                submitError = error;
                return;
            }
            // 导入成功已播放结果音，本次关闭跳过 dialog-close 避免叠音
            skipNextCloseSound = true;
            onOpenChange(false);
        } finally {
            isSubmitting = false;
        }
    }
</script>

<Dialog.Root {open} {onOpenChange}>
    <Dialog.Content
        mobileFullscreen
        class="bg-card flex flex-col gap-0 overflow-hidden p-0 sm:max-h-[calc(100vh-4rem)] sm:w-[calc(100vw-2rem)] sm:max-w-xl sm:p-0"
    >
        <Dialog.Header class="border-b px-5 py-3.5">
            <Dialog.Title class="text-base font-semibold">
                批量修改题库
            </Dialog.Title>
            <Dialog.Description class="text-xs">
                复制当前题库修改后重新导入，编号一致的{subjectLabel}将保留原有学习进度。
            </Dialog.Description>
        </Dialog.Header>

        <ScrollFade
            class="min-h-0 flex-1"
            viewportClass="px-5 py-4"
            contentClass="flex flex-col gap-4"
        >
            <!-- 步骤 1：复制当前题库 -->
            <section class="flex flex-col gap-2">
                <div class="flex items-center gap-2">
                    <span
                        class="bg-muted text-foreground inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums"
                    >
                        1
                    </span>
                    <span class="text-xs font-medium">复制当前题库</span>
                </div>
                <Button
                    type="button"
                    variant="secondary"
                    size="default"
                    class="w-full justify-center gap-2"
                    onclick={() => void copyCurrentBank()}
                >
                    {#if copied}
                        <IconCheck size={16} stroke={1.9} />
                        <span>已复制当前题库（{currentQuestions.length} 道{subjectLabel}）</span>
                    {:else}
                        <IconCopy size={16} stroke={1.75} />
                        <span>复制当前题库（{currentQuestions.length} 道{subjectLabel}）</span>
                    {/if}
                </Button>
            </section>

            <!-- 步骤 2：修改说明 -->
            <section class="flex flex-col gap-1.5">
                <div class="flex items-center gap-2">
                    <span
                        class="bg-muted text-foreground inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums"
                    >
                        2
                    </span>
                    <span class="text-xs font-medium">修改内容</span>
                </div>
                <p class="text-muted-foreground text-xs leading-relaxed">
                    发给 AI 或自行修改 JSON，保持题号不变即可保留进度。
                </p>
            </section>

            <!-- 步骤 3：导入新版本 -->
            <section class="flex flex-col gap-2">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                        <span
                            class="bg-muted text-foreground inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums"
                        >
                            3
                        </span>
                        <label
                            for="bank-version-import-input"
                            class="text-xs font-medium"
                        >
                            导入新版本
                        </label>
                    </div>
                    {#if hasInput}
                        <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onclick={resetInput}
                            class="text-muted-foreground hover:text-foreground h-6 px-2 text-xs"
                        >
                            <IconX size={13} stroke={1.75} />
                            清空
                        </Button>
                    {/if}
                </div>

                {#if inputSource.kind === "file"}
                    <div
                        data-testid="bank-version-uploaded-file"
                        class="border-border bg-muted/35 flex items-center justify-between gap-3 rounded-lg border px-3.5 py-3"
                    >
                        <div class="flex min-w-0 items-center gap-2.5">
                            <IconFileCheck
                                size={18}
                                stroke={1.75}
                                class="text-success shrink-0"
                            />
                            <div class="flex min-w-0 flex-col gap-0.5">
                                <span
                                    class="text-foreground truncate text-xs font-medium"
                                >
                                    已上传 {inputSource.filename}
                                </span>
                                <span
                                    class="text-muted-foreground text-[11px] tabular-nums"
                                >
                                    {formatFileSize(inputSource.size)}{#if analysis?.ok} · 共 {analysis.questions.length} 道{subjectLabel}{/if}
                                </span>
                            </div>
                        </div>
                        <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onclick={resetInput}
                        >
                            重新导入
                        </Button>
                    </div>
                {:else}
                    <!-- svelte-ignore a11y_no_static_element_interactions -->
                    <div
                        class={cn(
                            "overflow-hidden rounded-lg border transition-colors",
                            isDragging
                                ? "border-primary bg-primary/5 border-dashed"
                                : "border-input",
                        )}
                        ondragover={(e) => {
                            e.preventDefault();
                            isDragging = true;
                        }}
                        ondragleave={() => (isDragging = false)}
                        ondrop={handleDrop}
                    >
                        <textarea
                            id="bank-version-import-input"
                            value={inputSource.text}
                            oninput={(e) => {
                                inputSource = {
                                    kind: "text",
                                    text: e.currentTarget.value,
                                };
                                submitError = null;
                                activeTab = null;
                            }}
                            rows={5}
                            placeholder="按 ⌘V / Ctrl+V 直接粘贴新版本 JSON（支持 Markdown 代码块），或将题库文件拖入此处"
                            class="dark:bg-input/30 placeholder:text-muted-foreground block w-full resize-none bg-transparent px-3 py-2.5 font-mono text-xs leading-5 outline-none"
                        ></textarea>
                    </div>
                {/if}
            </section>

            <!-- 解析结果 -->
            {#if analysis && !analysis.ok}
                <Alert.Root variant="destructive">
                    <IconAlertCircle size={16} stroke={1.75} />
                    <Alert.Title>无法解析新版本</Alert.Title>
                    <Alert.Description>
                        <ul class="list-disc space-y-0.5 pl-4 text-xs">
                            {#each analysis.errors as err, idx (idx)}
                                <li>{err}</li>
                            {/each}
                        </ul>
                    </Alert.Description>
                </Alert.Root>
            {:else if analysis && analysis.ok}
                <div class="flex flex-col gap-3">
                    <!-- 三类变更 Tabs（明确可点击切换明细） -->
                    <Tabs.Root
                        value={effectiveTab}
                        onValueChange={(v) => {
                            if (v === "added" || v === "kept" || v === "removed") {
                                activeTab = v;
                            }
                        }}
                        class="gap-2.5"
                    >
                        <Tabs.List class="grid h-auto w-full grid-cols-3 gap-1 p-1">
                            <Tabs.Trigger
                                value="added"
                                class="group h-auto flex-col items-start gap-0.5 px-3 py-2 text-left"
                            >
                                <span
                                    class="text-muted-foreground group-data-[state=active]:text-foreground text-xs font-normal transition-colors"
                                >
                                    新增{subjectLabel}
                                </span>
                                <span
                                    class="text-success text-base font-semibold tabular-nums"
                                >
                                    +{analysis.added.length}
                                </span>
                                <span
                                    class="text-muted-foreground group-data-[state=active]:text-foreground/75 text-[11px] font-normal transition-colors"
                                >
                                    新添加的{subjectLabel}
                                </span>
                            </Tabs.Trigger>

                            <Tabs.Trigger
                                value="kept"
                                class="group h-auto flex-col items-start gap-0.5 px-3 py-2 text-left"
                            >
                                <span
                                    class="text-muted-foreground group-data-[state=active]:text-foreground text-xs font-normal transition-colors"
                                >
                                    保留进度
                                </span>
                                <span
                                    class="text-foreground text-base font-semibold tabular-nums"
                                >
                                    {analysis.kept.length}
                                </span>
                                <span
                                    class="text-muted-foreground group-data-[state=active]:text-foreground/75 text-[11px] font-normal transition-colors"
                                >
                                    {#if analysis.keptModifiedCount > 0}
                                        其中 {analysis.keptModifiedCount} 道内容有改
                                    {:else}
                                        编号与原题一致
                                    {/if}
                                </span>
                            </Tabs.Trigger>

                            <Tabs.Trigger
                                value="removed"
                                class={cn(
                                    "group h-auto flex-col items-start gap-0.5 px-3 py-2 text-left",
                                    analysis.removed.length > 0 &&
                                        "data-[state=active]:border-destructive/50 data-[state=active]:bg-destructive/10 dark:data-[state=active]:border-destructive/50 dark:data-[state=active]:bg-destructive/10",
                                )}
                            >
                                <span
                                    class="text-muted-foreground group-data-[state=active]:text-foreground text-xs font-normal transition-colors"
                                >
                                    将被移除
                                </span>
                                <span
                                    class={cn(
                                        "text-base font-semibold tabular-nums",
                                        analysis.removed.length > 0
                                            ? "text-destructive"
                                            : "text-muted-foreground",
                                    )}
                                >
                                    -{analysis.removed.length}
                                </span>
                                <span
                                    class={cn(
                                        "text-[11px] font-normal transition-colors",
                                        analysis.removed.length > 0
                                            ? "text-destructive"
                                            : "text-muted-foreground group-data-[state=active]:text-foreground/75",
                                    )}
                                >
                                    {#if analysis.removed.length > 0}
                                        对应进度将直接丢弃
                                    {:else}
                                        无移除项
                                    {/if}
                                </span>
                            </Tabs.Trigger>
                        </Tabs.List>

                        <Tabs.Content value="added" class="w-full">
                            <div
                                class="border-border/60 bg-muted/20 flex h-40 w-full flex-col divide-y overflow-y-auto rounded-lg border"
                            >
                                {#if analysis.added.length === 0}
                                    <p
                                        class="text-muted-foreground flex flex-1 items-center justify-center px-3 text-xs"
                                    >
                                        没有新增{subjectLabel}
                                    </p>
                                {:else}
                                    {#each analysis.added as item (item.id)}
                                        <div
                                            class="border-border/40 flex items-center gap-2 px-3 py-1.5 text-xs"
                                        >
                                            <span
                                                class="bg-muted text-muted-foreground shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px]"
                                            >
                                                {item.id}
                                            </span>
                                            <span
                                                class="text-foreground min-w-0 flex-1 truncate"
                                            >
                                                {item.question}
                                            </span>
                                            <span
                                                class="text-success shrink-0 text-[11px]"
                                            >
                                                新增
                                            </span>
                                        </div>
                                    {/each}
                                {/if}
                            </div>
                        </Tabs.Content>

                        <Tabs.Content value="kept" class="w-full">
                            <div
                                class="border-border/60 bg-muted/20 flex h-40 w-full flex-col divide-y overflow-y-auto rounded-lg border"
                            >
                                {#if analysis.kept.length === 0}
                                    <p
                                        class="text-muted-foreground flex flex-1 items-center justify-center px-3 text-xs"
                                    >
                                        没有可保留进度的{subjectLabel}
                                    </p>
                                {:else}
                                    {#each analysis.kept as item (item.id)}
                                        <div
                                            class="border-border/40 flex items-center gap-2 px-3 py-1.5 text-xs"
                                        >
                                            <span
                                                class="bg-muted text-muted-foreground shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px]"
                                            >
                                                {item.id}
                                            </span>
                                            <span
                                                class="text-foreground min-w-0 flex-1 truncate"
                                            >
                                                {item.question}
                                            </span>
                                            {#if item.modified}
                                                <span
                                                    class="text-warning shrink-0 text-[11px]"
                                                >
                                                    内容已改
                                                </span>
                                            {/if}
                                        </div>
                                    {/each}
                                {/if}
                            </div>
                        </Tabs.Content>

                        <Tabs.Content value="removed" class="w-full">
                            <div
                                class="border-border/60 bg-muted/20 flex h-40 w-full flex-col divide-y overflow-y-auto rounded-lg border"
                            >
                                {#if analysis.removed.length === 0}
                                    <p
                                        class="text-muted-foreground flex flex-1 items-center justify-center px-3 text-xs"
                                    >
                                        没有被移除的{subjectLabel}
                                    </p>
                                {:else}
                                    {#each analysis.removed as item (item.id)}
                                        <div
                                            class="border-border/40 flex items-center gap-2 px-3 py-1.5 text-xs"
                                        >
                                            <span
                                                class="bg-muted text-muted-foreground shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px]"
                                            >
                                                {item.id}
                                            </span>
                                            <span
                                                class="text-foreground min-w-0 flex-1 truncate"
                                            >
                                                {item.question}
                                            </span>
                                            {#if item.hasProgress}
                                                <span
                                                    class="text-destructive shrink-0 text-[11px]"
                                                >
                                                    有进度
                                                </span>
                                            {/if}
                                        </div>
                                    {/each}
                                {/if}
                            </div>
                        </Tabs.Content>
                    </Tabs.Root>
                </div>
            {/if}

            {#if submitError}
                <Alert.Root variant="destructive">
                    <IconAlertCircle size={16} stroke={1.75} />
                    <Alert.Description class="text-xs">
                        {submitError}
                    </Alert.Description>
                </Alert.Root>
            {/if}
        </ScrollFade>

        {#if analysis && analysis.ok}
            <!-- 固定在底部、脱离滚动流：随时可见与原题库的编号相似度 -->
            <div
                class="bg-muted/20 flex shrink-0 flex-col gap-1.5 border-t px-5 py-2.5"
            >
                <div class="flex items-center justify-between text-xs">
                    <span class="text-muted-foreground">
                        与原题库编号相似度
                    </span>
                    <span
                        class="font-semibold tabular-nums"
                        data-testid="bank-version-similarity"
                    >
                        {analysis.similarity}%
                    </span>
                </div>
                <div
                    class="bg-muted h-1.5 w-full overflow-hidden rounded-full"
                >
                    <div
                        class={cn(
                            "h-full rounded-full transition-[width] duration-200",
                            similarityBarClass,
                        )}
                        style="width: {analysis.similarity}%"
                    ></div>
                </div>
                {#if analysis.similarity < 50}
                    <span class="text-destructive text-[11px]">
                        编号重合度较低，请确认原有编号未被重写，否则原有学习进度将无法保留。
                    </span>
                {/if}
            </div>
        {/if}

        <Dialog.Footer
            class="bg-muted/50 mx-0 mb-0 flex shrink-0 flex-row items-center justify-between gap-3 rounded-b-xl border-t px-5 py-3.5 sm:justify-between"
        >
            <label
                class="text-muted-foreground hover:text-foreground inline-flex cursor-pointer items-center gap-2 text-xs transition-colors select-none"
            >
                <input
                    type="checkbox"
                    bind:checked={backupOriginal}
                    class="accent-primary border-input size-3.5 rounded"
                />
                <span>将原题备份为副本</span>
            </label>

            <div class="flex items-center gap-2">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onclick={() => onOpenChange(false)}
                >
                    取消
                </Button>
                <ConfirmActionButton
                    variant="default"
                    size="sm"
                    disabled={!analysis || !analysis.ok || isSubmitting}
                    idleLabel="确认导入"
                    confirmLabel="再次点击确认导入"
                    confirmClass={analysis?.ok && analysis.removed.length > 0
                        ? "border-destructive bg-destructive text-destructive-foreground hover:bg-destructive hover:text-destructive-foreground"
                        : "bg-primary/90"}
                    onConfirm={() => void handleConfirm()}
                />
            </div>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>
