import type { ExamQuestion, Question } from "../../../types";
import { matchAnswer } from "../../../features/quiz/answerMatcher";
import { finalizeQuestionCopyText } from "../copy";
import type { QuestionTypeLogic } from "../types";
import { submitOrNextAction } from "../_choice";

export function getBlankAnswers(question: Question | ExamQuestion): string[] {
  if (question.answer === undefined) return [""];
  return Array.isArray(question.answer)
    ? (question.answer as string[])
    : [question.answer as string];
}

/** 单个填空的判分真源：整题判分与逐空反馈共用，保证口径一致。 */
export function isBlankItemCorrect(answer: string, userInput: string): boolean {
  return userInput.trim().length > 0 && matchAnswer(answer, userInput);
}

/**
 * 在多空填空题中寻找除当前索引外的下一个空白输入框索引（先向后找，再从头回绕）。
 * 若不存在其他空或仅为单空题，返回 null。
 */
export function findNextEmptyBlankIndex(
  totalCount: number,
  currentIndex: number,
  blankAnswerInputs: readonly string[],
): number | null {
  if (totalCount <= 1) return null;
  for (let offset = 1; offset < totalCount; offset++) {
    const idx = (currentIndex + offset) % totalCount;
    if ((blankAnswerInputs[idx] ?? "").trim().length === 0) {
      return idx;
    }
  }
  return null;
}

/**
 * 填空题的纯逻辑（不含 icon / svelte 组件）。详见 judgment/logic.ts 头注释。
 */
export const blankLogic: QuestionTypeLogic = {
  id: "blank",
  name: "填空题",
  shortName: "填空",

  validate(item, ctx) {
    const answer = item.answer;
    if (typeof answer === "string") {
      return answer.trim().length > 0
        ? []
        : [`${ctx}：填空题 answer 不能为空。`];
    }
    if (Array.isArray(answer) && answer.every((s) => typeof s === "string")) {
      return answer.length > 0 && answer.every((s) => s.trim().length > 0)
        ? []
        : [`${ctx}：填空题 answer 必须是非空字符串数组，且每空不能为空。`];
    }
    return [`${ctx}：填空题 answer 必须是字符串或字符串数组。`];
  },

  evaluateAnswer(question: Question, _selectedAnswers, blankAnswerInputs) {
    const answers = getBlankAnswers(question);
    if (answers.length === 0) return false;
    return answers.every((ans, i) => {
      const input = blankAnswerInputs[i] ?? "";
      return input.trim().length > 0 && isBlankItemCorrect(ans, input);
    });
  },

  formatAnswerText(question: Question) {
    return getBlankAnswers(question).join(" | ");
  },

  formatCopyText(question: Question, context, pattern) {
    const lines = ["填空题：", question.question];

    const correctAnswer = getBlankAnswers(question).join(" | ");
    const myAnswer = context.blankAnswerInputs
      .map((value) => value.trim())
      .filter(Boolean)
      .join(" | ");
    return finalizeQuestionCopyText(lines, pattern, {
      correctAnswer,
      myAnswer,
    });
  },

  getCorrectChoiceLetters() {
    return "";
  },

  getKeyboardAction(context, event) {
    if (event.scope !== "global" && event.scope !== "blank-input") return null;
    return submitOrNextAction(context.showResult, event);
  },
};
