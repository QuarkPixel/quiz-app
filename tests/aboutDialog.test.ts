import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, tick, unmount } from "svelte";
import { parseDocMarkdown } from "../src/lib/docMarkdown";
import { appSound } from "../src/sound";
import SidebarHarness from "./harnesses/SidebarHarness.svelte";
import GlobalSettingsHarness from "./harnesses/GlobalSettingsHarness.svelte";

// 预加载按需 chunk，避免单测在动态 import 期间超时
import "../src/components/about/AboutDialog.svelte";

let app: ReturnType<typeof mount> | null = null;
let target: HTMLElement | null = null;

afterEach(async () => {
    if (app) await unmount(app);
    app = null;
    flushSync();
    target?.remove();
    target = null;
    document.body.innerHTML = "";
    document.body.removeAttribute("style");
    localStorage.clear();
    vi.restoreAllMocks();
});

describe("parseDocMarkdown", () => {
    it("解析标题、列表、表格、代码块与安全链接，并过滤 HTML 注释与危险协议", () => {
        const md = [
            "<!-- 内部维护注释，不应渲染 -->",
            "## 章节标题",
            "",
            "一段含 **加粗**、`行内代码` 与 [安全外链](https://example.com) 及 [危险链接](javascript:alert(1)) 的文本。",
            "",
            "| 列一 | 列二 |",
            "| --- | --- |",
            "| A | B |",
            "",
            "> 引用说明",
        ].join("\n");

        const blocks = parseDocMarkdown(md);
        expect(blocks.map((b) => b.kind)).toEqual([
            "heading",
            "paragraph",
            "table",
            "blockquote",
        ]);

        const para = blocks[1];
        expect(para.kind).toBe("paragraph");
        if (para.kind === "paragraph") {
            const links = para.children.filter((n) => n.kind === "link");
            expect(links).toHaveLength(1);
            expect(links[0].kind === "link" && links[0].href).toBe(
                "https://example.com",
            );
            // 危险链接退回纯文本，不生成 link 节点
            expect(
                para.children.some(
                    (n) => n.kind === "text" && n.text.includes("危险链接"),
                ),
            ).toBe(true);
        }
    });
});

describe("关于窗口与触发入口", () => {
    it("点击侧边栏左上角图标弹出「关于」窗口，顶部展示品牌与 GitHub 链接，正文呈现教程且不含维护注释", async () => {
        vi.spyOn(appSound, "play").mockReturnValue(false);

        target = document.createElement("div");
        document.body.appendChild(target);
        app = mount(SidebarHarness, { target });
        flushSync();

        const trigger = document.querySelector<HTMLButtonElement>(
            'button[aria-label="关于 Quiz! aPP."]',
        );
        expect(trigger, "侧边栏左上角图标按钮应存在").not.toBeNull();

        trigger!.click();
        flushSync();

        await vi.waitFor(() => {
            const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
            expect(dialog).not.toBeNull();
            expect(dialog?.textContent).toContain("关于");
            expect(dialog?.textContent).toContain("QuarkPixel/quiz-app");
        });
        await tick();
        flushSync();

        const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
        const repoLink = dialog.querySelector<HTMLAnchorElement>(
            'a[href="https://github.com/QuarkPixel/quiz-app"]',
        );
        expect(repoLink, "顶部横幅应包含 GitHub 项目链接").not.toBeNull();
        expect(dialog.textContent).toContain("快速上手");
        expect(dialog.textContent).toContain("两种学习模式");
        expect(dialog.textContent).not.toContain("内部维护");
        expect(dialog.textContent).not.toContain("【维护说明】");
    });

    it("全局设置面板底部不再显示旧的 GitHub 品牌落款", () => {
        target = document.createElement("div");
        document.body.appendChild(target);
        app = mount(GlobalSettingsHarness, { target, props: { open: true } });
        flushSync();

        const repoLink = document.querySelector<HTMLAnchorElement>(
            'a[href="https://github.com/QuarkPixel/quiz-app"]',
        );
        expect(repoLink).toBeNull();
    });
});
