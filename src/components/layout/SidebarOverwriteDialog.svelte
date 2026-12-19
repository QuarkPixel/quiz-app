<script lang="ts">
    import * as Dialog from "$lib/components/ui/dialog";
    import { Button } from "$lib/components/ui/button";
    import { Label } from "$lib/components/ui/label";
    import IconCopyPlus from "@tabler/icons-svelte/icons/copy-plus";

    export interface OverwriteMatch {
        id: string;
        name: string;
        hasProgress: boolean;
    }

    export interface OverwriteRequest {
        matches: readonly OverwriteMatch[];
    }

    export type OverwriteChoice =
        | { kind: "cancel" }
        | { kind: "create-new" }
        | { kind: "overwrite"; targetId: string };

    let {
        request,
        createNewValue,
        selectedTarget = $bindable(""),
        onAnswer,
    }: {
        request: OverwriteRequest | null;
        createNewValue: string;
        selectedTarget: string;
        onAnswer: (choice: OverwriteChoice) => void | Promise<void>;
    } = $props();
</script>

<Dialog.Root
    open={request !== null}
    onOpenChange={(open) => {
        if (!open) void onAnswer({ kind: "cancel" });
    }}
>
    <Dialog.Content class="max-w-md">
        {#if request}
            {@const isCreateNew = selectedTarget === createNewValue}
            {@const chosenMatch = request.matches.find(
                (m) => m.id === selectedTarget,
            )}
            <Dialog.Header>
                <Dialog.Title>选择导入方式</Dialog.Title>
                <Dialog.Description>
                    检测到题目相同的既有题库，请选择要覆盖进度的目标题库，或新建一份题库。
                </Dialog.Description>
            </Dialog.Header>

            <div class="flex flex-col gap-3 py-1">
                <Label
                    for="import-target-create-new"
                    class="flex cursor-pointer items-start gap-2.5 text-sm font-normal"
                >
                    <input
                        id="import-target-create-new"
                        type="radio"
                        name="import-overwrite-target"
                        value={createNewValue}
                        bind:group={selectedTarget}
                        class="accent-primary mt-0.5 size-4 shrink-0"
                    />
                    <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span
                            class="inline-flex items-center gap-1.5 font-medium"
                        >
                            <IconCopyPlus
                                size={15}
                                stroke={1.75}
                                class="text-muted-foreground"
                            />
                            新建题库
                        </span>
                        <span class="text-muted-foreground text-xs">
                            保留已有题库不变，复制一份新题库并写入导入进度。
                        </span>
                    </span>
                </Label>

                {#each request.matches as match (match.id)}
                    <Label
                        for={`import-target-${match.id}`}
                        class="flex cursor-pointer items-start gap-2.5 text-sm font-normal"
                    >
                        <input
                            id={`import-target-${match.id}`}
                            type="radio"
                            name="import-overwrite-target"
                            value={match.id}
                            bind:group={selectedTarget}
                            class="accent-primary mt-0.5 size-4 shrink-0"
                        />
                        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span class="truncate font-medium">
                                {match.name}
                            </span>
                            <span class="text-muted-foreground text-xs">
                                {match.hasProgress
                                    ? "覆盖该题库现有的学习进度。"
                                    : "该题库尚无进度，直接写入导入进度。"}
                            </span>
                        </span>
                    </Label>
                {/each}
            </div>

            <Dialog.Footer>
                <Button
                    variant="outline"
                    onclick={() => void onAnswer({ kind: "cancel" })}
                >
                    取消
                </Button>
                <Button
                    variant={!isCreateNew && chosenMatch?.hasProgress
                        ? "destructive"
                        : "default"}
                    disabled={!selectedTarget}
                    onclick={() =>
                        void onAnswer(
                            isCreateNew
                                ? { kind: "create-new" }
                                : {
                                      kind: "overwrite",
                                      targetId: selectedTarget,
                                  },
                        )}
                >
                    {isCreateNew
                        ? "新建题库"
                        : chosenMatch?.hasProgress
                          ? "覆盖进度"
                          : "写入进度"}
                </Button>
            </Dialog.Footer>
        {/if}
    </Dialog.Content>
</Dialog.Root>
