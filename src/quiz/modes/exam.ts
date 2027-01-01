import { validateExamQuestions } from "@/lib/validateQuestions";
import type { ExamQuestion } from "@/types";
import type { BankModeDef, BankQuestionsValidation } from "./types";

/** 考试模式（judgment / single / multiple / blank / subjective，答案与分值均可选）。 */
export const examModeDef = {
  mode: "exam",
  label: "考试模式",

  validateQuestions(raw: unknown): BankQuestionsValidation<ExamQuestion> {
    return validateExamQuestions(raw);
  },
} satisfies BankModeDef;
