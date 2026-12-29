<script lang="ts">
  import type { Snippet } from "svelte";
  import { slide } from "svelte/transition";
  import { EASE_OUT } from "@/config/motion";
  import { Button } from "$lib/components/ui/button";
  import { cn, prefersReducedMotion } from "$lib/utils";
  import IconChevronDown from "@tabler/icons-svelte/icons/chevron-down";
  import { playSettingToggle } from "@/sound";

  interface Props {
    title: string;
    open?: boolean;
    /**
     * - `inline`（默认）：次级折叠区（如「更多设置」），左侧小箭头 + 常规字重。
     * - `section`：一级分组（如「数据管理」），与「云同步」同级——左侧图标 + 粗体标题，右侧箭头对齐开关位。
     */
    variant?: "inline" | "section";
    icon?: Snippet;
    class?: string;
    contentClass?: string;
    children: Snippet;
  }

  let {
    title,
    open = $bindable(false),
    variant = "inline",
    icon,
    class: className,
    contentClass,
    children,
  }: Props = $props();

  function toggle(): void {
    open = !open;
    playSettingToggle(open);
  }
</script>

<div class={className}>
  {#if variant === "section"}
    <Button
      variant="ghost"
      class="w-full justify-between bg-transparent! p-0 text-sm font-bold"
      aria-expanded={open}
      onclick={toggle}
    >
      <span class="flex items-center gap-2">
        {@render icon?.()}
        {title}
      </span>
      <IconChevronDown
        size={15}
        stroke={2}
        class={cn(
          "text-muted-foreground transition-transform duration-200 ease-emphasized motion-reduce:transition-none",
          open && "rotate-180",
        )}
      />
    </Button>
  {:else}
    <Button
      variant="ghost"
      size="sm"
      class="w-full justify-start bg-transparent! p-0"
      aria-expanded={open}
      onclick={toggle}
    >
      <IconChevronDown
        size={15}
        stroke={1.5}
        class={cn(
          "transition-transform duration-200 ease-emphasized motion-reduce:transition-none",
          open && "rotate-180",
        )}
      />
      {title}
    </Button>
  {/if}

  {#if open}
    <div
      class={cn("mt-2.5 flex flex-col gap-2.5", contentClass)}
      transition:slide={{
        duration: prefersReducedMotion ? 0 : 200,
        easing: EASE_OUT,
      }}
    >
      {@render children()}
    </div>
  {/if}
</div>
