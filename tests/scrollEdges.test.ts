import { describe, expect, it } from "vitest";
import {
    SCROLL_EDGE_MIN_OVERFLOW_PX,
    ScrollEdges,
} from "../src/lib/scrollEdges.svelte";

/**
 * 一根滚动轴两端的「还能不能滚」。
 *
 * 总览顶部横向 rail 与侧边栏题库列表共用这份判据，所以守两条口径：
 * 超出阈值才算能滚；贴住两端（1px 以内）就不算。happy-dom 里量不到真实布局，
 * 这里直接喂一个假容器。
 */

function fakeEl(metrics: {
    pos: number;
    viewport: number;
    content: number;
}): HTMLElement {
    return {
        scrollLeft: metrics.pos,
        scrollTop: metrics.pos,
        clientWidth: metrics.viewport,
        clientHeight: metrics.viewport,
        scrollWidth: metrics.content,
        scrollHeight: metrics.content,
    } as unknown as HTMLElement;
}

function edgesOf(
    axis: "x" | "y",
    metrics: { pos: number; viewport: number; content: number },
): ScrollEdges {
    const edges = new ScrollEdges(axis);
    edges.el = fakeEl(metrics);
    edges.sync();
    return edges;
}

describe("ScrollEdges", () => {
    it("横向读 scrollLeft / clientWidth / scrollWidth", () => {
        const edges = edgesOf("x", { pos: 40, viewport: 300, content: 900 });
        expect(edges.pos).toBe(40);
        expect(edges.viewport).toBe(300);
        expect(edges.content).toBe(900);
        expect(edges.max).toBe(600);
    });

    it("纵向读 scrollTop / clientHeight / scrollHeight", () => {
        const edges = edgesOf("y", { pos: 120, viewport: 400, content: 1000 });
        expect(edges.pos).toBe(120);
        expect(edges.max).toBe(600);
    });

    it("中间：两头都还有内容", () => {
        const edges = edgesOf("y", { pos: 120, viewport: 400, content: 1000 });
        expect(edges.canScrollStart).toBe(true);
        expect(edges.canScrollEnd).toBe(true);
    });

    it("贴住两端（含 1px 亚像素残差）就不算还能滚", () => {
        const atTop = edgesOf("y", {
            pos: 0.5,
            viewport: 400,
            content: 1000,
        });
        expect(atTop.canScrollStart).toBe(false);

        const atBottom = edgesOf("y", {
            pos: 599.5,
            viewport: 400,
            content: 1000,
        });
        expect(atBottom.canScrollEnd).toBe(false);
    });

    it("放得下（max = 0）时两头都不亮且不可滚动", () => {
        const edges = edgesOf("y", { pos: 0, viewport: 400, content: 300 });
        expect(edges.max).toBe(0);
        expect(edges.scrollable).toBe(false);
        expect(edges.overflowing).toBe(false);
        expect(edges.canScrollStart).toBe(false);
        expect(edges.canScrollEnd).toBe(false);
    });

    it("亚像素残差（<= edgeSlackPx）不算物理可滚动，超出才算", () => {
        const slack = edgesOf("y", { pos: 0, viewport: 400, content: 401 });
        expect(slack.max).toBe(1);
        expect(slack.scrollable).toBe(false);

        const scrollable = edgesOf("y", { pos: 0, viewport: 400, content: 402 });
        expect(scrollable.max).toBe(2);
        expect(scrollable.scrollable).toBe(true);
        expect(scrollable.overflowing).toBe(false);
    });

    it("差几像素不算能滚（阈值内的溢出不该亮遮罩）", () => {
        const barely = edgesOf("y", {
            pos: 0,
            viewport: 400,
            content: 400 + SCROLL_EDGE_MIN_OVERFLOW_PX,
        });
        expect(barely.overflowing).toBe(false);

        const enough = edgesOf("y", {
            pos: 0,
            viewport: 400,
            content: 400 + SCROLL_EDGE_MIN_OVERFLOW_PX + 1,
        });
        expect(enough.overflowing).toBe(true);
        expect(enough.canScrollEnd).toBe(true);
        expect(enough.canScrollStart).toBe(false);
    });
});
