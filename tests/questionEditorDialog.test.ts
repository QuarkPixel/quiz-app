/**
 * 题目编辑弹窗（`QuestionEditorDialog.svelte`）组件测试：
 *   - 新建模式：空题干校验报错、合法输入触发 onSave
 *   - 编辑模式：预填字段、修改题干提交、onSave 返回错误文案时保留弹窗并展示错误
 *   - 删除按钮：canDelete=false 禁用；canDelete=true 需两次点击确认才调用 onDelete
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount, type ComponentProps } from "svelte";
import QuestionEditorHarness from "./harnesses/QuestionEditorHarness.svelte";
import { makeMemoryQuestion } from "./helpers/fixtures";
import type { ExamQuestion, MemoryQuestion } from "@/types";

type MountEditorProps = Omit<
  ComponentProps<typeof QuestionEditorHarness>,
  "open" | "onOpenChange"
> & {
  onOpenChange?: (open: boolean) => void;
};

function mountEditor(props: MountEditorProps) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const instance = mount(QuestionEditorHarness, {
    target: host,
    props: {
      ...props,
      open: true,
      onOpenChange: props.onOpenChange ?? (() => {}),
    } as ComponentProps<typeof QuestionEditorHarness>,
  });
  flushSync();
  return () => {
    void unmount(instance);
    host.remove();
  };
}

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

describe("QuestionEditorDialog 组件交互", () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    document.body.innerHTML = "";
  });

  it("新建记忆卡片：空题干提交展示校验错误，填完整后调用 onSave 并关窗", () => {
    const onSave = vi.fn(() => null);
    const onOpenChange = vi.fn();
    cleanup = mountEditor({
      mode: "memory",
      question: null,
      existingQuestions: [{ id: "m1" }],
      canDelete: true,
      onSave,
      onOpenChange,
    });

    // 直接提交空表单 → 校验拦截
    buttonByText("添加卡片").click();
    flushSync();
    expect(onSave).not.toHaveBeenCalled();
    expect(dialog().textContent).toMatch(/题干|不能为空|请输入/);

    // 填写题干与答案后提交
    const stem = dialog().querySelector<HTMLTextAreaElement>(
      "#question-editor-stem",
    )!;
    const ans = dialog().querySelector<HTMLTextAreaElement>(
      "#question-editor-memory-answer",
    )!;
    stem.value = "新记忆题干";
    stem.dispatchEvent(new Event("input", { bubbles: true }));
    ans.value = "新记忆答案";
    ans.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    buttonByText("添加卡片").click();
    flushSync();

    expect(onSave).toHaveBeenCalledTimes(1);
    const [originalId, saved] = onSave.mock.calls[0] as unknown as [
      string | null,
      MemoryQuestion,
    ];
    expect(originalId).toBeNull();
    expect(saved).toMatchObject({
      type: "memory",
      question: "新记忆题干",
      answer: "新记忆答案",
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("编辑模式：onSave 返回错误时保留弹窗并展示错误；删除需两步确认且受 canDelete 限制", () => {
    const q = makeMemoryQuestion("m1", {
      question: "旧题干",
      answer: "旧答案",
    });
    const onSave = vi.fn(() => "存储空间不足");
    const onDelete = vi.fn(() => null);
    const onOpenChange = vi.fn();

    cleanup = mountEditor({
      mode: "memory",
      question: q,
      existingQuestions: [{ id: "m1" }, { id: "m2" }],
      canDelete: true,
      onSave,
      onDelete,
      onOpenChange,
    });

    const stem = dialog().querySelector<HTMLTextAreaElement>(
      "#question-editor-stem",
    )!;
    expect(stem.value).toBe("旧题干");

    buttonByText("保存修改").click();
    flushSync();
    expect(onSave).toHaveBeenCalledWith(
      "m1",
      expect.objectContaining({ id: "m1" }),
    );
    expect(dialog().textContent).toContain("存储空间不足");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    // 两步删除确认：第一下切到「确认删除」不触发，第二下触发 onDelete
    buttonByText("删除卡片").click();
    flushSync();
    expect(onDelete).not.toHaveBeenCalled();
    buttonByText("确认删除").click();
    flushSync();
    expect(onDelete).toHaveBeenCalledWith("m1");

    // canDelete=false 时删除按钮禁用
    cleanup();
    cleanup = mountEditor({
      mode: "memory",
      question: q,
      existingQuestions: [{ id: "m1" }],
      canDelete: false,
      onSave: () => null,
      onDelete,
    });
    expect(buttonByText("删除卡片").disabled).toBe(true);
  });

  it("考试模式：支持主观题、可选分值与关闭标准答案", () => {
    const onSave = vi.fn(() => null);
    const onOpenChange = vi.fn();

    cleanup = mountEditor({
      mode: "exam",
      question: null,
      existingQuestions: [{ id: "e1" }],
      canDelete: true,
      onSave,
      onOpenChange,
    });

    // 切换到主观题，填写分值与可选参考答案
    const subjectiveBtn = dialog().querySelector<HTMLButtonElement>(
      'button[aria-label="主观题"]',
    )!;
    subjectiveBtn.click();
    flushSync();

    const scoreInput = dialog().querySelector<HTMLInputElement>(
      "#question-editor-score",
    )!;
    scoreInput.value = "15";
    scoreInput.dispatchEvent(new Event("input", { bubbles: true }));

    const stem = dialog().querySelector<HTMLTextAreaElement>(
      "#question-editor-stem",
    )!;
    stem.value = "简述 TCP 三次握手";
    stem.dispatchEvent(new Event("input", { bubbles: true }));

    const refAns = dialog().querySelector<HTMLTextAreaElement>(
      "#question-editor-subjective-answer",
    )!;
    refAns.value = "SYN -> SYN-ACK -> ACK";
    refAns.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();

    buttonByText("添加题目").click();
    flushSync();

    expect(onSave).toHaveBeenCalledTimes(1);
    const [originalId, saved] = onSave.mock.calls[0] as unknown as [
      string | null,
      ExamQuestion,
    ];
    expect(originalId).toBeNull();
    expect(saved).toEqual({
      id: "e2",
      type: "subjective",
      question: "简述 TCP 三次握手",
      answer: "SYN -> SYN-ACK -> ACK",
      score: 15,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);

    // 编辑无标准答案的客观题：保留无标准答案状态并允许不填答案保存
    cleanup();
    const onSaveNoAns = vi.fn(() => null);
    cleanup = mountEditor({
      mode: "exam",
      question: {
        id: "e3",
        type: "judgment",
        question: "无答案判断题",
        score: 2,
      },
      existingQuestions: [{ id: "e3" }],
      canDelete: false,
      onSave: onSaveNoAns,
    });

    expect(dialog().textContent).toContain(
      "不设标准答案，交卷后进入待人工批改",
    );
    buttonByText("保存修改").click();
    flushSync();
    expect(onSaveNoAns).toHaveBeenCalledWith("e3", {
      id: "e3",
      type: "judgment",
      question: "无答案判断题",
      score: 2,
    });
  });
});
