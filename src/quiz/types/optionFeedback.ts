/**
 * 选择题选项的声音（单选 / 多选 / 判断共用）。
 *
 * 三种题型、两种设置下的规则不一样，但判据都是同一句：「这一下点击有没有
 * 真的改变选中状态，改变之后会不会马上有别的反馈」：
 *
 *   - 多选：任何时候都要响——选中 `select`、取消 `deselect`；
 *   - 单选 / 判断 + **没开**「选中答案自动提交」：点了要等用户手动提交，
 *     不给一声就像没点上，选中响 `select`；
 *   - 单选 / 判断 + **开了**自动提交：同一下点击紧接着就判分并响
 *     `answer-correct` / `answer-wrong`，这里**不能再响**（一次操作两声）。
 *
 * 声音和总览筛选里的多选**完全一致**（select / deselect）：这个应用里「一项被选上 /
 * 被取消」只有一种听感，不按控件分家——选项多了反而乱。
 *
 * 选项行**不配悬停音**：一屏四五行，鼠标扫过去就是机关枪；悬停音只留给热力图。
 */

import { appSound } from "@/sound";

/** 选中一项（或换到另一项）。 */
export function playOptionSelect(): void {
  appSound.play("option-select");
}

/** 多选里取消一项。 */
export function playOptionDeselect(): void {
  appSound.play("option-deselect");
}
