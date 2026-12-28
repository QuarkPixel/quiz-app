import { describe, it, expect, vi } from "vitest";
import {
  createAppKeyboardHandler,
  type KeyboardSession,
} from "@/features/appShortcuts";
import type { KeyboardUiActions } from "@/quiz/session/types";
import { SHORTCUTS } from "@/config";
import type { Question } from "@/types";
import { MEMORY_ANSWER_CODE } from "@/quiz/types/memory/logic";

/**
 * 记忆模式走**与刷题模式同一个**键盘分发（`features/appShortcuts.ts`）。
 *
 * 这组用例守两件事：
 *   1. 记忆题型的按键（知道 / 模糊 / 忘记 / 下一题 / 记错了）经统一分发后
 *      落到 session 的对应方法上；
 *   2. 上下文守卫仍然保守——按钮上的 Space / Enter 让给原生点击，
 *      对话框里的按键不穿透（这两条曾经是记忆模式自己写守卫时踩过的坑）。
 */

const MEMORY_QUESTION: Question = {
  id: "m1",
  type: "memory",
  question: "取得进步",
  answer: "make progress",
};

function makeMemorySession(
  overrides: {
    showResult?: boolean;
    isSessionActive?: boolean;
    selectedAnswers?: number[];
  } = {},
) {
  return {
    currentQuestion: MEMORY_QUESTION,
    showResult: overrides.showResult ?? false,
    isSessionActive: overrides.isSessionActive ?? true,
    globalSettings: {
      soundEnabled: false,
      autoSubmitOnSelection: false,
      autoNextOnCorrect: false,
    },
    selectedAnswers: overrides.selectedAnswers ?? [],
    submit: vi.fn(),
    advanceQuestionFlow: vi.fn(),
    changeAnswer: vi.fn(),
    exitSession: vi.fn(),
    copyCurrentQuestion: vi.fn(),
    startImport: vi.fn(),
    exportProgress: vi.fn(),
  } as unknown as KeyboardSession & {
    submit: ReturnType<typeof vi.fn>;
    advanceQuestionFlow: ReturnType<typeof vi.fn>;
    changeAnswer: ReturnType<typeof vi.fn>;
    exitSession: ReturnType<typeof vi.fn>;
  };
}

const ui: KeyboardUiActions = {
  toggleReview: () => {},
  toggleSettings: () => {},
};

function mkEvent(
  init: Partial<KeyboardEvent> & {
    target?: HTMLElement;
    keyCode?: number;
  } = {},
): KeyboardEvent {
  const e: any = {
    key: init.key ?? " ",
    code: init.code ?? "Space",
    keyCode: init.keyCode ?? 0,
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

describe("记忆模式：题目级按键", () => {
  it("`Space` / `Enter` = 知道，并直接提交", () => {
    const session = makeMemorySession();
    const handler = createAppKeyboardHandler(session, ui);

    handler(mkEvent({ code: "Space", key: " " }));
    expect(session.selectedAnswers).toEqual([MEMORY_ANSWER_CODE.know]);
    expect(session.submit).toHaveBeenCalledOnce();

    session.selectedAnswers = [];
    handler(mkEvent({ code: "Enter", key: "Enter" }));
    expect(session.selectedAnswers).toEqual([MEMORY_ANSWER_CODE.know]);
    expect(session.submit).toHaveBeenCalledTimes(2);
  });

  it("`'` = 模糊；`;` = 忘记", () => {
    const session = makeMemorySession();
    const handler = createAppKeyboardHandler(session, ui);

    handler(mkEvent({ code: "Quote", key: "'" }));
    expect(session.selectedAnswers).toEqual([MEMORY_ANSWER_CODE.fuzzy]);

    session.selectedAnswers = [];
    handler(mkEvent({ code: "Semicolon", key: ";" }));
    expect(session.selectedAnswers).toEqual([MEMORY_ANSWER_CODE.forget]);
  });

  it("答案页：`Space` = 下一题，`;` / `'` = 切换自评档位", () => {
    const session = makeMemorySession({ showResult: true });
    const handler = createAppKeyboardHandler(session, ui);

    handler(mkEvent({ code: "Space", key: " " }));
    expect(session.advanceQuestionFlow).toHaveBeenCalledOnce();

    handler(mkEvent({ code: "Semicolon", key: ";" }));
    expect(session.changeAnswer).toHaveBeenNthCalledWith(1, "forget");

    handler(mkEvent({ code: "Quote", key: "'" }));
    expect(session.changeAnswer).toHaveBeenNthCalledWith(2, "fuzzy");
  });

  it("`Esc` = 结束本轮（会话进行中）", () => {
    const session = makeMemorySession({ isSessionActive: true });

    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ key: "Escape", code: "Escape" }));

    expect(session.exitSession).toHaveBeenCalledOnce();
  });

  it("`Esc` 在首页（没有进行中的会话）不做事", () => {
    const session = makeMemorySession({ isSessionActive: false });

    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ key: "Escape", code: "Escape" }));

    expect(session.exitSession).not.toHaveBeenCalled();
  });
});

describe("记忆模式：上下文守卫（与刷题模式同一套）", () => {
  it("`Space` / `Enter` 落在按钮上时让给原生点击，避免一次按键走两遍", () => {
    const session = makeMemorySession({ showResult: true });
    const button = document.createElement("button");
    const ev = mkEvent({ code: "Space", key: " ", target: button });

    createAppKeyboardHandler(session, ui)(ev);

    expect(session.advanceQuestionFlow).not.toHaveBeenCalled();
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("题干页：`Enter` / `Space` 聚焦在任意按钮 / 链接上时绝不劫持为「知道」", () => {
    const session = makeMemorySession({ showResult: false });
    const handler = createAppKeyboardHandler(session, ui);

    const forgetBtn = document.createElement("button");
    const enterEv = mkEvent({ code: "Enter", key: "Enter", target: forgetBtn });
    const spaceEv = mkEvent({ code: "Space", key: " ", target: forgetBtn });
    const numpadEv = mkEvent({
      code: "NumpadEnter",
      key: "Enter",
      target: forgetBtn,
    });
    const link = document.createElement("a");
    link.setAttribute("href", "#");
    const linkEv = mkEvent({ code: "Enter", key: "Enter", target: link });

    handler(enterEv);
    handler(spaceEv);
    handler(numpadEv);
    handler(linkEv);

    expect(session.submit).not.toHaveBeenCalled();
    expect(session.selectedAnswers).toEqual([]);
    expect(enterEv.preventDefault).not.toHaveBeenCalled();
    expect(spaceEv.preventDefault).not.toHaveBeenCalled();
    expect(numpadEv.preventDefault).not.toHaveBeenCalled();
    expect(linkEv.preventDefault).not.toHaveBeenCalled();

    // 非激活键（' / ;）在按钮上仍保持快捷自评能力
    const semiEv = mkEvent({ code: "Semicolon", key: ";", target: forgetBtn });
    handler(semiEv);
    expect(session.selectedAnswers).toEqual([MEMORY_ANSWER_CODE.forget]);
    expect(session.submit).toHaveBeenCalledOnce();
  });

  it("非填空输入框（如侧边栏搜索框）按 Esc 不退出进行中的记忆会话", () => {
    const session = makeMemorySession({ isSessionActive: true });
    const searchInput = document.createElement("input");
    const ev = mkEvent({ key: "Escape", code: "Escape", target: searchInput });

    createAppKeyboardHandler(session, ui)(ev);

    expect(session.exitSession).not.toHaveBeenCalled();
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it("模态框打开但焦点停在 body（如 LazyDialog 阻止自动聚焦）时，底层按键不泄漏", () => {
    const session = makeMemorySession({ isSessionActive: true });
    const spyUi: KeyboardUiActions = {
      toggleReview: vi.fn(),
      toggleSettings: vi.fn(),
    };
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);

    try {
      const handler = createAppKeyboardHandler(session, spyUi);
      handler(mkEvent({ code: "Space", key: " ", target: document.body }));
      handler(mkEvent({ code: "Semicolon", key: ";", target: document.body }));
      handler(
        mkEvent({ code: "Escape", key: "Escape", target: document.body }),
      );
      handler(
        mkEvent({
          metaKey: true,
          key: SHORTCUTS.toggleSettings,
          target: document.body,
        }),
      );

      expect(session.submit).not.toHaveBeenCalled();
      expect(session.exitSession).not.toHaveBeenCalled();
      expect(spyUi.toggleSettings).not.toHaveBeenCalled();
    } finally {
      document.body.removeChild(dialog);
    }
  });

  it("可切换面板打开且焦点在 body 时，允许 ⌘I / ⌘O 切换，但仍阻断题目键与嵌套非可切换浮层", () => {
    const session = makeMemorySession({ isSessionActive: true });
    const spyUi: KeyboardUiActions = {
      toggleReview: vi.fn(),
      toggleSettings: vi.fn(),
    };
    const panel = document.createElement("div");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("data-dialog-shortcut", "toggleSettings");
    document.body.appendChild(panel);

    try {
      const handler = createAppKeyboardHandler(session, spyUi);
      handler(mkEvent({ code: "Space", key: " ", target: document.body }));
      expect(session.submit).not.toHaveBeenCalled();

      handler(
        mkEvent({
          metaKey: true,
          key: SHORTCUTS.toggleReview,
          target: document.body,
        }),
      );
      expect(spyUi.toggleReview).toHaveBeenCalledOnce();

      // 叠加一层不可切换的确认框 / 菜单后，面板快捷键也不再穿透
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      document.body.appendChild(menu);
      try {
        handler(
          mkEvent({
            metaKey: true,
            key: SHORTCUTS.toggleSettings,
            target: document.body,
          }),
        );
        expect(spyUi.toggleSettings).not.toHaveBeenCalled();
      } finally {
        document.body.removeChild(menu);
      }
    } finally {
      document.body.removeChild(panel);
    }
  });

  it("下拉菜单 / 右键菜单（role=menu / listbox）打开时阻断答题键与应用快捷键", () => {
    const session = makeMemorySession({ isSessionActive: true });
    const spyUi: KeyboardUiActions = {
      toggleReview: vi.fn(),
      toggleSettings: vi.fn(),
    };
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.appendChild(menu);

    try {
      const handler = createAppKeyboardHandler(session, spyUi);
      handler(mkEvent({ code: "Space", key: " ", target: document.body }));
      handler(mkEvent({ code: "Quote", key: "'", target: document.body }));
      handler(
        mkEvent({ code: "Escape", key: "Escape", target: document.body }),
      );
      handler(
        mkEvent({
          metaKey: true,
          key: SHORTCUTS.toggleReview,
          target: document.body,
        }),
      );

      expect(session.submit).not.toHaveBeenCalled();
      expect(session.exitSession).not.toHaveBeenCalled();
      expect(spyUi.toggleReview).not.toHaveBeenCalled();
    } finally {
      document.body.removeChild(menu);
    }
  });

  it("退场中的浮层（data-state=closed）不误拦按键", () => {
    const session = makeMemorySession({ isSessionActive: true });
    const closing = document.createElement("div");
    closing.setAttribute("role", "dialog");
    closing.setAttribute("data-state", "closed");
    document.body.appendChild(closing);

    try {
      createAppKeyboardHandler(
        session,
        ui,
      )(mkEvent({ code: "Space", key: " ", target: document.body }));
      expect(session.submit).toHaveBeenCalledOnce();
    } finally {
      document.body.removeChild(closing);
    }
  });

  it("输入框里的按键交给浏览器（不要在打字时触发知道 / 忘记）", () => {
    const session = makeMemorySession();
    const input = document.createElement("input");

    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "Space", key: " ", target: input }));

    expect(session.submit).not.toHaveBeenCalled();
    expect(session.selectedAnswers).toEqual([]);
  });

  it("对话框内的按键不穿透（只允许对话框自己的 Esc）", () => {
    const session = makeMemorySession();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const button = document.createElement("button");
    dialog.appendChild(button);
    document.body.appendChild(dialog);

    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "Semicolon", key: ";", target: button }));

    expect(session.submit).not.toHaveBeenCalled();
    expect(session.exitSession).not.toHaveBeenCalled();
    document.body.removeChild(dialog);
  });

  it("已经处理过 / 输入法组词中（含 keyCode 229）的按键不再介入", () => {
    const session = makeMemorySession();

    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "Space", key: " ", isComposing: true }));
    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "Enter", key: "Enter", keyCode: 229 }));
    createAppKeyboardHandler(
      session,
      ui,
    )(mkEvent({ code: "Space", key: " ", defaultPrevented: true }));

    expect(session.submit).not.toHaveBeenCalled();
  });
});

describe("记忆模式：应用级快捷键不再漏", () => {
  it("⌘O / ⌘I 走共用分发表命中 ui 动作", () => {
    const session = makeMemorySession();
    const spyUi: KeyboardUiActions = {
      toggleReview: vi.fn(),
      toggleSettings: vi.fn(),
    };
    const handler = createAppKeyboardHandler(session, spyUi);

    handler(mkEvent({ metaKey: true, key: SHORTCUTS.toggleReview }));
    handler(mkEvent({ metaKey: true, key: SHORTCUTS.toggleSettings }));

    expect(spyUi.toggleReview).toHaveBeenCalledOnce();
    expect(spyUi.toggleSettings).toHaveBeenCalledOnce();
  });

  it("⌘⇧I 整体让给应用级处理，不落进题目级分发", () => {
    const session = makeMemorySession();
    const ev = mkEvent({
      metaKey: true,
      shiftKey: true,
      key: SHORTCUTS.toggleGlobalSettings.toUpperCase(),
    });

    createAppKeyboardHandler(session, ui)(ev);

    expect(session.selectedAnswers).toEqual([]);
    expect(session.submit).not.toHaveBeenCalled();
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });
});
