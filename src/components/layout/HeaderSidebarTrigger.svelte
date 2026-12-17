<script lang="ts">
    import * as Tooltip from "$lib/components/ui/tooltip";
    import { Kbd, KbdGroup } from "$lib/components/ui/kbd";
    import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
    import PanelLeftIcon from "@tabler/icons-svelte/icons/layout-sidebar";
    import { useSidebar } from "$lib/components/ui/sidebar/context.svelte";
    import { formatAppShortcut } from "$lib/platform";
    import { APP_SHORTCUTS } from "@/config";

    const sidebar = useSidebar();
</script>

<Tooltip.Root>
    <Tooltip.Trigger>
        {#snippet child({ props })}
            <PointerBlurButton
                {...props}
                variant="ghost"
                size="icon-sm"
                class="-ml-1"
                aria-label="切换侧边栏"
                onclick={() => sidebar.toggle()}
            >
                <PanelLeftIcon />
            </PointerBlurButton>
        {/snippet}
    </Tooltip.Trigger>
    <Tooltip.Content side="bottom">
        <span>{sidebar.open ? "收起" : "展开"}侧边栏</span>
        <KbdGroup>
            <Kbd>{formatAppShortcut(APP_SHORTCUTS.sidebar.kbd)}</Kbd>
        </KbdGroup>
    </Tooltip.Content>
</Tooltip.Root>
