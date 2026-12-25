<script lang="ts">
    import * as Dialog from "$lib/components/ui/dialog";
    import { Button } from "$lib/components/ui/button";

    interface Props {
        message: { title: string; text: string } | null;
        onClose: () => void;
    }

    let { message, onClose }: Props = $props();
</script>

<Dialog.Root
    open={message !== null}
    onOpenChange={(open) => {
        if (!open) onClose();
    }}
>
    <Dialog.Content class="max-w-sm">
        <Dialog.Header>
            <Dialog.Title>{message?.title}</Dialog.Title>
            <Dialog.Description class="whitespace-pre-wrap">
                {message?.text}
            </Dialog.Description>
        </Dialog.Header>
        <Dialog.Footer>
            <Button onclick={onClose}>知道了</Button>
        </Dialog.Footer>
    </Dialog.Content>
</Dialog.Root>
