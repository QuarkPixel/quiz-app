// @vitest-environment node
/**
 * 云同步令牌草稿状态机（`src/features/sync/draft.ts`）纯转移单元测试。
 * 覆盖 5 态流转、异步竞态/过期响应丢弃、默认片段选中优先级与删片段回落。
 */

import { describe, expect, it } from "vitest";
import {
  IDLE_DRAFT,
  NEW_GIST,
  beginEditing,
  beginProbe,
  beginTest,
  clearProbe,
  draftState,
  draftText,
  dropGist,
  editText,
  failTest,
  initialDraft,
  isTesting,
  pickGist,
  savedState,
  settleProbe,
  settleTest,
} from "@/features/sync/draft";
import type { GistSummary } from "@/features/sync/gitee";
import { GIST_DESCRIPTION, GIST_GENERAL_FILE } from "@/features/sync/types";

function makeGist(id: string, isSync = true): GistSummary {
  return {
    id,
    htmlUrl: `https://gitee.com/u/codes/${id}`,
    description: isSync ? GIST_DESCRIPTION : "other gist",
    fileNames: isSync ? [GIST_GENERAL_FILE] : ["readme.md"],
    updatedAt: 1000,
  };
}

describe("TokenDraft 进出与常规态自检", () => {
  it("initialDraft：无已存令牌直接进 editing，有令牌进 idle", () => {
    expect(initialDraft("")).toEqual({ kind: "editing", text: "" });
    expect(initialDraft("tok")).toBe(IDLE_DRAFT);
    expect(draftText(IDLE_DRAFT)).toBe("");
    expect(draftText(beginEditing("tok"))).toBe("tok");
  });

  it("常规态 probe 流程与竞态保护：进入编辑态后过期 probe 结果被丢弃", () => {
    const probing = beginProbe(IDLE_DRAFT);
    expect(isTesting(probing)).toBe(true);
    expect(savedState(probing)).toBe("idle");

    const ok = settleProbe(probing, true);
    expect(savedState(ok)).toBe("ok");
    expect(savedState(settleProbe(probing, false))).toBe("error");

    // clearProbe 仅清 idle，不误伤编辑态/已验证草稿
    expect(clearProbe(ok)).toBe(IDLE_DRAFT);
    const editing = beginEditing("new-tok");
    expect(beginProbe(editing)).toBe(editing);
    expect(settleProbe(editing, true)).toBe(editing);
    expect(clearProbe(editing)).toBe(editing);
  });
});

describe("TokenDraft 编辑态验证与竞态保护", () => {
  it("editing → testing → verified / failed，修改草稿后旧验证立即作废", () => {
    const editing = editText("tok-1");
    expect(draftState(editing)).toBe("idle");

    const testing = beginTest(editing);
    expect(testing.kind).toBe("testing");
    expect(isTesting(testing)).toBe(true);
    expect(draftState(testing)).toBe("idle");
    // 重复 beginTest 或在 idle 上调用为空操作
    expect(beginTest(testing)).toBe(testing);
    expect(beginTest(IDLE_DRAFT)).toBe(IDLE_DRAFT);

    // 验证中改字：退回 editing，随后返回的过期 settleTest / failTest 被整份丢弃
    const editedMidFlight = editText("tok-2");
    expect(settleTest(editedMidFlight, [makeGist("g1")], "")).toBe(
      editedMidFlight,
    );
    expect(failTest(editedMidFlight, "401")).toBe(editedMidFlight);

    // 失败后可重试
    const failed = failTest(testing, "令牌无效");
    expect(draftState(failed)).toBe("error");
    expect(beginTest(failed).kind).toBe("testing");
  });

  it("settleTest 默认选中优先级：重验前选中 > 已保存 gistId > 应用同步片段 > NEW_GIST", () => {
    const gOther = makeGist("g-other", false);
    const gSync = makeGist("g-sync", true);
    const gSaved = makeGist("g-saved", false);

    // 1. 优先选已保存 gistId
    const v1 = settleTest(
      beginTest(editText("t")),
      [gOther, gSync, gSaved],
      "g-saved",
    );
    expect(v1.kind === "verified" && v1.pickedId).toBe("g-saved");

    // 2. 重验时保留用户之前在列表里选中的项（含显式选择 NEW_GIST）
    const picked = pickGist(v1, "g-other");
    const v2 = settleTest(
      beginTest(picked),
      [gOther, gSync, gSaved],
      "g-saved",
    );
    expect(v2.kind === "verified" && v2.pickedId).toBe("g-other");

    const pickedNew = pickGist(v1, NEW_GIST);
    const v2New = settleTest(
      beginTest(pickedNew),
      [gOther, gSync, gSaved],
      "g-saved",
    );
    expect(v2New.kind === "verified" && v2New.pickedId).toBe(NEW_GIST);

    // 3. 无已保存匹配时，选像本应用同步片段的那条
    const v3 = settleTest(beginTest(editText("t")), [gOther, gSync], "gone");
    expect(v3.kind === "verified" && v3.pickedId).toBe("g-sync");

    // 4. 列表为空或全非同步片段时，回落 NEW_GIST
    const v4 = settleTest(beginTest(editText("t")), [gOther], "gone");
    expect(v4.kind === "verified" && v4.pickedId).toBe(NEW_GIST);
  });

  it("pickGist / dropGist：仅在 verified 生效；删掉当前选中项回落 NEW_GIST", () => {
    expect(pickGist(IDLE_DRAFT, "g1")).toBe(IDLE_DRAFT);
    expect(dropGist(IDLE_DRAFT, "g1")).toBe(IDLE_DRAFT);

    const verified = settleTest(
      beginTest(editText("t")),
      [makeGist("g1"), makeGist("g2")],
      "g1",
    );
    const droppedOther = dropGist(verified, "g2");
    expect(droppedOther.kind === "verified" && droppedOther.pickedId).toBe(
      "g1",
    );
    expect(
      droppedOther.kind === "verified" && droppedOther.gists.map((g) => g.id),
    ).toEqual(["g1"]);

    const droppedCurrent = dropGist(droppedOther, "g1");
    expect(droppedCurrent.kind === "verified" && droppedCurrent.pickedId).toBe(
      NEW_GIST,
    );
    expect(droppedCurrent.kind === "verified" && droppedCurrent.gists).toEqual(
      [],
    );
  });
});
