import { fillActivePool } from "@/algorithm";
import { buildRuntimeState, shouldRequeueActivePoolItem } from "@/store";
import { sanitizeBankSettings } from "@/bankSettings";
import type {
  ActivePoolItem,
  Question,
  QuestionType,
  QuizQuestionType,
  RuntimeState,
  StoredState,
  BankSettings,
} from "@/types";

/** `BankSettings` 中所有布尔开关字段的键名。 */
export type BooleanBankSettingKey = {
  [K in keyof BankSettings]: BankSettings[K] extends boolean ? K : never;
}[keyof BankSettings];

/**
 * 刷题模式「答题行为」区的动态开关定义。
 *
 * 按题库实际包含的题型声明可见条件（`whenHasAnyType`），避免在设置面板模板里
 * 零散手写 `if (hasBlank)` 之类的特判；后续新增其他题型专属行为开关直接在此登记即可。
 */
export interface QuizBehaviorSettingDef {
  /** 对应 `BankSettings` 中的布尔字段名 */
  key: BooleanBankSettingKey;
  /** DOM id（供 Label / Switch 关联） */
  id: string;
  /** 开关文案 */
  label: string;
  /** 可选说明提示（文案已自解释时省略） */
  tooltip?: {
    ariaLabel: string;
    content: string;
  };
  /** 仅当题库包含列表中的任意一种题型时显示；省略表示适用于所有刷题题库 */
  whenHasAnyType?: readonly QuizQuestionType[];
}

export const QUIZ_BEHAVIOR_SETTINGS: readonly QuizBehaviorSettingDef[] = [
  {
    key: "notifyNewQuestionInPool",
    id: "notify-new-question",
    label: "新题入池时预览",
    tooltip: {
      ariaLabel: "关于新题入池预览",
      content: "有新题进入活动题池时插入预览",
    },
  },
  {
    key: "autoSubmitOnSelection",
    id: "auto-submit-on-selection",
    label: "选中答案自动提交",
    tooltip: {
      ariaLabel: "关于自动提交",
      content: "单选 / 判断题选中时，自动提交答案",
    },
    whenHasAnyType: ["single", "judgment"],
  },
  {
    key: "autoNextOnCorrect",
    id: "auto-next-on-correct",
    label: "答对自动下一题",
  },
  {
    key: "retryBlankOnWrong",
    id: "retry-blank-on-wrong",
    label: "填空答错后需重写",
    whenHasAnyType: ["blank"],
  },
];

/** 根据当前题库包含的题型，筛出应显示的「答题行为」设置项。 */
export function getVisibleQuizBehaviorSettings(
  availableTypes: readonly QuestionType[],
): readonly QuizBehaviorSettingDef[] {
  const typeSet = new Set(availableTypes);
  return QUIZ_BEHAVIOR_SETTINGS.filter(
    (item) =>
      !item.whenHasAnyType ||
      item.whenHasAnyType.length === 0 ||
      item.whenHasAnyType.some((type) => typeSet.has(type)),
  );
}

interface ReconcileSettingsResult {
  state: RuntimeState;
  shouldSelectNext: boolean;
}

function toStoredStateLike(runtimeState: RuntimeState): StoredState {
  return {
    masteredIds: runtimeState.masteredIds,
    masteredMistakes: runtimeState.masteredMistakes,
    activePool: runtimeState.activePool,
    currentRound: runtimeState.currentRound,
    filterType: runtimeState.filterType,
    settings: runtimeState.settings,
    ui: runtimeState.ui,
    // 改设置不是「换一道题」：屏上会话与重置墓碑都要原样带着。
    // 漏掉 `quizSession` 会让「调一下连对门槛 → 刷新」变成换一道题；
    // 漏掉 `resetRev` 会让这次重置在下次同步时被旧进度复活。
    quizSession: runtimeState.quizSession,
    resetRev: runtimeState.resetRev,
  };
}

function trimActivePool(
  activePool: ActivePoolItem[],
  targetSize: number,
  currentQuestionId?: string,
): ActivePoolItem[] {
  if (activePool.length <= targetSize) return [...activePool];

  const trimmed = activePool.slice(0, targetSize);
  if (!currentQuestionId || targetSize === 0) return trimmed;

  const hasCurrent = trimmed.some((item) => item.id === currentQuestionId);
  if (hasCurrent) return trimmed;

  const currentItem = activePool.find((item) => item.id === currentQuestionId);
  if (!currentItem) return trimmed;

  trimmed[targetSize - 1] = currentItem;
  return trimmed;
}

function applyThresholds(
  activePool: ActivePoolItem[],
  masteredIds: string[],
  masteredMistakes: Record<string, boolean>,
  settings: BankSettings,
): {
  activePool: ActivePoolItem[];
  masteredIds: string[];
  masteredMistakes: Record<string, boolean>;
} {
  const masteredSet = new Set(masteredIds);
  const nextMasteredMistakes = { ...(masteredMistakes ?? {}) };
  const remained: ActivePoolItem[] = [];

  for (const item of activePool) {
    const requiredStreak = item.hasEverMistaken
      ? settings.correctStreakAfterMistake
      : settings.correctStreakToMaster;

    if (item.consecutiveCorrect >= requiredStreak) {
      masteredSet.add(item.id);
      nextMasteredMistakes[item.id] = item.hasEverMistaken;
      continue;
    }

    remained.push(item);
  }

  return {
    activePool: remained,
    masteredIds: [...masteredSet],
    masteredMistakes: nextMasteredMistakes,
  };
}

export { sanitizeBankSettings };

export function reconcileAfterSettingsChange(
  questions: Question[],
  runtimeState: RuntimeState,
  currentQuestionId?: string,
): ReconcileSettingsResult {
  const sanitizedSettings = sanitizeBankSettings(runtimeState.settings);
  const shownActivePool = runtimeState.activePool.filter(
    (item) => !shouldRequeueActivePoolItem(item),
  );

  const trimmedActivePool = trimActivePool(
    shownActivePool,
    sanitizedSettings.activePoolSize,
    currentQuestionId,
  );

  const thresholdApplied = applyThresholds(
    trimmedActivePool,
    runtimeState.masteredIds,
    runtimeState.masteredMistakes ?? {},
    sanitizedSettings,
  );

  const rebuilt = buildRuntimeState(questions, {
    ...toStoredStateLike(runtimeState),
    settings: sanitizedSettings,
    activePool: thresholdApplied.activePool,
    masteredIds: thresholdApplied.masteredIds,
    masteredMistakes: thresholdApplied.masteredMistakes,
  });

  const filled = fillActivePool(rebuilt);
  const shouldSelectNext =
    !!currentQuestionId &&
    !filled.activePool.some((item) => item.id === currentQuestionId);

  return {
    state: filled,
    shouldSelectNext,
  };
}
