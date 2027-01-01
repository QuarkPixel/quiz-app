import type { Question } from "../../../types";
import { finalizeQuestionCopyText } from "../copy";
import type { QuestionTypeLogic } from "../types";

/**
 * 主观题 / 简答题的纯逻辑（不含 icon / Svelte 组件）。
 *
 * 仅在考试模式中使用：交卷后统一进入待人工批改状态，参考答案可选。
 */
export const subjectiveLogic: QuestionTypeLogic = {
  id: "subjective",
  name: "主观题",
  shortName: "主观",

  validate(item, ctx) {
    const answer = item.answer;
    if (answer === undefined) return [];
    if (typeof answer !== "string") {
      return [`${ctx}：主观题 answer 必须是字符串（或省略）。`];
    }
    return [];
  },

  evaluateAnswer() {
    // 主观题不支持自动判分
    return false;
  },

  formatAnswerText(question: Question) {
    return typeof question.answer === "string" ? question.answer : "";
  },

  formatCopyText(question: Question, context, pattern) {
    const lines = ["主观题：", question.question];
    const correctAnswer =
      typeof question.answer === "string" ? question.answer.trim() : "";
    const myAnswer = context.blankAnswerInputs
      .map((value) => value.trim())
      .filter(Boolean)
      .join("\n");
    return finalizeQuestionCopyText(lines, pattern, {
      correctAnswer,
      myAnswer,
    });
  },

  getCorrectChoiceLetters() {
    return "";
  },

  getKeyboardAction() {
    // 主观题输入区是多行文本，不拦截 Enter / Space
    return null;
  },
};
