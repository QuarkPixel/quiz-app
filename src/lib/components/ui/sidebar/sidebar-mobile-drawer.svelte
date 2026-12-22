<script lang="ts">
    import * as Drawer from "$lib/components/ui/drawer/index.js";
    import { cn } from "$lib/utils.js";
    import type { Snippet } from "svelte";
    import type { ClassValue } from "svelte/elements";
    import { SIDEBAR_WIDTH_MOBILE } from "./constants.js";
    import { useSidebar } from "./context.svelte.js";

    let {
        ref = $bindable(null),
        side = "left",
        class: className,
        children,
    }: {
        ref?: HTMLElement | null;
        side?: "left" | "right";
        class?: ClassValue | null;
        children?: Snippet;
    } = $props();

    const sidebar = useSidebar();
</script>

<Drawer.Root
    direction={side}
    shouldScaleBackground={false}
    bind:open={() => sidebar.openMobile, (v) => sidebar.setOpenMobile(v)}
>
    <Drawer.Content
        bind:ref
        data-sidebar="sidebar"
        data-slot="sidebar"
        data-mobile="true"
        class={cn(
            "bg-sidebar text-sidebar-foreground w-(--sidebar-width) max-w-[85vw] p-0",
            className,
        )}
        style="--sidebar-width: {SIDEBAR_WIDTH_MOBILE};"
    >
        <Drawer.Header class="sr-only">
            <Drawer.Title>Sidebar</Drawer.Title>
            <Drawer.Description>Displays the mobile sidebar.</Drawer.Description>
        </Drawer.Header>
        <div
            class={cn(
                "relative isolate flex h-full w-full flex-col",
                side === "left" ? "pr-2" : "pl-2",
            )}
        >
            {@render children?.()}
        </div>
    </Drawer.Content>
</Drawer.Root>
