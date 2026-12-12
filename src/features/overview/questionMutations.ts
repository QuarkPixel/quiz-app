import {
    applyQuestionDelete,
    applyQuestionSave,
} from "@/features/overview/questionEditor";
import { toastStore } from "@/features/toast.svelte";
import { appSound } from "@/sound";
import type { QuizSource, UpdateBankQuestionsResult } from "@/source/types";
import type { Question } from "@/types";

function formatPersistError(
    result: Exclude<UpdateBankQuestionsResult, { ok: true }>,
    actionLabel: string,
): string {
    appSound.play("action-failed");
    if (result.kind === "quota") {
        return `浏览器存储空间不足，无法${actionLabel}。`;
    }
    if (result.kind === "invalid") {
        return result.errors.join("；");
    }
    return "未找到当前题库。";
}

/**
 * 在总览中新增或编辑题目/卡片，并统一处理持久化、音效与 Toast 提示。
 * 成功返回 `null`，失败返回错误信息字符串。
 */
export function saveOverviewQuestion<T extends Question>(params: {
    source: QuizSource;
    bankHash: string;
    questions: readonly T[];
    originalId: string | null;
    next: T;
    noun: "题目" | "卡片";
}): string | null {
    const { source, bankHash, questions, originalId, next, noun } = params;
    const mutated = applyQuestionSave(questions, originalId, next);
    if (!mutated.ok) return mutated.error;

    const persisted = source.updateBankQuestions(bankHash, mutated.questions);
    if (!persisted.ok) return formatPersistError(persisted, "保存");

    appSound.play("bank-renamed");
    toastStore.show(
        originalId === null ? `已添加${noun}` : "已保存修改",
        `${noun} ${next.id} 已更新。`,
        "success",
    );
    return null;
}

/**
 * 在总览中删除题目/卡片，并统一处理持久化、音效与 Toast 提示。
 * 成功返回 `null`，失败返回错误信息字符串。
 */
export function deleteOverviewQuestion<T extends Question>(params: {
    source: QuizSource;
    bankHash: string;
    questions: readonly T[];
    id: string;
    noun: "题目" | "卡片";
}): string | null {
    const { source, bankHash, questions, id, noun } = params;
    const mutated = applyQuestionDelete(questions, id);
    if (!mutated.ok) return mutated.error;

    const persisted = source.updateBankQuestions(bankHash, mutated.questions);
    if (!persisted.ok) return formatPersistError(persisted, "删除");

    appSound.play("bank-deleted");
    toastStore.show(`已删除${noun}`, `${noun} ${id} 已从题库移除。`, "success");
    return null;
}
