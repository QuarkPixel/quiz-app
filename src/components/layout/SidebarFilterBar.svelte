<script lang="ts">
    import { fade, slide } from "svelte/transition";
    import { EASE_IN, EASE_OUT } from "@/config/motion";
    import { cn, prefersReducedMotion } from "$lib/utils";
    import { Button } from "$lib/components/ui/button";
    import { Input } from "$lib/components/ui/input";
    import { BANK_MODE_META } from "@/features/bankModeMeta";
    import type { IconComponent } from "@/quiz/types/types";
    import type { SidebarModeFilter } from "./sidebarBankSummary";
    import IconLayoutGrid from "@tabler/icons-svelte/icons/layout-grid";
    import IconSearch from "@tabler/icons-svelte/icons/search";
    import IconX from "@tabler/icons-svelte/icons/x";

    const MODE_FILTER_OPTIONS: readonly {
        value: SidebarModeFilter;
        label: string;
        icon: IconComponent;
    }[] = [
        { value: "all", label: "全部", icon: IconLayoutGrid },
        { value: "quiz", label: "刷题", icon: BANK_MODE_META.quiz.icon },
        { value: "memory", label: "记忆", icon: BANK_MODE_META.memory.icon },
    ];

    interface Props {
        showFilters: boolean;
        showModeFilter: boolean;
        searchQuery: string;
        effectiveModeFilter: SidebarModeFilter;
        showEmptyState: boolean;
        onModeFilterChange: (next: SidebarModeFilter) => void;
        onClearFilters: () => void;
    }

    let {
        showFilters,
        showModeFilter,
        searchQuery = $bindable(""),
        effectiveModeFilter,
        showEmptyState,
        onModeFilterChange,
        onClearFilters,
    }: Props = $props();
</script>

{#if showFilters}
    <div
        transition:slide={{
            duration: prefersReducedMotion ? 0 : 180,
            easing: EASE_OUT,
        }}
        class="mb-2 grid min-w-0 grid-rows-[1fr] transition-[grid-template-rows,opacity,margin] duration-200 ease-emphasized motion-reduce:transition-none group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:mb-0 group-data-[collapsible=icon]:grid-rows-[0fr] group-data-[collapsible=icon]:opacity-0"
    >
        <div class="min-h-0 overflow-hidden">
            <div
                class="flex min-w-0 flex-col gap-1.5 p-1 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width)-1rem)]"
            >
                <div class="relative min-w-0">
                    <IconSearch
                        size={13}
                        stroke={1.75}
                        class="text-muted-foreground pointer-events-none absolute top-1/2 left-2 -translate-y-1/2"
                    />
                    <Input
                        bind:value={searchQuery}
                        type="text"
                        placeholder="搜索题库…"
                        aria-label="搜索题库"
                        class="bg-sidebar-accent/40 focus-visible:border-sidebar-ring focus-visible:bg-background h-7 rounded-md border-transparent pr-6 pl-7 text-base shadow-none md:text-xs"
                    />
                    {#if searchQuery.length > 0}
                        <button
                            type="button"
                            in:fade={{
                                duration: prefersReducedMotion ? 0 : 120,
                                easing: EASE_OUT,
                            }}
                            out:fade={{
                                duration: prefersReducedMotion ? 0 : 100,
                                easing: EASE_IN,
                            }}
                            class="text-muted-foreground hover:text-foreground absolute top-1/2 right-1.5 -translate-y-1/2 rounded-sm p-0.5 transition-colors"
                            aria-label="清除搜索"
                            onclick={() => (searchQuery = "")}
                        >
                            <IconX size={12} stroke={2} />
                        </button>
                    {/if}
                </div>
                {#if showModeFilter}
                    <div
                        class="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap"
                        role="group"
                        aria-label="按模式筛选"
                    >
                        {#each MODE_FILTER_OPTIONS as option (option.value)}
                            {@const isActive =
                                effectiveModeFilter === option.value}
                            <button
                                type="button"
                                aria-pressed={isActive}
                                class={cn(
                                    "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[11px] whitespace-nowrap transition-colors",
                                    isActive
                                        ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium"
                                        : "text-muted-foreground hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
                                )}
                                onclick={() => onModeFilterChange(option.value)}
                            >
                                <option.icon
                                    size={12}
                                    stroke={1.75}
                                    class="shrink-0"
                                    aria-hidden="true"
                                />
                                <span>{option.label}</span>
                            </button>
                        {/each}
                    </div>
                {/if}
            </div>
        </div>
    </div>
{/if}

{#if showEmptyState}
    <div
        transition:slide={{
            duration: prefersReducedMotion ? 0 : 180,
            easing: EASE_OUT,
        }}
        class="grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-200 ease-emphasized motion-reduce:transition-none group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:grid-rows-[0fr] group-data-[collapsible=icon]:opacity-0"
    >
        <div
            class="flex min-h-0 flex-col items-center gap-2 overflow-hidden px-2 py-6 text-center"
        >
            <p class="text-muted-foreground text-xs">没有匹配的题库</p>
            <Button
                type="button"
                variant="ghost"
                size="sm"
                class="h-7 px-2.5 text-xs"
                onclick={onClearFilters}
            >
                清除筛选
            </Button>
        </div>
    </div>
{/if}
