// @vitest-environment node
/**
 * 侧边栏导入状态机（`src/components/layout/sidebarState.ts`）纯转移单元测试。
 */

import { describe, expect, it } from "vitest";
import {
  importIdle,
  importReading,
  importReport,
  isImportInFlight,
  overwriteRequestOf,
  promptState,
  reportMessageOf,
  startAnswering,
  stopAnswering,
} from "@/components/layout/sidebarState";
import type {
  BankFileMessage,
  BankImportSession,
  ImportResolveRequest,
} from "@/features/bankFiles";

const fakeSession = {} as BankImportSession;
const fakeRequest = {
  fileName: "a.json",
  bankTitle: "题库一",
  candidates: [],
} as unknown as ImportResolveRequest;
const fakeMessage: BankFileMessage = {
  title: "导入完成",
  text: "已导入 1 份题库",
};

describe("sidebarState 显式状态机", () => {
  it("idle / reading / report 基础构造与派生查询", () => {
    const idle = importIdle();
    expect(idle).toEqual({ kind: "idle" });
    expect(isImportInFlight(idle)).toBe(false);
    expect(overwriteRequestOf(idle)).toBeNull();
    expect(reportMessageOf(idle)).toBeNull();

    const reading = importReading();
    expect(isImportInFlight(reading)).toBe(true);
    expect(overwriteRequestOf(reading)).toBeNull();

    const report = importReport(fakeMessage);
    expect(isImportInFlight(report)).toBe(false);
    expect(reportMessageOf(report)).toBe(fakeMessage);
    expect(overwriteRequestOf(report)).toBeNull();
  });

  it("promptState：按 prompt.kind 路由到 asking / report / idle，彼此严格互斥", () => {
    const asking = promptState(fakeSession, {
      kind: "overwrite",
      request: fakeRequest,
    });
    expect(asking.kind).toBe("asking");
    expect(isImportInFlight(asking)).toBe(true);
    expect(overwriteRequestOf(asking)).toBe(fakeRequest);
    expect(reportMessageOf(asking)).toBeNull();

    const summary = promptState(fakeSession, {
      kind: "summary",
      message: fakeMessage,
    });
    expect(summary.kind).toBe("report");
    expect(reportMessageOf(summary)).toBe(fakeMessage);
    expect(overwriteRequestOf(summary)).toBeNull();

    const dismissed = promptState(fakeSession, { kind: "dismiss" });
    expect(dismissed).toEqual({ kind: "idle" });
  });

  it("startAnswering / stopAnswering：仅在 asking 态切换 busy，错误恢复保持对话框打开", () => {
    const idle = importIdle();
    expect(startAnswering(idle)).toBe(idle);
    expect(stopAnswering(idle)).toBe(idle);

    const asking = promptState(fakeSession, {
      kind: "overwrite",
      request: fakeRequest,
    });
    expect(stopAnswering(asking)).toBe(asking); // 非 busy 原样返回

    const busy = startAnswering(asking);
    expect(busy.kind === "asking" && busy.busy).toBe(true);
    expect(overwriteRequestOf(busy)).toBe(fakeRequest);

    const recovered = stopAnswering(busy);
    expect(recovered.kind === "asking" && recovered.busy).toBe(false);
    expect(overwriteRequestOf(recovered)).toBe(fakeRequest);
  });
});
