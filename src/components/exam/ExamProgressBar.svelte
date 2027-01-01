<script lang="ts">
  import ProgressBar from "../quiz/ProgressBar.svelte";
  import type { Stats } from "@/types";
  import type { LearningSegment } from "@/features/quiz";

  /**
   * 考试模式的答题进度条。
   *
   * 与 `MemoryProgressBar.svelte` 平行对称，直接复用刷题模式的 `ProgressBar`
   * （同一套数字滚动动画、3px 细条与完成高亮）：
   *
   *   - `done`（已作答题数）→ `mastered`（绿色）
   *   - `learning`（已标记且未作答题数）→ `learning`（琥珀橙 `var(--warning)`）
   *   - 其余未作答 → `pending`（灰色轨道）
   *   - 中间展示 `{done}/{total}`，右侧显示总题数，关闭点击聚焦交互。
   */
  interface Props {
    /** 左侧数字：已作答题数 */
    done: number;
    /** 中间状态数量：已标记且未作答题数（显示琥珀橙预警段） */
    learning?: number;
    /** 右侧数字：试卷总题数 */
    total: number;
    /** 中间文案（默认 `{done}/{total}`） */
    label?: string;
    /** 无障碍标签 */
    ariaLabel?: string;
  }

  let {
    done,
    learning = 0,
    total,
    label,
    ariaLabel = "答题进度",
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
      : [
          {
            level: 1,
            widthPercent: 100,
            color: "var(--warning)",
          },
        ],
  );

  const displayLabel = $derived(label ?? `${safeDone}/${safeTotal}`);
</script>

<ProgressBar
  {stats}
  learningSegments={segments}
  label={displayLabel}
  {ariaLabel}
  rightValue={safeTotal}
  interactive={false}
/>
