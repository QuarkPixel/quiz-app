<script module lang="ts">
  import { getContext, setContext } from "svelte";

  const TABS_CTX = Symbol("shadcn-tabs-ctx");

  export interface TabsContext {
    allowDeselect: () => boolean;
    currentValue: () => string;
    prepareInteract: () => void;
    deselect: (tabValue: string) => void;
  }

  export function setTabsContext(ctx: TabsContext): void {
    setContext(TABS_CTX, ctx);
  }

  export function getTabsContext(): TabsContext | null {
    return getContext<TabsContext | null>(TABS_CTX) ?? null;
  }
</script>

<script lang="ts">
  import { Tabs as TabsPrimitive } from "bits-ui";
  import { cn } from "$lib/utils.js";

  let {
    ref = $bindable(null),
    value = $bindable(""),
    allowDeselect = false,
    activationMode,
    onValueChange,
    class: className,
    ...restProps
  }: TabsPrimitive.RootProps & {
    /** 允许再次点击已选中的 Trigger 以取消选中（回到空值 `""`） */
    allowDeselect?: boolean;
  } = $props();

  /**
   * bits-ui 的 `TabsPrimitive.Trigger` 会在用户自定义 `onclick` 之后执行自身的 `#activate()`。
   * 当我们在自定义 `onclick` 里把 `value` 置空以取消选中时，紧随其后的 `#activate()` 会把同一个
   * `tabValue` 重新激活。用同步一次性标记拦截紧接而来的重激活即可彻底避免闪烁与回弹。
   */
  let blockReactivate: string | null = null;

  function handleValueChange(next: string): void {
    if (blockReactivate !== null && next === blockReactivate) {
      blockReactivate = null;
      value = "";
      return;
    }
    blockReactivate = null;
    onValueChange?.(next);
  }

  setTabsContext({
    allowDeselect: () => allowDeselect,
    currentValue: () => value,
    prepareInteract: () => {
      blockReactivate = null;
    },
    deselect: (tabValue: string) => {
      if (value === "") return;
      blockReactivate = tabValue;
      value = "";
      onValueChange?.("");
    },
  });
</script>

<TabsPrimitive.Root
  bind:ref
  bind:value
  activationMode={activationMode ?? (allowDeselect ? "manual" : "automatic")}
  onValueChange={handleValueChange}
  data-slot="tabs"
  class={cn("flex flex-col gap-2", className)}
  {...restProps}
/>
