import type { QuizSession } from "@/quiz/session/QuizSession.svelte";
import type { ActivePoolItem, Question, RuntimeState } from "@/types";
import { ACTIONABLE_DOT, type HeatmapCell } from "@/features/overview/types";
import { getRemainingCorrectLevel } from "./learningProgress";

export interface QuizAccuracyStats {
  /** 至少提交过一次答案的题目数 */
  attempted: number;
  /** 至少提交过一次答案且从未答错的题目数 */
  correct: number;
  /** 至少答错过一次的题目数 */
  mistaken: number;
  /** 正确率百分比（0–100 整数，= 1 - mistaken / attempted）；没有任何提交记录时为 null */
  accuracy: number | null;
}

/**
 * 计算刷题模式总览「正确率」卡片的统计口径：
 * - 分母 `attempted`：所有至少提交过一次答案的题目（已掌握，或活动池中 `consecutiveCorrect > 0 || hasEverMistaken`）
 * - 分子 `mistaken`：其中至少答错过一次的题目（已掌握看 `masteredMistakes`，活动池看 `hasEverMistaken`）
 * - `correct` = `attempted - mistaken`
 * - `accuracy` = `attempted > 0 ? Math.round((correct / attempted) * 100) : null`
 */
export function computeQuizAccuracy(
  questions: readonly Question[],
  state: RuntimeState,
): QuizAccuracyStats {
  const masteredSet = new Set(state.masteredIds);
  const activePoolById = new Map(
    state.activePool.map((item) => [item.id, item]),
  );
  const masteredMistakes = state.masteredMistakes ?? {};

  let attempted = 0;
  let mistaken = 0;

  for (const question of questions) {
    if (masteredSet.has(question.id)) {
      attempted += 1;
      if (masteredMistakes[question.id] === true) {
        mistaken += 1;
      }
      continue;
    }

    const activeItem = activePoolById.get(question.id);
    if (!activeItem) continue;
    if (activeItem.consecutiveCorrect <= 0 && !activeItem.hasEverMistaken) {
      continue;
    }

    attempted += 1;
    if (activeItem.hasEverMistaken) {
      mistaken += 1;
    }
  }

  const correct = attempted - mistaken;
  const accuracy =
    attempted > 0 ? Math.round((correct / attempted) * 100) : null;

  return { attempted, correct, mistaken, accuracy };
}

/**
 * 刷题模式总览的视图模型：热力图格子的「底色 + 标记」。
 *
 * 从 `ReviewView.svelte` 里搬出来的纯计算——组件只负责排版，算数在这里，
 * 也方便单测。记忆模式有一份同构的 `features/memory/overview.ts`。
 *
 * ── 颜色口径（用户口径，别按「哪个颜色好看」改） ────────────────────────
 *
 * ```
 *              还没掌握                已掌握
 *   答错过      红 + 点（该动手）        黄（不画标记）
 *   全程对      黄 + 点（该动手）        绿（不画标记）
 * ```
 *
 * 两条容易看反的地方：
 *   - **红 = 答错过且还没掌握**，不是「已掌握但答错过」。旧版把红色留给了
 *     「掌握的错题」，导致「红」既像危险又像完成，用户口径里这正是困扰来源。
 *   - **已掌握不画对勾**：绿 / 黄本身就是终态，再盖一个勾只是噪音。于是
 *     「有点 = 还得练」成了刷题模式唯一的标记语义。
 *     代价是「已掌握但曾答错」和「没答错但还没掌握」都是黄底，只能靠有没有点分。
 *
 * 已经掌握 ⇒ 一定不在活动池（`processAnswer` 命中连对目标时会把卡从池里摘掉），
 * 所以「已掌握」和「在池」两分支天然互斥，不需要额外判断优先级。
 *
 * 三张统计卡**不在这里**：它们的 DOM 由 `QuizOverview.svelte` 自己写
 * （版式太定制，抽成数据再套模板会走形）。
 */

/** 刷题模式的三种底色。格子与文案各引用一次，别在模板里再写一遍色名 */
const QUIZ_HEAT_COLOR = {
  /** 答错过、还没掌握：红——现在要盯的就是它 */
  lapsed: "bg-destructive",
  /** 没答错过、还没掌握：黄 */
  learning: "bg-warning",
  /** 已掌握但曾答错：黄（和「学习中」同色，靠有没有点区分） */
  masteredLapsed: "bg-warning",
  /** 已掌握且一次没错：绿 */
  masteredClean: "bg-success",
} as const;

export function quizHeatmapCells(session: QuizSession): HeatmapCell[] {
  const masteredSet = new Set(session.appState.masteredIds);
  const activePoolById = new Map(
    session.appState.activePool.map((item) => [item.id, item]),
  );
  const masteredMistakes = session.appState.masteredMistakes ?? {};

  return session.questions.map((question) => {
    if (masteredSet.has(question.id)) {
      const mistaken = masteredMistakes[question.id] === true;
      return {
        id: question.id,
        status: "已掌握",
        paint: {
          className: mistaken
            ? QUIZ_HEAT_COLOR.masteredLapsed
            : QUIZ_HEAT_COLOR.masteredClean,
        },
      };
    }

    const activeItem = activePoolById.get(question.id);
    if (!activeItem) {
      return {
        id: question.id,
        status: "未学习",
      };
    }

    // 在活动池里 → 底色之上再加一个背景色的点，就是「现在轮到你」
    return {
      id: question.id,
      status: describeActive(activeItem, session),
      paint: {
        className: activeItem.hasEverMistaken
          ? QUIZ_HEAT_COLOR.lapsed
          : QUIZ_HEAT_COLOR.learning,
      },
      mark: ACTIONABLE_DOT,
    };
  });
}

/** 活动池里那一格的 tooltip 文案。还没刷过的不报「还需几次」——那个数还没意义 */
function describeActive(item: ActivePoolItem, session: QuizSession): string {
  if (!item.hasBeenShown) return "未刷到";

  const level = getRemainingCorrectLevel(item, session.appState);
  return `还需 ${level} 次答对`;
}
