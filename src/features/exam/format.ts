import { finalizeQuestionCopyText } from "@/quiz/types/copy";
import { QUESTION_TYPES_LOGIC } from "@/quiz/types/registry-logic";
import { QuestionCopyPattern } from "@/quiz/types/types";
import type { ExamAnswerValue, ExamGrade, ExamQuestion } from "@/types";
import { isExamQuestionAnswered } from "./scoring";

const OPTION_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** 选项字母标签（0 → `"A"`，超出 26 时回落为 1-based 数字）。 */
export function examOptionLetter(index: number): string {
  return OPTION_LETTERS[index] ?? String(index + 1);
}

/** 题型中文名称。 */
export function examQuestionTypeName(
  question: Pick<ExamQuestion, "type">,
): string {
  return QUESTION_TYPES_LOGIC[question.type].name;
}

/** 将毫秒时长格式化为简洁中文时长（如「42 分 15 秒」或「1 小时 05 分」）。 */
export function formatExamDuration(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours} 小时 ${String(minutes).padStart(2, "0")} 分`;
  }
  if (minutes > 0) {
    return `${minutes} 分 ${String(seconds).padStart(2, "0")} 秒`;
  }
  return `${seconds} 秒`;
}

/** 将毫秒时长格式化为等宽计时器字符串（`MM:SS` 或 `H:MM:SS`）。 */
export function formatExamTimer(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}

/** 将时间戳格式化为本地日期时间字符串。 */
export function formatExamDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** 格式化选项序号（如 `[0, 2]` → `"A、C"`）。 */
function formatOptionIndices(indices: number[]): string {
  return [...indices]
    .sort((a, b) => a - b)
    .map((i) => examOptionLetter(i))
    .join("、");
}

/** 格式化用户作答内容为可读文本。 */
export function formatExamUserAnswer(
  question: ExamQuestion,
  answer: ExamAnswerValue | undefined,
): string {
  if (!isExamQuestionAnswered(answer) || answer === undefined) {
    return "未作答";
  }
  switch (question.type) {
    case "judgment":
      return typeof answer === "boolean"
        ? answer
          ? "正确"
          : "错误"
        : String(answer);
    case "single":
    case "multiple":
      if (Array.isArray(answer) && answer.every((v) => typeof v === "number")) {
        return formatOptionIndices(answer as number[]);
      }
      return String(answer);
    case "blank":
      if (Array.isArray(answer)) {
        return answer.map((v) => String(v).trim()).join("；");
      }
      return String(answer);
    case "subjective":
      return typeof answer === "string" ? answer : String(answer);
  }
}

/** 格式化参考 / 标准答案；未提供时返回空字符串。 */
export function formatExamReferenceAnswer(question: ExamQuestion): string {
  const answer = question.answer;
  if (answer === undefined) return "";
  switch (question.type) {
    case "judgment":
      return typeof answer === "boolean"
        ? answer
          ? "正确"
          : "错误"
        : String(answer);
    case "single":
    case "multiple":
      if (Array.isArray(answer) && answer.every((v) => typeof v === "number")) {
        return formatOptionIndices(answer as number[]);
      }
      return String(answer);
    case "blank":
      if (Array.isArray(answer)) {
        return answer.map((v) => String(v)).join(" / ");
      }
      return String(answer);
    case "subjective":
      return typeof answer === "string" ? answer : String(answer);
  }
}

/** 批改状态中文标签。 */
export function formatGradeStatusLabel(grade: ExamGrade | undefined): string {
  if (!grade || grade.status === "pending") return "待批改";
  switch (grade.status) {
    case "correct":
      return "正确";
    case "wrong":
      return "错误";
    case "partial":
      return "部分得分";
  }
}

/** 生成考试题目的剪贴板复制文本（兼容可选标准答案与主观题）。 */
export function formatExamQuestionCopyText(
  question: ExamQuestion,
  userAnswer: ExamAnswerValue | undefined,
  pattern: QuestionCopyPattern,
): string {
  const lines = [`${examQuestionTypeName(question)}：`, question.question];
  if (question.options && question.options.length > 0) {
    for (let i = 0; i < question.options.length; i++) {
      lines.push(`${examOptionLetter(i)}. ${question.options[i].text}`);
    }
  }
  const refAnswer = formatExamReferenceAnswer(question);
  const myAnswer = isExamQuestionAnswered(userAnswer)
    ? formatExamUserAnswer(question, userAnswer)
    : null;
  return finalizeQuestionCopyText(lines, pattern, {
    correctAnswer: refAnswer,
    myAnswer,
  });
}
