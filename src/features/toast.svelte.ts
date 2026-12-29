/**
 * 全局提示（Toast）。
 *
 * **单例 + 在 `App.svelte` 里只渲染一份**：提示属于整个页面，不属于某个面板。
 * 以前每个视图各挂一份 `<AlertToast>`，于是：
 *   - 同一时刻挂着的就有好几份（侧边栏 + 内容区 + 设置弹窗），各弹各的；
 *   - 挂在设置弹窗里的那份还被 Dialog 的层级和 `overflow-hidden` 夹着，
 *     提示看起来像「弹窗里的弹窗」，关掉弹窗提示也跟着没了。
 *
 * 现在谁都可以 `toastStore.show(...)`，出现的位置只有一处、在弹窗之上。
 */

/** Toast 可见时长（毫秒）。 */
export const TOAST_DURATION_MS = 2200;

/** 带操作按钮的 Toast 可见时长（毫秒），留出点击余量。 */
export const TOAST_ACTION_DURATION_MS = 4500;

/** Toast 淡出后清理 DOM 节点的延迟（毫秒）。 */
export const TOAST_FADE_MS = 250;

export type ToastVariant = "default" | "success" | "destructive";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

/**
 * 抛一条提示的入口签名。
 *
 * `toastStore.show` 本身就是这个形状，各 session 的 `deps.toast` 也是——
 * 全项目只此一份定义，别在别处再写一遍（曾经 `sound/` 与 `QuizSession`
 * 各抄过一份）。
 */
export type Toast = (
  title: string,
  description?: string,
  variant?: ToastVariant,
  action?: ToastAction,
) => void;

export interface ToastMessage {
  title: string;
  description?: string;
  variant: ToastVariant;
  action?: ToastAction;
}

type ToastPhase =
  | { kind: "idle" }
  | { kind: "showing"; message: ToastMessage }
  | { kind: "fading"; message: ToastMessage };

export class ToastStore {
  /** 显式三态：空闲 → 展示中 → 退场中（悬停可从退场拉回展示）。 */
  private phase: ToastPhase = $state({ kind: "idle" });

  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private clearTimer: ReturnType<typeof setTimeout> | null = null;

  /** 当前要显示的那条；`null` = 没有（连容器都不渲染） */
  get current(): ToastMessage | null {
    return this.phase.kind === "idle" ? null : this.phase.message;
  }

  /** 进场 / 出场用；出场动画放完才回到 `idle` */
  get visible(): boolean {
    return this.phase.kind === "showing";
  }

  /**
   * 弹一条提示。
   *
   * 连着弹多条时后一条直接顶掉前一条（计时重新开始）——同时叠好几个提示
   * 只会挡住页面，用户也读不过来。
   */
  show(
    title: string,
    description?: string,
    variant: ToastVariant = "default",
    action?: ToastAction,
  ): void {
    this.clearTimers();
    this.phase = {
      kind: "showing",
      message: { title, description, variant, action },
    };
    this.startHideTimer(action ? TOAST_ACTION_DURATION_MS : TOAST_DURATION_MS);
  }

  /** 鼠标停在提示上：先别消失（即使已在淡出也立刻拉回展示）。 */
  hold(): void {
    this.clearTimers();
    if (this.phase.kind === "fading") {
      this.phase = { kind: "showing", message: this.phase.message };
    }
  }

  /** 鼠标移开：接着计时。 */
  release(): void {
    if (this.phase.kind === "showing") {
      this.startHideTimer(
        this.phase.message.action
          ? TOAST_ACTION_DURATION_MS
          : TOAST_DURATION_MS,
      );
    }
  }

  /** 立刻收掉（测试隔离、以及「不想再看了」的场合）。 */
  dismiss(): void {
    this.clearTimers();
    this.phase = { kind: "idle" };
  }

  private startHideTimer(durationMs = TOAST_DURATION_MS): void {
    if (this.hideTimer !== null) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      if (this.phase.kind !== "showing") return;
      this.phase = { kind: "fading", message: this.phase.message };
      // 出场动画放完再把它从 DOM 里拿掉
      this.clearTimer = setTimeout(() => {
        this.clearTimer = null;
        if (this.phase.kind === "fading") {
          this.phase = { kind: "idle" };
        }
      }, TOAST_FADE_MS);
    }, durationMs);
  }

  private clearTimers(): void {
    if (this.hideTimer !== null) clearTimeout(this.hideTimer);
    if (this.clearTimer !== null) clearTimeout(this.clearTimer);
    this.hideTimer = null;
    this.clearTimer = null;
  }
}

export const toastStore = new ToastStore();
