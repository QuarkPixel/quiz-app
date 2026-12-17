<script lang="ts" module>
    import {
        buttonVariants,
        type ButtonSize,
        type ButtonVariant,
    } from "$lib/components/ui/button";
    import { cn, type WithElementRef } from "$lib/utils";
    import type { HTMLButtonAttributes } from "svelte/elements";

    /**
     * 释放指针点击（鼠标 / 触屏）激活按钮后残留的焦点，避免后续全局快捷键
     * （如 Enter / Space 切题或提交）被仍在焦点上的按钮劫持。
     *
     * 键盘触发的 click（`event.detail === 0`）保持原样，不破坏键盘无障碍导航。
     */
    export function blurPointerActivatedButton(event: MouseEvent): void {
        if (event.detail === 0) return;
        if (event.currentTarget instanceof HTMLElement) {
            event.currentTarget.blur();
        }
    }

    export type PointerBlurButtonProps = WithElementRef<
        HTMLButtonAttributes,
        HTMLButtonElement
    > & {
        variant?: ButtonVariant;
        size?: ButtonSize;
        /** 不套用 shadcn `buttonVariants` 样式，仅保留指针点击失焦行为 */
        unstyled?: boolean;
    };
</script>

<script lang="ts">
    let {
        class: className,
        variant = "default",
        size = "default",
        unstyled = false,
        ref = $bindable<HTMLButtonElement | null>(null),
        type = "button",
        onclick,
        children,
        ...restProps
    }: PointerBlurButtonProps = $props();

    function handleClick(
        event: MouseEvent & { currentTarget: EventTarget & HTMLButtonElement },
    ): void {
        blurPointerActivatedButton(event);
        onclick?.(event);
    }
</script>

<button
    bind:this={ref}
    data-slot={unstyled ? undefined : "button"}
    {...restProps}
    class={unstyled
        ? className
        : cn(buttonVariants({ variant, size }), className)}
    {type}
    onclick={handleClick}
>
    {@render children?.()}
</button>
