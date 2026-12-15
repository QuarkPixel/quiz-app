import { cn } from "$lib/utils";
import type { QuestionInputProps } from "./types";

/**
 * 选择类题型（单选 / 多选 / 判断）选项按钮的显式视觉五态。
 *
 * 把三处组件里原本平行的 4 个布尔值（`isSelected` / `isOptionCorrect` /
 * `isWrong` / `isPreviewCorrect`）收成互斥枚举，保证底色、边框与文字配色
 * 只有一份真源。
 */
export type OptionVisualState =
    | "idle"
    | "selected"
    | "preview"
    | "correct"
    | "wrong";

export function resolveOptionVisualState(params: {
    showResult: boolean;
    isSelected: boolean;
    isCorrectOption: boolean;
    readonlyDisplayMode: NonNullable<QuestionInputProps["readonlyDisplayMode"]>;
}): OptionVisualState {
    if (!params.showResult) {
        return params.isSelected ? "selected" : "idle";
    }
    if (params.isCorrectOption) {
        return params.readonlyDisplayMode === "preview" ? "preview" : "correct";
    }
    if (params.isSelected) {
        return "wrong";
    }
    return "idle";
}

const OPTION_STATE_SURFACE: Record<OptionVisualState, string> = {
    idle: "",
    selected: "border-foreground bg-muted/70",
    preview: "border-warning bg-warning/10",
    correct: "border-success bg-success/10",
    wrong: "border-destructive bg-destructive/10",
};

/**
 * 单选 / 多选 / 判断共用的选项按钮透光表面类名：
 * 保留各自原本的 `bg-background` / `bg-muted` 色系（与记忆卡片区分），
 * 通过半透明底色 + `surface-translucent`（`backdrop-filter: saturate(180%)`）
 * 让背景光效自然透出。
 */
export function optionSurfaceClass(
    state: OptionVisualState,
    extra?: string,
): string {
    return cn(
        "surface-translucent border-border bg-background/60 hover:bg-muted/65 flex gap-3 rounded-lg border px-4 py-3.5 text-left text-base transition-colors disabled:cursor-default",
        OPTION_STATE_SURFACE[state],
        extra,
    );
}
