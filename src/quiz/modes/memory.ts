import { validateMemoryQuestions } from "@/lib/validateQuestions";
import type { MemoryQuestion } from "@/types";
import type { BankModeDef, BankQuestionsValidation } from "./types";

/**
 * 记忆模式。
 *
 * 题目结构：
 *   { "id": "m1", "type": "memory", "question": "……", "answer": "……" }
 *
 * `type` 可以省略，导入时统一补成 `"memory"`（见 `validateMemoryQuestions`）。
 */
export const memoryModeDef = {
  mode: "memory",
  label: "记忆模式",

  validateQuestions(raw: unknown): BankQuestionsValidation<MemoryQuestion> {
    const result = validateMemoryQuestions(raw);
    if (!result.ok) return result;
    return {
      ok: true,
      questions: result.questions as MemoryQuestion[],
    };
  },
} satisfies BankModeDef;
