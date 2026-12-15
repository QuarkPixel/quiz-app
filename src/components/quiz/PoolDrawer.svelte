<script lang="ts">
    import * as Drawer from "$lib/components/ui/drawer";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import PoolPanel from "./PoolPanel.svelte";

    /**
     * 窄版面的活动池：底部抽屉。
     *
     * 为什么不再「折进滚动区」：以前窄屏是把池子塞在作答区下面、用 `max-height`
     * 展开收起。那条路要量内容高度才能做动画（`ResizeObserver` → `max-height`），
     * 而池子本来就是个「临时看一眼」的东西——它应该浮在内容之上，不该把题干挤走，
     * 也不该为了它多维护一份高度测量。抽屉天生就是这个语义：从底下推上来，
     * 下滑 / 点遮罩就收回去，下面的答题状态一点不动。
     *
     * 窄屏抽屉是纯瞬态模态层，由 `QuizView` 局部状态控制（与宽屏持久化的 `ui.showPool` 解耦）。
     */
    interface Props {
        open?: boolean;
        /** 抽屉自身关闭（下滑 / 点遮罩 / Esc）时同步回调用方 */
        onOpenChange?: (open: boolean) => void;
    }

    let { open = false, onOpenChange }: Props = $props();
</script>

<Drawer.Root {open} {onOpenChange}>
    <!--
        `z-(--z-drawer)`：要盖住底部工具栏与内容，但低于 Toast。
        `max-h-[85vh]` 比默认的 80vh 稍高一点——池子常常有十几条，能多露一行是一行。
    -->
    <Drawer.Content
        class="z-(--z-drawer) max-h-[85vh] pb-[env(safe-area-inset-bottom)]"
    >
        <Drawer.Header class="border-b px-5 py-3.5 text-start">
            <Drawer.Title class="text-base font-semibold">
                活动题目池
            </Drawer.Title>
        </Drawer.Header>

        <!-- 抽屉自己的滚动区：`min-h-0` 不能省，否则 flex 子项会把高度顶回去 -->
        <ScrollFade class="min-h-0 flex-1" viewportClass="px-3">
            <PoolPanel />
        </ScrollFade>
    </Drawer.Content>
</Drawer.Root>
