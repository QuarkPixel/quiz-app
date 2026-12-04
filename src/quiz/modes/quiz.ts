import { validateQuizQuestions } from "@/lib/validateQuestions";
import type { Question } from "@/types";
import type { BankModeDef, BankQuestionsValidation } from "./types";

/** 刷题模式（judgment / single / multiple / blank）。 */
export const quizModeDef = {
  mode: "quiz",
  label: "刷题模式",

  validateQuestions(raw: unknown): BankQuestionsValidation<Question> {
    return validateQuizQuestions(raw);
  },
} satisfies BankModeDef;
