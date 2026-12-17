<script module lang="ts">
    /** 答题反馈光晕：进场扩散时长（毫秒，配合 `--ease-emphasized`） */
    export const FLASH_ENTER_MS = 680;

    /** 答题反馈光晕：峰值停留时长（毫秒） */
    export const FLASH_HOLD_MS = 60;

    /** 答题反馈光晕：消退收尾时长（毫秒，配合 `--ease-in`） */
    export const FLASH_EXIT_MS = 2200;

    /** 答题反馈光晕总时长（毫秒） */
    export const FLASH_ANIMATION_DURATION =
        FLASH_ENTER_MS + FLASH_HOLD_MS + FLASH_EXIT_MS;
</script>

<script lang="ts">
    import { onDestroy } from "svelte";
    import type { FlashTone } from "@/quiz/session/types";
    import cloud1Url from "/assets/glow/cloud-1.svg";
    import cloud2Url from "/assets/glow/cloud-2.svg";
    import cloud3Url from "/assets/glow/cloud-3.svg";
    import cloud4Url from "/assets/glow/cloud-4.svg";
    import bloomUrl from "/assets/glow/bloom.svg";

    /**
     * 4 套对齐 Gemini 桌面端中心光效比例的横向有机云团遮罩（`assets/glow/*.svg`）。
     * 开发期按链接加载便于直接编辑预览；构建时由 Vite 自动内联（单文件 < 1 KB，零额外请求）。
     */
    const BODY_MASK_VARIANTS = [
        `url("${cloud1Url}")`,
        `url("${cloud2Url}")`,
        `url("${cloud3Url}")`,
        `url("${cloud4Url}")`,
    ] as const;

    const BLOOM_MASK = `url("${bloomUrl}")`;

    interface GlowShape {
        variant: number;
        bodyRotDeg: number;
        bloomRotDeg: number;
        centerX: number;
        centerY: number;
    }

    const DEFAULT_SHAPE: GlowShape = {
        variant: 0,
        bodyRotDeg: 0,
        bloomRotDeg: 10,
        centerX: 50,
        centerY: 48,
    };

    function randomShape(prevVariant: number): GlowShape {
        const count = BODY_MASK_VARIANTS.length;
        const variant =
            (prevVariant + 1 + Math.floor(Math.random() * (count - 1))) % count;
        return {
            variant,
            // 保持舒展的横向云团姿态，做小幅倾角与中心偏移随机化
            bodyRotDeg: Math.round(-16 + Math.random() * 32),
            bloomRotDeg: Math.round(-20 + Math.random() * 40),
            centerX: +(46 + Math.random() * 8).toFixed(1),
            centerY: +(44 + Math.random() * 8).toFixed(1),
        };
    }

    /**
     * 答题反馈光晕的显式三态状态机：
     * - `idle`：完全不可见，缩回中心待命；
     * - `entering`：从屏幕中央题目区舒缓向外绽放；若在可见期内再次触发，
     *   保留当前形态与位置不跳变，仅回弹亮度并在换色时开启 `colorMorph` 经 `@property` 平滑切色；
     * - `exiting`：由慢到快淡出并继续向外消散，结束后回到 `idle`。
     */
    type FlashState =
        | { kind: "idle" }
        | { kind: "entering"; tone: FlashTone; colorMorph: boolean }
        | { kind: "exiting"; tone: FlashTone };

    const TONE_CLASS = {
        correct: "tone-correct",
        fuzzy: "tone-fuzzy",
        wrong: "tone-wrong",
    } as const satisfies Record<FlashTone, string>;

    let flashState = $state<FlashState>({ kind: "idle" });
    let shape = $state<GlowShape>(DEFAULT_SHAPE);
    let phaseTimer: ReturnType<typeof setTimeout> | null = null;

    function clearPhaseTimer(): void {
        if (phaseTimer !== null) {
            clearTimeout(phaseTimer);
            phaseTimer = null;
        }
    }

    function scheduleExit(tone: FlashTone): void {
        clearPhaseTimer();
        phaseTimer = setTimeout(() => {
            flashState = { kind: "exiting", tone };
            phaseTimer = setTimeout(() => {
                phaseTimer = null;
                flashState = { kind: "idle" };
            }, FLASH_EXIT_MS);
        }, FLASH_ENTER_MS + FLASH_HOLD_MS);
    }

    export function flash(tone: FlashTone): void {
        if (flashState.kind === "idle") {
            shape = randomShape(shape.variant);
        }
        const colorMorph =
            flashState.kind !== "idle" && flashState.tone !== tone;
        flashState = { kind: "entering", tone, colorMorph };
        scheduleExit(tone);
    }

    const toneClass = $derived(
        flashState.kind === "idle" ? "" : TONE_CLASS[flashState.tone],
    );
    const phaseClass = $derived(
        flashState.kind === "idle"
            ? "is-idle"
            : flashState.kind === "entering"
              ? flashState.colorMorph
                  ? "is-entering is-morphing"
                  : "is-entering"
              : "is-exiting",
    );

    const glowStyle = $derived(
        [
            `--flash-enter-ms: ${FLASH_ENTER_MS}ms`,
            `--flash-exit-ms: ${FLASH_EXIT_MS}ms`,
            `--flash-center-x: ${shape.centerX}%`,
            `--flash-center-y: ${shape.centerY}%`,
            `--flash-body-rot: ${shape.bodyRotDeg}deg`,
            `--flash-bloom-rot: ${shape.bloomRotDeg}deg`,
            `--flash-body-mask: ${BODY_MASK_VARIANTS[shape.variant]}`,
            `--flash-bloom-mask: ${BLOOM_MASK}`,
        ].join("; "),
    );

    onDestroy(clearPhaseTimer);
</script>

<div
    class="pointer-events-none absolute inset-0 z-(--z-flash) overflow-clip"
    aria-hidden="true"
>
    <div
        class="flash-glow {toneClass} {phaseClass}"
        data-phase={flashState.kind}
        data-tone={flashState.kind === "idle" ? "" : flashState.tone}
        data-variant={shape.variant}
        style={glowStyle}
    ></div>
</div>

<style>
    /*
     * 对齐 Gemini 桌面端中心光效 `.lm-glow` 的三大核心质感：
     * 1. **垫在题目内容之下（`z-(--z-flash)` = 0）**：卡片、选项与按钮自然浮在
     *    光晕之上，无需混合模式即可保持文字 100% 锐利，且不覆盖侧边栏。
     * 2. **克制的高明度粉彩 + 中心白/黑 Bloom 洗亮层（`::after`）**：浅色模式叠加
     *    `#fff`、深色模式叠加 `#000` 柔化云团中心，主层峰值透明度控制在 0.38，
     *    呈现轻盈不喧宾夺主的氛围光感。
     * 3. **以 `opacity` 淡入淡出为主，辅以轻微呼吸缩放（`0.82 → 1 → 1.06`）**：
     *    居中位移走独立 `translate: -50% -50%`，保证缩放与旋转严格以中心为原点。
     */
    .flash-glow {
        position: absolute;
        inset: 0;
        --flash-body-peak: 0.55;
        --flash-glow-bloom: #ffffff;
        --flash-bloom-peak: 0.35;
        transition: none;
    }

    .flash-glow.is-morphing {
        transition:
            --flash-glow-base 220ms var(--ease-out),
            --flash-glow-mid 220ms var(--ease-out);
    }

    /* 浅色模式：对齐 Gemini `#9dd2ff` 的高明度空气感粉彩色阶 */
    .flash-glow.tone-correct {
        --flash-glow-base: color-mix(in oklab, var(--success) 42%, #ffffff);
        --flash-glow-mid: color-mix(in oklab, var(--success) 34%, #d8f8e1);
    }

    .flash-glow.tone-fuzzy {
        --flash-glow-base: color-mix(in oklab, var(--warning) 44%, #ffffff);
        --flash-glow-mid: color-mix(in oklab, var(--warning) 36%, #fff3c4);
    }

    .flash-glow.tone-wrong {
        --flash-glow-base: color-mix(in oklab, var(--destructive) 40%, #ffffff);
        --flash-glow-mid: color-mix(in oklab, var(--destructive) 32%, #ffe0e6);
    }

    /* 深色模式：对齐 Gemini `#1f3b9b` + `#000` bloom 的深邃通透色阶 */
    @media (prefers-color-scheme: dark) {
        .flash-glow {
            --flash-body-peak: 0.58;
            --flash-glow-bloom: #000000;
            --flash-bloom-peak: 0.35;
        }

        .flash-glow.tone-correct {
            --flash-glow-base: color-mix(in oklab, var(--success) 52%, #091408);
            --flash-glow-mid: color-mix(in oklab, var(--success) 44%, #0a2618);
        }

        .flash-glow.tone-fuzzy {
            --flash-glow-base: color-mix(in oklab, var(--warning) 50%, #1a1004);
            --flash-glow-mid: color-mix(in oklab, var(--warning) 42%, #241605);
        }

        .flash-glow.tone-wrong {
            --flash-glow-base: color-mix(
                in oklab,
                var(--destructive) 52%,
                #1a060a
            );
            --flash-glow-mid: color-mix(
                in oklab,
                var(--destructive) 44%,
                #240812
            );
        }
    }

    .flash-glow::before,
    .flash-glow::after {
        content: "";
        position: absolute;
        left: var(--flash-center-x);
        top: var(--flash-center-y);
        translate: -50% -50%;
        width: max(148vw, 148vh);
        aspect-ratio: 1484 / 1035;
        pointer-events: none;
        will-change: opacity, scale;
        mask-size: 100% 100%;
        mask-repeat: no-repeat;
        -webkit-mask-size: 100% 100%;
        -webkit-mask-repeat: no-repeat;
    }

    .flash-glow::before {
        rotate: var(--flash-body-rot);
        background: radial-gradient(
            ellipse 46% 100% at 64% 78%,
            var(--flash-glow-base) 0%,
            var(--flash-glow-mid) 50%,
            var(--flash-glow-base) 100%
        );
        -webkit-mask-image: var(--flash-body-mask);
        mask-image: var(--flash-body-mask);
    }

    .flash-glow::after {
        rotate: var(--flash-bloom-rot);
        background: var(--flash-glow-bloom);
        -webkit-mask-image: var(--flash-bloom-mask);
        mask-image: var(--flash-bloom-mask);
    }

    .flash-glow.is-idle::before {
        opacity: 0;
        scale: 0.82;
        transition: none;
    }

    .flash-glow.is-idle::after {
        opacity: 0;
        scale: 0.82;
        transition: none;
    }

    .flash-glow.is-entering::before {
        opacity: var(--flash-body-peak);
        scale: 1;
        transition:
            opacity var(--flash-enter-ms) var(--ease-emphasized),
            scale var(--flash-enter-ms) var(--ease-emphasized);
    }

    .flash-glow.is-entering::after {
        opacity: var(--flash-bloom-peak);
        scale: 1;
        transition:
            opacity var(--flash-enter-ms) var(--ease-emphasized),
            scale var(--flash-enter-ms) var(--ease-emphasized);
    }

    .flash-glow.is-exiting::before {
        opacity: 0;
        scale: 1.06;
        transition:
            opacity var(--flash-exit-ms) var(--ease-in),
            scale var(--flash-exit-ms) var(--ease-in);
    }

    .flash-glow.is-exiting::after {
        opacity: 0;
        scale: 1.08;
        transition:
            opacity calc(var(--flash-exit-ms) * 0.9) var(--ease-in),
            scale var(--flash-exit-ms) var(--ease-in);
    }

    @media (prefers-reduced-motion: reduce) {
        .flash-glow,
        .flash-glow::before,
        .flash-glow::after {
            transition: none;
            opacity: 0;
        }
    }
</style>
