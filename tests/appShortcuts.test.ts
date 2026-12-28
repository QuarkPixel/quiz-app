import { describe, it, expect, vi } from "vitest";
import {
  createAppKeyboardHandler,
  type KeyboardSession,
} from "@/features/appShortcuts";
import type { QuizSecondaryAction } from "@/quiz/session/QuizSession.svelte";
import type { KeyboardUiActions } from "@/quiz/session/types";
import { SHORTCUTS } from "@/config";
import type { Question } from "@/types";

// 分发层只依赖 `KeyboardSession` 这个结构化接口（上面那几个方法 + 几个字段），
// 所以用最小 stub 模拟即可，不必把真实的 QuizSession / svelte 运行时拖进来。
function makeQuestion(
  type: Question["type"] = "single",
  optionCount = 3,
): Question {
  if (type === "blank") {
    return {
      id: "b1",
      type,
      question: "blank",
      answer: "hello",
    };
  }
  if (type === "judgment") {
    return {
      id: "j1",
      type,
      question: "judgment",
      answer: true,
    };
  }
  if (type === "memory") {
    return {
      id: "m1",
      type,
      question: "取得进步",
      answer: "make progress",
    };
  }
  return {
    id: "s1",
    type,
    question: "choice",
    options: Array.from({ length: optionCount }, (_, index) => ({
      text: String.fromCharCode(65 + index),
    })),
    answer: type === "multiple" ? [0, 2] : [1],
  };
}

function makeShuffledOptions(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    text: String.fromCharCode(65 + index),
    originalIndex: index,
  }));
}

function makeSessionStub(
  showResult = false,
  options: {
    questionType?: Question["type"];
    autoSubmitOnSelection?: boolean;
    selectedAnswers?: number[];
    isPreviewingNewQuestion?: boolean;
    /** 选项条数：默认 3，回归「⌘⇧I 撞上第 9 个选项」时需要 9 条 */
    optionCount?: number;
  } = {},
) {
  const optionCount = options.optionCount ?? 3;
  return {
    showResult,
    isPreviewingNewQuestion: options.isPreviewingNewQuestion ?? false,
    currentQuestion: makeQuestion(options.questionType, optionCount),
    currentNewQuestion: makeQuestion(options.questionType, optionCount),
    shuffledOptions: makeShuffledOptions(optionCount),
    selectedAnswers: options.selectedAnswers ?? [],
    blankAnswerInputs: [""],
    autoSubmitOnSelection: options.autoSubmitOnSelection ?? true,
    globalSettings: {
      soundEnabled: false,
      soundVolume: 0.5,
      fontFamily: "sans",
    },
    submit: vi.fn(),
    selectNext: vi.fn(),
    advanceQuestionFlow: vi.fn(),
    copyCurrentQuestion: vi.fn(),
    copyPreviewQuestion: vi.fn(),
    copyQuestion: vi.fn(),
    togglePool: vi.fn(),
    secondaryAction: "none" as QuizSecondaryAction,
    runSecondaryAction: vi.fn(),
  } as unknown as KeyboardSession & {
    submit: ReturnType<typeof vi.fn>;
    selectNext: ReturnType<typeof vi.fn>;
    advanceQuestionFlow: ReturnType<typeof vi.fn>;
    copyCurrentQuestion: ReturnType<typeof vi.fn>;
    copyPreviewQuestion: ReturnType<typeof vi.fn>;
    copyQuestion: ReturnType<typeof vi.fn>;
    togglePool: ReturnType<typeof vi.fn>;
    secondaryAction: QuizSecondaryAction;
    runSecondaryAction: ReturnType<typeof vi.fn>;
  };
}

function makeUiStub() {
  return {
    toggleReview: vi.fn(),
    toggleSettings: vi.fn(),
  } satisfies KeyboardUiActions;
}

function mkEvent(
  init: Partial<KeyboardEvent> & {
    key?: string;
    code?: string;
    target?: HTMLElement;
  } = {},
): KeyboardEvent {
  const e: any = {
    key: init.key ?? " ",
    code: init.code ?? "Space",
    metaKey: init.metaKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    defaultPrevented: init.defaultPrevented ?? false,
    isComposing: init.isComposing ?? false,
    target: init.target ?? document.body,
    preventDefault: vi.fn(),
  };
  return e as KeyboardEvent;
}

// ---------------------------------------------------------------------------
// 修饰键组合：Cmd/Ctrl + 单键 → 派发对应 action
// ---------------------------------------------------------------------------

describe("Mod 快捷键派发", () => {
  it("Cmd+P → togglePool", () => {
    const session = makeSessionStub();
    const ui = makeUiStub();
    const handler = createAppKeyboardHandler(session, ui);
    handler(mkEvent({ metaKey: true, key: SHORTCUTS.togglePool }));
    expect(session.togglePool).toHaveBeenCalledOnce();
  });

  it("Cmd+D → toggleReview", () => {
    const session = makeSessionStub();
    const ui = makeUiStub();
    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ metaKey: true, key: SHORTCUTS.toggleReview }));
    expect(ui.toggleReview).toHaveBeenCalledOnce();
  });

  it("Cmd+C → copyCurrentQuestion", () => {
    const session = makeSessionStub();
    const ui = makeUiStub();
    const ev = mkEvent({ metaKey: true, key: SHORTCUTS.copyQuestion });
    createAppKeyboardHandler(session, ui)(ev);
    expect(session.copyCurrentQuestion).toHaveBeenCalledWith({
      announce: true,
    });
    expect(ev.preventDefault).toHaveBeenCalledOnce();
  });

  it("预览态 Cmd+C → copyPreviewQuestion", () => {
    const session = makeSessionStub(false, {
      isPreviewingNewQuestion: true,
    });
    const ui = makeUiStub();
    const ev = mkEvent({ metaKey: true, key: SHORTCUTS.copyQuestion });
    createAppKeyboardHandler(session, ui)(ev);
    expect(session.copyPreviewQuestion).toHaveBeenCalledOnce();
    expect(session.copyCurrentQuestion).not.toHaveBeenCalled();
    expect(ev.preventDefault).toHaveBeenCalledOnce();
  });

  it("Cmd+C on input → 不抢默认复制", () => {
    const session = makeSessionStub();
    const ui = makeUiStub();
    const input = document.createElement("input");
    const ev = mkEvent({
      metaKey: true,
      key: SHORTCUTS.copyQuestion,
      target: input,
    });
    createAppKeyboardHandler(session, ui)(ev);
    expect(session.copyCurrentQuestion).not.toHaveBeenCalled();
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("Cmd+C 有选中文本 → 不抢默认复制", () => {
    const session = makeSessionStub();
    const ui = makeUiStub();
    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "selected text",
    } as Selection);
    const ev = mkEvent({ metaKey: true, key: SHORTCUTS.copyQuestion });
    createAppKeyboardHandler(session, ui)(ev);
    expect(session.copyCurrentQuestion).not.toHaveBeenCalled();
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("Cmd+I → toggleSettings", () => {
    const session = makeSessionStub();
    const ui = makeUiStub();
    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ metaKey: true, key: SHORTCUTS.toggleSettings }));
    expect(ui.toggleSettings).toHaveBeenCalledOnce();
  });

  it("Cmd+P on input → 仍触发（Cmd 快捷键在编辑区也生效）", () => {
    const session = makeSessionStub();
    const ui = makeUiStub();
    const input = document.createElement("input");
    const ev = mkEvent({
      metaKey: true,
      key: SHORTCUTS.togglePool,
      target: input,
    });
    createAppKeyboardHandler(session, ui)(ev);
    expect(session.togglePool).toHaveBeenCalledOnce();
    expect(ev.preventDefault).toHaveBeenCalledOnce();
  });

  it("Cmd+Enter / Cmd+Space → secondaryAction=treat-as-correct 时触发 runSecondaryAction", () => {
    const session = makeSessionStub(true);
    session.secondaryAction = "treat-as-correct";
    const ui = makeUiStub();
    const handler = createAppKeyboardHandler(session, ui);

    const enterEv = mkEvent({ metaKey: true, code: "Enter", key: "Enter" });
    handler(enterEv);
    expect(session.runSecondaryAction).toHaveBeenCalledTimes(1);
    expect(enterEv.preventDefault).toHaveBeenCalledOnce();

    const spaceEv = mkEvent({ metaKey: true, code: "Space", key: " " });
    handler(spaceEv);
    expect(session.runSecondaryAction).toHaveBeenCalledTimes(2);
    expect(spaceEv.preventDefault).toHaveBeenCalledOnce();
  });

  it("Cmd+Enter / Cmd+Space → secondaryAction=none 时不触发且不吃按键", () => {
    const session = makeSessionStub(false);
    session.secondaryAction = "none";
    const ui = makeUiStub();
    const ev = mkEvent({ metaKey: true, code: "Enter", key: "Enter" });

    createAppKeyboardHandler(session, ui)(ev);

    expect(session.runSecondaryAction).not.toHaveBeenCalled();
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("Cmd+Enter / Ctrl+Enter → secondaryAction=skip-retry 时触发 runSecondaryAction（含填空输入框聚焦态），Cmd+Space 不触发", () => {
    const session = makeSessionStub(false, { questionType: "blank" });
    session.secondaryAction = "skip-retry";
    const ui = makeUiStub();
    const handler = createAppKeyboardHandler(session, ui);

    const blankInput = document.createElement("input");
    blankInput.className = "blank-input";

    const cmdEnterEv = mkEvent({
      metaKey: true,
      code: "Enter",
      key: "Enter",
      target: blankInput,
    });
    handler(cmdEnterEv);
    expect(session.runSecondaryAction).toHaveBeenCalledTimes(1);
    expect(cmdEnterEv.preventDefault).toHaveBeenCalledOnce();

    const ctrlEnterEv = mkEvent({
      ctrlKey: true,
      code: "NumpadEnter",
      key: "Enter",
      target: blankInput,
    });
    handler(ctrlEnterEv);
    expect(session.runSecondaryAction).toHaveBeenCalledTimes(2);
    expect(ctrlEnterEv.preventDefault).toHaveBeenCalledOnce();

    // Cmd+Space 不应触发跳过当前重写
    const cmdSpaceEv = mkEvent({
      metaKey: true,
      code: "Space",
      key: " ",
      target: blankInput,
    });
    handler(cmdSpaceEv);
    expect(session.runSecondaryAction).toHaveBeenCalledTimes(2);
    expect(cmdSpaceEv.preventDefault).not.toHaveBeenCalled();
  });

  it("Cmd+N / Cmd+S 已移除，不再拦截或触发动作", () => {
    const session = makeSessionStub();
    const ui = makeUiStub();
    const handler = createAppKeyboardHandler(session, ui);

    const nEv = mkEvent({ metaKey: true, key: "n" });
    const sEv = mkEvent({ metaKey: true, key: "s" });
    handler(nEv);
    handler(sEv);

    expect(nEv.preventDefault).not.toHaveBeenCalled();
    expect(sEv.preventDefault).not.toHaveBeenCalled();
  });

  it("Cmd+B (sidebar) → 不抢，留给 Sidebar context", () => {
    const session = makeSessionStub();
    const ui = makeUiStub();
    const ev = mkEvent({ metaKey: true, key: SHORTCUTS.sidebar });
    createAppKeyboardHandler(session, ui)(ev);
    expect(session.togglePool).not.toHaveBeenCalled();
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("Cmd+Y (同步) → 不抢，留给 AppShell 的窗口监听（题目级也不许接）", () => {
    // 25 个选项时 `y` 正好是第 25 个选项的字母：带修饰键的分支必须在这儿
    // 整体返回，不能漏到下面的题目级分发里去。
    const session = makeSessionStub(false, { optionCount: 25 });
    const ui = makeUiStub();
    const ev = mkEvent({ metaKey: true, key: SHORTCUTS.syncNow });

    createAppKeyboardHandler(session, ui)(ev);

    expect(session.selectedAnswers).toEqual([]);
    expect(session.submit).not.toHaveBeenCalled();
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("Cmd+Shift+P → 不触发（要求纯 Cmd+key 组合）", () => {
    const session = makeSessionStub();
    const ui = makeUiStub();
    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ metaKey: true, shiftKey: true, key: SHORTCUTS.togglePool }));
    expect(session.togglePool).not.toHaveBeenCalled();
  });

  it("Cmd+Shift+I（全局设置）→ 整套让给应用级处理，不落进题目级分发", () => {
    // 9 个选项时 `i` 正好是第 9 个选项的字母：这里没拦住的话，
    // ⌘⇧I 会顺手选中 I 选项，开着自动提交还会把答案提交掉。
    const session = makeSessionStub(false, { optionCount: 9 });
    const ui = makeUiStub();
    const ev = mkEvent({
      metaKey: true,
      shiftKey: true,
      key: SHORTCUTS.toggleGlobalSettings.toUpperCase(),
    });
    createAppKeyboardHandler(session, ui)(ev);
    expect(session.selectedAnswers).toEqual([]);
    expect(session.submit).not.toHaveBeenCalled();
    expect(ui.toggleSettings).not.toHaveBeenCalled();
    // 不吃按键：拦下它、打开全局设置的是窗口级的应用快捷键
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("带修饰键的浏览器快捷键（如 ⌘⌥I / Ctrl+Shift+A）不穿透到题目级选项", () => {
    const session = makeSessionStub(false, { questionType: "single" });
    const handler = createAppKeyboardHandler(session, makeUiStub());

    const devtools = mkEvent({
      key: "a",
      code: "KeyA",
      metaKey: true,
      altKey: true,
    });
    handler(devtools);
    expect(devtools.preventDefault).not.toHaveBeenCalled();
    expect(session.selectedAnswers).toEqual([]);

    const ctrlShift = mkEvent({
      key: "a",
      code: "KeyA",
      ctrlKey: true,
      shiftKey: true,
    });
    handler(ctrlShift);
    expect(ctrlShift.preventDefault).not.toHaveBeenCalled();
    expect(session.selectedAnswers).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Space / Enter 全局分支
// ---------------------------------------------------------------------------

describe("Space / Enter 全局快捷键", () => {
  it("Space (showResult=false) → submit", () => {
    const session = makeSessionStub(false);
    const ui = makeUiStub();
    createAppKeyboardHandler(session, ui)(mkEvent({ code: "Space", key: " " }));
    expect(session.submit).toHaveBeenCalledOnce();
    expect(session.selectNext).not.toHaveBeenCalled();
  });

  it("Space (showResult=true) → advanceQuestionFlow", () => {
    const session = makeSessionStub(true);
    const ui = makeUiStub();
    createAppKeyboardHandler(session, ui)(mkEvent({ code: "Space", key: " " }));
    expect(session.advanceQuestionFlow).toHaveBeenCalledOnce();
    expect(session.submit).not.toHaveBeenCalled();
  });

  it("Enter (showResult=false) → submit", () => {
    const session = makeSessionStub(false);
    const ui = makeUiStub();
    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "Enter", key: "Enter" }));
    expect(session.submit).toHaveBeenCalledOnce();
  });

  it("Enter on button → 不抢控件默认激活", () => {
    const session = makeSessionStub(false);
    const ui = makeUiStub();
    const button = document.createElement("button");
    const ev = mkEvent({ code: "Enter", key: "Enter", target: button });
    createAppKeyboardHandler(session, ui)(ev);
    expect(session.submit).not.toHaveBeenCalled();
    expect(session.advanceQuestionFlow).not.toHaveBeenCalled();
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("Space on ARIA button → 不抢控件默认激活", () => {
    const session = makeSessionStub(false);
    const ui = makeUiStub();
    const button = document.createElement("div");
    button.setAttribute("role", "button");
    const ev = mkEvent({ code: "Space", key: " ", target: button });
    createAppKeyboardHandler(session, ui)(ev);
    expect(session.submit).not.toHaveBeenCalled();
    expect(session.advanceQuestionFlow).not.toHaveBeenCalled();
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("IME 组合输入中的 Enter → 不提交", () => {
    const session = makeSessionStub(false);
    const ui = makeUiStub();
    const ev = mkEvent({
      code: "Enter",
      key: "Enter",
      isComposing: true,
    });
    createAppKeyboardHandler(session, ui)(ev);
    expect(session.submit).not.toHaveBeenCalled();
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("其他键 → 不触发", () => {
    const session = makeSessionStub();
    const ui = makeUiStub();
    createAppKeyboardHandler(session, ui)(mkEvent({ code: "KeyZ", key: "z" }));
    expect(session.submit).not.toHaveBeenCalled();
    expect(session.advanceQuestionFlow).not.toHaveBeenCalled();
  });

  it("填空题未聚焦输入框时按 Space → submit", () => {
    const session = makeSessionStub(false, { questionType: "blank" });
    const ui = makeUiStub();
    createAppKeyboardHandler(session, ui)(mkEvent({ code: "Space", key: " " }));
    expect(session.submit).toHaveBeenCalledOnce();
    expect(session.advanceQuestionFlow).not.toHaveBeenCalled();
  });

  it("填空题上的 Enter → submit", () => {
    const session = makeSessionStub(false, { questionType: "blank" });
    const ui = makeUiStub();
    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "Enter", key: "Enter" }));
    expect(session.submit).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Dialog 内 Enter 让输入框 blur
// ---------------------------------------------------------------------------

describe("Dialog 内 Enter 行为", () => {
  it("Enter on input 在 dialog 内 → blur 输入框", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const input = document.createElement("input");
    dialog.appendChild(input);
    document.body.appendChild(dialog);
    input.focus();
    const blurSpy = vi.spyOn(input, "blur");

    const session = makeSessionStub();
    const ui = makeUiStub();
    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "Enter", key: "Enter", target: input }));
    expect(blurSpy).toHaveBeenCalled();
    expect(session.submit).not.toHaveBeenCalled();
    document.body.removeChild(dialog);
  });
});

describe("题型级字母快捷键", () => {
  it("单选题按 A → 选中 A 并提交", () => {
    const session = makeSessionStub(false, { questionType: "single" });
    const ui = makeUiStub();

    createAppKeyboardHandler(session, ui)(mkEvent({ code: "KeyA", key: "a" }));

    expect(session.selectedAnswers).toEqual([0]);
    expect(session.submit).toHaveBeenCalledOnce();
  });

  it("单选题关闭自动提交后按 B → 只选中不提交", () => {
    const session = makeSessionStub(false, {
      questionType: "single",
      autoSubmitOnSelection: false,
    });
    const ui = makeUiStub();

    createAppKeyboardHandler(session, ui)(mkEvent({ code: "KeyB", key: "b" }));

    expect(session.selectedAnswers).toEqual([1]);
    expect(session.submit).not.toHaveBeenCalled();
  });

  it("多选题按 B → 切换 B 选项", () => {
    const session = makeSessionStub(false, {
      questionType: "multiple",
      selectedAnswers: [0],
    });
    const ui = makeUiStub();

    createAppKeyboardHandler(session, ui)(mkEvent({ code: "KeyB", key: "b" }));
    expect(session.selectedAnswers).toEqual([0, 1]);
    expect(session.submit).not.toHaveBeenCalled();

    createAppKeyboardHandler(session, ui)(mkEvent({ code: "KeyA", key: "a" }));
    expect(session.selectedAnswers).toEqual([1]);
  });

  it("单选题按 2 → 选中第 2 个选项并提交", () => {
    const session = makeSessionStub(false, { questionType: "single" });
    const ui = makeUiStub();

    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "Digit2", key: "2" }));

    expect(session.selectedAnswers).toEqual([1]);
    expect(session.submit).toHaveBeenCalledOnce();
  });

  it("多选题按 2 → 切换第 2 个选项", () => {
    const session = makeSessionStub(false, {
      questionType: "multiple",
      selectedAnswers: [0],
    });
    const ui = makeUiStub();

    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "Digit2", key: "2" }));

    expect(session.selectedAnswers).toEqual([0, 1]);
    expect(session.submit).not.toHaveBeenCalled();
  });

  it("判断题按 B → 选中错误并提交", () => {
    const session = makeSessionStub(false, { questionType: "judgment" });
    const ui = makeUiStub();

    createAppKeyboardHandler(session, ui)(mkEvent({ code: "KeyB", key: "b" }));

    expect(session.selectedAnswers).toEqual([1]);
    expect(session.submit).toHaveBeenCalledOnce();
  });

  it("判断题按 1 / 2 → 分别对应正确 / 错误", () => {
    const session = makeSessionStub(false, { questionType: "judgment" });
    const ui = makeUiStub();
    const handler = createAppKeyboardHandler(session, ui);

    handler(mkEvent({ code: "Digit1", key: "1" }));
    expect(session.selectedAnswers).toEqual([0]);

    handler(mkEvent({ code: "Digit2", key: "2" }));
    expect(session.selectedAnswers).toEqual([1]);
  });

  it("在普通输入框里按 A → 不触发题型快捷键", () => {
    const session = makeSessionStub(false, { questionType: "single" });
    const ui = makeUiStub();
    const input = document.createElement("input");

    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "KeyA", key: "a", target: input }));

    expect(session.selectedAnswers).toEqual([]);
    expect(session.submit).not.toHaveBeenCalled();
  });

  it("填空输入框里关闭选择自动提交后按 Enter → 仍提交", () => {
    const session = makeSessionStub(false, {
      questionType: "blank",
      autoSubmitOnSelection: false,
    });
    const ui = makeUiStub();
    const input = document.createElement("input");
    input.classList.add("blank-input");

    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "Enter", key: "Enter", target: input }));

    expect(session.submit).toHaveBeenCalledOnce();
    expect(session.selectNext).not.toHaveBeenCalled();
  });

  it("填空输入框里按 Space → 不提交", () => {
    const session = makeSessionStub(false, {
      questionType: "blank",
    });
    const ui = makeUiStub();
    const input = document.createElement("input");
    input.classList.add("blank-input");

    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "Space", key: " ", target: input }));

    expect(session.submit).not.toHaveBeenCalled();
    expect(session.selectNext).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 模式能力分发：只有某一个模式有的动作不该互相牵制
// ---------------------------------------------------------------------------

describe("模式能力分发", () => {
  it("宿主没有活动池（记忆模式）→ ⌘P 既不吃按键也不报错", () => {
    const session = makeSessionStub();
    delete (session as { togglePool?: unknown }).togglePool;
    const ui = makeUiStub();
    const ev = mkEvent({ metaKey: true, key: SHORTCUTS.togglePool });

    createAppKeyboardHandler(session, ui)(ev);

    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("⌘I / ⌘O 走同一份分发表，两个模式都会命中", () => {
    const session = makeSessionStub();
    const ui = makeUiStub();
    const handler = createAppKeyboardHandler(session, ui);

    handler(mkEvent({ metaKey: true, key: SHORTCUTS.toggleSettings }));
    handler(mkEvent({ metaKey: true, key: SHORTCUTS.toggleReview }));

    expect(ui.toggleSettings).toHaveBeenCalledOnce();
    expect(ui.toggleReview).toHaveBeenCalledOnce();
  });

  it("Esc：会话进行中才结束本轮", () => {
    const exitSession = vi.fn<() => void>();
    const session = makeSessionStub() as unknown as Omit<
      KeyboardSession,
      "exitSession" | "isSessionActive"
    > & {
      exitSession: ReturnType<typeof vi.fn<() => void>>;
      isSessionActive?: boolean;
    };
    session.exitSession = exitSession;
    session.isSessionActive = true;

    createAppKeyboardHandler(
      session,
      makeUiStub(),
    )(mkEvent({ key: "Escape", code: "Escape" }));
    expect(session.exitSession).toHaveBeenCalledOnce();

    session.isSessionActive = false;
    createAppKeyboardHandler(
      session,
      makeUiStub(),
    )(mkEvent({ key: "Escape", code: "Escape" }));
    expect(session.exitSession).toHaveBeenCalledOnce();
  });

  it("Esc：刷题模式没有会话概念，不该被吃掉", () => {
    const session = makeSessionStub();
    const ev = mkEvent({ key: "Escape", code: "Escape" });

    createAppKeyboardHandler(session, makeUiStub())(ev);

    expect(ev.preventDefault).not.toHaveBeenCalled();
    expect(session.submit).not.toHaveBeenCalled();
  });

  it("题型给出记忆模式专属动作时，宿主没实现就不吃按键", () => {
    // 刷题模式不会收到 mark-wrong / mark-fuzzy（那是记忆题型的动作），
    // 这里直接用一个记忆题型 + 没有该方法的宿主来验证兜底。
    const session = makeSessionStub(true, { questionType: "memory" });
    delete (session as { changeAnswer?: unknown }).changeAnswer;
    const ev = mkEvent({ key: ";", code: "Semicolon" });

    createAppKeyboardHandler(session, makeUiStub())(ev);

    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("弹窗内单行 input 按 Enter 会失焦，textarea 按 Enter 不失焦以保留换行", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    dialog.append(input, textarea);

    const inputBlur = vi.spyOn(input, "blur");
    const textareaBlur = vi.spyOn(textarea, "blur");

    const handler = createAppKeyboardHandler(makeSessionStub(), makeUiStub());

    handler(mkEvent({ code: "Enter", key: "Enter", target: input }));
    expect(inputBlur).toHaveBeenCalledOnce();

    handler(mkEvent({ code: "Enter", key: "Enter", target: textarea }));
    expect(textareaBlur).not.toHaveBeenCalled();
  });

  it("可切换面板（带 data-dialog-shortcut）内按 ⌘O / ⌘I 仍可关闭或切换，⌘C / ⌘P 不穿透", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("data-dialog-shortcut", "toggleReview");
    const input = document.createElement("input");
    dialog.appendChild(input);

    const session = makeSessionStub();
    const ui = makeUiStub();
    const handler = createAppKeyboardHandler(session, ui);

    const reviewEv = mkEvent({
      metaKey: true,
      key: SHORTCUTS.toggleReview,
      target: input,
    });
    handler(reviewEv);
    expect(ui.toggleReview).toHaveBeenCalledOnce();
    expect(reviewEv.preventDefault).toHaveBeenCalledOnce();

    const settingsEv = mkEvent({
      metaKey: true,
      key: SHORTCUTS.toggleSettings,
      target: input,
    });
    handler(settingsEv);
    expect(ui.toggleSettings).toHaveBeenCalledOnce();
    expect(settingsEv.preventDefault).toHaveBeenCalledOnce();

    const poolEv = mkEvent({
      metaKey: true,
      key: SHORTCUTS.togglePool,
      target: input,
    });
    handler(poolEv);
    expect(session.togglePool).not.toHaveBeenCalled();
    expect(poolEv.preventDefault).not.toHaveBeenCalled();

    const copyEv = mkEvent({
      metaKey: true,
      key: SHORTCUTS.copyQuestion,
      target: input,
    });
    handler(copyEv);
    expect(session.copyCurrentQuestion).not.toHaveBeenCalled();
    expect(copyEv.preventDefault).not.toHaveBeenCalled();
  });

  it("不可切换对话框（无 data-dialog-shortcut）内 ⌘O / ⌘I 不穿透", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const input = document.createElement("input");
    dialog.appendChild(input);

    const ui = makeUiStub();
    const handler = createAppKeyboardHandler(makeSessionStub(), ui);

    const reviewEv = mkEvent({
      metaKey: true,
      key: SHORTCUTS.toggleReview,
      target: input,
    });
    const settingsEv = mkEvent({
      metaKey: true,
      key: SHORTCUTS.toggleSettings,
      target: input,
    });
    handler(reviewEv);
    handler(settingsEv);

    expect(ui.toggleReview).not.toHaveBeenCalled();
    expect(ui.toggleSettings).not.toHaveBeenCalled();
    expect(reviewEv.preventDefault).not.toHaveBeenCalled();
    expect(settingsEv.preventDefault).not.toHaveBeenCalled();
  });
});
