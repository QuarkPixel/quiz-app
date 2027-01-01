<script lang="ts">
  import { onDestroy, untrack, type Snippet } from "svelte";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import type { ButtonSize, ButtonVariant } from "$lib/components/ui/button";
  import { EASE_EMPHASIZED_CSS } from "@/config/motion";
  import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
  import { createConfirmAction } from "$lib/hooks/createConfirmAction.svelte";
  import { cn, prefersReducedMotion, type WithElementRef } from "$lib/utils";

  /** 宽度过渡时长（毫秒，缓动复用 `EASE_EMPHASIZED_CSS`）。 */
  const WIDTH_ANIM_DURATION_MS = 200;

  type RenderProps = {
    confirming: boolean;
  };

  type Props = WithElementRef<
    Omit<HTMLButtonAttributes, "children">,
    HTMLButtonElement
  > & {
    onConfirm: () => void;
    confirmClass?: string;
    confirmStyle?: string;
    idleLabel?: string;
    confirmLabel?: string;
    /** 传 `null` 可显式关闭原生 `title`（例如外层已挂自定义 `<Tooltip>`），不影响 `aria-label` 回退。 */
    idleTitle?: string | null;
    confirmTitle?: string | null;
    idleAriaLabel?: string;
    confirmAriaLabel?: string;
    variant?: ButtonVariant;
    size?: ButtonSize;
    unstyled?: boolean;
    children?: Snippet<[RenderProps]>;
  };

  let {
    class: className,
    style,
    ref = $bindable<HTMLButtonElement | null>(null),
    onConfirm,
    confirmClass,
    confirmStyle,
    idleLabel,
    confirmLabel,
    idleTitle = idleLabel,
    confirmTitle = confirmLabel,
    idleAriaLabel = (idleTitle || undefined) ?? idleLabel,
    confirmAriaLabel = (confirmTitle || undefined) ?? confirmLabel,
    variant = "default",
    size = "default",
    unstyled = false,
    children,
    type = "button",
    onclick: externalOnclick,
    ...restProps
  }: Props = $props();

  const action = createConfirmAction(() => onConfirm());

  let prevConfirming = untrack(() => action.confirming);
  let pendingFromWidth: number | null = null;
  let widthAnim: Animation | null = null;

  function stopWidthAnim(): void {
    widthAnim?.cancel();
    widthAnim = null;
  }

  $effect.pre(() => {
    const next = action.confirming;
    if (next === prevConfirming) return;
    prevConfirming = next;

    const el = ref;
    if (!el || prefersReducedMotion || typeof el.animate !== "function") {
      stopWidthAnim();
      pendingFromWidth = null;
      return;
    }

    // 在 DOM 更新及取消上一轮动画前读取当前视觉宽度，连续切换或超时回退可无缝衔接。
    const fromWidth = el.getBoundingClientRect().width;
    stopWidthAnim();
    pendingFromWidth = fromWidth > 0 ? fromWidth : null;
  });

  $effect(() => {
    void action.confirming;
    const fromWidth = pendingFromWidth;
    pendingFromWidth = null;
    if (fromWidth === null) return;

    const el = ref;
    if (!el || typeof el.animate !== "function") return;

    const toWidth = el.getBoundingClientRect().width;
    if (toWidth <= 0 || Math.abs(toWidth - fromWidth) < 0.5) return;

    // 动画期间使用 `overflow: clip` 裁切文字而不裁切 box-shadow 焦点环 / ring-*。
    const anim = el.animate(
      [
        { width: `${fromWidth}px`, overflow: "clip" },
        { width: `${toWidth}px`, overflow: "clip" },
      ],
      {
        duration: WIDTH_ANIM_DURATION_MS,
        easing: EASE_EMPHASIZED_CSS,
      },
    );
    widthAnim = anim;
    anim.onfinish = () => {
      if (widthAnim === anim) widthAnim = null;
    };
    anim.oncancel = () => {
      if (widthAnim === anim) widthAnim = null;
    };
  });

  onDestroy(() => {
    stopWidthAnim();
    action.reset();
  });

  const resolvedClass = $derived(
    cn(className, action.confirming && confirmClass),
  );
  const resolvedStyle = $derived(
    action.confirming ? (confirmStyle ?? style) : style,
  );
  const resolvedTitle = $derived.by(() => {
    const raw = action.confirming ? confirmTitle : idleTitle;
    return raw && raw.length > 0 ? raw : undefined;
  });
  const resolvedAriaLabel = $derived(
    action.confirming ? confirmAriaLabel : idleAriaLabel,
  );

  export function reset(): void {
    action.reset();
  }
</script>

<PointerBlurButton
  bind:ref
  data-slot="confirm-action-button"
  {...restProps}
  {variant}
  {size}
  {unstyled}
  class={resolvedClass}
  style={resolvedStyle}
  {type}
  title={resolvedTitle}
  aria-label={resolvedAriaLabel}
  onclick={(event) => {
    externalOnclick?.(event);
    action.trigger();
  }}
>
  {#if children}
    {@render children({ confirming: action.confirming })}
  {:else}
    {action.confirming ? confirmLabel : idleLabel}
  {/if}
</PointerBlurButton>
