<script lang="ts">
  import { Dialog as DialogPrimitive } from "bits-ui";
  import DialogPortal from "./dialog-portal.svelte";
  import type { Snippet } from "svelte";
  import * as Dialog from "./index.js";
  import { cn, type WithoutChildrenOrChild } from "$lib/utils.js";
  import type { ComponentProps } from "svelte";
  import { Button } from "$lib/components/ui/button/index.js";
  import XIcon from "@tabler/icons-svelte/icons/x";

  let {
    ref = $bindable(null),
    class: className,
    portalProps,
    children,
    showCloseButton = true,
    mobileFullscreen = false,
    ...restProps
  }: WithoutChildrenOrChild<DialogPrimitive.ContentProps> & {
    portalProps?: WithoutChildrenOrChild<ComponentProps<typeof DialogPortal>>;
    children: Snippet;
    showCloseButton?: boolean;
    /** 窄屏（< sm）下以全屏二级页呈现，桌面端保持居中模态窗 */
    mobileFullscreen?: boolean;
  } = $props();
</script>

<!-- 开关动画（缩放 + 淡入淡出）统一在 app.css 的 [data-slot="dialog-content"] 里，
     这里不再挂任何动画类：加在组件上的那份会和全局那份打架，而且每加一个弹窗就要抄一遍。 -->
<DialogPortal {...portalProps}>
  <Dialog.Overlay />
  <DialogPrimitive.Content
    bind:ref
    data-slot="dialog-content"
    data-mobile-fullscreen={mobileFullscreen ? "" : undefined}
    class={cn(
      "fixed z-(--z-dialog) grid w-full gap-4 bg-popover text-sm text-popover-foreground ring-foreground/10 outline-none",
      mobileFullscreen
        ? "inset-0 h-dvh max-h-none max-w-none rounded-none ring-0 max-sm:pt-[env(safe-area-inset-top)] max-sm:pb-[env(safe-area-inset-bottom)] sm:inset-auto sm:top-1/2 sm:left-1/2 sm:h-auto sm:max-w-sm sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:p-4 sm:ring-1"
        : "top-1/2 left-1/2 max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl p-4 ring-1 sm:max-w-sm",
      className,
    )}
    {...restProps}
  >
    {@render children?.()}
    {#if showCloseButton}
      <DialogPrimitive.Close data-slot="dialog-close">
        {#snippet child({ props })}
          <Button
            variant="ghost"
            class={cn(
              "absolute right-2",
              mobileFullscreen
                ? "top-[calc(0.5rem+env(safe-area-inset-top))] sm:top-2"
                : "top-2",
            )}
            size="icon-sm"
            {...props}
          >
            <XIcon />
            <span class="sr-only">Close</span>
          </Button>
        {/snippet}
      </DialogPrimitive.Close>
    {/if}
  </DialogPrimitive.Content>
</DialogPortal>
