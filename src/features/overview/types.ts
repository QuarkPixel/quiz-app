/**
 * 总览（刷题 / 记忆共用）的视图模型。
 *
 * 两个模式的总览以前是两份几乎逐行重复的组件：同样的 Dialog 外壳、同样的
 * 筛选栏 + 虚拟列表。差别只在「格子怎么上色、每行画什么」。现在这些差别收进
 * 两个适配器（`components/overview/QuizOverview.svelte` /
 * `MemoryOverview.svelte`），外壳只认这里的类型。
 *
 * **统计卡不在这里**：卡片里的数字与文案各模式完全不同，DOM 由
 * `MemoryOverviewCards.svelte` / `QuizOverviewCards.svelte` 各自手写（共用的是
 * 外层的 `OverviewCard`：底色、标题行、sticky）。以前试过「每张卡一个对象 +
 * 一个共用模板」，卡片里的字号 / 间距立刻跟原来走形——这类高度定制的版面不值得
 * 为省几十行去抽公共模板。
 *
 * 卡片文件**自己取数据**（`useMemorySession` / `useQuizSession`），所以这里只剩
 * 热力图格子这一种模型——没有「热力图配置对象」这种中间层。
 */

/**
 * 格子底色：**纯色**给 Tailwind 类，**插值色**给颜色值。二者互斥。
 *
 * 为什么插值色要给「颜色值」而不是直接给 `background-color: …`：`style` 属性会被
 * 样式解析器重新序列化，`color-mix()` 会被某些实现判成非法值整条丢掉。所以颜色值
 * 一律由组件收进网格上的 `--heat-1..N`，格子上只写 `var()` 引用（见 `HeatmapCard`）。
 */
export type HeatmapPaint = { className: string } | { color: string };

/**
 * 标记画什么颜色的「墨」。**只有两种**，而且这就是「透明度从哪来」的唯一决定点：
 *
 * ```
 *   cutout   背景色 + 半透明   像在色块上挖出来的形状（点与对勾共用）
 *   accent   调用方给的色值    掌握度色，实心不透明
 * ```
 *
 * 为什么要有这一层、而不是让标记直接拿一个颜色字符串：
 * 「挖」那种墨是**背景色 × 一个透明度**，它和掌握度色是两个不同的来源，
 * 用字符串区分只能靠 `color === "var(--background)"` 这种比对——那就是隐式状态机。
 * 现在「要不要半透明」由 `tone` 说清楚，组件只负责把两种墨翻成 CSS 变量，
 * 点和对勾的写法就完全一样了（见 `HeatmapCard` 的 `markInk`）。
 */
export type HeatmapInk =
    | { tone: "cutout" }
    | { tone: "accent"; color: string };

/**
 * 格子上那一个标记。**形状**（`kind`）与**墨色**（`ink`）是两个独立的轴：
 *
 * ```
 *   dot    正中一个点
 *   check  右下角一个对勾
 * ```
 *
 * 目前用到的组合只有三种（「该动手了」的点、学习中的点、已掌握的对勾），
 * 但新加一种形状或一种墨色都不必动另一个轴。
 */
export type HeatmapMark =
    | { kind: "dot"; ink: HeatmapInk }
    | { kind: "check"; ink: HeatmapInk };

interface HeatmapCellBase {
    id: string;
    /** 状态描述（**不要**自己带 id 前缀，tooltip 里由组件统一拼成「id · 状态」） */
    status: string;
}

/**
 * 热力图的一个小方块 = **底色** + **标记**，两个轴互相独立：
 *
 * ```
 *   底色（paint）  这道题现在是什么状态     不给 = 中性灰（未学习）
 *   标记（mark）   在状态之上多说什么       不给 = 没有标记
 * ```
 *
 * 于是每一种组合都有明确含义：
 *
 * ```
 *   灰底           还没有进度
 *   色块           有进度，但现在不用动手（刷题：已掌握 / 记忆：还没到期）
 *   色块 + 点      「现在轮到你」（刷题：在活动题池；记忆：今天到期）
 *   灰底 + 点      记忆模式的学习中——灰是「还没进复习」，点才是掌握度
 *   色块 + 对勾    记忆模式的已掌握（刷题模式不加标记，见 `quiz/overview.ts`）
 * ```
 *
 * 为什么不是「五种面」的判别联合（`face: "neutral" | "solid" | "dot" | "check"`）：
 * 底色与标记真的是两个正交的轴——「学习中」就是「灰底 + 一个掌握度色的点」，
 * 硬要它去和 `dot` 共用一种面，就得再给 `dot` 加一个「点的颜色从哪来」的开关，
 * 反而多一层间接。这里每个轴只有「有 / 没有」两态，没有互斥的优先级，
 * 不需要靠判别字段去挡非法组合。
 *
 * 代价：**没有新增任何存储字段**——这些全是渲染期的推导结果，题库文件、
 * localStorage、进度备份一个字都没变。
 */
export type HeatmapCell = HeatmapCellBase & {
    /** 底色。不给 = 中性灰 */
    paint?: HeatmapPaint;
    /** 标记。不给 = 只有底色 */
    mark?: HeatmapMark;
};

/** 「挖」那种墨：点与对勾共用的同一个（颜色与透明度在 `HeatmapCard` 里定义） */
export const CUTOUT_INK: HeatmapInk = { tone: "cutout" };

/**
 * 「现在轮到你」那个点。两个模式共用：刷题模式是「在活动题池」，
 * 记忆模式是「今天到期」。
 *
 * 想换颜色 / 换透明度只改 `HeatmapCard` 里的 `CUTOUT` 一处（点和勾一起变）。
 */
export const ACTIONABLE_DOT: HeatmapMark = {
    kind: "dot",
    ink: CUTOUT_INK,
};

/** 已掌握的那个对勾（目前只有记忆模式用；刷题模式不画标记） */
export const MASTERED_CHECK: HeatmapMark = {
    kind: "check",
    ink: CUTOUT_INK,
};
