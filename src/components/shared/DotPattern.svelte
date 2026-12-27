<script lang="ts">
    import { cn } from "$lib/utils";

    export type DotPatternCorner =
        | "top-left"
        | "top-right"
        | "bottom-left"
        | "bottom-right";

    const CORNER_ORIGIN: Record<DotPatternCorner, string> = {
        "top-left": "0% 0%",
        "top-right": "100% 0%",
        "bottom-left": "0% 100%",
        "bottom-right": "100% 100%",
    };

    /**
     * 公共交错点阵背景层：只封装几何形状与微浮雕双层渐变，颜色通过 `currentColor`
     * 由调用方按所处表面自由指定。
     *
     * 支持两种展现形态：
     * - `variant="full"`（默认）：整片平铺，适合横幅等完整纹理背景。
     * - `variant="corner"`：铺满宿主尺寸并以 `radial-gradient` 从指定角落向外羽化消隐。
     *
     * 宿主容器需提供 `relative`（若放 `-z-*` 则加 `isolate`）与圆角裁切。
     */
    interface Props {
        /** 单个平铺单元边长（px），默认 10（与原关于页点阵尺寸一致） */
        size?: number;
        /** 展现形态：整片平铺或角落羽化 */
        variant?: "full" | "corner";
        /** `variant="corner"` 时的锚点角落，默认右下角 */
        corner?: DotPatternCorner;
        class?: string;
    }

    let {
        size = 10,
        variant = "full",
        corner = "bottom-right",
        class: className,
    }: Props = $props();

    const half = $derived(size / 2);
    const maskImage = $derived(
        variant === "corner"
            ? `radial-gradient(ellipse 100% 100% at ${CORNER_ORIGIN[corner]}, black 20%, transparent 100%)`
            : undefined,
    );
</script>

<div
    aria-hidden="true"
    class={cn(
        "dot-pattern pointer-events-none absolute inset-0",
        className,
    )}
    style:--dot-size="{size}px"
    style:--dot-half="{half}px"
    style:mask-image={maskImage}
></div>

<style>
    .dot-pattern {
        contain: strict;
        --dot-soft: color-mix(in oklch, currentColor 20%, transparent);
        background-image:
            radial-gradient(currentColor 15%, transparent 16%),
            radial-gradient(currentColor 15%, transparent 16%),
            radial-gradient(var(--dot-soft) 15%, transparent 20%),
            radial-gradient(var(--dot-soft) 15%, transparent 20%);
        background-position:
            0 0,
            var(--dot-half) var(--dot-half),
            0 1px,
            var(--dot-half) calc(var(--dot-half) + 1px);
        background-size: var(--dot-size) var(--dot-size);
    }
</style>
