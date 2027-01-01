import type { BankMode } from "@/types";
import { examModeDef } from "./exam";
import { memoryModeDef } from "./memory";
import { quizModeDef } from "./quiz";
import type { BankModeDef } from "./types";

/** 所有题库模式的能力表，按 mode id 索引。 */
export const BANK_MODES: Record<BankMode, BankModeDef> = {
  quiz: quizModeDef,
  memory: memoryModeDef,
  exam: examModeDef,
};

/** 判断未知值是否为已注册的合法题库模式（与 BANK_MODES 保持单一真相源）。 */
export function isBankMode(value: unknown): value is BankMode {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(BANK_MODES, value)
  );
}

/** 将未知值归一化为合法题库模式，非法时回落到指定默认值（默认 "quiz"）。 */
export function normalizeBankMode(
  value: unknown,
  fallback: BankMode = "quiz",
): BankMode {
  return isBankMode(value) ? value : fallback;
}

export { quizModeDef, memoryModeDef, examModeDef };
export type { BankModeDef, BankQuestionsValidation } from "./types";
