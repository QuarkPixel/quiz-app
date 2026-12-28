/**
 * 应用级键盘分发：**刷题模式与记忆模式共用这一份**。
 *
 * 以前这里是 `quiz/session/keyboardHandler.ts`（只服务刷题模式），记忆模式在
 * `MemoryView.svelte` 里另抄了一份。两份一分开，后加的应用级快捷键就只会落在
 * 其中一边——所以现在按**能力**分发：
 *
 *   - 应用级动作（总览 / 设置 / 复制 / 全局设置 / 立即同步）走
 *     `SHORTCUTS` + `APP_SHORTCUTS` 这一份注册表，两个模式行为一致；
 *   - 只有某一个模式有的能力（活动池、本轮会话）声明成可选成员，
 *     宿主没实现就自然跳过，不需要 `if (mode === …)` 这种分支。
 *
 * 题目级按键仍然全部交给题型注册表（`getKeyboardAction`），这里只做
 * 「该不该拦这次按键」的上下文判定。
 */

import { SHORTCUTS, SHORTCUT_IDS, type ShortcutId } from "@/config";
import { appSound } from "@/sound";
import {
  hasOpenModalOverlay,
  hasSelectedText,
  isActivationKey,
  isEditingTarget,
  isImeComposing,
  isInsideSwitchableDialog,
  isInteractiveTarget,
  isMultilineEditingTarget,
  isTargetInsideModalDialog,
} from "@/features/quiz/keyboard";
import type {
  CopyQuestionOptions,
  CopyQuestionResult,
  KeyboardUiActions,
} from "@/quiz/session/types";
import type { QuizSecondaryAction } from "@/quiz/session/QuizSession.svelte";
import { QUESTION_TYPES_LOGIC } from "@/quiz/types/registry-logic";
import { QuestionCopyPattern } from "@/quiz/types/types";
import type {
  QuestionKeyboardAction,
  ShuffledOption,
} from "@/quiz/types/types";
import type { MemoryAnswerKind } from "@/quiz/types/memory/logic";
import type { GlobalSettings, Question } from "@/types";

/**
 * 键盘层需要的最小会话形状。
 *
 * 刻意按**结构**声明而不是引用 `QuizSession`：记忆模式的 `MemorySession`
 * 直接结构化满足它，不必继承 / 不必断言，也不会因为少了某个刷题专属字段
 * 就整体不兼容。
 */
export interface KeyboardSession {
  currentQuestion: Question | null;
  showResult: boolean;
  globalSettings: GlobalSettings;
  /** 题型级动作会写它（选项 / 自评结果） */
  selectedAnswers: number[];
  /** 刷题模式才有：单选 / 判断选中即提交 */
  readonly autoSubmitOnSelection?: boolean;
  /** 刷题模式才有：乱序后的选项 */
  shuffledOptions?: ShuffledOption[];
  /** 刷题模式才有：填空输入 */
  blankAnswerInputs?: string[];
  /** 刷题模式才有：新题入池预览态 */
  isPreviewingNewQuestion?: boolean;
  /** 记忆模式才有：本轮会话是否正在进行（决定 Esc 是否要退出本轮） */
  isSessionActive?: boolean;

  copyCurrentQuestion(
    options?: CopyQuestionOptions,
    pattern?: QuestionCopyPattern,
  ): Promise<CopyQuestionResult>;
  /** 刷题模式才有：复制预览中的新题 */
  copyPreviewQuestion?(
    options?: CopyQuestionOptions,
    pattern?: QuestionCopyPattern,
  ): Promise<CopyQuestionResult>;

  submit(): void;
  /** 刷题模式才有：题目刚展示后的短暂防误触窗口 */
  isSubmitCoolingDown?(): boolean;
  advanceQuestionFlow(): void;
  /** 记忆模式才有：答案页切换自评档位 */
  changeAnswer?(kind: MemoryAnswerKind): void;
  exitSession?(): void;

  /** 刷题模式才有：底部主按钮左侧的次级辅助动作（视作正确 / 跳过当前重写） */
  readonly secondaryAction?: QuizSecondaryAction;
  /** 刷题模式才有：执行当前次级辅助动作 */
  runSecondaryAction?(): void;
  /** 刷题模式才有：展开 / 收起活动池 */
  togglePool?(): void;
}

/** 一次按键是否被这个 action 消费（消费了才 preventDefault）。 */
type ShortcutRunner = (event: KeyboardEvent) => boolean;

/**
 * ⌘/Ctrl + 单键 的分发表。
 *
 * 类型是 `Record<ShortcutId, …>`：`SHORTCUTS` 里新增一个键，这里少写一项就
 * 编译不过——注册表与分发不会各自漂移。值为 `null` = 有意交给别人处理。
 */
function buildModHandlers(
  session: KeyboardSession,
  ui: KeyboardUiActions,
): Record<ShortcutId, ShortcutRunner | null> {
  return {
    // ⌘B 归 Sidebar 的 context 管（它管着侧边栏的开合状态）
    sidebar: null,
    // ⌘⇧I 由窗口级的应用监听打开全局设置，见 `globalSettingsShortcut.ts`
    toggleGlobalSettings: null,
    // ⌘Y 由 AppShell 的窗口监听做「点一下同步指示点」，见 `sync/shortcut.ts`
    syncNow: null,

    togglePool:
      ui.togglePool || session.togglePool
        ? () => {
            if (ui.togglePool) ui.togglePool();
            else session.togglePool?.();
            return true;
          }
        : null,
    toggleReview: () => {
      ui.toggleReview();
      return true;
    },
    toggleSettings: () => {
      ui.toggleSettings();
      return true;
    },
    copyQuestion: (event) => {
      // 打字中 / 选中了文本：把 ⌘C 留给浏览器
      if (isEditingTarget(event) || hasSelectedText()) return false;
      if (session.isPreviewingNewQuestion && session.copyPreviewQuestion) {
        void session.copyPreviewQuestion(
          { announce: true },
          QuestionCopyPattern.QuestionWithAnswer,
        );
        return true;
      }
      void session.copyCurrentQuestion({ announce: true });
      return true;
    },
  };
}

/**
 * 按键字母 → 快捷键 id。
 *
 * 从 `SHORTCUTS` 推出来，不手抄一份字母表。下面这两个要跳过，它们在这一层
 * 没有处理器（`buildModHandlers` 里是 `null`），进表只会白占一个键位：
 *   - `toggleGlobalSettings`：带 ⇧、而且和 `toggleSettings` 共用字母 `i`，
 *     进表会互相覆盖（带 ⇧ 的版本在 `isGlobalSettingsShortcut` 那里整体放行）；
 *   - `syncNow`：⌘Y 有自己的窗口监听（`sync/shortcut.ts`）。
 */
const MOD_KEY_TO_ID = new Map<string, ShortcutId>(
  SHORTCUT_IDS.filter(
    (id) => id !== "toggleGlobalSettings" && id !== "syncNow",
  ).map((id) => [SHORTCUTS[id], id]),
);

/** 可在彼此之间直接关闭或互相切换的面板快捷键（焦点在面板内也允许触发）。 */
const SWITCHABLE_DIALOG_SHORTCUTS: ReadonlySet<ShortcutId> = new Set([
  "toggleReview",
  "toggleSettings",
]);

export function createAppKeyboardHandler(
  session: KeyboardSession,
  ui: KeyboardUiActions,
): (event: KeyboardEvent) => void {
  const modHandlers = buildModHandlers(session, ui);

  return (event: KeyboardEvent) => {
    if (event.defaultPrevented || isImeComposing(event)) return;

    const isMod = event.metaKey || event.ctrlKey;
    const target =
      typeof Element !== "undefined" && event.target instanceof Element
        ? event.target
        : null;
    const inOverlay = hasOpenModalOverlay(event);
    const inBlankInput = target?.classList.contains("blank-input") === true;

    // Cmd/Ctrl + 单键：应用级快捷键 & 题目级修饰键快捷键（⇧ / ⌥ 组合不在此列）
    if (isMod && !event.altKey && !event.shiftKey) {
      const id = MOD_KEY_TO_ID.get(event.key.toLowerCase());
      if (inOverlay) {
        if (
          id &&
          SWITCHABLE_DIALOG_SHORTCUTS.has(id) &&
          isInsideSwitchableDialog(event)
        ) {
          if (modHandlers[id]?.(event)) event.preventDefault();
        }
        return;
      }
      if (id) {
        if (modHandlers[id]?.(event)) event.preventDefault();
        return;
      }
      const isEnter =
        event.code === "Enter" ||
        event.code === "NumpadEnter" ||
        event.key === "Enter";
      const isSpace = event.key === " ";
      if (isEnter || isSpace) {
        const action = session.secondaryAction ?? "none";
        switch (action) {
          case "none":
            break;
          case "treat-as-correct":
            session.runSecondaryAction?.();
            event.preventDefault();
            break;
          case "skip-retry":
            if (isEnter) {
              session.runSecondaryAction?.();
              event.preventDefault();
            }
            break;
        }
      }
      return;
    }

    // 任何带修饰键（⌘ / Ctrl / Alt）的组合都不进入题目级分发：
    // 浏览器快捷键（如 ⌘⌥I 开发者工具、⌘⇧I 全局设置、Ctrl+Shift+C）必须原样放行。
    if (isMod || event.altKey) return;

    // 模态浮层打开时，非修饰键一律不穿透到底层会话；
    // 弹窗内单行输入框按 Enter 失焦（让依赖 `onchange` 落盘的设置项立即生效），
    // 多行编辑区（textarea / contenteditable）保留原生换行。
    if (inOverlay) {
      if (
        event.code === "Enter" &&
        isTargetInsideModalDialog(event) &&
        isEditingTarget(event) &&
        !isMultilineEditingTarget(event)
      ) {
        (target as HTMLElement | null)?.blur();
      }
      return;
    }

    // 非填空输入框（如侧边栏搜索框）聚焦时，包括 Esc 在内的普通按键都交还给编辑器
    if (isEditingTarget(event) && !inBlankInput) return;

    // Esc：记忆模式「退出本轮」（刷题模式没有这个概念，不实现就不响应）
    if (event.key === "Escape") {
      if (session.isSessionActive) session.exitSession?.();
      return;
    }

    if (inBlankInput && event.code === "Space") return;

    const question = session.currentQuestion;
    if (!question) return;

    const logic = QUESTION_TYPES_LOGIC[question.type];
    const action = logic?.getKeyboardAction(
      {
        question,
        showResult: session.showResult,
        autoSubmitOnSelection: session.autoSubmitOnSelection ?? false,
        shuffledOptions: session.shuffledOptions ?? [],
        selectedAnswers: session.selectedAnswers,
        blankAnswerInputs: session.blankAnswerInputs ?? [],
      },
      {
        key: event.key.toLowerCase(),
        code: event.code,
        scope: inBlankInput ? "blank-input" : "global",
      },
    );
    if (!action) return;

    // Enter / Space 落在原生 / ARIA 交互目标上时必须保留默认点击行为
    // （无论动作类型是什么，包括记忆模式题干页的「知道」，绝不能劫持聚焦在
    // 忘记 / 模糊 / 退出本轮 / 设置等按钮上的回车或空格）；
    // 非激活键（如 1–4、A–D、'、;）在非编辑交互控件上保持快捷响应。
    if (!inBlankInput && isInteractiveTarget(event) && isActivationKey(event)) {
      return;
    }

    if (runQuestionAction(session, action)) event.preventDefault();
  };
}

/** 执行题型给出的动作；返回是否真的做了事（没做就不吃这次按键）。 */
function runQuestionAction(
  session: KeyboardSession,
  action: QuestionKeyboardAction | null,
): boolean {
  if (!action) return false;

  switch (action.kind) {
    case "next":
      // 与按钮共用同一个语义：只有用户主动推进才响；自动下一题 / 标熟推进
      // 走各自的 session 方法，不经过这里。
      appSound.play("next-question");
      session.advanceQuestionFlow();
      return true;
    case "submit":
      if (session.isSubmitCoolingDown?.()) return true;
      session.submit();
      return true;
    // 记忆模式专用的两个改判动作：宿主没实现就说明当前模式没有这个动作
    case "mark-wrong":
      if (!session.changeAnswer) return false;
      session.changeAnswer("forget");
      return true;
    case "mark-fuzzy":
      if (!session.changeAnswer) return false;
      session.changeAnswer("fuzzy");
      return true;
    case "set-selected-answers":
      session.selectedAnswers = action.value;
      if (action.autoSubmit) session.submit();
      return true;
  }
}
