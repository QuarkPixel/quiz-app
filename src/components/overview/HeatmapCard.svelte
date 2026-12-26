<script lang="ts">
    import {
        OVERVIEW_CELL_CHECK_SIZE,
        OVERVIEW_CELL_DOT_SIZE,
        OVERVIEW_CELL_GAP,
        OVERVIEW_CELL_ROWS,
        OVERVIEW_CELL_SIZE,
        OVERVIEW_CELL_STRIDE,
        OVERVIEW_HEATMAP_BUFFER_COLUMNS,
        OVERVIEW_HEATMAP_HEIGHT,
    } from "./constants";
    import type { HeatmapCell, HeatmapMark } from "@/features/overview/types";
    import { playHeatmapHover, playHeatmapJump } from "@/sound";
    import IconCheck from "@tabler/icons-svelte/icons/check";
    import IconCircleFilled from "@tabler/icons-svelte/icons/circle-filled";
    import { untrack } from "svelte";
    import { fade } from "svelte/transition";
    import { EASE_IN, EASE_OUT } from "@/config/motion";
    import { prefersReducedMotion } from "$lib/utils";
    import OverviewCard from "./OverviewCard.svelte";
    import { useOverviewRail } from "./railContext";

    /**
     * 卡片内的热力图。
     *
     * 卡片壳（底色、标题行、sticky 行为）来自 `OverviewCard`——与三张统计卡
     * 共用同一份；这个文件只管格子。
     *
     * 几条定下来的做法：
     *
     *   1. **列优先**：高度固定 → 每列 `OVERVIEW_CELL_ROWS` 格，列数随题量增长，
     *      于是宽度不固定——正好交给外面那条横向 rail 去滚
     *   2. **按列虚拟化**：只渲染视口附近的列（左右各多 3 列缓冲）。题库上千时
     *      DOM 里也只有几十列，滚动不会卡
     *   3. **一格一个根节点**：没有 `button`、没有内外两层。以前每格是
     *      `<button>` 套一个 `<div>`：① 300 个格子就是 300 个 Tab 停靠点，键盘
     *      用户穿不过去；② 一个 `button` 带一整套 UA 样式与焦点环，纯当色块用
     *      太重。几何全在 `CELL_STYLE` 一条内联样式里，**标记**（点 / 对勾）是
     *      子节点，且只有带标记的格子才有
     *   4. **命中靠坐标，不靠节点**：`pointermove` / `click` 挂在网格上，用
     *      `floor(x / stride)` 算格子。事件从 300 个降到 1 个，而且**那 4px 缝
     *      也是活的**——鼠标落在两个方块中间照样命中最近的那格
     *   5. **调色板变量化**：颜色值去重后挂成网格上的 `--heat-1..N`，格子只写
     *      `background-color: var(--heat-k)`。去重是**每次从数据现算**的，
     *      不假设「只有 1..7 档」——所有档位设置用户都能改，改完立刻生效
     *   6. **hover 只有一块高亮元素**：格子自己不带 `transition` / `hover:`
     *      规则，鼠标进到哪一格就把这一块挪过去（`animate-heat-pop` 弹一下）。
     *      1 个节点跑动画，而不是 300 个节点各挂一条 transition。那块高亮和真格子
     *      **共用同一个 snippet**，所以「底色 + 标记」永远画得一样
     *
     * 首帧只画占位灰块，颜色在下一帧之后才算——打开窗口先看见窗口，热力图
     * 随后「填色」。占位与真格子是同一批节点，只换 class / style，不重建。
     *
     * 标题是 sticky 的：这张卡通常比视口宽，滚到右半边时标题仍贴在视口左边
     * （见 `OverviewCard` 里关于 sticky 两个前提的注释）。
     */
    interface Props {
        title: string;
        /** 格子总数。**必须先于 `cells` 知道**，占位宽度靠它算 */
        count: number;
        /**
         * 格子数据。传函数而不是数组：打开窗口的第一帧不需要为每道题查一遍进度，
         * 等 `ready` 之后才算（见下面的 `ready`）。
         */
        cells: () => HeatmapCell[];
        onJump?: (id: string) => void;
    }

    let { title, count, cells, onJump }: Props = $props();

    const rail = useOverviewRail();

    /** happy-dom / 极端窄容器下 clientWidth 会是 0，给一个兜底宽度 */
    const FALLBACK_VIEWPORT = 640;

    const columns = $derived(Math.max(1, Math.ceil(count / OVERVIEW_CELL_ROWS)));
    /** 每列就是一个 `OVERVIEW_CELL_STRIDE` 宽的格子（留白是格子的外边距），列间没有额外间距 */
    const gridWidth = $derived(columns * OVERVIEW_CELL_STRIDE);

    /**
     * 一个格子的几何：`size` 见方 + 四周各半个 `gap` 的外边距（凑成 stride）。
     *
     * 走内联而不是 Tailwind 的 `size-3 m-0.5`：这几个数必须和 `./constants.ts`
     * 一起变，写死在类名里就会悄悄对不上。
     */
    const CELL_STYLE =
        `width: ${OVERVIEW_CELL_SIZE}px; height: ${OVERVIEW_CELL_SIZE}px;` +
        ` margin: ${OVERVIEW_CELL_GAP / 2}px; border-radius: 3px;`;

    /**
     * 中性灰：还没有进度的那种格子（未学习）。
     *
     * 以前是 `bg-foreground/15`（半透明，跟卡片底色混）；现在要跟「点 / 对勾」的
     * 颜色分开算，所以收成一个**不透明**的颜色值挂在网格上——格底和 hover 高亮
     * 引用同一个 `var(--heat-neutral)`，两处永远是同一个灰。
     */
    const NEUTRAL = "color-mix(in oklab, var(--foreground) 15%, var(--card))";

    /**
     * 「挖」出来的那种墨：背景色 + 一个透明度。**点（「该动手了」）与对勾共用这一个值**，
     * 想调深浅、调透明度只改这里，两处一起变。
     *
     * 透明度写成颜色里的 alpha（而不是图标上的 `opacity-*`）：要是两处一处用
     * class、一处用颜色，调起来就得记两个地方；现在标记的颜色永远是一个
     * `color: …`，形状之外只有一个变量。
     *
     * `color-mix` 用的是预乘 alpha，和「背景色乘一个不透明度」是同一个结果，
     * 不会因为跟透明黑混而发灰。
     */
    const CUTOUT = "color-mix(in oklab, var(--background) 40%, transparent)";

    /**
     * 是否已经过了首帧。打开窗口 → 先画占位 → 下一帧之后才开始算颜色。
     * 依赖 `requestAnimationFrame` 的两次嵌套（第一次是本次渲染，第二次是绘制完）。
     */
    let ready = $state(false);
    $effect(() => {
        let cancelled = false;
        let second = 0;
        const first = requestAnimationFrame(() => {
            second = requestAnimationFrame(() => {
                if (!cancelled) ready = true;
            });
        });
        return () => {
            cancelled = true;
            cancelAnimationFrame(first);
            cancelAnimationFrame(second);
        };
    });

    const allCells = $derived<HeatmapCell[]>(ready ? cells() : []);

    /**
     * 这一格用到的所有真色值（底色 + 掌握度色的点）。
     *
     * 纯色格子（`className`）返回空：它走 Tailwind 类，不需要调色板。
     * 「挖」那种墨也不进来：它是网格上唯一的 `--heat-cutout`，不按格子现算。
     */
    function cellColors(cell: HeatmapCell): string[] {
        const colors: string[] = [];
        if (cell.paint && "color" in cell.paint) colors.push(cell.paint.color);
        const ink = cell.mark?.ink;
        if (ink?.tone === "accent") colors.push(ink.color);
        return colors;
    }

    /**
     * 调色板：把 `cells()` 给出的颜色值去重，编号成 `--heat-1..N`。
     *
     * **每次从数据现算**，不假设档位数：记忆模式的档位来自 `graduateLevel`、
     * 刷题模式来自连对目标，用户随时能改，改完 `cells()` 返回新的颜色，这里就
     * 跟着换一组变量。
     *
     * 实际档位数很少（就是「还需答对几次」那几档），所以通常是 5~10 个变量；
     * 而格子上写的是 `var(--heat-3)` 这样二十来个字符的引用，不再是每格一条
     * 几十个字符的 `color-mix(...)`。
     */
    const palette = $derived.by(() => {
        const index = new Map<string, number>();
        const declarations: string[] = [];
        for (const cell of allCells) {
            for (const color of cellColors(cell)) {
                if (index.has(color)) continue;
                index.set(color, declarations.length + 1);
                declarations.push(`--heat-${declarations.length + 1}: ${color};`);
            }
        }
        return { index, style: declarations.join(" ") };
    });

    /** 某个颜色对应的调色板变量 */
    function heatVar(color: string): string {
        return `var(--heat-${palette.index.get(color) ?? 1})`;
    }

    /**
     * 标记用什么颜色：两种墨在这里收口成同一个返回值。
     *
     * 于是点和对勾在模板里都只写 `style="color: {markInk(...)}"`——想调「挖」
     * 那种墨的深浅 / 透明度，改 `CUTOUT` 一处就够了，不用管标记是什么形状。
     */
    function markInk(mark: HeatmapMark): string {
        return mark.ink.tone === "cutout"
            ? "var(--heat-cutout)"
            : heatVar(mark.ink.color);
    }

    // ── 底色 + 标记 ──────────────────────────────────────────────────────
    //
    // 只有两个轴，口径在 `features/overview/types.ts` 里定义，这里只负责把它们
    // 翻成 class / style。**不要**在这里再按「状态」判断该长什么样——那是两个
    // 模式的 overview.ts 的事，组件只认「底色」与「标记」。

    /** 外层方块的 class：只有「纯色底」会带来一个 Tailwind 类 */
    function cellClass(cell: HeatmapCell | null): string {
        if (!cell) return "bg-foreground/8"; // 占位
        if (!cell.paint) return "";
        return "className" in cell.paint ? cell.paint.className : "";
    }

    /** 外层方块的 style：几何 + 底色（纯色格子这里不加东西，class 已经给了） */
    function cellStyle(cell: HeatmapCell | null): string {
        if (!cell) return CELL_STYLE;
        if (!cell.paint) {
            return `${CELL_STYLE} background-color: var(--heat-neutral);`;
        }
        if ("color" in cell.paint) {
            return `${CELL_STYLE} background-color: ${heatVar(cell.paint.color)};`;
        }
        return CELL_STYLE;
    }

    // ── 横向虚拟化 ───────────────────────────────────────────────────────
    let gridEl = $state<HTMLDivElement | null>(null);
    let firstColumn = $state(0);
    let lastColumn = $state(-1);

    /**
     * 视口里该渲染哪几列。
     *
     * 坐标直接取「格子在滚动容器视口里的 x」：`gridRect.left - railRect.left`，
     * 它已经把滚动量算进去了，不需要再自己减 `scrollLeft`。
     * 依赖里显式读 `rail.pos / rail.viewport`，是为了让滚动与尺寸变化触发重算。
     */
    $effect(() => {
        const total = columns;
        const grid = gridEl;
        const scrolled = rail ? rail.pos : 0;
        const viewportWidth = rail ? rail.viewport : 0;
        if (!grid) return;

        // 没有 rail（组件单测 / 独立使用）：不虚拟化，全渲染
        if (!rail || !rail.el) {
            if (untrack(() => firstColumn) !== 0) firstColumn = 0;
            if (untrack(() => lastColumn) !== total - 1) {
                lastColumn = total - 1;
            }
            return;
        }
        void scrolled;

        const gridLeft =
            grid.getBoundingClientRect().left -
            rail.el.getBoundingClientRect().left;
        const width = viewportWidth || FALLBACK_VIEWPORT;
        const buffer = OVERVIEW_HEATMAP_BUFFER_COLUMNS * OVERVIEW_CELL_STRIDE;

        const first = Math.max(
            0,
            Math.floor((-gridLeft - buffer) / OVERVIEW_CELL_STRIDE),
        );
        const last = Math.min(
            total - 1,
            Math.ceil((width - gridLeft + buffer) / OVERVIEW_CELL_STRIDE),
        );

        if (untrack(() => firstColumn) !== first) firstColumn = first;
        if (untrack(() => lastColumn) !== last) lastColumn = last;
    });

    interface VisibleColumn {
        index: number;
        /** `null` = 还没算颜色（占位方块） */
        items: Array<HeatmapCell | null>;
    }

    const visibleColumns = $derived.by<VisibleColumn[]>(() => {
        const result: VisibleColumn[] = [];
        if (lastColumn < firstColumn) return result;

        for (let column = firstColumn; column <= lastColumn; column++) {
            const start = column * OVERVIEW_CELL_ROWS;
            const items: Array<HeatmapCell | null> = [];
            for (
                let row = 0;
                row < OVERVIEW_CELL_ROWS && start + row < count;
                row++
            ) {
                items.push(ready ? (allCells[start + row] ?? null) : null);
            }
            result.push({ index: column, items });
        }
        return result;
    });

    // ── 命中、hover 高亮、tooltip ─────────────────────────────────────────
    interface Hovered {
        column: number;
        row: number;
        cell: HeatmapCell;
        /**
         * tooltip 的视口坐标（`getBoundingClientRect` 口径），**格子正上方**
         * 而不是鼠标位置——鼠标在格子里怎么晃，黑框都钉在同一处。
         */
        x: number;
        y: number;
    }

    let hovered = $state<Hovered | null>(null);

    /**
     * 鼠标 / 点击落在哪一格。
     *
     * 整片网格是一个事件源，格子位置靠坐标反推：`floor(offset / stride)`。
     * 好处是缝里也能命中（每格的可视方块只有 12px，步长 16px），而且不用给
     * 300 个格子各挂一个监听器。越界（网格右侧、某列最后几格之外）返回 `null`。
     */
    function cellAt(event: MouseEvent): Hovered | null {
        const grid = gridEl;
        if (!grid) return null;

        const rect = grid.getBoundingClientRect();
        // 外层 `.overview-rail-motion` 在滚动时会缩放整个看板；用实际渲染尺寸与
        // 逻辑尺寸的比值把指针偏移与 tooltip 视口坐标对齐到当前缩放倍率。
        // happy-dom 未布局时 rect.width / height 为 0，此时回退到 1。
        const scaleX =
            rect.width > 0 && gridWidth > 0 ? rect.width / gridWidth : 1;
        const scaleY =
            rect.height > 0 && OVERVIEW_HEATMAP_HEIGHT > 0
                ? rect.height / OVERVIEW_HEATMAP_HEIGHT
                : 1;
        const column = Math.floor(
            (event.clientX - rect.left) / (OVERVIEW_CELL_STRIDE * scaleX),
        );
        const row = Math.floor(
            (event.clientY - rect.top) / (OVERVIEW_CELL_STRIDE * scaleY),
        );
        if (column < 0 || column >= columns) return null;
        if (row < 0 || row >= OVERVIEW_CELL_ROWS) return null;

        const index = column * OVERVIEW_CELL_ROWS + row;
        if (index >= count) return null;
        const cell = allCells[index];
        if (!cell) return null; // 颜色还没算出来（占位阶段）

        return {
            column,
            row,
            cell,
            x:
                rect.left +
                (column * OVERVIEW_CELL_STRIDE + OVERVIEW_CELL_STRIDE / 2) *
                    scaleX,
            y: rect.top + row * OVERVIEW_CELL_STRIDE * scaleY - 6,
        };
    }

    function onPointerMove(event: PointerEvent): void {
        if (event.pointerType === "touch") return; // 触摸没有 hover，别在滑动时乱闪

        const next = cellAt(event);
        if (!next) {
            if (hovered) hovered = null;
            return;
        }
        // 还在同一格：不写 state，免得每个 pointermove 都触发一次渲染
        const current = hovered;
        if (current && current.column === next.column && current.row === next.row) {
            return;
        }
        hovered = next;
        // 换格才响：同一格里怎么晃都不重复。按住鼠标拖动（滚 rail / 准备点击）
        // 时不出声——那不是「浏览」，而且松手还会再触发一次 click。
        if (event.buttons === 0) {
            playHeatmapHover();
        }
    }

    function onPointerLeave(): void {
        hovered = null;
    }

    function onClick(event: MouseEvent): void {
        const hit = cellAt(event);
        // 首页那张热力图没有 onJump（点了不跳），这时不该有一声「跳转」。
        if (!hit || !onJump) return;
        onJump(hit.cell.id);
        playHeatmapJump();
    }

    /**
     * 把 tooltip 挪到 `body` 下。
     *
     * 卡片自己是 `overflow-hidden`，外面的 rail 又是 `overflow-x: auto`——
     * 只要留在原地，tooltip 一超出卡片边界就被裁掉（用户看到的就是「黑框只
     * 在卡片里出现半截」）。挂到 body 上、用 `position: fixed` 定位，两处裁剪
     * 都绕开了；`--z-tooltip` 保证它压在弹窗之上。
     */
    function portal(node: HTMLElement) {
        document.body.appendChild(node);
        return {
            destroy() {
                node.remove();
            },
        };
    }

    /** 横向滚动时旧坐标立刻失效，先收起，免得黑框停在原地 */
    $effect(() => {
        void rail?.pos;
        untrack(() => {
            if (hovered) hovered = null;
        });
    });
</script>

<!--
    一个格子 = 外层方块（底色）+ （可选）标记。真格子和 hover 高亮共用这个
    snippet，所以「底色 + 标记」永远画得一样，改标记只需要改这一处。

    **要换图标 / 调大小 / 调位置，只改下面这一段**（尺寸常量在 `./constants.ts`）：
      - 点：`circle-filled`，字形是盒子的 20/24
      - 对勾：`check`，字形是盒子的 15×10 / 24，落在右下角，笔画要够粗才看得见

    两者的颜色都走 `markInk()`：形状不同、取色路径完全相同（「挖」那种墨是
    `CUTOUT` 一个常量，掌握度色走调色板）。所以调透明度不用两处改。

    图标颜色走 `style="color: …"` 而不是 `fill` 属性：`var()` 在 presentation
    attribute 里不保证会被替换，落到样式属性里交给 `currentColor` 才稳。
-->
{#snippet marks(cell: HeatmapCell)}
    {#if cell.mark?.kind === "dot"}
        <!-- 样式一 / 样式二共用这个点：墨色由数据给（「该动手了」= 挖洞，学习中 = 掌握度色） -->
        <IconCircleFilled
            size={OVERVIEW_CELL_DOT_SIZE}
            class="absolute inset-0 m-auto"
            style="color: {markInk(cell.mark)}"
        />
    {:else if cell.mark?.kind === "check"}
        <!-- 样式三：底色还是这道题原来的颜色，只在右下角盖一个挖出来的小对勾 -->
        <IconCheck
            size={OVERVIEW_CELL_CHECK_SIZE}
            stroke={5}
            class="absolute bottom-0 right-px"
            style="color: {markInk(cell.mark)}"
        />
    {/if}
{/snippet}

<OverviewCard
    title={title}
    class="min-w-44 flex-none"
    contentClass="gap-2"
>
    <!--
        整片网格是**一个**事件源：hover / 点击都按坐标算格子（见 `cellAt`）。
        `role="img"`：对读屏来说这是一张图，不是 300 个控件（以前每格一个
        `<button>`，Tab 要按 300 下才能穿过总览）。代价是格子没有键盘焦点，
        要跳题请用下面的列表——所以下面三个 a11y 提示在这里是**有意为之**。
    -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
        bind:this={gridEl}
        data-slot="overview-heatmap-grid"
        role="img"
        aria-label="{title}，共 {count} 个格子"
        class="relative isolate shrink-0"
        style="width: {gridWidth}px; height: {OVERVIEW_HEATMAP_HEIGHT}px; --heat-neutral: {NEUTRAL}; --heat-cutout: {CUTOUT}; {palette.style}"
        onpointermove={onPointerMove}
        onpointerleave={onPointerLeave}
        onclick={onClick}
    >
        {#each visibleColumns as column (column.index)}
            <!-- 背景衬底下放到列级 `::before` 并置于 `-z-1`（由外层 `isolate` 夹住）：
                 1) 空行不被整块底色遮盖，且比逐格描边少 5× 绘制开销；
                 2) 列本身不建层叠上下文（不设 `z-index` / `contain: layout|paint`），
                    于是所有列的衬底统一画在所有格子之下，后一列的外扩底色不会盖住前一列方块的右缘。 -->
            <div
                data-column={column.index}
                class="absolute top-0 flex flex-col before:pointer-events-none before:absolute before:-inset-[3px] before:-z-1 before:rounded-[7px] before:bg-(--surface-bg) before:content-['']"
                style="left: {column.index * OVERVIEW_CELL_STRIDE}px;"
            >
                {#each column.items as cell, row (row)}
                    <!-- 一格的根节点只有一个：几何在 `CELL_STYLE` 里，底色要么是
                         Tailwind 类（`bg-success` 之类），要么是调色板变量（插值色），
                         要么是中性灰。占位阶段只是把颜色换成一层更淡的灰。 -->
                    <div
                        class="relative {cellClass(cell)}"
                        style={cellStyle(cell)}
                    >
                        {#if cell}{@render marks(cell)}{/if}
                    </div>
                {/each}
            </div>
        {/each}

        <!--
            hover 高亮：**只有这一块**跑动画。`{#key}` 让它在换格子时重新挂载，
            于是每进一格都会重新弹一下（和以前每格自己 `hover:scale-125` 的观感
            一致），但 300 个格子身上不用再挂 `transition` 与 hover 规则。
            几何直接复用 `cellStyle`（含那圈外边距），所以它和真格子一样大、
            落在同一个位置上——改常量时不用管这里第二份。
        -->
        {#if hovered}
            {#key `${hovered.column}:${hovered.row}`}
                <div
                    data-slot="overview-heatmap-hover"
                    class="animate-heat-pop pointer-events-none absolute {cellClass(
                        hovered.cell,
                    )}"
                    style="left: {hovered.column *
                        OVERVIEW_CELL_STRIDE}px; top: {hovered.row *
                        OVERVIEW_CELL_STRIDE}px; {cellStyle(hovered.cell)}"
                >
                    {@render marks(hovered.cell)}
                </div>
            {/key}
        {/if}
    </div>
</OverviewCard>

<!-- tooltip 是卡片的**兄弟**而不是子节点，并且经 `portal` 挂到 body 上：
     留在卡片里会被 `overflow-hidden` 裁掉，留在 rail 里会被 `overflow-x: auto`
     裁掉。`fixed` + 视口坐标 + `--z-tooltip`，两处裁剪都绕开。 -->
{#if hovered}
    <div
        use:portal
        data-slot="overview-heatmap-tooltip"
        in:fade={{
            duration: prefersReducedMotion ? 0 : 120,
            easing: EASE_OUT,
        }}
        out:fade={{
            duration: prefersReducedMotion ? 0 : 100,
            easing: EASE_IN,
        }}
        class="pointer-events-none fixed z-(--z-tooltip) -translate-x-1/2 -translate-y-full rounded-md bg-foreground px-2.5 py-1 text-xs whitespace-nowrap text-background"
        style="left: {hovered.x}px; top: {hovered.y}px;"
    >
        <span class="font-mono">{hovered.cell.id}</span>
        <span class="text-background/60"> · {hovered.cell.status}</span>
    </div>
{/if}
