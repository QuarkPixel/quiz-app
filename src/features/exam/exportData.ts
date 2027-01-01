import { isRecord } from "@/lib/utils";
import type { ExamGrade, ExamQuestion, ExamRecord } from "@/types";
import {
  examOptionLetter,
  examQuestionTypeName,
  formatExamDateTime,
  formatExamDuration,
  formatExamReferenceAnswer,
  formatExamUserAnswer,
  formatGradeStatusLabel,
} from "./format";
import {
  type ExamAttemptScoreSummary,
  formatScoreNumber,
  isExamQuestionAnswered,
  questionMaxScore,
  round1,
} from "./scoring";

const AI_GRADING_INSTRUCTION = [
  "---",
  "",
  "## 批改指令",
  "",
  "请根据上方 Markdown 答卷中每道题的题干、作答内容与参考答案（如有）为每道题评分：",
  "",
  "- 分数范围为 `0` 至该题满分，最多保留 1 位小数；",
  "- 严格保持每道题的 `id` 原样不变；",
  "- 重点批改主观题与状态为「待批改」的题目，已有客观题得分可核对或保留；",
  "- `comment` 为可选简短评语，无需要可省略；",
  "- 仅返回以下 JSON 格式（可使用 ```json 代码块包裹），不要包含其他解释：",
  "",
  "```json",
  '{ "grades": [{ "id": "<questionId>", "score": <number>, "comment": "<optional>" }] }',
  "```",
].join("\n");

export interface ExamExportParams {
  title: string;
  questions: readonly ExamQuestion[];
  attempt: ExamRecord;
  summary: ExamAttemptScoreSummary;
}

export interface ExamJsonExportQuestion {
  id: string;
  type: ExamQuestion["type"];
  maxScore: number;
  question: string;
  options?: Array<{ label: string; text: string }>;
  userAnswer?: string;
  referenceAnswer?: string;
  currentGrade?: ExamGrade;
  highlights?: string[];
}

export type ParseAiGradesResult =
  | { ok: true; scores: Record<string, number>; skipped: string[] }
  | { ok: false; error: string };

/** 触发浏览器下载指定文本文件。 */
export function downloadTextFile(
  filename: string,
  content: string,
  mimeType: string,
): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function sanitizeExportTitle(title: string): string {
  const trimmed = title.trim();
  return trimmed.length > 0 ? trimmed : "考试";
}

function formatScoreSummaryLine(summary: ExamAttemptScoreSummary): string {
  if (summary.hasScaling) {
    const base = `折算 ${formatScoreNumber(summary.scaledAwarded)} / ${formatScoreNumber(summary.scaledTotal)}（原始 ${formatScoreNumber(summary.rawAwarded)} / ${formatScoreNumber(summary.rawTotal)}）`;
    if (summary.hasPending) {
      return `${base}，待批改 ${formatScoreNumber(summary.scaledPending)} 分（原始 ${formatScoreNumber(summary.rawPending)} 分）`;
    }
    return base;
  }
  const base = `${formatScoreNumber(summary.rawAwarded)} / ${formatScoreNumber(summary.rawTotal)}`;
  if (summary.hasPending) {
    return `${base}，待批改 ${formatScoreNumber(summary.rawPending)} 分`;
  }
  return base;
}

function formatCountSummaryLine(
  totalCount: number,
  summary: ExamAttemptScoreSummary,
): string {
  const segments = [
    { label: "正确", count: summary.correctCount },
    { label: "错误", count: summary.wrongCount },
    { label: "部分得分", count: summary.partialCount },
    { label: "待批改", count: summary.pendingCount },
  ]
    .filter((item) => item.count > 0)
    .map((item) => `${item.label} ${item.count}`);
  return [...segments, `共 ${totalCount} 题`].join(" · ");
}

interface BuildExamMarkdownOptions {
  /** 是否在每道题标题中附带题目 `id`（用于外部 AI 批改对齐题号）。 */
  includeQuestionId?: boolean;
}

function pushLabeledField(lines: string[], label: string, value: string): void {
  if (!value.includes("\n")) {
    lines.push(`- **${label}**：${value}`);
    return;
  }
  lines.push(`- **${label}**：`);
  for (const line of value.split(/\r?\n/)) {
    lines.push(line.length > 0 ? `  > ${line}` : "  >");
  }
}

export function buildExamMarkdown(
  params: ExamExportParams,
  options?: BuildExamMarkdownOptions,
): string {
  const { title, questions, attempt, summary } = params;
  const includeQuestionId = options?.includeQuestionId ?? false;
  const safeTitle = sanitizeExportTitle(title);
  const timestamp = attempt.submittedAt ?? attempt.startedAt;

  const lines: string[] = [
    `# ${safeTitle}`,
    "",
    `- **时间**：${formatExamDateTime(timestamp)}`,
    `- **用时**：${formatExamDuration(attempt.elapsedMs)}`,
    `- **成绩**：${formatScoreSummaryLine(summary)}`,
    `- **题数统计**：${formatCountSummaryLine(questions.length, summary)}`,
    "",
    "---",
    "",
  ];

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const maxScore = questionMaxScore(q);
    const grade = attempt.grades[q.id];
    const userAnswer = attempt.answers[q.id];
    const refAnswer = formatExamReferenceAnswer(q);
    const highlights = attempt.highlights[q.id];
    const scoreMeta = includeQuestionId
      ? `满分 ${formatScoreNumber(maxScore)} 分 | id: \`${q.id}\``
      : `${formatScoreNumber(maxScore)} 分`;

    lines.push(
      `### ${i + 1}. [${examQuestionTypeName(q)}] (${scoreMeta})`,
      "",
      q.question,
      "",
    );

    if (q.options && q.options.length > 0) {
      for (let oi = 0; oi < q.options.length; oi++) {
        lines.push(`- ${examOptionLetter(oi)}. ${q.options[oi].text}`);
      }
      lines.push("");
    }

    pushLabeledField(lines, "我的作答", formatExamUserAnswer(q, userAnswer));
    if (refAnswer) {
      pushLabeledField(lines, "参考答案", refAnswer);
    }

    if (!grade || grade.status === "pending") {
      lines.push(
        `- **当前得分/状态**：待批改（满分 ${formatScoreNumber(maxScore)} 分）`,
      );
    } else {
      lines.push(
        `- **当前得分/状态**：${formatScoreNumber(grade.score)} / ${formatScoreNumber(maxScore)} 分（${formatGradeStatusLabel(grade)}）`,
      );
    }

    if (highlights && highlights.length > 0) {
      const snippets = highlights.map((h) => `「${h.text}」`).join("、");
      lines.push(`- **勾画**：${snippets}`);
    }

    lines.push("");
  }

  return lines.join("\n");
}

/** 导出考试答卷为可读 Markdown 文件（`<title>-答卷.md`）。 */
export function exportExamToMarkdown(params: ExamExportParams): void {
  const safeTitle = sanitizeExportTitle(params.title);
  const content = buildExamMarkdown(params);
  downloadTextFile(
    `${safeTitle}-答卷.md`,
    content,
    "text/markdown;charset=utf-8",
  );
}

function buildExamJsonPayload(params: ExamExportParams) {
  const { title, questions, attempt, summary } = params;
  const safeTitle = sanitizeExportTitle(title);

  const exportedQuestions: ExamJsonExportQuestion[] = questions.map((q) => {
    const rawAnswer = attempt.answers[q.id];
    const refAnswer = formatExamReferenceAnswer(q);
    const grade = attempt.grades[q.id];
    const highlights = attempt.highlights[q.id];

    const entry: ExamJsonExportQuestion = {
      id: q.id,
      type: q.type,
      maxScore: questionMaxScore(q),
      question: q.question,
    };

    if (q.options && q.options.length > 0) {
      entry.options = q.options.map((opt, idx) => ({
        label: examOptionLetter(idx),
        text: opt.text,
      }));
    }
    if (isExamQuestionAnswered(rawAnswer)) {
      entry.userAnswer = formatExamUserAnswer(q, rawAnswer);
    }
    if (refAnswer) {
      entry.referenceAnswer = refAnswer;
    }
    if (grade) {
      entry.currentGrade = grade;
    }
    if (highlights && highlights.length > 0) {
      entry.highlights = highlights.map((h) => h.text);
    }
    return entry;
  });

  return {
    title: safeTitle,
    attemptId: attempt.id,
    summary,
    questions: exportedQuestions,
  };
}

/** 导出考试答卷为结构化 JSON 文件（`<title>-答卷.json`）。 */
export function exportExamToJson(params: ExamExportParams): void {
  const payload = buildExamJsonPayload(params);
  downloadTextFile(
    `${payload.title}-答卷.json`,
    JSON.stringify(payload, null, 2),
    "application/json;charset=utf-8",
  );
}

/**
 * 生成「复制答卷 Markdown 与批改指令交给 AI 评分」的剪贴板文本。
 */
export function buildExamAiGradingClipboardText(
  params: ExamExportParams,
): string {
  const markdown = buildExamMarkdown(params, {
    includeQuestionId: true,
  }).trimEnd();
  return `${markdown}\n\n${AI_GRADING_INSTRUCTION}\n`;
}

/**
 * 从 AI 返回文本中提取可能包含批改结果的 JSON 候选串：
 * 1. Markdown 代码块（如 ```json ... ``` 或 ``` ... ```）；
 * 2. 最外层 `{ ... }` 子串；
 * 3. 最外层 `[ ... ]` 子串。
 */
function extractJsonCandidates(trimmed: string): string[] {
  const candidates: string[] = [];
  const push = (candidate: string) => {
    if (candidate && candidate !== trimmed && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  };

  const fence = /```(?:[a-zA-Z0-9_-]*)?[ \t]*\r?\n([\s\S]*?)```/.exec(trimmed);
  if (fence) {
    push(fence[1].trim());
  }

  const objStart = trimmed.indexOf("{");
  const objEnd = trimmed.lastIndexOf("}");
  if (objStart !== -1 && objEnd > objStart) {
    push(trimmed.slice(objStart, objEnd + 1));
  }

  const arrStart = trimmed.indexOf("[");
  const arrEnd = trimmed.lastIndexOf("]");
  if (arrStart !== -1 && arrEnd > arrStart) {
    push(trimmed.slice(arrStart, arrEnd + 1));
  }

  return candidates;
}

function parseJsonWithTolerance(
  rawText: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: "输入内容为空，请粘贴 AI 返回的批改 JSON。" };
  }
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch (firstError) {
    for (const candidate of extractJsonCandidates(trimmed)) {
      try {
        return { ok: true, value: JSON.parse(candidate) };
      } catch {
        // 继续尝试下一个候选提取方式
      }
    }
    return {
      ok: false,
      error: `无法解析批改 JSON：${(firstError as Error).message}`,
    };
  }
}

function clampRoundScore(rawScore: number, maxScore: number): number {
  const rounded = round1(rawScore);
  return Math.min(maxScore, Math.max(0, rounded));
}

function extractEntries(value: unknown): Array<[string, number]> | null {
  const source = isRecord(value) && "grades" in value ? value.grades : value;

  if (Array.isArray(source)) {
    const entries: Array<[string, number]> = [];
    for (const item of source) {
      if (
        isRecord(item) &&
        typeof item.id === "string" &&
        item.id.length > 0 &&
        typeof item.score === "number" &&
        Number.isFinite(item.score)
      ) {
        entries.push([item.id, item.score]);
      }
    }
    return entries;
  }

  if (isRecord(source)) {
    const entries: Array<[string, number]> = [];
    for (const [id, score] of Object.entries(source)) {
      if (
        id.length > 0 &&
        typeof score === "number" &&
        Number.isFinite(score)
      ) {
        entries.push([id, score]);
      }
    }
    return entries;
  }

  return null;
}

/**
 * 解析 AI 批改结果 JSON。
 *
 * 容忍 Markdown 代码块及前后说明文字，支持以下四种结构：
 * - `{ grades: [{ id, score }] }`
 * - `{ grades: { [id]: score } }`
 * - `[{ id, score }]`
 * - `{ [id]: score }`
 */
export function parseAiGradesJson(
  rawText: string,
  questions: readonly ExamQuestion[],
): ParseAiGradesResult {
  const parsed = parseJsonWithTolerance(rawText);
  if (!parsed.ok) return parsed;

  const entries = extractEntries(parsed.value);
  if (entries === null) {
    return {
      ok: false,
      error: "批改 JSON 格式不支持，请返回包含题目 id 与数字 score 的结果。",
    };
  }

  const questionMap = new Map<string, ExamQuestion>();
  for (const q of questions) {
    questionMap.set(q.id, q);
  }

  const scores: Record<string, number> = {};
  const skippedSet = new Set<string>();

  for (const [id, rawScore] of entries) {
    const question = questionMap.get(id);
    if (!question) {
      skippedSet.add(id);
      continue;
    }
    scores[id] = clampRoundScore(rawScore, questionMaxScore(question));
  }

  if (Object.keys(scores).length === 0) {
    return {
      ok: false,
      error:
        skippedSet.size > 0
          ? "未匹配到当前试卷中的任何题目 ID。"
          : "未找到有效的题目分数。",
    };
  }

  return {
    ok: true,
    scores,
    skipped: [...skippedSet],
  };
}
