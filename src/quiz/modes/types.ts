import type { BankMode, BankQuestion } from "@/types";

/** 某种模式下 questions 字段的校验结果。 */
export type BankQuestionsValidation<Q> =
  | { ok: true; questions: Q[] }
  | { ok: false; errors: string[] };

/**
 * 一种题库模式的能力声明。
 *
 * 新增模式的步骤：
 *   1. 在 `src/quiz/modes/<mode>.ts` 实现本接口
 *   2. 在 `src/quiz/modes/index.ts` 注册到 `BANK_MODES`
 *   3. 在 `src/types.ts` 的 `BankMode` 与 `BankQuestionMap` 里登记
 *   4. 在 `src/lib/bankFile.ts` 的 `parseBankFile` 里处理类型收窄
 *   5. UI（`App.svelte` / 对应视图与总览组件）按 `bank.mode` 收窄渲染
 */
export interface BankModeDef {
  readonly mode: BankMode;

  /** 中文显示名 */
  readonly label: string;

  /**
   * 校验该模式的 questions 字段。
   * 题库文件的统一解析入口（`src/lib/bankFile.ts`）按 mode 分发到这里。
   */
  validateQuestions(raw: unknown): BankQuestionsValidation<BankQuestion>;
}
