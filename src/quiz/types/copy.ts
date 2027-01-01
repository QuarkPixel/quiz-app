import { QuestionCopyPattern } from "./types";

interface QuestionCopyAnswerBlock {
  correctAnswer: string;
  myAnswer?: string | null;
}

export function finalizeQuestionCopyText(
  lines: string[],
  pattern: QuestionCopyPattern,
  answers: QuestionCopyAnswerBlock,
): string {
  const correctAnswer = answers.correctAnswer.trim();
  switch (pattern) {
    case QuestionCopyPattern.QuestionOnly:
      return lines.join("\n");

    case QuestionCopyPattern.QuestionWithAnswer:
      if (!correctAnswer) return lines.join("\n");
      return [...lines, "", `答案：${correctAnswer}`].join("\n");

    case QuestionCopyPattern.QuestionWithMyAnswerAndAnswer: {
      const myAnswer = answers.myAnswer?.trim();
      if (!myAnswer) {
        return finalizeQuestionCopyText(
          lines,
          QuestionCopyPattern.QuestionWithAnswer,
          answers,
        );
      }
      const tail = [`我的答案：${myAnswer}`];
      if (correctAnswer) {
        tail.push(`实际答案：${correctAnswer}`);
      }
      return [...lines, "", ...tail].join("\n");
    }
  }
}
