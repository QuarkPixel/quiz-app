<script lang="ts">
    import * as Dialog from "$lib/components/ui/dialog";
    import { Button } from "$lib/components/ui/button";
    import { Input } from "$lib/components/ui/input";
    import { Label } from "$lib/components/ui/label";
    import { Kbd } from "$lib/components/ui/kbd";
    import { cn } from "$lib/utils";
    import { formatExportBaseName } from "@/features/bankFiles";
    import IconListDetails from "@tabler/icons-svelte/icons/list-details";
    import IconHistory from "@tabler/icons-svelte/icons/history";

    export interface ExportRequest {
        bankIds: string[];
        names: string[];
        hasProgress: boolean;
        defaultProgress: { mastered: number; total: number } | null;
    }

    export interface ExportConfirmPayload {
        bankIds: string[];
        includeQuestions: boolean;
        includeProgress: boolean;
        filename?: string;
    }

    let {
        request,
        onClose,
        onConfirm,
    }: {
        request: ExportRequest | null;
        onClose: () => void;
        onConfirm: (payload: ExportConfirmPayload) => void | Promise<void>;
    } = $props();

    let includeQuestions = $state(true);
    let includeProgress = $state(true);
    let nameInput = $state("");
    let nameDirty = $state(false);

    function defaultName(
        req: ExportRequest,
        withQuestions: boolean,
        withProgress: boolean,
    ): string {
        if (req.bankIds.length !== 1) return "";
        return formatExportBaseName({
            name: req.names[0],
            includeQuestions: withQuestions,
            includeProgress: req.hasProgress && withProgress,
            mastered: req.defaultProgress?.mastered ?? 0,
            total: req.defaultProgress?.total ?? 0,
        });
    }

    function syncNameInput(): void {
        if (nameDirty || !request) return;
        nameInput = defaultName(request, includeQuestions, includeProgress);
    }

    $effect(() => {
        if (!request) return;
        includeQuestions = true;
        includeProgress = request.hasProgress;
        nameDirty = false;
        nameInput = defaultName(request, true, request.hasProgress);
    });

    function submit(): void {
        if (!request) return;
        const effectiveIncludeProgress = request.hasProgress && includeProgress;
        if (!includeQuestions && !effectiveIncludeProgress) return;
        void onConfirm({
            bankIds: request.bankIds,
            includeQuestions,
            includeProgress: effectiveIncludeProgress,
            ...(request.bankIds.length === 1 ? { filename: nameInput } : {}),
        });
    }

    function handleWindowKeydown(event: KeyboardEvent): void {
        if (
            !request ||
            event.key !== "Enter" ||
            event.isComposing ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey ||
            event.shiftKey
        ) {
            return;
        }
        if (event.target instanceof HTMLButtonElement) return;
        event.preventDefault();
        submit();
    }
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<Dialog.Root
    open={request !== null}
    onOpenChange={(open) => {
        if (!open && request !== null) onClose();
    }}
>
    <Dialog.Content class="max-w-sm">
        <form
            class="flex flex-col gap-4"
            onsubmit={(e) => {
                e.preventDefault();
                submit();
            }}
        >
            <Dialog.Header>
                <Dialog.Title>导出题库</Dialog.Title>
                <Dialog.Description>
                    {#if request && request.bankIds.length > 1}
                        已选 {request.bankIds.length} 个题库，将依次导出为 JSON
                        文件。
                    {:else if request}
                        将「{request.names[0]}」导出为 JSON 文件。
                    {/if}
                </Dialog.Description>
            </Dialog.Header>

            {#if request}
                {@const canExport =
                    includeQuestions ||
                    (request.hasProgress && includeProgress)}
                {@const exportExt = includeQuestions ? ".json" : ".txt"}
                {#if request.bankIds.length === 1}
                    <div class="flex flex-col gap-1.5">
                        <Label for="export-filename" class="text-sm font-medium">
                            导出名称
                        </Label>
                        <div class="relative flex items-center">
                            <Input
                                id="export-filename"
                                bind:value={nameInput}
                                placeholder={request.names[0]}
                                class="pr-14"
                                oninput={() => (nameDirty = true)}
                            />
                            <span
                                class="text-muted-foreground pointer-events-none absolute right-3 text-xs select-none"
                                aria-hidden="true"
                            >
                                {exportExt}
                            </span>
                        </div>
                    </div>
                {/if}
                <div class="flex flex-col gap-3 py-1">
                    <Label
                        for="export-include-questions"
                        class="flex cursor-pointer items-start gap-2.5 text-sm font-normal"
                    >
                        <input
                            id="export-include-questions"
                            type="checkbox"
                            bind:checked={includeQuestions}
                            onchange={syncNameInput}
                            class="accent-primary mt-0.5 size-4 shrink-0 rounded"
                        />
                        <span class="flex flex-col gap-0.5">
                            <span
                                class="inline-flex items-center gap-1.5 font-medium"
                            >
                                <IconListDetails
                                    size={15}
                                    stroke={1.75}
                                    class="text-muted-foreground"
                                />
                                题目
                            </span>
                            <span class="text-muted-foreground text-xs">
                                导出完整题目内容；取消勾选时仅导出进度，导入前需已有对应题库。
                            </span>
                        </span>
                    </Label>

                    <Label
                        for="export-include-progress"
                        class={cn(
                            "flex items-start gap-2.5 text-sm font-normal",
                            request.hasProgress
                                ? "cursor-pointer"
                                : "cursor-not-allowed opacity-60",
                        )}
                    >
                        <input
                            id="export-include-progress"
                            type="checkbox"
                            bind:checked={includeProgress}
                            disabled={!request.hasProgress}
                            onchange={syncNameInput}
                            class="accent-primary mt-0.5 size-4 shrink-0 rounded"
                        />
                        <span class="flex flex-col gap-0.5">
                            <span
                                class="inline-flex items-center gap-1.5 font-medium"
                            >
                                <IconHistory
                                    size={15}
                                    stroke={1.75}
                                    class="text-muted-foreground"
                                />
                                学习进度
                            </span>
                            <span class="text-muted-foreground text-xs">
                                {#if request.hasProgress}
                                    附带当前学习进度；仅勾选此项时导出进度备份文件。
                                {:else}
                                    当前尚无学习进度。
                                {/if}
                            </span>
                        </span>
                    </Label>
                </div>

                <Dialog.Footer>
                    <Button type="button" variant="outline" onclick={onClose}>
                        取消
                    </Button>
                    <Button type="submit" disabled={!canExport}>
                        导出
                        <Kbd
                            class="bg-primary-foreground/20 text-primary-foreground ml-1"
                        >
                            ↵
                        </Kbd>
                    </Button>
                </Dialog.Footer>
            {/if}
        </form>
    </Dialog.Content>
</Dialog.Root>
