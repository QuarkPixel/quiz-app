/**
 * 选择类题型（单选 / 多选）的共享文本选择防误触辅助。
 *
 * 考试模式支持在选项文本上拖动划重点；松开鼠标触发 click 时若存在非空选区，
 * 视为划重点操作而非选中选项。
 */
export function hasNonEmptyTextSelection(): boolean {
  return (
    typeof window !== "undefined" &&
    (window.getSelection()?.toString().trim().length ?? 0) > 0
  );
}
