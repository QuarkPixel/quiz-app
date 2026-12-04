import type { Question } from "@/types";
import { QUESTION_TYPES_LOGIC } from "@/quiz/types/registry-logic";
import type { ShuffledOption } from "@/quiz/types/types";

export function canSubmitCurrentAnswer(
  question: Question | null,
  _selectedAnswers: number[],
  _blankAnswerInputs: string[],
): boolean {
  return question !== null;
}

export function evaluateAnswer(
  question: Question,
  selectedAnswers: number[],
  blankAnswerInputs: string[],
): boolean {
  return QUESTION_TYPES_LOGIC[question.type].evaluateAnswer(
    question,
    selectedAnswers,
    blankAnswerInputs,
  );
}

export function getCorrectChoiceLetters(
  question: Question,
  shuffledOptions: ShuffledOption[],
): string {
  return QUESTION_TYPES_LOGIC[question.type].getCorrectChoiceLetters(
    question,
    shuffledOptions,
  );
}
