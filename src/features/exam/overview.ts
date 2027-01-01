import { ACTIONABLE_DOT, type HeatmapCell } from "@/features/overview/types";
import type { ExamAnswerValue, ExamGrade, ExamQuestion } from "@/types";
import { isExamQuestionAnswered } from "./scoring";

/** 已作答且已标记单元格的语义混色（热力图与答题卡共用同一色值）。 */
export const EXAM_HEAT_MARKED_ANSWERED_COLOR =
  "color-mix(in oklab, var(--warning) 45%, var(--success))";

function previewStem(text: string): string {
  return text.length > 24 ? `${text.slice(0, 24)}…` : text;
}

/**
 * 构建考试答题卡热力图单元格：
 * - 已作答 + 未标记 → `bg-success`
 * - 已作答 + 已标记 → `color-mix(in oklab, var(--warning) 45%, var(--success))`
 * - 未作答 + 已标记 → `bg-warning`
 * - 未作答 + 未标记 → 中性灰（省略 `paint`）
 *
 * 当前所在题以圆点标记提示。
 */
export function buildExamHeatmapCells(
  questions: readonly ExamQuestion[],
  answers: Readonly<Record<string, ExamAnswerValue>>,
  markedIds: readonly string[],
  currentId: string | null,
): HeatmapCell[] {
  const markedSet = new Set(markedIds);

  return questions.map((q) => {
    const answered = isExamQuestionAnswered(answers[q.id]);
    const marked = markedSet.has(q.id);
    const isCurrent = currentId === q.id;
    const preview = previewStem(q.question);

    let statusText = "未作答";
    let paint: HeatmapCell["paint"];

    if (answered && marked) {
      statusText = "已作答 · 已标记";
      paint = { color: EXAM_HEAT_MARKED_ANSWERED_COLOR };
    } else if (answered) {
      statusText = "已作答";
      paint = { className: "bg-success" };
    } else if (marked) {
      statusText = "未作答 · 已标记";
      paint = { className: "bg-warning" };
    }

    return {
      id: q.id,
      status: `${statusText} · ${preview}`,
      ...(paint ? { paint } : {}),
      ...(isCurrent ? { mark: ACTIONABLE_DOT } : {}),
    };
  });
}

/**
 * 构建交卷后成绩批改 / 复盘热力图单元格：
 * - 正确 → `bg-success`
 * - 错误 → `bg-destructive`
 * - 部分得分 → `bg-warning`
 * - 待批改 → 中性灰（省略 `paint`）
 *
 * 已标记题目附带圆点提示（色块上用 cutout，灰底上用 warning 实心点）。
 */
export function buildExamReviewHeatmapCells(
  questions: readonly ExamQuestion[],
  grades: Readonly<Record<string, ExamGrade>>,
  markedIds: readonly string[] = [],
): HeatmapCell[] {
  const markedSet = new Set(markedIds);

  return questions.map((q) => {
    const grade = grades[q.id];
    const marked = markedSet.has(q.id);
    const preview = previewStem(q.question);

    let statusText = "待批改";
    let paint: HeatmapCell["paint"];

    switch (grade?.status) {
      case "correct":
        statusText = "正确";
        paint = { className: "bg-success" };
        break;
      case "wrong":
        statusText = "错误";
        paint = { className: "bg-destructive" };
        break;
      case "partial":
        statusText = "部分得分";
        paint = { className: "bg-warning" };
        break;
      case "pending":
      case undefined:
        statusText = "待批改";
        break;
    }

    const mark: HeatmapCell["mark"] = marked
      ? paint
        ? ACTIONABLE_DOT
        : { kind: "dot", ink: { tone: "accent", color: "var(--warning)" } }
      : undefined;

    return {
      id: q.id,
      status: marked
        ? `${statusText} · 已标记 · ${preview}`
        : `${statusText} · ${preview}`,
      ...(paint ? { paint } : {}),
      ...(mark ? { mark } : {}),
    };
  });
}
