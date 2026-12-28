/**
 * 侧边栏导出弹窗（`SidebarExportDialog.svelte`）与覆盖冲突弹窗（`SidebarOverwriteDialog.svelte`）测试。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import SidebarExportDialog, {
  type ExportConfirmPayload,
  type ExportRequest,
} from "@/components/layout/SidebarExportDialog.svelte";
import SidebarOverwriteDialog, {
  type OverwriteChoice,
  type OverwriteRequest,
} from "@/components/layout/SidebarOverwriteDialog.svelte";

function dialog(): HTMLElement {
  return document.querySelector<HTMLElement>('[role="dialog"]')!;
}

function buttonByText(text: string): HTMLButtonElement {
  const btn = [...dialog().querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.includes(text),
  );
  if (!btn) throw new Error(`找不到按钮：${text}`);
  return btn;
}

describe("SidebarExportDialog 组件交互", () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    document.body.innerHTML = "";
  });

  it("单库导出：默认填充带进度的文件名，支持自定义文件名与仅导出进度", () => {
    const onConfirm = vi.fn<(p: ExportConfirmPayload) => void>();
    const onClose = vi.fn();
    const request: ExportRequest = {
      bankIds: ["b1"],
      names: ["操作系统"],
      hasProgress: true,
      defaultPercent: 40,
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    const app = mount(SidebarExportDialog, {
      target: host,
      props: { request, onClose, onConfirm },
    });
    flushSync();
    cleanup = () => {
      void unmount(app);
      host.remove();
    };

    const filenameInput = dialog().querySelector<HTMLInputElement>(
      "input[type='text'], input:not([type])",
    )!;
    expect(filenameInput.value).toContain("操作系统");
    expect(dialog().textContent).toContain(".json");

    // 取消勾选「题目」仅导出进度时，扩展名仍为 .json 且默认文件名切为进度后缀
    const questionsCheckbox = dialog().querySelector<HTMLInputElement>(
      "#export-include-questions",
    )!;
    questionsCheckbox.checked = false;
    questionsCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(filenameInput.value).toBe("操作系统 进度 (40%)");
    expect(dialog().textContent).toContain(".json");
    expect(dialog().textContent).not.toContain(".txt");

    // 重新勾选「题目」并输入自定义名称后提交
    questionsCheckbox.checked = true;
    questionsCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();

    filenameInput.value = "自定义导出名";
    filenameInput.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    buttonByText("导出").click();
    flushSync();
    expect(onConfirm).toHaveBeenCalledWith({
      bankIds: ["b1"],
      includeQuestions: true,
      includeProgress: true,
      filename: "自定义导出名",
    });
  });

  it("多库导出：不提交自定义 filename", () => {
    const onConfirm = vi.fn<(p: ExportConfirmPayload) => void>();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const app = mount(SidebarExportDialog, {
      target: host,
      props: {
        request: {
          bankIds: ["b1", "b2"],
          names: ["库一", "库二"],
          hasProgress: false,
          defaultPercent: 0,
        },
        onClose: () => {},
        onConfirm,
      },
    });
    flushSync();
    cleanup = () => {
      void unmount(app);
      host.remove();
    };

    buttonByText("导出").click();
    flushSync();
    expect(onConfirm).toHaveBeenCalledWith({
      bankIds: ["b1", "b2"],
      includeQuestions: true,
      includeProgress: false,
    });
  });
});

describe("SidebarOverwriteDialog 组件交互", () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    document.body.innerHTML = "";
  });

  it("选择覆盖已有题库或新建题库时回调正确的 OverwriteChoice", () => {
    const onAnswer = vi.fn<(choice: OverwriteChoice) => void>();
    const request: OverwriteRequest = {
      matches: [
        { id: "b1", name: "题库甲", hasProgress: true },
        { id: "b2", name: "题库乙", hasProgress: false },
      ],
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    const app = mount(SidebarOverwriteDialog, {
      target: host,
      props: {
        request,
        createNewValue: "__new__",
        selectedTarget: "b1",
        onAnswer,
      },
    });
    flushSync();
    cleanup = () => {
      void unmount(app);
      host.remove();
    };

    expect(dialog().textContent).toContain("题库甲");
    expect(dialog().textContent).toContain("覆盖该题库现有的学习进度");
    expect(dialog().textContent).toContain("该题库尚无进度，直接写入导入进度");

    // 确认覆盖 b1
    const confirmBtn = [
      ...dialog().querySelectorAll<HTMLButtonElement>("button"),
    ].find(
      (b) =>
        b.textContent?.includes("覆盖") ||
        b.textContent?.includes("导入") ||
        b.textContent?.includes("确定"),
    )!;
    confirmBtn.click();
    flushSync();
    expect(onAnswer).toHaveBeenCalledWith({
      kind: "overwrite",
      targetId: "b1",
    });

    // 切到「新建题库」
    onAnswer.mockClear();
    const createRadio = dialog().querySelector<HTMLInputElement>(
      "#import-target-create-new",
    )!;
    createRadio.click();
    flushSync();
    const confirmNewBtn = [
      ...dialog().querySelectorAll<HTMLButtonElement>("button"),
    ].find(
      (b) =>
        b.textContent?.includes("新建") ||
        b.textContent?.includes("导入") ||
        b.textContent?.includes("确定"),
    )!;
    confirmNewBtn.click();
    flushSync();
    expect(onAnswer).toHaveBeenCalledWith({ kind: "create-new" });
  });
});
