<script lang="ts">
    import ProgressBar from "../quiz/ProgressBar.svelte";
    import type { Stats } from "@/types";
    import type { LearningSegment } from "@/features/quiz";

    /**
     * 记忆模式的本轮进度条。
     *
     * **直接复用刷题模式的 `ProgressBar`**（同一套数字滚动动画、同一套数字排版、
     * 同一条 3px 细条、完成时同一个「庆祝」高亮），这里只做两件事：
     *
     *   - 把「已完成 / 进行中 / 总数」及 `learningSegments` 透传给 `ProgressBar`：
     *     已完成 → `mastered`（绿色），已见过未掌握 → `learning`（按剩余连对层级着色的
     *     分段色带，并按层级权重计入百分比），其余 → `pending`（灰色轨道）；
     *   - 关掉它的交互（记忆模式不做「聚焦放大」），并显式给出右侧数字——
     *     记忆模式的口径是**总数**，刷题模式的口径是「进度范围末端」。
     *
     * 以前这里是一份自己写的简化实现，于是数字不会滚动、完成时也没有反馈。
     */
    interface Props {
        /** 左侧数字：已完成数量 */
        done: number;
        /** 中间状态数量：本轮已见过但尚未掌握（显示活动池色带） */
        learning?: number;
        /** 中间状态的颜色分段（与刷题模式同一套 OKLCH 色带） */
        learningSegments?: LearningSegment[];
        /** 右侧数字：总数 */
        total: number;
        /** 中间的文案（默认显示百分比） */
        label?: string;
        /** 无障碍标签 */
        ariaLabel?: string;
    }

    let {
        done,
        learning = 0,
        learningSegments = [],
        total,
        label,
        ariaLabel = "进度",
    }: Props = $props();

    const safeTotal = $derived(Math.max(0, total));
    const safeDone = $derived(Math.min(Math.max(0, done), safeTotal));
    const safeLearning = $derived(
        Math.min(Math.max(0, learning), Math.max(0, safeTotal - safeDone)),
    );
    const safePending = $derived(
        Math.max(0, safeTotal - safeDone - safeLearning),
    );

    const stats = $derived<Stats>({
        mastered: safeDone,
        learning: safeLearning,
        pending: safePending,
        total: safeTotal,
    });

    const segments = $derived<LearningSegment[]>(
        safeLearning === 0
            ? []
            : learningSegments.length > 0
              ? learningSegments
              : [
                    {
                        level: 1,
                        widthPercent: 100,
                        color: "var(--learning-color-high)",
                    },
                ],
    );
</script>

<ProgressBar
    {stats}
    learningSegments={segments}
    {label}
    {ariaLabel}
    rightValue={safeTotal}
    interactive={false}
/>
