<script lang="ts">
    import * as Dialog from "$lib/components/ui/dialog";
    import { Button } from "$lib/components/ui/button";
    import { Input } from "$lib/components/ui/input";
    import { isImeComposing } from "@/features/quiz/keyboard";

    export interface RenameRequest {
        bankId: string;
        name: string;
    }

    let {
        request,
        onClose,
        onConfirm,
    }: {
        request: RenameRequest | null;
        onClose: () => void;
        onConfirm: (bankId: string, name: string) => void;
    } = $props();

    let renameInput = $state("");

    $effect(() => {
        if (request) {
            renameInput = request.name;
        }
    });

    function submit(): void {
        if (!request) return;
        onConfirm(request.bankId, renameInput);
    }
</script>

<Dialog.Root
    open={request !== null}
    onOpenChange={(open) => {
        if (!open && request !== null) onClose();
    }}
>
    <Dialog.Content class="max-w-sm">
        <Dialog.Header>
            <Dialog.Title>重命名题库</Dialog.Title>
        </Dialog.Header>
        <Input
            bind:value={renameInput}
            placeholder="题库名称"
            onkeydown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === "Enter") {
                    e.preventDefault();
                    submit();
                }
            }}
        />
        <Dialog.Footer>
            <Button variant="outline" onclick={onClose}>取消</Button>
            <Button onclick={submit}>保存</Button>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>
