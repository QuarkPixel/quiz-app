import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount, type ComponentProps } from "svelte";
import SharedListHarness from "./harnesses/SharedListHarness.svelte";
import type { FilterGroupDef } from "@/components/shared/FilterBar.svelte";
import type { QuestionGroup } from "@/components/overview/list/types";
import type { Question } from "@/types";
import { appSound } from "@/sound";

/**
 * 两个模式共用的筛选栏外壳，以及虚拟列表的「无分组头」模式。
 *
 * 这两块都是这轮为了去重/复用才出现的**新契约**：
 *   - 筛选栏：分组由调用方给，右侧附加内容（导出按钮 / 结果数）走 `actions`；
 *     `scopeApplied` 决定按钮变绿、图标换成 spark —— 用户靠它判断
 *     「我现在看到的列表是筛过的」，忘了传就会出现「筛了却没有任何提示」。
 *   - 虚拟列表：记忆模式只有一种题型，明确不要那条 sticky 分组标题条，
 *     所以有了 `withHeaders=false`；而自定义行（`row`）是记忆模式画
 *     「状态 + 题号」的入口，传了它就不该再渲染刷题模式的卡片。
 */

const mounted: Array<() => void> = [];

function render(props: ComponentProps<typeof SharedListHarness>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const app = mount(SharedListHarness, { target: host, props });
  flushSync();
  mounted.push(() => {
    void unmount(app);
    host.remove();
  });
  return host;
}

function question(id: string): Question {
  return {
    id,
    type: "judgment",
    question: `题 ${id}`,
    answer: true,
  };
}

function group(ids: string[]): QuestionGroup[] {
  return [
    { type: "judgment", items: ids.map((id) => ({ question: question(id) })) },
  ];
}

function makeGroups(onChange: (values: string[]) => void): FilterGroupDef[] {
  return [
    {
      label: "学习进度",
      values: [],
      onChange,
      items: [
        { value: "mastered", label: "已掌握" },
        { value: "learning", label: "学习中" },
      ],
    },
  ];
}

afterEach(() => {
  while (mounted.length > 0) mounted.pop()?.();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("筛选栏外壳", () => {
  it("筛选按钮切换展开态（收起 / 展开是 class 驱动，内容始终在 DOM 里）", () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    const host = render({
      kind: "filter",
      groups: makeGroups(() => {}),
      showActions: true,
    });
    const button = host.querySelector<HTMLElement>(
      'button[aria-label="筛选"]',
    )!;
    const manageButton = host.querySelector<HTMLElement>(
      'button[aria-label="管理"]',
    )!;
    const panel = host.querySelector<HTMLElement>(".filter-collapsible")!;

    expect(button.dataset.state).toBe("inactive");
    expect(manageButton.dataset.state).toBe("inactive");
    expect(panel.classList.contains("expanded")).toBe(false);

    // 模拟真实鼠标按下 + 抬起（含长按后 detail=0 的情况）：首次按下选中后松开不应误取消选中
    button.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
    );
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    flushSync();

    expect(button.dataset.state).toBe("active");
    expect(panel.classList.contains("expanded")).toBe(true);
    expect(host.querySelector('[data-slot="filter-tab-panel"]')).not.toBeNull();
    expect(host.textContent).toContain("学习进度");
    expect(play, "展开筛选面板要有声音").toHaveBeenLastCalledWith(
      "setting-toggle-on",
    );

    // 互斥切换：点「管理」保持外框展开，内容切换为管理面板
    manageButton.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
    );
    manageButton.dispatchEvent(
      new MouseEvent("click", { bubbles: true, detail: 1 }),
    );
    flushSync();
    expect(button.dataset.state).toBe("inactive");
    expect(manageButton.dataset.state).toBe("active");
    expect(panel.classList.contains("expanded")).toBe(true);
    expect(host.querySelector('[data-slot="manage-tab-panel"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="actions"]')).not.toBeNull();

    // 再次点击当前已激活的「管理」（pointerdown + click）→ 取消选中，外框收起
    manageButton.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
    );
    manageButton.dispatchEvent(
      new MouseEvent("click", { bubbles: true, detail: 1 }),
    );
    flushSync();
    expect(manageButton.dataset.state).toBe("inactive");
    expect(panel.classList.contains("expanded")).toBe(false);
  });

  it("勾选分组把新的值交给调用方", () => {
    const play = vi.spyOn(appSound, "play").mockReturnValue(false);
    const onChange = vi.fn();
    const host = render({ kind: "filter", groups: makeGroups(onChange) });

    host.querySelector<HTMLElement>('button[aria-label="筛选"]')!.click();
    flushSync();
    host.querySelector<HTMLElement>('button[aria-label="已掌握"]')!.click();
    flushSync();

    expect(onChange).toHaveBeenCalledWith(["mastered"]);
    expect(play, "每个筛选项点击都要有声音").toHaveBeenLastCalledWith(
      "setting-choice",
    );

    // 键盘空格取消勾选（ToggleGroup 自己处理 keydown，不会派发 click）：
    // 方向要能听出来，不能还是「选中」那一声
    host
      .querySelector<HTMLElement>('button[aria-label="已掌握"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    flushSync();

    expect(onChange).toHaveBeenLastCalledWith([]);
    expect(play, "取消勾选要用 deselect").toHaveBeenLastCalledWith(
      "setting-deselect",
    );
  });

  it("scopeApplied 时按钮高亮为绿色", () => {
    const plain = render({ kind: "filter", groups: makeGroups(() => {}) });
    const filterButton = plain.querySelector<HTMLElement>(
      'button[aria-label="筛选"]',
    )!;
    expect(filterButton.className).not.toContain("text-success");

    const applied = render({
      kind: "filter",
      groups: makeGroups(() => {}),
      scopeApplied: true,
    });
    const appliedButton = applied.querySelector<HTMLElement>(
      'button[aria-label="筛选"]',
    )!;
    expect(appliedButton.className).toContain("text-success");
  });
});

describe("虚拟列表：无分组头模式", () => {
  it("withHeaders=false 时不渲染那条 sticky 分组标题条", () => {
    const withHeaders = render({
      kind: "list",
      grouped: group(["a", "b"]),
      withHeaders: true,
    });
    expect(withHeaders.textContent).toContain("判断题");

    const headerless = render({
      kind: "list",
      grouped: group(["a", "b"]),
      withHeaders: false,
    });
    expect(headerless.textContent, "不该出现题型名").not.toContain("判断题");
    expect(headerless.textContent).toContain("自定义行：a");
  });

  it("传了 row 就渲染调用方的行，并且高亮状态跟着 highlightId 走", () => {
    const host = render({
      kind: "list",
      grouped: group(["a"]),
      withHeaders: false,
    });

    const rows = host.querySelectorAll('[data-testid="custom-row"]');
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute("data-highlight")).toBe("false");

    const viewport = host.querySelector<HTMLElement>(
      '[data-scroll-fade-axis="y"] > div',
    )!;
    expect(viewport.className).toContain("[overflow-anchor:none]");
  });

  it("列表为空时用调用方给的空态文案", () => {
    const host = render({
      kind: "list",
      grouped: [],
      emptyText: "当前筛选条件下没有卡片",
    });

    expect(host.textContent).toContain("当前筛选条件下没有卡片");
  });
});
