import { tick } from "svelte";
import { SvelteSet } from "svelte/reactivity";
import { OVERVIEW_CARD_HIGHLIGHT_MS } from "./constants";

export interface OverviewFocusOptions {
  /** 跳转前回调：清空筛选与搜索词，确保目标在虚拟列表中可见。 */
  onBeforeJump: () => void;
  /** 目标是否为当前正在作答且尚未揭晓答案的题目（为真时跳转后保持收起防剧透）。 */
  isCurrentUnanswered: (id: string) => boolean;
}

/**
 * 刷题 / 记忆总览共用的卡片展开、跳转定位与短时高亮控制器。
 */
export class OverviewFocusController {
  readonly expandedIds = new SvelteSet<string>();
  highlightedId = $state<string | null>(null);
  jumpTargetId = $state<string | null>(null);

  private readonly onBeforeJump: () => void;
  private readonly isCurrentUnanswered: (id: string) => boolean;
  private highlightTimer: ReturnType<typeof setTimeout> | null = null;
  private jumpSeq = 0;

  constructor(options: OverviewFocusOptions) {
    this.onBeforeJump = options.onBeforeJump;
    this.isCurrentUnanswered = options.isCurrentUnanswered;
  }

  toggleExpand(id: string): void {
    if (this.expandedIds.has(id)) this.expandedIds.delete(id);
    else this.expandedIds.add(id);
  }

  async jumpTo(id: string, options?: { expand?: boolean }): Promise<void> {
    const seq = ++this.jumpSeq;
    this.onBeforeJump();

    const shouldExpand = options?.expand ?? !this.isCurrentUnanswered(id);
    if (shouldExpand) {
      this.expandedIds.add(id);
    } else {
      this.expandedIds.delete(id);
    }

    this.highlightedId = id;
    if (this.highlightTimer) clearTimeout(this.highlightTimer);
    this.highlightTimer = setTimeout(() => {
      this.highlightedId = null;
      this.highlightTimer = null;
    }, OVERVIEW_CARD_HIGHLIGHT_MS);

    // 等清筛选后的列表渲染出来，再把目标交给虚拟列表去定位
    await tick();
    if (seq !== this.jumpSeq) return;
    this.jumpTargetId = id;
  }

  onJumpHandled = (): void => {
    this.jumpTargetId = null;
  };

  /** 删除单题或批量删题后，同步清理已展开与高亮状态。 */
  prune(ids: Iterable<string>): void {
    for (const id of ids) {
      this.expandedIds.delete(id);
      if (this.highlightedId === id) this.highlightedId = null;
    }
  }

  /** 覆盖导入新版本题库后，重置全部展开、高亮与挂起跳转状态。 */
  reset(): void {
    this.jumpSeq++;
    this.expandedIds.clear();
    this.highlightedId = null;
    this.jumpTargetId = null;
    if (this.highlightTimer) {
      clearTimeout(this.highlightTimer);
      this.highlightTimer = null;
    }
  }

  destroy(): void {
    this.jumpSeq++;
    if (this.highlightTimer) {
      clearTimeout(this.highlightTimer);
      this.highlightTimer = null;
    }
  }
}
