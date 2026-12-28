<script lang="ts">
  import { Tabs as TabsPrimitive } from "bits-ui";
  import { cn } from "$lib/utils.js";
  import { getTabsContext } from "./tabs.svelte";

  let {
    ref = $bindable(null),
    value,
    onpointerdown,
    onpointercancel,
    onclick,
    class: className,
    ...restProps
  }: TabsPrimitive.TriggerProps = $props();

  const ctx = getTabsContext();

  /**
   * 记录是否经历了 pointerdown 以及按下前该 tab 是否已经处于激活态。
   * 这样无论短按还是长按（甚至某些触控板/辅助设备长按后 click.detail 为 0），
   * 只要按下前未选中，松开时都绝不会误取消选中。
   */
  let sawPointerDown = false;
  let wasActiveOnPointerDown = false;

  function handlePointerDown(
    event: PointerEvent & { currentTarget: EventTarget & HTMLButtonElement },
  ): void {
    onpointerdown?.(event);
    ctx?.prepareInteract();
    sawPointerDown = true;
    wasActiveOnPointerDown = Boolean(
      ctx?.allowDeselect() && ctx.currentValue() === value,
    );
  }

  function handlePointerCancel(
    event: PointerEvent & { currentTarget: EventTarget & HTMLButtonElement },
  ): void {
    onpointercancel?.(event);
    sawPointerDown = false;
    wasActiveOnPointerDown = false;
  }

  function handleClick(
    event: MouseEvent & { currentTarget: EventTarget & HTMLButtonElement },
  ): void {
    onclick?.(event);
    if (event.defaultPrevented) return;
    const shouldDeselect = sawPointerDown
      ? wasActiveOnPointerDown
      : Boolean(ctx?.allowDeselect() && ctx.currentValue() === value);
    sawPointerDown = false;
    wasActiveOnPointerDown = false;
    if (shouldDeselect) {
      event.preventDefault();
      ctx?.deselect(value);
    }
  }
</script>

<TabsPrimitive.Trigger
  bind:ref
  {value}
  onpointerdown={handlePointerDown}
  onpointercancel={handlePointerCancel}
  onclick={handleClick}
  data-slot="tabs-trigger"
  class={cn(
    "inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-2 py-1 text-sm font-medium whitespace-nowrap text-foreground transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-background data-[state=active]:shadow-sm dark:text-muted-foreground dark:data-[state=active]:border-input dark:data-[state=active]:bg-input/30 dark:data-[state=active]:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    className,
  )}
  {...restProps}
/>
