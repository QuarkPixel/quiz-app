<script module lang="ts">
    /** 「回到顶部」按钮的出现阈值（像素）：滚过这么多才显示。 */
    export const SCROLL_TOP_THRESHOLD_PX = 256;
</script>

<script lang="ts">
    import type { Snippet } from "svelte";
    import PointerBlurButton from "$lib/components/PointerBlurButton.svelte";
    import { MediaQuery } from "svelte/reactivity";
    import { cn } from "$lib/utils";
    import { COMPACT_LAYOUT_QUERY } from "@/config";
    import IconArrowBigUpLines from "@tabler/icons-svelte/icons/arrow-big-up-lines";
    import ScrollFade from "@/components/shared/ScrollFade.svelte";
    import { ScrollEdges } from "@/lib/scrollEdges.svelte";
    import {
        pinnedToTop,
        readScroll,
        scrollOffset,
    } from "./scrollMetrics";

    /**
     * 答题视图的公共外壳 —— **两个模式共用同一份版面**。
     *
     * 版面分三层，只有中间那层会滚：
     *
     * ```
     * ┌ 顶部固定：header（题型图标 / 题号 / 掌握进度）────────────┐
     * │ ↑ 遮罩                                                   │
     * │ 题目题干 + 答题区            ← 唯一滚动的地方     活动池 │
     * │ ↓ 遮罩                                      （宽屏并排） │
     * ├ 底部固定：actions（提交 / 知道…）─────────────────────────┤
     * ├ 底部固定：progress（进度条）─────────────────────────────┤
     * └ 工具栏：设置 总览 … 活动池 ──────────────────────────────┘
     * ```
     *
     * 为什么要把「题目元信息 / 操作条 / 进度条」从滚动区里拿出来：
     * 以前整块内容一起滚，题干一长，题号、提交按钮、进度条全被滚走——而这三样
     * 恰恰是答题时一直要看的。现在滚动区只剩题干与作答，滚到哪儿都不会丢上下文。
     *
     * 三个设计上的取舍：
     *
     *  1. **遮罩高度是常量**（`MASK_H`）。旧版遮罩要盖住「从工具栏底下滚过去」的
     *     内容，所以得跟着 footer 的高度算；现在滚动区被裁在自己的盒子里，内容
     *     根本到不了 header / footer 底下，遮罩只负责柔化**裁切边**，32px 就够。
     *  2. **活动池只在这一列里出现**（宽版面）。窄版面的池子是另一套摆法——底部
     *     抽屉（`components/shared/PoolDrawer.svelte`），由外层视图按同一个断点
     *     二选一，所以这里根本不会渲染它。以前窄屏是「折进滚动区、`max-height`
     *     展开」，为了那条动画要量内容高度，池子还会把题干顶走；抽屉没有这些问题。
     *     两套摆法读的是同一个状态 `ui.showPool`，不存在两份真相。
     *  3. **底部工具栏不再是浮层**。以前它绝对定位压在滚动区上、还要一条渐变把
     *     底下滚过去的内容糊掉；现在它是正常的 flex 行，内容在它上面就被裁住，
     *     于是「footer 让位」「滚轮转发」这些补丁全都不需要了。
     *
     * 还有一条不在版面上，在**状态**上：滚动那几个字段已经收敛成「一次读数」。
     * 以前 `isScrollable` / `scrollTop` / `atTop` / `atBottom` 各存一份，可它们
     * 全是 `scrollTop` 与 `scrollHeight - clientHeight` 的函数，分开存就等于允许
     * 「内容明显超出容器、却同时贴着顶和底」这种画面存在——只能靠「每次记得
     * 四个一起赋值」保证不出现。现在组件里只留一个 `reading`（见
     * `./scrollMetrics.ts`），其余由纯函数派生，拼错的组合在类型上就写不出来。
     */
    interface Props {
        /** 顶部固定行（题型图标 / 题号 / 掌握进度）。不给就不占高度（首页）。 */
        header?: Snippet;
        /** 底部固定区第一行：提交答案 / 下一题 / 知道·模糊·忘记 … */
        actions?: Snippet;
        /** 底部固定区第二行：进度条 */
        progress?: Snippet;
        /** 活动题目池（只有宽版面有这一列；窄版面由调用方换成抽屉，这里不渲染） */
        aside?: Snippet;
        /** 活动池是否展开（宽版面读它决定列宽） */
        asideOpen?: boolean;
        /** 工具栏左侧（设置 / 总览） */
        left?: Snippet;
        /** 工具栏右侧（活动池开关） */
        right?: Snippet;
        /** 是否在工具栏中间放「回到顶部」按钮 */
        scrollTopButton?: boolean;
        /** 内容列宽档位（默认 `max-w-2xl`，与题干列同宽） */
        columnClass?: string;
        children?: Snippet;
    }

    let {
        header,
        actions,
        progress,
        aside,
        asideOpen = false,
        left,
        right,
        scrollTopButton = false,
        columnClass = "max-w-2xl",
        children,
    }: Props = $props();

    /** 窄版面（口径见 `@/config/layout`）：池子那一列整个不出现 */
    const compact = new MediaQuery(COMPACT_LAYOUT_QUERY);
    /** 宽版面且真的有池子时才有那一列 */
    const asideColumn = $derived(!compact.current && aside !== undefined);

    let scrollViewport: HTMLElement | null = $state(null);

    /**
     * 复用 `<ScrollFade>` 背后的单一 `ScrollEdges` 读数（沿用全局
     * `SCROLL_EDGE_MIN_OVERFLOW_PX` 溢出阈值，避免差几像素就亮起 32px 遮罩），
     * 由 `mask-image` 直接擦淡内容边缘，背景光晕可自然透出。
     */
    const scrollEdges = new ScrollEdges("y", {
        edgeSlackPx: 2,
    });

    const reading = $derived(
        readScroll({
            scrollTop: scrollEdges.pos,
            scrollHeight: scrollEdges.content,
            clientHeight: scrollEdges.viewport,
        }),
    );

    /**
     * 「回到顶部」那段平滑滚动的二态。
     *
     * 它是**位置之外**的一件事：光看 `reading` 分不出「正在往顶滚」和
     * 「用户自己滚到这儿停下」。所以它不派生，只显式记着；只在滚到顶时结束。
     */
    let returning = $state<"idle" | "returning">("idle");

    /** 内容超出容器 → 工具栏中间那颗「回到顶部」才有意义 */
    const scrollable = $derived(reading.kind === "scrollable");

    const scrollTopAble = $derived(
        scrollOffset(reading) > SCROLL_TOP_THRESHOLD_PX && returning === "idle",
    );

    $effect(() => {
        if (pinnedToTop(reading)) {
            returning = "idle";
        }
    });

    // ── 窄版面：活动池不在这里 ──
    // 池子折进滚动区的那一版已经删掉了：窄屏改由外层视图挂底部抽屉
    // （`components/shared/PoolDrawer.svelte`）。这里顺带省掉了那次「量内容高度」
    // 的 `ResizeObserver`——它唯一的用途就是给 `max-height` 过渡喂一个 px 值。

    /** 主列与池子那一列：同一条网格线上做 0px ↔ 280px 的过渡 */
    const columns = $derived.by(() => {
        if (!asideColumn) return "minmax(0, 42rem)";
        return asideOpen
            ? "minmax(0, 42rem) 280px"
            : "minmax(0, 42rem) 0px";
    });

    function scrollToTop(): void {
        returning = "returning";
        scrollViewport?.scrollTo({ top: 0, behavior: "smooth" });
    }

    /**
     * 鼠标停在固定区（操作条 / 进度条 / 工具栏）上时，滚轮事件不会落到滚动容器上。
     * 这里把它转发过去，否则「鼠标压着底部的按钮滚不动」。
     */
    function forwardWheelToScrollViewport(event: WheelEvent): void {
        if (!scrollViewport) return;
        if (event.deltaX === 0 && event.deltaY === 0) return;

        scrollViewport.scrollBy({
            left: event.deltaX,
            top: event.deltaY,
            behavior: "auto",
        });
        event.preventDefault();
    }
</script>

<div
    class="view-shell relative flex min-h-0 flex-1 flex-col"
    data-shell-scrollable={scrollable ? "true" : "false"}
>
    <div class="flex min-h-0 flex-1 flex-col pt-(--app-shell-content-top)">
        <div
            class="session-grid grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] justify-center transition-[grid-template-columns] duration-[450ms] ease-emphasized"
            style:grid-template-columns={columns}
        >
            <section class="session-main flex min-h-0 min-w-0 flex-col">
                <!--
                    中间这一组：题号行 + 题面 + 操作条，**整体居中**。

                    放得下的时候它就是居中的一坨（上下留白均分）——这是主场景，
                    一道题只有几行，贴着顶会显得页面中间空了一大块；
                    放不下的时候，这个 flex 行里的中间那段（`min-h-0` + 可收缩）
                    先被压到剩余高度并开始滚动，上下两行自然贴到边上，于是
                    「波浪线外的固定、波浪线里的滚动」这个退化形态是自动成立的，
                    不需要量高度、也不需要 JS 判断「够不够高」。
                -->
                <div class="flex min-h-0 flex-1 flex-col justify-center">
                    {#if header}
                        <div class="shrink-0 px-4 sm:px-6">
                            <div class={cn("mx-auto w-full", columnClass)}>
                                {@render header()}
                            </div>
                        </div>
                    {/if}

                    <ScrollFade
                        edges={scrollEdges}
                        fadeSize={32}
                        hideScrollbar
                        bind:viewport={scrollViewport}
                        viewportProps={{ "data-main-scroll-viewport": "true" }}
                        contentClass={cn(
                            "mx-auto flex min-h-full w-full flex-col px-4 py-3 sm:px-6",
                            columnClass,
                        )}
                    >
                        {@render children?.()}
                    </ScrollFade>

                    {#if actions}
                        <div
                            class="shrink-0 px-4 pt-2 sm:px-6"
                            onwheel={forwardWheelToScrollViewport}
                        >
                            <div class={cn("mx-auto w-full", columnClass)}>
                                {@render actions()}
                            </div>
                        </div>
                    {/if}
                </div>

                {#if progress}
                    <div
                        class="shrink-0 px-4 sm:px-6"
                        onwheel={forwardWheelToScrollViewport}
                    >
                        <div class={cn("mx-auto w-full", columnClass)}>
                            {@render progress()}
                        </div>
                    </div>
                {/if}
            </section>

            {#if asideColumn}
                <!--
                    活动池那一列。

                    宽度由网格轨道做 0 → 280px 的过渡，内容**靠右钉住**（`ml-auto`）：
                    轨道比内容窄时，内容会溢出到轨道右边——**这里刻意不写
                    `overflow-hidden`**。

                    写了 `overflow-hidden` 的话，轨道从 0 变宽就等于「窗口慢慢变宽」，
                    池子是被一条边一点点擦出来的（`width: 0 → 100%` 的闪现感）。
                    不裁的话池子是一整块在动：轨道变宽把它带着往左走 140px，再叠上
                    这里那 40px 的自身位移和淡入，相对主列也是「从右边推进来」的。

                    溢出到屏幕外的部分由 `#app` 的 `overflow: hidden` 兜住，
                    不会撑出横向滚动条；收起时 `pointer-events: none`，免得那块
                    看不见的区域抢走点击。
                -->
                <aside
                    class="pool-rail flex min-h-0 min-w-0 flex-col"
                    style:transform={asideOpen
                        ? "translateX(0)"
                        : "translateX(40px)"}
                    style:opacity={asideOpen ? 1 : 0}
                    style:pointer-events={asideOpen ? undefined : "none"}
                    aria-hidden={!asideOpen}
                >
                    <!-- 渐变 mask 挂在**内层**这 280px 上，不挂在 aside 上：
                         aside 收起时宽度是 0，`mask-image` 会跟着缩成 0 宽并按
                         `repeat` 平铺出去，过渡中间会出现条纹。内层宽度恒定，
                         mask 就恒定。

                         `flex-1`（不是 `shrink-0`）：主轴是垂直的，`flex-1` 让这层
                         占满 aside 的高度，`PoolPanel` 的 `lg:flex-1` 才拿得到确定的
                         高度、`overflow-y-auto` 才有东西可滚。写 `shrink-0` 的话高度
                         由内容决定，池子会一路撑出可视区——以前靠 aside 的
                         `overflow-hidden` 把溢出裁掉，看起来「不能滚」；现在不裁了，
                         更得靠这条把高度收在列里。 -->
                    <div
                        class="pool-edge-mask ml-auto flex min-h-0 w-[280px] flex-1 flex-col pl-8 pr-6"
                    >
                        {@render aside?.()}
                    </div>
                </aside>
            {/if}
        </div>
    </div>

    <footer
        class="shrink-0 px-5 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-8"
        onwheel={forwardWheelToScrollViewport}
    >
        <div
            class="grid w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center"
        >
            <div class="justify-self-start">
                {@render left?.()}
            </div>

            <div class="justify-self-center">
                {#if scrollTopButton}
                    <PointerBlurButton
                        variant="outline"
                        class={cn(
                            "transition-[opacity,translate,scale] duration-200 ease-emphasized motion-reduce:transition-none min-w-26 rounded-full backdrop-blur-lg",
                            scrollTopAble
                                ? "translate-y-0 opacity-100"
                                : "translate-y-4 opacity-0 pointer-events-none",
                            returning === "returning" &&
                                "scale-120 ease-spring duration-500",
                        )}
                        aria-label="回到顶部"
                        onclick={scrollToTop}
                    >
                        <IconArrowBigUpLines />
                    </PointerBlurButton>
                {/if}
            </div>

            <div class="justify-self-end">
                {@render right?.()}
            </div>
        </div>
    </footer>
</div>

<style>
    /*
     * 池子进出的动效：自身位移 + 淡入淡出，**不做裁剪**。
     *
     * 两段运动叠在一起：
     *   - 轨道变宽（`.session-grid` 的 `grid-template-columns`）把主列让开，
     *     池子被一起带过去 140px（= 280px 的一半，正好是主列让出的距离）；
     *   - 这里再叠 40px 的自身位移 + 0 → 1 的透明度。
     *
     * 只有第一段的话，池子和主列是「焊在一起」平移的，看起来只是页面在动；
     * 补上第二段，池子相对主列也在动，才是「从右边推进来」。
     *
     * **进出用同一条曲线**（`--ease-emphasized`，先快后慢）：一段运动在最后一刻
     * 必须是减速的，否则收尾就是「急刹」。展开落位收得住，收起也一样收得住——
     * 反过来（先慢后快）看着就是慢慢挪、最后猛地冲过去再顿一下。
     */
    .pool-rail {
        transition:
            transform 450ms var(--ease-emphasized),
            opacity 300ms var(--ease-emphasized);
    }

    /* 减弱动效时直接跳到终点（含主列让位那条，它的时长写在 Tailwind 类上） */
    @media (prefers-reduced-motion: reduce) {
        .pool-rail,
        .session-grid {
            transition-duration: 0ms;
        }
    }

    /* 宽版面并排时给活动池左侧加渐变 mask，柔化它与主列的接缝。
       窄版面没有这一列（换成底部抽屉了），所以只在宽断点里挂。
       64rem 这个断点与 `@/config/layout` 的 DESKTOP_BREAKPOINT 是同一个
       （CSS 的 @media 条件里不能引用 CSS 变量，所以只能各写一次）。 */
    @media (min-width: 64rem) {
        .pool-edge-mask {
            -webkit-mask-image: linear-gradient(
                to right,
                transparent 0,
                black 32px,
                black 100%
            );
            mask-image: linear-gradient(
                to right,
                transparent 0,
                black 32px,
                black 100%
            );
        }
    }
</style>
