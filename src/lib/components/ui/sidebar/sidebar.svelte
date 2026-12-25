<script lang="ts" module>
    import { LazyComponent } from "@/lib/lazyComponent.svelte";
    import type { Snippet } from "svelte";
    import type { ClassValue } from "svelte/elements";

    type MobileDrawerProps = {
        ref?: HTMLElement | null;
        side?: "left" | "right";
        class?: ClassValue | null;
        children?: Snippet;
    };

    /**
     * 移动端侧边栏抽屉（基于 `vaul-svelte`）按需懒加载：
     * 仅在窄屏视口进入时拉取，避免把 30 kB 的 `vaul-svelte` 打进桌面端首屏主包。
     */
    const mobileDrawerLoader = new LazyComponent<MobileDrawerProps>(
        () => import("./sidebar-mobile-drawer.svelte"),
    );
</script>

<script lang="ts">
    import { cn, type WithElementRef } from "$lib/utils.js";
    import type { HTMLAttributes } from "svelte/elements";
    import { useSidebar } from "./context.svelte.js";

    let {
        ref = $bindable(null),
        side = "left",
        variant = "sidebar",
        collapsible = "offcanvas",
        class: className,
        children,
        ...restProps
    }: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
        side?: "left" | "right";
        variant?: "sidebar" | "floating" | "inset";
        collapsible?: "offcanvas" | "icon" | "none";
    } = $props();

    const sidebar = useSidebar();

    $effect(() => {
        if (sidebar.isMobile || sidebar.openMobile) {
            void mobileDrawerLoader.load();
        }
    });
</script>

{#if collapsible === "none"}
    <div
        class={cn(
            "bg-sidebar text-sidebar-foreground flex h-full w-(--sidebar-width) flex-col",
            className,
        )}
        bind:this={ref}
        {...restProps}
    >
        {@render children?.()}
    </div>
{:else if sidebar.isMobile}
    {@const MobileDrawer = mobileDrawerLoader.current}
    {#if MobileDrawer}
        <MobileDrawer bind:ref {side} class={className}>
            {@render children?.()}
        </MobileDrawer>
    {/if}
{:else}
    <div
        bind:this={ref}
        class="text-sidebar-foreground group peer hidden md:block"
        data-state={sidebar.state}
        data-collapsible={sidebar.state === "collapsed" ? collapsible : ""}
        data-variant={variant}
        data-side={side}
        data-slot="sidebar"
    >
        <!-- This is what handles the sidebar gap on desktop -->
        <div
            data-slot="sidebar-gap"
            class={cn(
                "transition-[width] duration-200 ease-emphasized motion-reduce:transition-none relative w-(--sidebar-width) bg-transparent",
                "group-data-[collapsible=offcanvas]:w-0",
                "group-data-[side=right]:rotate-180",
                variant === "floating" || variant === "inset"
                    ? "group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4)))]"
                    : "group-data-[collapsible=icon]:w-(--sidebar-width-icon)",
            )}
        ></div>
        <div
            data-slot="sidebar-container"
            class={cn(
                "fixed inset-y-0 z-(--z-local) hidden h-svh w-(--sidebar-width) transition-[left,right,width] duration-200 ease-emphasized motion-reduce:transition-none md:flex",
                side === "left"
                    ? "start-0 group-data-[collapsible=offcanvas]:start-[calc(var(--sidebar-width)*-1)]"
                    : "end-0 group-data-[collapsible=offcanvas]:end-[calc(var(--sidebar-width)*-1)]",
                // Adjust the padding for floating and inset variants.
                variant === "floating" || variant === "inset"
                    ? "p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]"
                    : "group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-e group-data-[side=right]:border-s",
                className,
            )}
            {...restProps}
        >
            <div
                data-sidebar="sidebar"
                data-slot="sidebar-inner"
                class="bg-sidebar-desktop group-data-[variant=floating]:ring-sidebar-border group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:shadow-sm group-data-[variant=floating]:ring-1 relative isolate flex size-full flex-col"
            >
                {@render children?.()}
            </div>
        </div>
    </div>
{/if}
