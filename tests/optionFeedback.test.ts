import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";

import SingleInput from "../src/quiz/types/single/Input.svelte";
import MultipleInput from "../src/quiz/types/multiple/Input.svelte";
import JudgmentInput from "../src/quiz/types/judgment/Input.svelte";
import { appSound } from "../src/sound";
import type { Question } from "../src/types";
import type { ShuffledOption } from "../src/quiz/types/types";

/**
 * 选择题选项的两种反馈。
 *
 * 规则（按题型 × 「选中答案自动提交」）：
 *   - 多选：选中 `option-select`、取消 `option-deselect`，任何时候都响；
 *   - 单选 / 判断 + 自动提交开：**不响**——同一下点击马上有判分音；
 *   - 单选 / 判断 + 自动提交关：响 `option-select`，因为要等手动提交。
 *
 * 选项行没有悬停音（悬停音只给热力图）。
 */

const OPTIONS: ShuffledOption[] = [
    { text: "选项一", originalIndex: 0 },
    { text: "选项二", originalIndex: 1 },
];

function singleQuestion(): Question {
    return {
        id: "s1",
        type: "single",
        question: "单选题",
        options: OPTIONS.map(({ text }) => ({ text })),
        answer: [0],
    };
}

function multipleQuestion(): Question {
    return {
        id: "m1",
        type: "multiple",
        question: "多选题",
        options: OPTIONS.map(({ text }) => ({ text })),
        answer: [0, 1],
    };
}

function judgmentQuestion(): Question {
    return {
        id: "j1",
        type: "judgment",
        question: "判断题",
        answer: true,
    };
}

interface Mounted {
    host: HTMLElement;
    buttons: HTMLButtonElement[];
    onChange: ReturnType<typeof vi.fn>;
    onAutoSubmit: ReturnType<typeof vi.fn>;
    destroy: () => void;
}

const mounted: Mounted[] = [];

function mountInput(
    component: typeof SingleInput | typeof MultipleInput | typeof JudgmentInput,
    options: {
        question: Question;
        autoSubmitOnSelection?: boolean;
        selectedAnswers?: number[];
    },
): Mounted {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const onChange = vi.fn();
    const onAutoSubmit = vi.fn();
    const app = mount(component, {
        target: host,
        props: {
            question: options.question,
            showResult: false,
            isCorrect: false,
            autoSubmitOnSelection: options.autoSubmitOnSelection ?? false,
            shuffledOptions: OPTIONS,
            selectedAnswers: options.selectedAnswers ?? [],
            blankAnswerInputs: [],
            onSelectedAnswersChange: onChange,
            onAutoSubmit,
        },
    });
    flushSync();

    const view: Mounted = {
        host,
        buttons: Array.from(host.querySelectorAll("button")),
        onChange,
        onAutoSubmit,
        destroy: () => {
            unmount(app);
            host.remove();
        },
    };
    mounted.push(view);
    return view;
}

let play: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    play = vi.spyOn(appSound, "play").mockReturnValue(false);
});

afterEach(() => {
    while (mounted.length > 0) mounted.pop()!.destroy();
    document.body.innerHTML = "";
    play.mockRestore();
});

describe("单选 / 判断题：选中是否出声，取决于要不要手动提交", () => {
    it("开了自动提交：只提交，不出 option-select（马上有判分音）", () => {
        const view = mountInput(SingleInput, {
            question: singleQuestion(),
            autoSubmitOnSelection: true,
        });

        view.buttons[0]!.click();
        flushSync();

        expect(view.onAutoSubmit).toHaveBeenCalledTimes(1);
        expect(play).not.toHaveBeenCalled();
    });

    it("没开自动提交：响 option-select，不提交", () => {
        const view = mountInput(SingleInput, {
            question: singleQuestion(),
            autoSubmitOnSelection: false,
        });

        view.buttons[1]!.click();
        flushSync();

        expect(view.onAutoSubmit).not.toHaveBeenCalled();
        expect(play).toHaveBeenCalledWith("option-select");
    });

    it("判断题同一条规则", () => {
        const auto = mountInput(JudgmentInput, {
            question: judgmentQuestion(),
            autoSubmitOnSelection: true,
        });
        auto.buttons[0]!.click();
        flushSync();
        expect(auto.onAutoSubmit).toHaveBeenCalledTimes(1);
        expect(play).not.toHaveBeenCalled();

        const manual = mountInput(JudgmentInput, {
            question: judgmentQuestion(),
            autoSubmitOnSelection: false,
        });
        manual.buttons[1]!.click();
        flushSync();
        expect(play).toHaveBeenCalledWith("option-select");
    });
});

describe("多选题：进入 select，离开 deselect", () => {
    it("选中响 option-select", () => {
        const view = mountInput(MultipleInput, {
            question: multipleQuestion(),
        });

        view.buttons[0]!.click();
        flushSync();

        expect(view.onChange).toHaveBeenLastCalledWith([0]);
        expect(play).toHaveBeenLastCalledWith("option-select");
    });

    it("取消已选中项响 option-deselect", () => {
        const view = mountInput(MultipleInput, {
            question: multipleQuestion(),
            selectedAnswers: [0],
        });

        view.buttons[0]!.click();
        flushSync();

        expect(view.onChange).toHaveBeenLastCalledWith([]);
        expect(play).toHaveBeenLastCalledWith("option-deselect");
    });

    it("开着自动提交也照常响（多选本来就不会自动提交）", () => {
        const view = mountInput(MultipleInput, {
            question: multipleQuestion(),
            autoSubmitOnSelection: true,
        });

        view.buttons[0]!.click();
        flushSync();

        expect(play).toHaveBeenLastCalledWith("option-select");
    });
});
