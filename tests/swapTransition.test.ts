import { afterEach, describe, expect, it, vi } from "vitest";
import { createRawSnippet, flushSync } from "svelte";
import { createClassComponent } from "svelte/legacy";
import { cubicOut } from "svelte/easing";
import SwapFade from "@/components/shared/SwapFade.svelte";
import {
    SWAP_LEAVING_ATTR,
    applyOutroStyles,
    clearOutroStyles,
    swap,
    swapIn,
    swapOut,
} from "@/lib/transitions/swap";

/**
 * 「换一屏」过渡（换题 / 换题库 / 记忆模式进出学习·复习，三处共用）。
 *
 * 这一对函数出过一个很不显眼的坑：Svelte 5 把过渡的 `css` 字符串转成 **Web
 * Animations 关键帧**（`element.animate`），而 WAAPI 只认可动画属性——写进 `css`
 * 的 `position` / `inset` / `pointer-events` 会被**静默丢掉**。于是退场层留在文档
 * 流里，新旧两层挤在一起各占一半高度，换屏时内容看着像「跳到左上 / 左下角」。
 *
 * 所以这里钉住三条约定：
 *   1. 退场层的定位由**内联样式**负责（不是 `css`）；
 *   2. `css` 里只有真正能动画的属性；
 *   3. 缓动是缓动，不是 Svelte 默认的 `linear`。
 */
describe("换屏过渡", () => {
    it("退场层用内联样式脱离文档流", () => {
        const node = document.createElement("div");

        swapOut(node);

        expect(node.style.position).toBe("absolute");
        expect(node.getAttribute(SWAP_LEAVING_ATTR)).toBe("true");
    });

    it("css 里只出现可动画属性", () => {
        const node = document.createElement("div");
        const config = swapOut(node);

        const css = config.css(0.5);

        expect(css).toContain("opacity:0.5");
        // 0.95 + 0.05 * 0.5
        expect(css).toContain("scale:0.975");
        // 这三个写进 css 会被 WAAPI 丢掉，必须留在内联样式里
        expect(css).not.toContain("position");
        expect(css).not.toContain("inset");
        expect(css).not.toContain("pointer-events");
    });

    it("进场清掉复用节点上的退场样式", () => {
        const node = document.createElement("div");

        swapOut(node);
        swapIn(node);

        expect(node.style.position).toBe("");
        expect(node.style.inset).toBe("");
    });

    it("两个方向都吃 cubicOut，而不是默认的线性", () => {
        const node = document.createElement("div");

        expect(swapIn(node).easing).toBe(cubicOut);
        expect(swapOut(node).easing).toBe(cubicOut);
    });

    it("默认时长取同一个常量", () => {
        const node = document.createElement("div");

        expect(swapIn(node).duration).toBe(swapOut(node).duration);
        expect(swap(node).duration).toBe(swapIn(node).duration);
    });

    it("applyOutroStyles 与 clearOutroStyles 成对写入与清理退场样式", () => {
        const node = document.createElement("div");

        applyOutroStyles(node);
        expect(node.getAttribute(SWAP_LEAVING_ATTR)).toBe("true");
        expect(node.style.position).toBe("absolute");
        expect(node.style.pointerEvents).toBe("none");

        clearOutroStyles(node);
        expect(node.getAttribute(SWAP_LEAVING_ATTR)).toBeNull();
        expect(node.style.position).toBe("");
        expect(node.style.inset).toBe("");
        expect(node.style.pointerEvents).toBe("");
    });
});

describe("SwapFade 快速来回切屏回归", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        document.body.innerHTML = "";
    });

    it("在过渡尚未结束时连续 A → B → A → B，复用回来的 A 再次退场时仍标记 data-swap-leaving 并脱离文档流", () => {
        // 阻止 WAAPI 动画在微任务中自动 finish，模拟 200ms 过渡期间的连续切屏
        const runningAnimations: Array<{
            onfinish: (() => void) | null;
            playState: string;
            currentTime: number;
            cancel: () => void;
            finish: () => void;
            addEventListener: () => void;
            removeEventListener: () => void;
        }> = [];
        vi.spyOn(Element.prototype, "animate").mockImplementation((() => {
            const anim = {
                onfinish: null as (() => void) | null,
                playState: "running",
                currentTime: 50,
                cancel() {
                    this.playState = "idle";
                },
                finish() {
                    this.playState = "finished";
                    this.onfinish?.();
                },
                addEventListener() {},
                removeEventListener() {},
            };
            runningAnimations.push(anim);
            return anim;
        }) as unknown as typeof Element.prototype.animate);

        const host = document.createElement("div");
        document.body.appendChild(host);

        let currentLabel = "A";
        const children = createRawSnippet(() => ({
            render: () => `<span data-screen="${currentLabel}">${currentLabel}</span>`,
        }));

        const component = createClassComponent({
            component: SwapFade,
            target: host,
            props: {
                seq: "A",
                duration: 200,
                children,
            },
        });
        flushSync();

        const layerOf = (screen: string): HTMLElement => {
            const el = host
                .querySelector<HTMLElement>(`[data-screen="${screen}"]`)
                ?.parentElement;
            if (!el) throw new Error(`找不到屏幕层：${screen}`);
            return el;
        };

        const divA = layerOf("A");
        expect(divA.getAttribute(SWAP_LEAVING_ATTR)).toBeNull();
        expect(divA.style.position).toBe("");

        // 第一次 A → B：A 开始退场
        currentLabel = "B";
        flushSync(() => component.$set({ seq: "B" }));
        expect(divA.getAttribute(SWAP_LEAVING_ATTR)).toBe("true");
        expect(divA.style.position).toBe("absolute");
        expect(divA.style.pointerEvents).toBe("none");

        // 200ms 内迅速切回 B → A：Svelte 复用仍在 DOM 中的 divA
        currentLabel = "A";
        flushSync(() => component.$set({ seq: "A" }));
        expect(layerOf("A")).toBe(divA);
        expect(divA.getAttribute(SWAP_LEAVING_ATTR)).toBeNull();
        expect(divA.style.position).toBe("");
        expect(divA.style.inset).toBe("");
        expect(divA.style.pointerEvents).toBe("");

        // 再次 A → B：divA 必须重新打上 data-swap-leaving 并脱离文档流
        currentLabel = "B";
        flushSync(() => component.$set({ seq: "B" }));
        expect(divA.getAttribute(SWAP_LEAVING_ATTR)).toBe("true");
        expect(divA.style.position).toBe("absolute");
        expect(divA.style.pointerEvents).toBe("none");

        component.$destroy();
    });
});
