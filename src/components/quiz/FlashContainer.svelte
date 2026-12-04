<script lang="ts">
    import { onDestroy } from "svelte";
    import { FLASH_ANIMATION_DURATION } from "@/config";
    import type { FlashTone } from "@/quiz/session/types";

    let flashes: { id: Symbol; tone: FlashTone }[] = $state([]);
    const timers = new Set<ReturnType<typeof setTimeout>>();

    /** 档位 → 动画类名：知道绿、模糊黄、忘记红。 */
    const FLASH_CLASS = {
        correct: "flash-correct",
        fuzzy: "flash-fuzzy",
        wrong: "flash-wrong",
    } as const satisfies Record<FlashTone, string>;

    export function flash(tone: FlashTone): void {
        const id = Symbol();
        flashes.push({ id, tone });
        const timer = setTimeout(() => {
            timers.delete(timer);
            const index = flashes.findIndex((f) => f.id === id);
            if (index !== -1) flashes.splice(index, 1);
        }, FLASH_ANIMATION_DURATION);
        timers.add(timer);
    }

    onDestroy(() => {
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
    });
</script>

<div
    style="--opacity: 0.08"
    class="fixed inset-0 pointer-events-none z-(--z-flash)
    mix-blend-multiply dark:mix-blend-screen
    *:absolute *:inset-0 *:will-change-[opacity]"
>
    {#each flashes as { id, tone } (id)}
        <div class={FLASH_CLASS[tone]}></div>
    {/each}
</div>

<style>
    /*
     * 静态底色 + 仅动画 `opacity`：全屏闪烁完全在合成线程执行，避免 6 秒内逐帧主线程重绘。
     */
    .flash-correct {
        background-color: rgb(129 145 47);
        animation: flashFade 6s ease both;
    }
    /* 模糊：与答案卡的 `warning` 同一个黄（#e59f41），不绿也不红 */
    .flash-fuzzy {
        background-color: rgb(229 159 65);
        animation: flashFade 6s ease both;
    }
    .flash-wrong {
        background-color: rgb(224 63 79);
        animation: flashFade 6s ease both;
    }

    @keyframes flashFade {
        0%,
        100% {
            opacity: 0;
        }
        10% {
            opacity: var(--opacity);
        }
    }

    @media (prefers-reduced-motion: reduce) {
        .flash-correct,
        .flash-fuzzy,
        .flash-wrong {
            animation: none;
            opacity: 0;
        }
    }
</style>
