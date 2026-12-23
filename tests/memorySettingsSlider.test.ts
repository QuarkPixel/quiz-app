import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import MemorySettingsHarness from "./harnesses/MemorySettingsHarness.svelte";
import { BankStore } from "../src/source/bankStore";
import { MemorySession } from "../src/features/memory/MemorySession.svelte";
import { globalSettingsStore } from "../src/features/globalSettings.svelte";
import { appSound } from "../src/sound";
import {
    MEMORY_DEFAULT_GRADUATE_REVIEWS,
    MEMORY_DEFAULT_RETENTION,
    MEMORY_GRADUATE_REVIEWS_BOUNDS as REVIEWS_BOUNDS,
    previewMemoryPlan,
} from "../src/features/memory/algorithm";
import { createDefaultMemorySettings } from "../src/features/memory/settings";
import {
    createDefaultSettings,
    createDefaultUiPreferences,
    loadStoredState,
    saveState,
} from "../src/store";
import type { StoredState } from "../src/types";

/**
 * 「复习计划」两颗滑块（目标记忆留存率 + 掌握稳定性阈值）与「每轮限定题数」开关的组件测试。
 */

const BASE_TIME = new Date(2025, 0, 1, 10, 30, 0).getTime();

const MEMORY_BANK_JSON = JSON.stringify({
    mode: "memory",
    title: "记忆题库",
    questions: ["m1", "m2"].map((id) => ({
        id,
        type: "memory",
        question: `题-${id}`,
        answer: `答-${id}`,
    })),
});

function emptyState(): StoredState {
    return {
        masteredIds: [],
        masteredMistakes: {},
        activePool: [],
        currentRound: 0,
        filterType: "all",
        settings: createDefaultSettings(),
        ui: createDefaultUiPreferences(),
    };
}

interface Mounted {
    session: MemorySession;
    hash: string;
    destroy: () => void;
}

async function mountSettings(
    beforeMount?: (session: MemorySession) => void,
): Promise<Mounted> {
    localStorage.clear();
    const source = new BankStore();
    const result = await source.importBank("记忆题库", MEMORY_BANK_JSON);
    expect(result.kind, "题库没导进去，后面的断言没意义").toBe("ok");

    const bank = source.getActiveBank();
    if (!bank || bank.mode !== "memory") {
        throw new Error("导入成功但拿不到记忆题库");
    }

    saveState(bank.id, {
        ...emptyState(),
        memory: { progress: {}, settings: createDefaultMemorySettings() },
    });

    const session = new MemorySession(
        bank,
        { flash: () => {}, toast: () => {} },
        globalSettingsStore,
        { now: () => BASE_TIME },
    );
    beforeMount?.(session);

    const host = document.createElement("div");
    document.body.appendChild(host);
    const app = mount(MemorySettingsHarness, {
        target: host,
        props: { session, source, bankId: bank.id, bankName: bank.title },
    });
    flushSync();

    return {
        session,
        hash: bank.id,
        destroy: () => {
            void unmount(app);
            host.remove();
        },
    };
}

// ── DOM 查询：对话框走 portal 挂在 body 上，一律整页找 ─────────────────────

function sliderRoot(id: string): HTMLElement {
    const el = document.querySelector<HTMLElement>(`#${id}`);
    if (!el) throw new Error(`找不到滑块 #${id}`);
    return el;
}

function ticksIn(id: string): HTMLElement[] {
    return [
        ...sliderRoot(id).querySelectorAll<HTMLElement>(
            '[data-slot="slider-tick"]',
        ),
    ];
}

function tickLabelsIn(id: string): HTMLElement[] {
    return [
        ...sliderRoot(id).querySelectorAll<HTMLElement>(
            '[data-slot="slider-tick-label"]',
        ),
    ];
}

function thumbIn(id: string): HTMLElement {
    const el = sliderRoot(id).querySelector<HTMLElement>(
        '[data-slot="slider-thumb"]',
    );
    if (!el) throw new Error(`找不到 #${id} 的滑块头`);
    return el;
}

function planSteps(): HTMLElement[] {
    return [
        ...document.querySelectorAll<HTMLElement>(
            '[data-slot="memory-plan-step"]',
        ),
    ];
}

let mounted: Mounted | null = null;

afterEach(() => {
    vi.restoreAllMocks();
    mounted?.destroy();
    mounted = null;
    document.body.innerHTML = "";
    document.body.removeAttribute("style");
    localStorage.clear();
});

describe("复习计划滑块（目标留存率 + 掌握阈值次数）", () => {
    it("两颗滑块刻度与标签正常渲染，且默认选中 90% / 4次", async () => {
        mounted = await mountSettings();

        expect(mounted.session.memorySettings.targetRetention).toBe(
            MEMORY_DEFAULT_RETENTION,
        );
        expect(mounted.session.memorySettings.graduateReviews).toBe(
            MEMORY_DEFAULT_GRADUATE_REVIEWS,
        );

        expect(
            ticksIn("memory-threshold").length,
            "掌握阈值次数刻度没渲染出来",
        ).toBe(REVIEWS_BOUNDS.max - REVIEWS_BOUNDS.min + 1);
        expect(
            tickLabelsIn("memory-threshold").map((el) =>
                el.textContent?.trim(),
            ),
        ).toEqual(["2次", "3次", "4次", "5次", "6次", "7次"]);

        expect(
            tickLabelsIn("memory-retention").map((el) =>
                el.textContent?.trim(),
            ),
        ).toEqual(["80%", "85%", "90%", "95%"]);

        expect(
            ticksIn("memory-threshold")
                .filter((el) => el.hasAttribute("data-selected"))
                .map((el) => el.dataset.value),
        ).toEqual(["4"]);

        // 预览元组：4 个独立天数节点
        expect(planSteps()).toHaveLength(4);
    });

    it("挂载时不动设置：受控滑块不该多发一次 onValueChange", async () => {
        let updateCalls = 0;
        mounted = await mountSettings((session) => {
            const original = session.updateMemorySettings.bind(session);
            vi.spyOn(session, "updateMemorySettings").mockImplementation(
                (patch) => {
                    updateCalls += 1;
                    original(patch);
                },
            );
        });

        expect(
            updateCalls,
            "挂载就写了一次设置：用户一打开面板阈值就被改掉了",
        ).toBe(0);
        expect(
            loadStoredState(mounted.hash).memory?.settings.graduateReviews,
        ).toBe(MEMORY_DEFAULT_GRADUATE_REVIEWS);
        expect(
            loadStoredState(mounted.hash).memory?.settings.targetRetention,
        ).toBe(MEMORY_DEFAULT_RETENTION);
    });

    it("方向键调高掌握阈值次数：写回 session、落盘，增加预览天数节点，并响一档", async () => {
        const play = vi.spyOn(appSound, "play").mockReturnValue(false);
        mounted = await mountSettings();

        thumbIn("memory-threshold").dispatchEvent(
            new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
        );
        flushSync();

        expect(mounted.session.memorySettings.graduateReviews).toBe(5);
        expect(
            loadStoredState(mounted.hash).memory?.settings.graduateReviews,
            "改了却没落盘：刷新页面阈值又回去了",
        ).toBe(5);
        expect(planSteps()).toHaveLength(5);
        const expected = previewMemoryPlan(5, 0.9);
        expect(document.body.textContent).toContain(String(expected.totalDays));
        // 5 - 2 = 3 个半音
        expect(play).toHaveBeenCalledWith("setting-step", {
            playbackRate: 2 ** (3 / 12),
        });
    });

    it("方向键调高目标记忆留存率：节点数量不变、更新各节点天数并落盘", async () => {
        const play = vi.spyOn(appSound, "play").mockReturnValue(false);
        mounted = await mountSettings();

        thumbIn("memory-retention").dispatchEvent(
            new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
        );
        flushSync();

        expect(mounted.session.memorySettings.targetRetention).toBe(0.91);
        expect(
            loadStoredState(mounted.hash).memory?.settings.targetRetention,
        ).toBe(0.91);
        expect(planSteps()).toHaveLength(4);
        expect(play).toHaveBeenCalledWith("setting-step", {
            playbackRate: 2 ** (11 / 12),
        });
    });
});

describe("每轮限定题数开关", () => {
    function lockSwitch(): HTMLElement {
        const el = document.querySelector<HTMLElement>(
            "#memory-lock-round-pool",
        );
        if (!el) throw new Error("「每轮限定题数」那颗开关没渲染出来");
        return el;
    }

    it("默认关着：老行为不变（每掌握一题补一题）", async () => {
        mounted = await mountSettings();

        expect(mounted.session.memorySettings.lockRoundPool).toBe(false);
        expect(lockSwitch().getAttribute("aria-checked")).toBe("false");
        expect(document.body.textContent).toContain("每轮限定题数");
        expect(
            document.querySelector('[aria-label="关于每轮限定题数"]'),
        ).not.toBeNull();
    });

    it("点一下打开：写回 session 并落盘，响一声开", async () => {
        const play = vi.spyOn(appSound, "play").mockReturnValue(false);
        mounted = await mountSettings();

        lockSwitch().click();
        flushSync();

        expect(mounted.session.memorySettings.lockRoundPool).toBe(true);
        expect(
            loadStoredState(mounted.hash).memory?.settings.lockRoundPool,
            "改了却没落盘：刷新页面开关又弹回去了",
        ).toBe(true);
        expect(lockSwitch().getAttribute("aria-checked")).toBe("true");
        expect(play).toHaveBeenCalledWith("setting-toggle-on");
    });
});
