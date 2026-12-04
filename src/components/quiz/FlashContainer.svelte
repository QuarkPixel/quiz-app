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
    .flash-correct {
        animation: flashCorrect 6s ease;
    }
    .flash-fuzzy {
        animation: flashFuzzy 6s ease;
    }
    .flash-wrong {
        animation: flashWrong 6s ease;
    }

    @keyframes flashCorrect {
        0%,
        100% {
            background: transparent;
        }
        10% {
            background: rgba(129, 145, 47, var(--opacity));
        }
    }
    /* 模糊：与答案卡的 `warning` 同一个黄（#e59f41），不绿也不红 */
    @keyframes flashFuzzy {
        0%,
        100% {
            background: transparent;
        }
        10% {
            background: rgba(229, 159, 65, var(--opacity));
        }
    }
    @keyframes flashWrong {
        0%,
        100% {
            background: transparent;
        }
        10% {
            background: rgba(224, 63, 79, var(--opacity));
        }
    }
</style>
