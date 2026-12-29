<script lang="ts">
  import * as AlertUI from "$lib/components/ui/alert";
  import { Button } from "$lib/components/ui/button";
  import { cn } from "$lib/utils";
  import IconCheck from "@tabler/icons-svelte/icons/check";
  import IconAlertTriangle from "@tabler/icons-svelte/icons/alert-triangle";
  import IconInfoCircle from "@tabler/icons-svelte/icons/info-circle";
  import { toastStore } from "@/features/toast.svelte";

  // 这里只负责「画」：内容和计时都在 `toastStore` 里，全应用只渲染这一份
  // （挂在 `App.svelte` 根上）。见 `src/features/toast.svelte.ts` 的说明。

  /**
   * 位置：**整个落在 header 下沿以下**，右边缘与 header 的内边距对齐。
   *
   * 以前是 `top-4 right-4`，正好压在右上角的同步指示点上（那颗点也是 header
   * 右侧那一格），于是「点一下同步」的回执会被提示挡掉半个。
   *
   * 数值来自 header 自己：竖向 = 顶部内边距 + 2rem 内容行 + 底部内边距
   * （`AppShell.svelte` 里 `pt-[…+1.25rem] pb-5` / `sm:pt-[…+1.5rem] sm:pb-6`），
   * 两档分别算下来是 4.5rem / 5rem，这里各留 0.75rem 间隙。横向跟 header 的
   * `px-5` / `sm:px-8` 走——提示是 header 的下挂件，跟着它的排版基线才不像
   * 「从右边随手贴上去的」。改 header 的间距时这两处要一起改。
   */
  const POSITION_CLASS =
    "fixed left-5 right-5 top-[calc(env(safe-area-inset-top)+5.25rem)] sm:left-auto sm:right-8 sm:top-[calc(env(safe-area-inset-top)+5.75rem)]";
</script>

<div
  class={cn(
    "pointer-events-none z-(--z-toast) transition-[opacity,translate,scale] will-change-transform motion-reduce:transition-none",
    POSITION_CLASS,
    toastStore.visible
      ? "translate-y-0 opacity-100 duration-500 ease-spring"
      : "-translate-y-3 scale-[0.97] opacity-0 duration-200 ease-emphasized",
  )}
  role="status"
  aria-live="polite"
  onmouseenter={() => toastStore.hold()}
  onmouseleave={() => toastStore.release()}
>
  {#if toastStore.current}
    <AlertUI.Root
      variant={toastStore.current.variant === "destructive"
        ? "destructive"
        : "default"}
      class="pointer-events-auto ml-auto max-w-xs bg-popover shadow-lg ring-1 ring-foreground/10"
    >
      {#if toastStore.current.variant === "success"}
        <IconCheck class="text-success" />
      {:else if toastStore.current.variant === "destructive"}
        <IconAlertTriangle />
      {:else}
        <IconInfoCircle class="text-muted-foreground" />
      {/if}
      <AlertUI.Title>{toastStore.current.title}</AlertUI.Title>
      {#if toastStore.current.description}
        <AlertUI.Description>
          {toastStore.current.description}
        </AlertUI.Description>
      {/if}
      {#if toastStore.current.action}
        {@const action = toastStore.current.action}
        <div class="col-start-2 mt-1.5 flex justify-end">
          <Button
            variant="outline"
            size="xs"
            onclick={() => {
              toastStore.dismiss();
              action.onClick();
            }}
          >
            {action.label}
          </Button>
        </div>
      {/if}
    </AlertUI.Root>
  {/if}
</div>
