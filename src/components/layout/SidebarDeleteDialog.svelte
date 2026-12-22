<script lang="ts">
    import * as Dialog from "$lib/components/ui/dialog";
    import { Button } from "$lib/components/ui/button";

    export interface DeleteRequest {
        bankIds: string[];
        names: string[];
    }

    let {
        request,
        onClose,
        onConfirm,
    }: {
        request: DeleteRequest | null;
        onClose: () => void;
        onConfirm: (bankIds: string[]) => void;
    } = $props();

    function titleOf(req: DeleteRequest): string {
        return req.bankIds.length > 1
            ? `删除 ${req.bankIds.length} 个题库`
            : "删除题库";
    }

    function descriptionOf(req: DeleteRequest): string {
        if (req.bankIds.length === 1) {
            return `确定删除「${req.names[0]}」？该题库的题目内容和学习进度都会被清除，无法撤销。`;
        }
        return `确定删除已选中的 ${req.bankIds.length} 个题库？这些题库的题目内容和学习进度都会被清除，无法撤销。`;
    }
</script>

<Dialog.Root
    open={request !== null}
    onOpenChange={(open) => {
        if (!open && request !== null) onClose();
    }}
>
    <Dialog.Content class="max-w-sm">
        {#if request}
            <Dialog.Header>
                <Dialog.Title>{titleOf(request)}</Dialog.Title>
                <Dialog.Description>
                    {descriptionOf(request)}
                </Dialog.Description>
            </Dialog.Header>
            <Dialog.Footer>
                <Button variant="outline" onclick={onClose}>取消</Button>
                <Button
                    variant="destructive"
                    onclick={() => onConfirm(request.bankIds)}
                >
                    删除
                </Button>
            </Dialog.Footer>
        {/if}
    </Dialog.Content>
</Dialog.Root>
