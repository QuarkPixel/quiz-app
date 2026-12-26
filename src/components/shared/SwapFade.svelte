<script lang="ts">
    import type { Snippet } from "svelte";
    import { SWAP_MS } from "@/config";
    import { cn, prefersReducedMotion } from "$lib/utils";
    import {
        applyOutroStyles,
        clearOutroStyles,
        swap,
    } from "$lib/transitions/swap";

    /**
     * 「同一块位置换内容」的容器：缩放 + 淡入淡出。
     *
     * `seq` 一变，`{#key}` 就换一份内容：旧的一份带着 `out` 过渡留在 DOM 里淡出，
     * 新的一份带 `in` 过渡淡入——两段同时跑，所以是交叉淡化，不是「先清空再填上」。
     * 旧的那层由 `swapOut` 挪出文档流，所以容器高度立刻是新内容的高度，不会抖。
     *
     * 三处用法，同一个组件、同一个时长（`SWAP_MS`）、同一个观感：
     *   - 换题
     *   - 换题库 / 记忆模式进出学习·复习
     */
    interface Props {
        /** 换内容的标识：值变了就播一次过渡 */
        seq: unknown;
        /** 时长（毫秒），默认 `SWAP_MS` */
        duration?: number;
        /** 根元素的附加类（要撑满高度时传 `flex min-h-0 flex-1 flex-col`） */
        class?: string;
        /** 每一层自己的附加类（同上） */
        itemClass?: string;
        children: Snippet;
    }

    let {
        seq,
        duration = SWAP_MS,
        class: className,
        itemClass,
        children,
    }: Props = $props();

    const ms = $derived(prefersReducedMotion ? 0 : duration);

    let container = $state<HTMLDivElement | null>(null);
    const layerSeq = new WeakMap<Element, unknown>();

    /**
     * 以 `seq` 作为单一真相来源，在每次切屏的同一轮 flush 内同步维护每层的
     * 退场定位样式与 `data-swap-leaving` 属性：
     *   - Svelte 5 的 `TransitionManager` 会缓存 `current_options`，快速
     *     `A → B → A → B` 时不会再次调用过渡工厂函数，且 `outrostart` 晚于
     *     0ms 占位动画一帧才触发；
     *   - 由 `bind:this` 写入 `layerSeq`（render 阶段）+ 此 `$effect`（同次
     *     flush、绘制前）统一收口，保证任何频次的切屏都不丢退场定位，也不出现
     *     新旧两层挤在同一帧的文档流里。
     */
    $effect(() => {
        const current = seq;
        const root = container;
        if (!root) return;
        for (const child of root.children) {
            if (Object.is(layerSeq.get(child), current)) {
                clearOutroStyles(child);
            } else {
                applyOutroStyles(child);
            }
        }
    });
</script>

<div bind:this={container} class={cn("relative", className)}>
    {#key seq}
        <div
            bind:this={
                () => undefined,
                (node) => {
                    if (node) layerSeq.set(node, seq);
                }
            }
            class={cn(itemClass)}
            transition:swap={{ duration: ms }}
        >
            {@render children()}
        </div>
    {/key}
</div>
