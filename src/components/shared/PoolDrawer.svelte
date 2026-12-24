<script lang="ts">
    import type { Snippet } from "svelte";
    import * as Drawer from "$lib/components/ui/drawer";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";

    /**
     * 窄版面的底部抽屉壳（刷题模式「活动题目池」与记忆模式「本轮题目」共用）。
     *
     * 窄屏抽屉是纯瞬态模态层，由外层视图的局部状态控制（与宽屏持久化的 `ui.showPool` 解耦），
     * 从底部推上来，下滑 / 点遮罩 / Esc 即收起，不挤走题干、也无需 `ResizeObserver` 量高度。
     */
    interface Props {
        open?: boolean;
        /** 抽屉标题（刷题模式默认「活动题目池」，记忆模式传「本轮题目」） */
        title?: string;
        /** 抽屉自身关闭（下滑 / 点遮罩 / Esc）时同步回调用方 */
        onOpenChange?: (open: boolean) => void;
        children: Snippet<[{ viewport: HTMLElement | null }]>;
    }

    let {
        open = false,
        title = "活动题目池",
        onOpenChange,
        children,
    }: Props = $props();

    let viewport = $state<HTMLElement | null>(null);
</script>

<Drawer.Root {open} {onOpenChange}>
    <!--
        `z-(--z-drawer)`：盖住底部工具栏与内容，但低于 Toast。
        `max-h-[85vh]` 比默认的 80vh 稍高一点，列表条目多时能多露一行。
    -->
    <Drawer.Content
        class="z-(--z-drawer) max-h-[85vh] pb-[env(safe-area-inset-bottom)]"
    >
        <Drawer.Header class="border-b px-5 py-3.5 text-start">
            <Drawer.Title class="text-base font-semibold">
                {title}
            </Drawer.Title>
        </Drawer.Header>

        <!-- 抽屉自己的滚动区：`min-h-0` 不能省，否则 flex 子项会把高度顶回去 -->
        <ScrollFade class="min-h-0 flex-1" viewportClass="px-3" bind:viewport>
            {@render children({ viewport })}
        </ScrollFade>
    </Drawer.Content>
</Drawer.Root>
