<script lang="ts">
  import { onDestroy } from "svelte";
  import { fly } from "svelte/transition";
  import { EASE_OUT } from "@/config/motion";
  import { prefersReducedMotion } from "$lib/utils";
  import IconHighlight from "@tabler/icons-svelte/icons/highlight";
  import IconHighlightOff from "@tabler/icons-svelte/icons/highlight-off";

  export type HighlightPopoverState =
    | { kind: "closed" }
    | {
        kind: "create";
        target: string;
        start: number;
        end: number;
        text: string;
        x: number;
        y: number;
        placement: "top" | "bottom";
      }
    | {
        kind: "remove";
        highlightId: string;
        x: number;
        y: number;
        placement: "top" | "bottom";
      };

  interface Props {
    /** 监听划词选区的容器（题目卡片根元素） */
    container: HTMLElement | null;
    /** 外部点击已有勾画时触发的移除浮层状态 */
    removeTarget?: { highlightId: string; rect: DOMRect } | null;
    onAddHighlight: (
      target: string,
      start: number,
      end: number,
      text: string,
    ) => void;
    onRemoveHighlight: (highlightId: string) => void;
    onClearRemoveTarget?: () => void;
  }

  let {
    container,
    removeTarget = null,
    onAddHighlight,
    onRemoveHighlight,
    onClearRemoveTarget,
  }: Props = $props();

  let popoverEl = $state<HTMLDivElement | null>(null);
  let popover = $state<HighlightPopoverState>({ kind: "closed" });

  const POPOVER_HALF_WIDTH = 64;
  const POPOVER_OFFSET_Y = 8;
  const VIEWPORT_PADDING = 12;

  function computeAnchor(rect: DOMRect): {
    x: number;
    y: number;
    placement: "top" | "bottom";
  } {
    const rawX = rect.left + rect.width / 2;
    const x = Math.max(
      VIEWPORT_PADDING + POPOVER_HALF_WIDTH,
      Math.min(window.innerWidth - VIEWPORT_PADDING - POPOVER_HALF_WIDTH, rawX),
    );
    const showAbove = rect.top > 56;
    return {
      x,
      y: showAbove
        ? rect.top - POPOVER_OFFSET_Y
        : rect.bottom + POPOVER_OFFSET_Y,
      placement: showAbove ? "top" : "bottom",
    };
  }

  function findHighlightTargetEl(node: Node | null): HTMLElement | null {
    let cur: Node | null = node;
    while (cur) {
      if (
        cur instanceof HTMLElement &&
        cur.hasAttribute("data-highlight-target")
      ) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  function close(): void {
    popover = { kind: "closed" };
    onClearRemoveTarget?.();
  }

  function readSelection(): void {
    if (!container) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      if (popover.kind === "create") {
        popover = { kind: "closed" };
      }
      return;
    }

    const text = sel.toString().trim();
    if (!text) return;

    const range = sel.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) return;

    const startTarget = findHighlightTargetEl(range.startContainer);
    const endTarget = findHighlightTargetEl(range.endContainer);
    if (!startTarget || !endTarget || startTarget !== endTarget) return;

    const target = startTarget.dataset.highlightTarget;
    if (!target) return;

    // 计算相对目标容器的字符偏移
    const preRange = document.createRange();
    preRange.selectNodeContents(startTarget);
    preRange.setEnd(range.startContainer, range.startOffset);
    const rawBefore = preRange.toString();
    const rawSelected = range.toString();
    const leadingTrim = rawSelected.length - rawSelected.trimStart().length;
    const start = rawBefore.length + leadingTrim;
    const end = start + text.length;

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    onClearRemoveTarget?.();
    const anchor = computeAnchor(rect);
    popover = {
      kind: "create",
      target,
      start,
      end,
      text,
      ...anchor,
    };
  }

  $effect(() => {
    if (!removeTarget) {
      if (popover.kind === "remove") {
        popover = { kind: "closed" };
      }
      return;
    }
    const anchor = computeAnchor(removeTarget.rect);
    popover = {
      kind: "remove",
      highlightId: removeTarget.highlightId,
      ...anchor,
    };
  });

  function handlePointerUp(): void {
    // 延迟一帧，等待浏览器完成选区更新
    requestAnimationFrame(() => readSelection());
  }

  function handleKeyUp(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      close();
      return;
    }
    if (event.shiftKey) {
      requestAnimationFrame(() => readSelection());
    }
  }

  function handlePointerDown(event: PointerEvent): void {
    const target = event.target as Node | null;
    if (popoverEl && target && popoverEl.contains(target)) return;
    if (
      target instanceof HTMLElement &&
      target.closest("[data-highlight-id]")
    ) {
      return;
    }
    if (popover.kind !== "closed") {
      close();
    }
  }

  $effect(() => {
    if (!container) return;
    container.addEventListener("pointerup", handlePointerUp);
    document.addEventListener("keyup", handleKeyUp);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      container.removeEventListener("pointerup", handlePointerUp);
      document.removeEventListener("keyup", handleKeyUp);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  });

  onDestroy(() => {
    popover = { kind: "closed" };
  });

  function commitAdd(): void {
    if (popover.kind !== "create") return;
    onAddHighlight(popover.target, popover.start, popover.end, popover.text);
    window.getSelection()?.removeAllRanges();
    popover = { kind: "closed" };
  }

  function commitRemove(): void {
    if (popover.kind !== "remove") return;
    onRemoveHighlight(popover.highlightId);
    close();
  }

  const transitionMs = $derived(prefersReducedMotion ? 0 : 120);
</script>

{#if popover.kind !== "closed"}
  <div
    bind:this={popoverEl}
    role="toolbar"
    aria-label="文字勾画操作"
    in:fly={{
      y: popover.placement === "top" ? 4 : -4,
      duration: transitionMs,
      easing: EASE_OUT,
    }}
    out:fly={{
      y: popover.placement === "top" ? 2 : -2,
      duration: transitionMs,
      easing: EASE_OUT,
    }}
    class="fixed z-(--z-tooltip) flex items-center gap-1 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md"
    style={`left: ${popover.x}px; top: ${popover.y}px; transform: translate(-50%, ${popover.placement === "top" ? "-100%" : "0"});`}
  >
    {#if popover.kind === "create"}
      <button
        type="button"
        class="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap text-foreground transition-colors hover:bg-warning/18"
        onmousedown={(e) => e.preventDefault()}
        onclick={commitAdd}
      >
        <IconHighlight size={14} stroke={1.75} class="text-warning" />
        勾画
      </button>
    {:else}
      <button
        type="button"
        class="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap text-destructive transition-colors hover:bg-destructive/12"
        onmousedown={(e) => e.preventDefault()}
        onclick={commitRemove}
      >
        <IconHighlightOff size={14} stroke={1.75} />
        取消勾画
      </button>
    {/if}
  </div>
{/if}
