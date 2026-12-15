// @vitest-environment happy-dom

import { afterEach, describe, expect, test, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";

import FlashContainer from "@/components/quiz/FlashContainer.svelte";
import {
    FLASH_ANIMATION_DURATION,
    FLASH_ENTER_MS,
    FLASH_EXIT_MS,
    FLASH_HOLD_MS,
} from "@/config";

describe("FlashContainer", () => {
    const cleanups: (() => void)[] = [];

    function renderFlash() {
        const host = document.createElement("div");
        document.body.appendChild(host);
        const instance = mount(FlashContainer, { target: host });
        cleanups.push(() => {
            void unmount(instance);
            host.remove();
        });
        const glow = () => host.querySelector<HTMLDivElement>(".flash-glow")!;
        return { instance, host, glow };
    }

    afterEach(() => {
        for (const cleanup of cleanups.splice(0)) cleanup();
        vi.useRealTimers();
    });

    test("完成 idle → entering → exiting → idle 完整周期", () => {
        expect(FLASH_ANIMATION_DURATION).toBe(
            FLASH_ENTER_MS + FLASH_HOLD_MS + FLASH_EXIT_MS,
        );
        vi.useFakeTimers();

        const { instance, glow } = renderFlash();
        expect(glow().dataset.phase).toBe("idle");
        expect(glow().dataset.tone).toBe("");

        instance.flash("correct");
        flushSync();
        expect(glow().dataset.phase).toBe("entering");
        expect(glow().dataset.tone).toBe("correct");
        expect(glow().classList.contains("is-morphing")).toBe(false);

        vi.advanceTimersByTime(FLASH_ENTER_MS + FLASH_HOLD_MS);
        flushSync();
        expect(glow().dataset.phase).toBe("exiting");
        expect(glow().dataset.tone).toBe("correct");

        vi.advanceTimersByTime(FLASH_EXIT_MS);
        flushSync();
        expect(glow().dataset.phase).toBe("idle");
        expect(glow().dataset.tone).toBe("");
    });

    test("连击同色防抖：复用单个光晕节点、不开启切色过渡并重置消退计时", () => {
        vi.useFakeTimers();
        const { instance, host, glow } = renderFlash();

        instance.flash("correct");
        flushSync();
        vi.advanceTimersByTime(FLASH_ENTER_MS + FLASH_HOLD_MS + FLASH_EXIT_MS / 2);
        flushSync();
        expect(glow().dataset.phase).toBe("exiting");

        // 消退中途再次答对：直接回到 entering，重置计时，不新增 DOM
        instance.flash("correct");
        flushSync();
        expect(host.querySelectorAll(".flash-glow")).toHaveLength(1);
        expect(glow().dataset.phase).toBe("entering");
        expect(glow().dataset.tone).toBe("correct");
        expect(glow().classList.contains("is-morphing")).toBe(false);

        // 原定退场时间已过（第一次触发只剩 FLASH_EXIT_MS / 2），但新计时已重置，仍处于可见期
        const beforeExit = Math.max(1, FLASH_ENTER_MS + FLASH_HOLD_MS - 10);
        vi.advanceTimersByTime(beforeExit);
        flushSync();
        expect(glow().dataset.phase).toBe("entering");

        vi.advanceTimersByTime(FLASH_ENTER_MS + FLASH_HOLD_MS - beforeExit);
        flushSync();
        expect(glow().dataset.phase).toBe("exiting");

        vi.advanceTimersByTime(FLASH_EXIT_MS);
        flushSync();
        expect(glow().dataset.phase).toBe("idle");
    });

    test("消退中途切换颜色（绿 → 红）：复用节点、开启平滑切色并回到峰值", () => {
        vi.useFakeTimers();
        const { instance, host, glow } = renderFlash();

        instance.flash("correct");
        flushSync();
        vi.advanceTimersByTime(FLASH_ENTER_MS + FLASH_HOLD_MS + 100);
        flushSync();
        expect(glow().dataset.phase).toBe("exiting");

        instance.flash("wrong");
        flushSync();
        expect(host.querySelectorAll(".flash-glow")).toHaveLength(1);
        expect(glow().dataset.phase).toBe("entering");
        expect(glow().dataset.tone).toBe("wrong");
        expect(glow().classList.contains("is-morphing")).toBe(true);

        vi.advanceTimersByTime(FLASH_ANIMATION_DURATION);
        flushSync();
        expect(glow().dataset.phase).toBe("idle");
    });

    test("从 idle 重新触发时切换随机形态，可见期内连击保持当前形态不跳变", () => {
        vi.useFakeTimers();
        const { instance, glow } = renderFlash();

        instance.flash("correct");
        flushSync();
        const firstVariant = glow().dataset.variant;

        // 可见期内连击：保持形态不变
        vi.advanceTimersByTime(FLASH_ENTER_MS);
        flushSync();
        instance.flash("wrong");
        flushSync();
        expect(glow().dataset.variant).toBe(firstVariant);

        // 等完全回到 idle 后再次触发：应切到另一套云团样板
        vi.advanceTimersByTime(FLASH_ANIMATION_DURATION);
        flushSync();
        expect(glow().dataset.phase).toBe("idle");

        instance.flash("correct");
        flushSync();
        expect(glow().dataset.variant).not.toBe(firstVariant);
    });
});
