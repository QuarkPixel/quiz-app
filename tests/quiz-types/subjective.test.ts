import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { subjectiveType } from "@/quiz/types/subjective";
import SubjectiveInput from "@/quiz/types/subjective/Input.svelte";
import SubjectiveReview from "@/quiz/types/subjective/Review.svelte";
import type { ExamQuestion, Question } from "@/types";
import {
  QuestionCopyPattern,
  type QuestionCopyContext,
  type QuestionInputProps,
} from "@/quiz/types/types";

describe("subjectiveType 元信息", () => {
  it("id / name / shortName 正确", () => {
    expect(subjectiveType.id).toBe("subjective");
    expect(subjectiveType.name).toBe("主观题");
    expect(subjectiveType.shortName).toBe("主观");
  });
});

describe("subjectiveType.validate", () => {
  const ctx = "第 1 题（id=sub1）";

  it("answer 为字符串通过", () => {
    expect(
      subjectiveType.validate(
        { answer: "参考要点" } as Record<string, unknown>,
        ctx,
      ),
    ).toEqual([]);
  });

  it("answer 为空字符串通过", () => {
    expect(
      subjectiveType.validate({ answer: "" } as Record<string, unknown>, ctx),
    ).toEqual([]);
  });

  it("answer 省略或 undefined 通过", () => {
    expect(subjectiveType.validate({} as Record<string, unknown>, ctx)).toEqual(
      [],
    );
    expect(
      subjectiveType.validate(
        { answer: undefined } as Record<string, unknown>,
        ctx,
      ),
    ).toEqual([]);
  });

  it("answer 为非字符串（number / boolean / array / null）报错", () => {
    for (const invalid of [42, true, ["a"], null, { text: "a" }]) {
      const errs = subjectiveType.validate(
        { answer: invalid } as Record<string, unknown>,
        ctx,
      );
      expect(errs).toEqual([`${ctx}：主观题 answer 必须是字符串（或省略）。`]);
    }
  });
});

describe("subjectiveType.evaluateAnswer", () => {
  const q: Question = {
    id: "sub1",
    type: "subjective",
    question: "请简述间隔重复的核心原理",
    answer: "在遗忘临界点前复习以延长记忆保持时间",
  };

  it("主观题不支持自动判分，始终返回 false", () => {
    expect(
      subjectiveType.evaluateAnswer(
        q,
        [],
        ["在遗忘临界点前复习以延长记忆保持时间"],
      ),
    ).toBe(false);
    expect(subjectiveType.evaluateAnswer(q, [0], [])).toBe(false);
    expect(subjectiveType.evaluateAnswer(q, [], [""])).toBe(false);
  });
});

describe("subjectiveType.formatAnswerText", () => {
  it("有参考答案时原样返回", () => {
    const q: Question = {
      id: "sub1",
      type: "subjective",
      question: "?",
      answer: "要点一\n要点二",
    };
    expect(subjectiveType.formatAnswerText(q)).toBe("要点一\n要点二");
  });

  it("无参考答案时返回空串", () => {
    const q = {
      id: "sub2",
      type: "subjective",
      question: "?",
    } as unknown as Question;
    expect(subjectiveType.formatAnswerText(q)).toBe("");
  });
});

describe("subjectiveType.formatCopyText", () => {
  const q: Question = {
    id: "sub1",
    type: "subjective",
    question: "简述 FSRS 算法优势",
    answer: "基于 DSR 模型动态估计稳定性",
  };
  const baseContext: QuestionCopyContext = {
    shuffledOptions: [],
    selectedAnswers: [],
    blankAnswerInputs: [],
  };

  it("QuestionOnly 仅复制题干", () => {
    expect(
      subjectiveType.formatCopyText(
        q,
        baseContext,
        QuestionCopyPattern.QuestionOnly,
      ),
    ).toBe(["主观题：", "简述 FSRS 算法优势"].join("\n"));
  });

  it("QuestionWithAnswer 附带参考答案", () => {
    expect(
      subjectiveType.formatCopyText(
        q,
        baseContext,
        QuestionCopyPattern.QuestionWithAnswer,
      ),
    ).toBe(
      [
        "主观题：",
        "简述 FSRS 算法优势",
        "",
        "答案：基于 DSR 模型动态估计稳定性",
      ].join("\n"),
    );
  });

  it("QuestionWithMyAnswerAndAnswer 附带我的答案和实际答案", () => {
    expect(
      subjectiveType.formatCopyText(
        q,
        {
          ...baseContext,
          blankAnswerInputs: ["更贴合记忆曲线"],
        },
        QuestionCopyPattern.QuestionWithMyAnswerAndAnswer,
      ),
    ).toBe(
      [
        "主观题：",
        "简述 FSRS 算法优势",
        "",
        "我的答案：更贴合记忆曲线",
        "实际答案：基于 DSR 模型动态估计稳定性",
      ].join("\n"),
    );
  });
});

describe("subjectiveType.getCorrectChoiceLetters & getKeyboardAction", () => {
  const q: Question = {
    id: "sub1",
    type: "subjective",
    question: "?",
    answer: "参考答案",
  };
  const baseContext = {
    question: q,
    showResult: false,
    autoSubmitOnSelection: true,
    shuffledOptions: [],
    selectedAnswers: [],
    blankAnswerInputs: ["我的作答"],
  };

  it("getCorrectChoiceLetters 返回空串", () => {
    expect(subjectiveType.getCorrectChoiceLetters(q, [])).toBe("");
  });

  it("getKeyboardAction 始终返回 null（不拦截多行文本输入）", () => {
    for (const showResult of [false, true]) {
      for (const scope of ["global", "blank-input"] as const) {
        for (const [key, code] of [
          ["enter", "Enter"],
          [" ", "Space"],
          ["a", "KeyA"],
        ] as const) {
          expect(
            subjectiveType.getKeyboardAction(
              { ...baseContext, showResult },
              { key, code, scope },
            ),
          ).toBeNull();
        }
      }
    }
  });
});

describe("SubjectiveInput & SubjectiveReview 组件渲染", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  function mountInput(
    props: Partial<QuestionInputProps> & { question: ExamQuestion },
  ) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const app = mount(SubjectiveInput, {
      target: host,
      props: {
        showResult: false,
        isCorrect: false,
        autoSubmitOnSelection: false,
        shuffledOptions: [],
        selectedAnswers: [],
        blankAnswerInputs: [],
        ...props,
      },
    });
    flushSync();
    cleanups.push(() => {
      void unmount(app);
      host.remove();
    });
    return host;
  }

  function mountReview(question: ExamQuestion) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const app = mount(SubjectiveReview, {
      target: host,
      props: { question },
    });
    flushSync();
    cleanups.push(() => {
      void unmount(app);
      host.remove();
    });
    return host;
  }

  const sampleQuestion: ExamQuestion = {
    id: "sub1",
    type: "subjective",
    question: "请简述核心观点",
    answer: "要点一与要点二",
    score: 10,
  };

  it("Input.svelte 渲染文本域与字数统计，并在输入时触发回调", () => {
    const onChange = vi.fn();
    const host = mountInput({
      question: sampleQuestion,
      blankAnswerInputs: ["初步回答"],
      onBlankAnswerInputsChange: onChange,
    });

    const textarea = host.querySelector("textarea")!;
    expect(textarea).not.toBeNull();
    expect(textarea.disabled).toBe(false);
    expect(textarea.value).toBe("初步回答");
    expect(host.textContent).toContain("4 字");
    expect(host.textContent).not.toContain("参考答案");

    textarea.value = "更新后的作答内容";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    expect(onChange).toHaveBeenCalledWith(["更新后的作答内容"]);
  });

  it("Input.svelte 在 showResult=true 时禁用输入并展示参考答案", () => {
    const host = mountInput({
      question: sampleQuestion,
      showResult: true,
      blankAnswerInputs: ["我的作答"],
    });

    const textarea = host.querySelector("textarea")!;
    expect(textarea.disabled).toBe(true);
    expect(host.textContent).toContain("参考答案");
    expect(host.textContent).toContain("要点一与要点二");
  });

  it("Input.svelte 在无参考答案时即使 showResult=true 也不渲染参考答案块", () => {
    const host = mountInput({
      question: {
        id: "sub2",
        type: "subjective",
        question: "开放题",
        score: 10,
      },
      showResult: true,
      blankAnswerInputs: ["我的想法"],
    });

    expect(host.textContent).not.toContain("参考答案");
  });

  it("Review.svelte 渲染参考答案，省略或空白答案时不渲染", () => {
    const withAnswer = mountReview(sampleQuestion);
    expect(withAnswer.textContent).toContain("参考答案");
    expect(withAnswer.textContent).toContain("要点一与要点二");

    const withoutAnswer = mountReview({
      id: "sub2",
      type: "subjective",
      question: "无答案主观题",
      answer: "   ",
      score: 10,
    });
    expect(withoutAnswer.textContent?.trim()).toBe("");
  });
});
