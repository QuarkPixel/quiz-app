<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { fade } from "svelte/transition";
  import { cn, prefersReducedMotion } from "$lib/utils";
  import { blurPointerActivatedButton } from "$lib/components/PointerBlurButton.svelte";
  import { EASE_OUT } from "@/config/motion";
  import {
    appTts,
    deriveTtsControlState,
    toggleTtsWithErrorHandler,
    type TtsControlPayload,
  } from "@/tts";
  import { toastStore } from "@/features/toast.svelte";
  import DotPattern, { type DotPatternCorner } from "./DotPattern.svelte";
  import { FLASH_ANIMATION_DURATION } from "@/components/quiz/FlashContainer.svelte";

  export type SurfaceTone = "neutral" | "success" | "warning" | "destructive";

  export type ToneSurfaceTts = TtsControlPayload;

  /**
   * 带语义色调底色与配套角落点阵的公共反馈容器。
   *
   * 刷题反馈条与记忆模式答案卡片共用同一套底色、点阵配色、暗色适配与
   * 点击朗读交互，仅通过 `settleSuccess` 区分「正确」态是常驻绿色还是
   * 随氛围光渐褪回中性灰。
   */
  interface Props extends HTMLAttributes<HTMLDivElement> {
    tone?: SurfaceTone;
    /** `tone="success"` 时是否从绿色渐褪回中性灰（记忆答案卡开启，刷题反馈条常驻绿色） */
    settleSuccess?: boolean;
    /** 角落点阵的锚点方向 */
    dotCorner?: DotPatternCorner;
    /** 可选朗读载荷；引擎可用时点击卡片本身即可朗读或停止 */
    tts?: ToneSurfaceTts | null;
    children: Snippet;
  }

  let {
    tone = "neutral",
    settleSuccess = false,
    dotCorner = "bottom-right",
    tts = null,
    class: className,
    role,
    tabindex,
    title,
    onclick,
    onkeydown,
    children,
    ...rest
  }: Props = $props();

  const ttsControl = $derived(
    deriveTtsControlState(
      appTts.status,
      tts?.requestId ?? null,
      Boolean(tts && appTts.canPlay(tts.language)),
    ),
  );

  function triggerSpeak(payload: ToneSurfaceTts): void {
    void toggleTtsWithErrorHandler(payload, (message) => {
      toastStore.show("语音朗读失败", message, "destructive");
    });
  }

  function handleClick(
    event: MouseEvent & { currentTarget: EventTarget & HTMLDivElement },
  ): void {
    onclick?.(event);
    if (!ttsControl.canPlay || !tts || event.defaultPrevented) return;
    // 鼠标/触屏点击后立即释放焦点，避免后续全局 Enter / Space 切题快捷键被劫持
    blurPointerActivatedButton(event);
    // 允许用户划选答案文本复制，拖选结束后不误触发朗读
    if (window.getSelection()?.toString().trim()) return;
    triggerSpeak(tts);
  }

  function handleKeydown(
    event: KeyboardEvent & { currentTarget: EventTarget & HTMLDivElement },
  ): void {
    onkeydown?.(event);
    if (!ttsControl.canPlay || !tts || event.defaultPrevented) return;
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " " && event.code !== "Space") {
      return;
    }
    event.preventDefault();
    triggerSpeak(tts);
  }

  /**
   * 退场淡出开始时冻结进度动画。
   *
   * Svelte 5 不会在 `{#if}` 块退场期间重算节点 class，因此必须通过
   * `onoutrostart` 直接给正在淡出的 DOM 节点加上 `.tone-progress-frozen`。
   */
  function handleProgressOutroStart(event: Event): void {
    const el = event.currentTarget;
    if (el instanceof HTMLElement) {
      el.classList.add("tone-progress-frozen");
    }
  }

  function handleProgressIntroStart(event: Event): void {
    const el = event.currentTarget;
    if (el instanceof HTMLElement) {
      el.classList.remove("tone-progress-frozen");
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex a11y_no_static_element_interactions -->
<div
  class={cn(
    "tone-surface relative isolate overflow-hidden transition-[background-color,color,box-shadow] duration-200 ease-out motion-reduce:transition-none",
    tone === "neutral" && "tone-neutral",
    tone === "success" &&
      (settleSuccess ? "tone-success-settle" : "tone-success"),
    tone === "warning" && "tone-warning",
    tone === "destructive" && "tone-destructive",
    ttsControl.canPlay &&
      "cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring",
    ttsControl.canPlay && ttsControl.isBusy && "tone-tts-busy",
    ttsControl.canPlay && ttsControl.isPlaying && "tone-tts-playing",
    className,
  )}
  style:--tone-settle-ms={`${FLASH_ANIMATION_DURATION}ms`}
  role={role ?? (ttsControl.canPlay ? "button" : undefined)}
  tabindex={tabindex ?? (ttsControl.canPlay ? 0 : undefined)}
  title={title ?? ttsControl.label}
  data-tts-active={ttsControl.canPlay &&
  (ttsControl.isPlaying || ttsControl.isBusy)
    ? ""
    : undefined}
  onclick={handleClick}
  onkeydown={handleKeydown}
  {...rest}
>
  <DotPattern
    variant="corner"
    corner={dotCorner}
    class="tone-surface-dots -z-1 transition-colors duration-200 ease-out motion-reduce:transition-none"
  />
  {#if ttsControl.canPlay && ttsControl.isPlaying}
    <div
      in:fade={{ duration: 0, easing: EASE_OUT }}
      out:fade={{ duration: prefersReducedMotion ? 0 : 480, easing: EASE_OUT }}
      onintrostart={handleProgressIntroStart}
      onoutrostart={handleProgressOutroStart}
      class={cn(
        "tone-surface-progress pointer-events-none absolute inset-x-0 -z-1",
        ttsControl.durationMs
          ? "tone-progress-sweep"
          : "tone-progress-indeterminate",
      )}
      style:--tone-progress-ms={ttsControl.durationMs
        ? `${ttsControl.durationMs}ms`
        : undefined}
      aria-hidden="true"
    ></div>
  {/if}
  {@render children()}
</div>

<style>
  .tone-surface {
    --tone-neutral-bg: color-mix(in oklab, var(--muted) 55%, transparent);
    --tone-success-bg: color-mix(in oklab, var(--success) 6%, transparent);
    --tone-warning-bg: color-mix(in oklab, var(--warning) 6%, transparent);
    --tone-destructive-bg: color-mix(
      in oklab,
      var(--destructive) 5%,
      transparent
    );

    --tone-neutral-dot: var(--muted);
    --tone-success-dot: color-mix(in oklab, var(--success) 18%, transparent);
    --tone-warning-dot: color-mix(in oklab, var(--warning) 20%, transparent);
    --tone-destructive-dot: color-mix(
      in oklab,
      var(--destructive) 16%,
      transparent
    );

    --tone-neutral-progress: color-mix(
      in oklab,
      var(--foreground) 8%,
      transparent
    );
    --tone-success-progress: color-mix(
      in oklab,
      var(--success) 16%,
      transparent
    );
    --tone-warning-progress: color-mix(
      in oklab,
      var(--warning) 18%,
      transparent
    );
    --tone-destructive-progress: color-mix(
      in oklab,
      var(--destructive) 15%,
      transparent
    );

    --tone-neutral-border: color-mix(
      in oklab,
      var(--foreground) 22%,
      transparent
    );
    --tone-success-border: color-mix(in oklab, var(--success) 40%, transparent);
    --tone-warning-border: color-mix(in oklab, var(--warning) 42%, transparent);
    --tone-destructive-border: color-mix(
      in oklab,
      var(--destructive) 40%,
      transparent
    );

    --tone-progress-bg: var(--tone-neutral-progress);
    --tone-active-border: var(--tone-neutral-border);
  }

  @media (prefers-color-scheme: dark) {
    .tone-surface {
      --tone-neutral-bg: color-mix(in oklab, var(--muted) 45%, transparent);
      --tone-success-bg: color-mix(in oklab, var(--success) 8%, transparent);
      --tone-warning-bg: color-mix(in oklab, var(--warning) 8%, transparent);
      --tone-destructive-bg: color-mix(
        in oklab,
        var(--destructive) 8%,
        transparent
      );

      --tone-success-dot: color-mix(in oklab, var(--success) 22%, transparent);
      --tone-warning-dot: color-mix(in oklab, var(--warning) 24%, transparent);
      --tone-destructive-dot: color-mix(
        in oklab,
        var(--destructive) 22%,
        transparent
      );

      --tone-neutral-progress: color-mix(
        in oklab,
        var(--foreground) 12%,
        transparent
      );
      --tone-success-progress: color-mix(
        in oklab,
        var(--success) 20%,
        transparent
      );
      --tone-warning-progress: color-mix(
        in oklab,
        var(--warning) 22%,
        transparent
      );
      --tone-destructive-progress: color-mix(
        in oklab,
        var(--destructive) 19%,
        transparent
      );

      --tone-neutral-border: color-mix(
        in oklab,
        var(--foreground) 28%,
        transparent
      );
      --tone-success-border: color-mix(
        in oklab,
        var(--success) 48%,
        transparent
      );
      --tone-warning-border: color-mix(
        in oklab,
        var(--warning) 50%,
        transparent
      );
      --tone-destructive-border: color-mix(
        in oklab,
        var(--destructive) 48%,
        transparent
      );
    }
  }

  .tone-surface.tone-neutral {
    --tone-progress-bg: var(--tone-neutral-progress);
    --tone-active-border: var(--tone-neutral-border);
    background-color: var(--tone-neutral-bg);
  }

  .tone-surface.tone-neutral :global(.tone-surface-dots) {
    color: var(--tone-neutral-dot);
  }

  .tone-surface.tone-success,
  .tone-surface.tone-success-settle {
    --tone-progress-bg: var(--tone-success-progress);
    --tone-active-border: var(--tone-success-border);
  }

  .tone-surface.tone-success {
    background-color: var(--tone-success-bg);
  }

  .tone-surface.tone-success :global(.tone-surface-dots) {
    color: var(--tone-success-dot);
  }

  .tone-surface.tone-warning {
    --tone-progress-bg: var(--tone-warning-progress);
    --tone-active-border: var(--tone-warning-border);
    background-color: var(--tone-warning-bg);
  }

  .tone-surface.tone-warning :global(.tone-surface-dots) {
    color: var(--tone-warning-dot);
  }

  .tone-surface.tone-destructive {
    --tone-progress-bg: var(--tone-destructive-progress);
    --tone-active-border: var(--tone-destructive-border);
    background-color: var(--tone-destructive-bg);
  }

  .tone-surface.tone-destructive :global(.tone-surface-dots) {
    color: var(--tone-destructive-dot);
  }

  /* 播放期间为卡片添加与语义色一致的常亮内描边（不占布局空间、不被 overflow 裁切）；
     加载 / 合成期间通过 ::after 叠加呼吸灯内描边，不改变背景色且不与 settle 动画冲突。 */
  .tone-surface.tone-tts-playing {
    box-shadow: inset 0 0 0 1px var(--tone-active-border);
  }

  .tone-surface.tone-tts-busy::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    box-shadow: inset 0 0 0 1px var(--tone-active-border);
    animation: tone-border-breathe 1.4s ease-in-out infinite;
  }

  /* 从上往下的播放进度背景层：主体高度与卡片一致（100%），
     底部 ::after 追加高度为 max(25%, 36px) 的柔边过渡（避免矮卡片柔边过短）。
     通过 translateY(calc(-100% - max(25%, 36px))) → translateY(0%) 移动，全程走合成器。 */
  .tone-surface-progress {
    inset: 0;
  }

  .tone-surface-progress.tone-progress-sweep::before {
    content: "";
    position: absolute;
    inset: 0;
    background: var(--tone-progress-bg);
  }

  .tone-surface-progress.tone-progress-sweep::after {
    content: "";
    position: absolute;
    top: 100%;
    right: 0;
    left: 0;
    height: max(25%, 36px);
    background: linear-gradient(
      to bottom,
      var(--tone-progress-bg) 0%,
      transparent 100%
    );
  }

  .tone-surface-progress.tone-progress-sweep {
    animation: tone-progress-sweep var(--tone-progress-ms) linear forwards;
  }

  /* 退场淡出时冻结当前进度位置，只让已走过的区域慢慢褪回原色 */
  .tone-surface-progress.tone-progress-frozen {
    animation-play-state: paused;
  }

  .tone-surface-progress.tone-progress-indeterminate {
    background: var(--tone-progress-bg);
    animation: tone-progress-pulse 1.2s ease-in-out infinite;
  }

  @keyframes tone-progress-sweep {
    from {
      transform: translateY(calc(-100% - max(25%, 36px)));
    }
    to {
      transform: translateY(0%);
    }
  }

  @keyframes tone-border-breathe {
    0%,
    100% {
      opacity: 0.25;
    }
    50% {
      opacity: 1;
    }
  }

  @keyframes tone-progress-pulse {
    0%,
    100% {
      opacity: 0.45;
    }
    50% {
      opacity: 0.9;
    }
  }

  /*
     * 渐褪型「正确」态：首帧着绿色，随后沿 `--ease-out` 在 `--tone-settle-ms`
     * 内与底色和点阵同步褪回中性灰；若中途改判为模糊 / 忘记，切类后由
     * `transition-[background-color,color,box-shadow]` 衔接切色。
     */
  .tone-surface.tone-success-settle {
    background-color: var(--tone-neutral-bg);
    animation: tone-surface-settle var(--tone-settle-ms) var(--ease-out) both;
  }

  .tone-surface.tone-success-settle :global(.tone-surface-dots) {
    color: var(--tone-neutral-dot);
    animation: tone-surface-dot-settle var(--tone-settle-ms) var(--ease-out)
      both;
  }

  @keyframes tone-surface-settle {
    from {
      background-color: var(--tone-success-bg);
    }
    to {
      background-color: var(--tone-neutral-bg);
    }
  }

  @keyframes tone-surface-dot-settle {
    from {
      color: var(--tone-success-dot);
    }
    to {
      color: var(--tone-neutral-dot);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .tone-surface.tone-success-settle,
    .tone-surface.tone-success-settle :global(.tone-surface-dots),
    .tone-surface.tone-tts-busy::after,
    .tone-surface-progress.tone-progress-sweep,
    .tone-surface-progress.tone-progress-indeterminate {
      animation: none;
    }
  }
</style>
