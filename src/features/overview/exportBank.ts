import type { QuizSource } from "@/source/types";
import type { BankMode, MemoryQuestion, Question } from "@/types";
import { toastStore } from "@/features/toast.svelte";

/**
 * 把总览当前筛选出的题目另存为一份新的题库（刷题模式与记忆模式共用）。
 *
 * 只写 `mode` 与 `questions`，不带 `state`：另存出来的是一份纯题目集合，
 * 不继承原题库的进度。
 */
export async function exportFilteredAsNewBank(params: {
  source: QuizSource;
  bankName: string;
  mode: BankMode;
  description: string;
  questions: readonly (Question | MemoryQuestion)[];
}): Promise<void> {
  const { source, bankName, mode, description, questions } = params;
  const name = description ? `${bankName} ${description}` : bankName;
  const result = await source.importBank(
    name,
    JSON.stringify({ mode, questions }),
  );
  switch (result.kind) {
    case "ok":
      toastStore.show(
        "已另存为新题库",
        `已加入题库「${name}」，请在侧边栏查看。`,
        "success",
      );
      break;
    case "duplicate":
      toastStore.show(
        "题库已存在",
        "内容与现有题库相同，未重复导入。",
      );
      break;
    case "invalid":
      toastStore.show("导出失败", result.errors.join("；"), "destructive");
      break;
    case "quota":
      toastStore.show("导出失败", "浏览器存储空间不足。", "destructive");
      break;
  }
}
