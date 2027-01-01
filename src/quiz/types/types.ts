import type { Component, Snippet } from "svelte";
import type {
  ExamQuestion,
  Option,
  Question,
  QuestionType,
  TtsSettings,
} from "@/types";
import type { OptionVisualState } from "./optionSurface";

export type { OptionVisualState };

/** shuffled 后保留原索引的选项，用于 single/multiple 的字母反馈 */
export interface ShuffledOption extends Option {
  originalIndex: number;
}

/**
 * Tabler icon 组件类型。Tabler v3 用 Svelte 4 的 `SvelteComponentTyped`
 * 类，不是 Svelte 5 的 `Component` 函数式接口，所以这里用 `any` 兜底
 * 避免类型链炸开。模板里实际使用时 props（size/stroke/class）由 svelte
 * 编译器按运行时校验。
 */
export type IconComponent = any;

/**
 * 答题输入组件的 props。每个题型的 Input.svelte 都接收这套统一 props，
 * 自己挑用得上的字段（如 judgment 不用 shuffledOptions，blank 不用
 * selectedAnswers）。
 *
 * 用 prop + callback 而非 bind: —— Svelte 5 的 bind: 对 class instance
 * field 的 $state（getter/setter-backed）目前不太可靠，prop+callback
 * 等价但稳定。
 */
export interface QuestionInputProps {
  question: Question | ExamQuestion;
  showResult: boolean;
  isCorrect: boolean;
  /**
   * 答案卡片的配色档位（可选，默认 neutral）。
   *
   * 记忆模式用它区分自评结果：知道 = success（首帧绿，随后渐褪为中性灰）、
   * 模糊 = warning、忘记 = destructive。放在这里而不是让组件自己去读 session，
   * 是为了保持「题型组件只吃 props」的约定。
   */
  answerTone?: "neutral" | "success" | "warning" | "destructive";
  readonlyDisplayMode?: "answer" | "preview";
  autoSubmitOnSelection: boolean;
  shuffledOptions: ShuffledOption[];
  selectedAnswers: number[];
  blankAnswerInputs: string[];
  /** 单选 / 多选 / 判断题改 selectedAnswers 时调用 */
  onSelectedAnswersChange?: (value: number[]) => void;
  /** 填空题改 blankAnswerInputs 时调用 */
  onBlankAnswerInputsChange?: (value: string[]) => void;
  /** 单选 / 判断题点击后自动触发提交。多选 / 填空不调用。 */
  onAutoSubmit?: () => void;
  /** 可选自定义选项文本渲染（如考试模式带划重点高亮的选项文本）；省略时默认渲染 `<RichText>` */
  optionText?: Snippet<
    [
      {
        text: string;
        originalIndex: number;
        visualState: OptionVisualState;
      },
    ]
  >;
  /** 可选朗读设置（记忆模式答案卡用于渲染右上角朗读按钮） */
  ttsSettings?: TtsSettings;
  /** 可选朗读请求 ID */
  ttsRequestId?: string;
}

/** 只读预览组件的 props（用于 ReviewView 答案列表）。 */
export interface QuestionReviewProps {
  question: Question | ExamQuestion;
  /** 可选朗读回调（总览具备朗读条件时传入，点击选项或答案文本触发朗读） */
  onSpeakText?: (rawText: string, itemKey: string) => void;
  /** 当前正在朗读的条目键（用于给对应选项或答案提供视觉反馈） */
  activeSpeakKey?: string | null;
}

/** 复制当前题目时需要的答题上下文。 */
export enum QuestionCopyPattern {
  QuestionOnly = "question-only",
  QuestionWithAnswer = "question-with-answer",
  QuestionWithMyAnswerAndAnswer = "question-with-my-answer-and-answer",
}

/** 复制题目时，题型层需要知道的作答上下文。 */
export interface QuestionCopyContext {
  shuffledOptions: ShuffledOption[];
  selectedAnswers: number[];
  blankAnswerInputs: string[];
}

/** 题型层可见的按键信息。故意不直接暴露 DOM KeyboardEvent，保持纯逻辑可测。 */
export interface QuestionKeyboardEvent {
  /** `event.key.toLowerCase()` 的结果，例如 `"a"` / `"enter"` / `" "` */
  key: string;
  /** `event.code`，用于稳定识别 `Space` / `Enter` */
  code: string;
  /**
   * 按键发生的语义区域。
   * - `global`：题目区域的常规全局快捷键
   * - `blank-input`：填空题输入框内
   */
  scope: "global" | "blank-input";
}

/** 题型层识别键盘后返回的结构化动作。 */
export type QuestionKeyboardAction =
  | { kind: "submit" }
  | { kind: "next" }
  /** 记忆模式专用：答案页改判成「忘记」 */
  | { kind: "mark-wrong" }
  /** 记忆模式专用：答案页改判成「模糊」 */
  | { kind: "mark-fuzzy" }
  | {
      kind: "set-selected-answers";
      value: number[];
      autoSubmit?: boolean;
    };

/** 当前答题状态中，题型级键盘逻辑需要知道的最小上下文。 */
export interface QuestionKeyboardContext {
  question: Question;
  showResult: boolean;
  autoSubmitOnSelection: boolean;
  shuffledOptions: ShuffledOption[];
  selectedAnswers: number[];
  blankAnswerInputs: string[];
}

/**
 * 一个题型的「能力声明」。每个题型在 `src/quiz/types/<type>/` 下实现一份，
 * 注册到 `registry.ts`。所有跨题型的 `switch (type)` 都应该改成 dispatch 到这里。
 *
 * 新增题型的步骤：
 *   1. src/quiz/types/<name>/logic.ts 写纯逻辑（含 QuestionTypeLogic 字段）
 *   2. src/quiz/types/<name>/Input.svelte 答题 UI
 *   3. src/quiz/types/<name>/Review.svelte 只读预览
 *   4. src/quiz/types/<name>/index.ts 合并 logic + icon + Input + Review
 *   5. 在 registry-logic.ts 注册 logic；在 registry.ts import index.ts
 *   6. 在 src/types.ts 的 QuestionType union 添加该 id
 */
export interface QuestionTypeDef extends QuestionTypeLogic {
  /** Tabler icon 组件 */
  icon: IconComponent;

  /** 答题输入组件（Phase 3 起 QuizView 用这个渲染）。 */
  Input: Component<QuestionInputProps>;

  /** 只读预览组件（Phase 3 起 ReviewView 用这个渲染）。 */
  Review: Component<QuestionReviewProps>;
}

/**
 * 题型的纯逻辑部分（不含 icon / Svelte 组件）。Node 侧（vite.config）和
 * 浏览器纯逻辑路径都可以加载，避免触发 Tabler icon 子路径解析。
 */
export interface QuestionTypeLogic {
  /** 类型 id，同 Question.type */
  id: QuestionType;

  /** 中文显示名 */
  name: string;

  /** 简短显示名 */
  shortName: string;

  /**
   * 校验题目的 type-specific 字段（answer、options 等）。
   * 不需要校验 id、type、question 本身——那些在 validateQuestions.ts 通用层做。
   *
   * @param item    原始 JSON 对象
   * @param ctx     错误前缀，形如 `"第 5 题（id=single_5）"`；调用方拼到 `${ctx}：xxx`
   */
  validate(item: Record<string, unknown>, ctx: string): string[];

  /**
   * 判分。沿用 QuizView 的两套用户输入：选择类用 selectedAnswers，
   * 填空类用 blankAnswerInputs。同题型只会取自己关心的那一项。
   */
  evaluateAnswer(
    question: Question,
    selectedAnswers: number[],
    blankAnswerInputs: string[],
  ): boolean;

  /** 答案的简短文字摘要，用于 PoolPanel / ReviewView 等概览。 */
  formatAnswerText(question: Question): string;

  /** 当前题目的剪贴板文本。按钮在 QuestionArea，文案由各题型自己生成。 */
  formatCopyText(
    question: Question,
    context: QuestionCopyContext,
    pattern: QuestionCopyPattern,
  ): string;

  /**
   * 答错反馈用的字母（基于 shuffled 后位置）。
   * 仅 single/multiple 有意义；其他题型返回空串。
   */
  getCorrectChoiceLetters(
    question: Question,
    shuffledOptions: ShuffledOption[],
  ): string;

  /**
   * 题型自己的快捷键识别入口。
   *
   * 这里只负责把“某个键”解释成“某个纯逻辑动作”，不直接碰 session / DOM。
   * 例如：
   * - single: `A` → 选择当前 A 选项并自动提交
   * - multiple: `B` → 切换当前 B 选项
   * - blank: 填空输入框内 `Enter` → 提交或下一题
   */
  getKeyboardAction(
    context: QuestionKeyboardContext,
    event: QuestionKeyboardEvent,
  ): QuestionKeyboardAction | null;
}
