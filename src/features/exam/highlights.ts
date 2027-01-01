import type { ExamHighlight, ExamHighlightTarget } from "@/types";

const OPTION_TARGET_RE = /^option:(0|[1-9]\d*)$/;

/** 校验划重点目标区域是否为 `"stem"` 或 `"option:<非负整数>"`。 */
export function isExamHighlightTarget(
  value: unknown,
): value is ExamHighlightTarget {
  return (
    typeof value === "string" &&
    (value === "stem" || OPTION_TARGET_RE.test(value))
  );
}

function generateHighlightId(): string {
  return `hl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function sameRange(
  a: Pick<ExamHighlight, "target" | "start" | "end">,
  b: Pick<ExamHighlight, "target" | "start" | "end">,
): boolean {
  return a.target === b.target && a.start === b.start && a.end === b.end;
}

function normalizeHighlightRange(
  input: Pick<ExamHighlight, "target" | "start" | "end">,
): { start: number; end: number } | null {
  if (input.target.length === 0) return null;
  if (!Number.isInteger(input.start) || !Number.isInteger(input.end)) {
    return null;
  }
  const start = Math.min(input.start, input.end);
  const end = Math.max(input.start, input.end);
  if (start < 0 || end <= start) return null;
  return { start, end };
}

/** 添加一条文本划重点（若参数非法或与已有区间完全一致则直接返回原列表副本）。 */
export function addHighlight(
  list: readonly ExamHighlight[],
  input: Omit<ExamHighlight, "id"> & { id?: string },
): ExamHighlight[] {
  const range = normalizeHighlightRange(input);
  if (!range) return [...list];

  const candidate = {
    target: input.target,
    start: range.start,
    end: range.end,
  };
  if (list.some((item) => sameRange(item, candidate))) {
    return [...list];
  }

  return [
    ...list,
    {
      id: input.id ?? generateHighlightId(),
      target: input.target,
      start: range.start,
      end: range.end,
      text: input.text,
    },
  ];
}

/** 按 id 移除一条划重点。 */
export function removeHighlight(
  list: readonly ExamHighlight[],
  id: string,
): ExamHighlight[] {
  return list.filter((item) => item.id !== id);
}

/** 切换一条划重点：同一目标与区间已存在则移除，否则添加。 */
export function toggleHighlight(
  list: readonly ExamHighlight[],
  input: Omit<ExamHighlight, "id"> & { id?: string },
): ExamHighlight[] {
  const range = normalizeHighlightRange(input);
  if (!range) return [...list];

  const existing = list.find((item) =>
    sameRange(item, {
      target: input.target,
      start: range.start,
      end: range.end,
    }),
  );
  if (existing) {
    return removeHighlight(list, existing.id);
  }
  return addHighlight(list, { ...input, start: range.start, end: range.end });
}

/** 读取某道题在指定目标区域（如 `"stem"` 或 `"option:0"`）的划重点，按 `start` 升序。 */
export function getHighlightsForTarget(
  list: readonly ExamHighlight[],
  target: ExamHighlightTarget | string,
): ExamHighlight[] {
  return list
    .filter((item) => item.target === target)
    .sort((a, b) => a.start - b.start || a.end - b.end);
}
