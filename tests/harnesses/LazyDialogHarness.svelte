<script lang="ts">
    import * as Tooltip from "$lib/components/ui/tooltip";
    import LazyDialog, {
        type LazyDialogVariant,
    } from "@/components/shared/LazyDialog.svelte";
    import type { LazyComponent } from "@/lib/lazyComponent.svelte";

    interface Props {
        loader: LazyComponent<{ label?: string }>;
        title?: string;
        variant?: LazyDialogVariant;
        initialOpen?: boolean;
        childLabel?: string;
        skipOpenSound?: () => boolean;
    }

    let {
        loader,
        title = "当前题库设置",
        variant = "panel",
        initialOpen = false,
        childLabel = "已加载内容",
        skipOpenSound,
    }: Props = $props();

    // svelte-ignore state_referenced_locally
    let open = $state(initialOpen);

    export function setOpen(next: boolean): void {
        open = next;
    }
</script>

<Tooltip.Provider delayDuration={0}>
    <LazyDialog
        bind:open
        {loader}
        {title}
        {variant}
        {skipOpenSound}
    >
        {#snippet children(Loaded)}
            <Loaded label={childLabel} />
        {/snippet}
    </LazyDialog>
</Tooltip.Provider>
