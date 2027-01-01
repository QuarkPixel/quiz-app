/**
 * 考试总览（`ExamOverview.svelte`）三种模式的管理能力门控测试：
 *   - `paper`（试卷总览）：显示「管理题目」Tab，进入管理态后展示勾选、编辑、删除与「添加题目」
 *   - `attempt`（答卷总览）：严禁渲染「管理题目」Tab 与管理操作
 *   - `record`（历史答卷）：严禁渲染「管理题目」Tab 与管理操作
 */

import { afterEach, describe, expect, it } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import { ExamSession } from "@/features/exam/ExamSession.svelte";
import { BankStore } from "@/source/bankStore";
import type { ExamOverviewMode } from "@/components/overview/ExamOverview.svelte";
import ExamOverviewHarness from "./harnesses/ExamOverviewHarness.svelte";
import type { ExamQuestion } from "@/types";

const SAMPLE_EXAM: ExamQuestion[] = [
  {
    id: "e1",
    type: "judgment",
    question: "第一题题干",
    answer: true,
    score: 2,
  },
  {
    id: "e2",
    type: "subjective",
    question: "第二题主观题",
    answer: "参考要点",
    score: 10,
  },
];

describe("ExamOverview 管理能力门控", () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    document.body.innerHTML = "";
    localStorage.clear();
  });

  async function mountOverview(mode: ExamOverviewMode) {
    const store = new BankStore();
    const imported = await store.importBank(
      "模拟试卷",
      JSON.stringify({ mode: "exam", questions: SAMPLE_EXAM }),
    );
    if (imported.kind !== "ok") throw new Error("导入试卷失败");

    const session = new ExamSession(imported.id, SAMPLE_EXAM);
    let resolvedMode = mode;

    if (mode.kind === "attempt") {
      session.startExam({ durationMinutes: 60, targetMaxScore: null });
    } else if (mode.kind === "record") {
      session.startExam({ durationMinutes: 60, targetMaxScore: null });
      const recordId = session.submit();
      if (!recordId) throw new Error("交卷归档失败");
      resolvedMode = { kind: "record", recordId };
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const instance = mount(ExamOverviewHarness, {
      target: host,
      props: {
        session,
        source: store,
        mode: resolvedMode,
        bankName: "模拟试卷",
      },
    });
    flushSync();

    cleanup = () => {
      void unmount(instance);
      session.destroy();
      store.dispose();
      host.remove();
    };
    return { host, session, store };
  }

  it("paper 模式展示「管理题目」Tab，开启后显示行内编辑/删除、勾选与「添加题目」", async () => {
    const { host } = await mountOverview({ kind: "paper" });

    const manageTab = host.querySelector<HTMLButtonElement>(
      'button[aria-label="管理题目"]',
    );
    expect(manageTab).not.toBeNull();

    // 默认未进入管理态：无编辑按钮、无悬浮添加按钮
    expect(host.querySelector('button[aria-label="编辑题目"]')).toBeNull();
    expect(host.textContent).not.toContain("添加题目");

    // 切换到管理态
    manageTab!.click();
    flushSync();

    expect(
      host.querySelectorAll('button[aria-label="编辑题目"]').length,
    ).toBeGreaterThan(0);
    expect(
      host.querySelectorAll('button[aria-label="删除题目"]').length,
    ).toBeGreaterThan(0);
    expect(host.querySelectorAll('[role="checkbox"]').length).toBeGreaterThan(
      0,
    );
    expect(host.textContent).toContain("添加题目");
    expect(host.textContent).toContain("批量修改");
    expect(host.textContent).toContain("另存为新题库");
  });

  it("attempt 模式严禁展示「管理题目」Tab 与编辑/删除操作", async () => {
    const { host } = await mountOverview({ kind: "attempt" });

    expect(host.querySelector('button[aria-label="管理题目"]')).toBeNull();
    expect(host.querySelector('button[aria-label="编辑题目"]')).toBeNull();
    expect(host.querySelector('button[aria-label="删除题目"]')).toBeNull();
    expect(host.textContent).not.toContain("添加题目");
  });

  it("record 模式严禁展示「管理题目」Tab 与编辑/删除操作", async () => {
    const { host } = await mountOverview({ kind: "record", recordId: "" });

    expect(host.querySelector('button[aria-label="管理题目"]')).toBeNull();
    expect(host.querySelector('button[aria-label="编辑题目"]')).toBeNull();
    expect(host.querySelector('button[aria-label="删除题目"]')).toBeNull();
    expect(host.textContent).not.toContain("添加题目");
  });

  it("attempt 模式统计卡隐藏零计数维度（已答/已标记为 0 时仅显示「未答」）", async () => {
    const { host, session } = await mountOverview({ kind: "attempt" });

    expect(host.textContent).toContain("未答");
    expect(host.textContent).not.toContain("已答 / 未答 / 已标记");

    session.setAnswer("e1", true);
    session.toggleMark("e2");
    flushSync();

    expect(host.textContent).toContain("已答 / 未答 / 已标记");
  });

  it("record 模式统计卡动态隐藏零计数批改状态，不出现零项", async () => {
    const { host, session } = await mountOverview({
      kind: "record",
      recordId: "",
    });
    const recordId = session.records[0].id;

    // 初始提交：e1 未作答（错 1），e2 主观题（待批改 1）；对=0、部分=0 均应隐藏
    expect(host.textContent).toContain("错 / 待批改");
    expect(host.textContent).not.toContain("对 / 错 / 待批改");

    // 批改 e2 为满分后：对=1、错=1，待批改=0 应隐藏
    session.gradeQuestion("e2", 10, recordId);
    flushSync();

    expect(host.textContent).toContain("对 / 错");
    expect(host.textContent).not.toContain("错 / 待批改");
    expect(host.textContent).not.toContain("对 / 部分 / 错 / 待批改");
  });

  it("attempt 模式展示考生作答印章且严禁泄露参考答案", async () => {
    const { host, session } = await mountOverview({ kind: "attempt" });

    session.setAnswer("e1", true);
    session.setAnswer("e2", "考生主观作答");
    flushSync();

    const stamp = host.querySelector('[data-exam-answer-stamp="true"]');
    expect(stamp).not.toBeNull();
    expect(host.textContent).toContain("考生主观作答");
    expect(host.textContent).not.toContain("参考要点");
  });
});
