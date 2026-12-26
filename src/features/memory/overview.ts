import type { MemorySession } from "@/features/memory/MemorySession.svelte";
import type { MemoryProgress } from "@/types";
import { ACTIONABLE_DOT, MASTERED_CHECK, type HeatmapCell } from "@/features/overview/types";
import { getLearningLevelColor } from "@/features/quiz/learningProgress";
import {
    effectiveStability,
    graduateDaysForSettings,
    reviewProgress,
} from "./algorithm";
import {
    memoryLearningStatusOf,
    memoryStatusLabel,
} from "./status";

/**
 * 记忆模式总览的视图模型：热力图格子的「底色 + 标记」。
 *
 * 与刷题模式那份（`features/quiz/overview.ts`）同构——外壳是同一个
 * `OverviewDialog`，差别只在这个函数的算法。
 *
 * ── 四种组合怎么分工 ──────────────────────────────────────────────────
 *
 * ```
 *   未学习                灰底
 *   学习中                灰底 + 一个掌握度色的点（越接近「学出来」越绿）
 *   复习中，还没到期       橙→绿色块（复习得越深越绿）
 *   复习中，今天到期       同一个色块 + 挖出来的点
 *   已掌握                绿底 + 挖出来的对勾（右下角）
 * ```
 *
 * 灰度本身就是信息：**灰 = 还没进复习**。所以学习中的格子不必再自己上色，
 * 掌握度全部压在那一个点上——它和「待复习」的点是同一个形状，只是颜色来源不同。
 *
 * 学习的点复用刷题模式那条学习色带（`getLearningLevelColor`，端点就是
 * `--learning-color-low/high` = success/warning），所以「学习中 → 复习中」的颜色
 * 是连续的一条线，不会在跨状态时跳色。
 *
 * 三张统计卡**不在这里**：它们的 DOM 在 `components/overview/MemoryOverviewCards.svelte`。
 */

/** 复习中的「离毕业还有多远」：与列表 / 筛选栏共用 `reviewProgress` 的公式 */
function reviewColor(item: MemoryProgress, threshold: number): string {
    const t = reviewProgress(item, threshold);
    return `color-mix(in oklab, var(--success) ${(t * 100).toFixed(1)}%, var(--warning))`;
}

/** 学习中的点：`streak / streakToLearn`，还差一次就是最绿的那端 */
function learningColor(streak: number, target: number): string {
    const remaining = Math.min(target, Math.max(1, target - streak));
    return getLearningLevelColor(remaining, target);
}

export function memoryHeatmapCells(session: MemorySession): HeatmapCell[] {
    const graduateDays = graduateDaysForSettings(
        session.memorySettings.graduateReviews,
        session.memorySettings.targetRetention,
    );
    // 学习阶段的门槛就是「连对 N 次学会」里的那个 N（同一个设置项）
    const learnTarget = Math.max(
        1,
        session.appState.settings.correctStreakToMaster,
    );
    const schedule = session.schedule;
    const activeLearningIds = session.activeLearningIds;

    return session.questions.map((question) => {
        const item = session.progress[question.id];
        const inActiveRound = activeLearningIds.has(question.id);
        const status = memoryLearningStatusOf(item, inActiveRound);

        if (status === "unlearned") {
            return {
                id: question.id,
                status: memoryStatusLabel(undefined),
            };
        }

        if (status === "mastered") {
            return {
                id: question.id,
                status: memoryStatusLabel(item),
                paint: { className: "bg-success" },
                mark: MASTERED_CHECK,
            };
        }

        if (status === "learning") {
            const streak = item?.state === "learning" ? item.streak : 0;
            return {
                id: question.id,
                status: `学习中 ${streak}/${learnTarget}`,
                mark: {
                    kind: "dot",
                    ink: {
                        tone: "accent",
                        color: learningColor(streak, learnTarget),
                    },
                },
            };
        }

        // 复习中：今天到期 → 加一个点；还没到期 → 只上色，别催
        const stabilityDays = Math.max(1, Math.round(effectiveStability(item!)));
        const label = `复习中 · 稳定 ${stabilityDays}/${graduateDays} 天`;
        const paint = { color: reviewColor(item, graduateDays) };
        if (!schedule.isDueToday(question.id)) {
            return { id: question.id, status: label, paint };
        }
        return {
            id: question.id,
            status: `${label}，今天到期`,
            paint,
            mark: ACTIONABLE_DOT,
        };
    });
}
