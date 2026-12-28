// @vitest-environment node
/**
 * Gitee 客户端的契约测试：复用内存 `FakeGitee` 验证请求形状与错误处理。
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GiteeClient, GiteeError } from "@/features/sync/gitee";
import { FAKE_GITEE_BASE, FakeGitee } from "./helpers/syncSupport";

let fake: FakeGitee;
let clock = 1_700_000_000_000;

beforeEach(() => {
  clock = 1_700_000_000_000;
  fake = new FakeGitee({ token: "good-token", now: () => clock });
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function client(gistId = ""): GiteeClient {
  return new GiteeClient({
    apiBase: FAKE_GITEE_BASE,
    enabled: true,
    token: "good-token",
    gistId,
    gistUrl: "",
    autoSync: true,
  });
}

describe("Gitee 客户端", () => {
  test("创建 Gist 会带上文件，并回填 id", async () => {
    const c = client();
    const gist = await c.createGist({
      "_general.json": '{"v":1}',
      "abc.json": '{"v":2}',
    });
    expect(gist.id).toMatch(/^g\d+$/);
    expect(gist.files.get("_general.json")).toBe('{"v":1}');
    expect(gist.files.get("abc.json")).toBe('{"v":2}');
    expect(c.id).toBe(gist.id);
  });

  test("读取单条能拿回文件内容与 updated_at", async () => {
    const c = client();
    const created = await c.createGist({ "a.json": '{"x":1}' });
    const read = await client(created.id).getGist();
    expect(read?.files.get("a.json")).toBe('{"x":1}');
    expect(read?.updatedAt).toBeGreaterThan(0);
  });

  test("只更新一个文件时，其余文件原封不动（逐题库更新的依据）", async () => {
    const created = await client().createGist({
      "a.json": "AAA",
      "b.json": "BBB",
    });
    const c = client(created.id);
    await c.updateFiles({ "b.json": "BBB2" });

    const after = await client(created.id).getGist();
    expect(after?.files.get("b.json")).toBe("BBB2");
    expect(after?.files.get("a.json")).toBe("AAA");
  });

  test("删除文件只删指定的那些", async () => {
    const created = await client().createGist({
      "keep.json": "K",
      "drop.json": "D",
    });
    await client(created.id).deleteFiles(["drop.json"]);

    const after = await client(created.id).getGist();
    expect(after?.files.has("drop.json")).toBe(false);
    expect(after?.files.get("keep.json")).toBe("K");
  });

  test("Gist 不存在时 getGist 返回 null（而不是抛错）", async () => {
    expect(await client("does-not-exist").getGist()).toBeNull();
  });

  test("令牌不对时抛出可读的中文错误", async () => {
    const bad = new GiteeClient({
      apiBase: FAKE_GITEE_BASE,
      enabled: true,
      token: "wrong-token",
      gistId: "",
      gistUrl: "",
      autoSync: true,
    });
    await expect(bad.createGist({ "a.json": "x" })).rejects.toThrow(GiteeError);
    await expect(bad.createGist({ "a.json": "x" })).rejects.toThrow(/令牌/);
  });

  test("认证信息同时出现在查询串与请求头里（两条路都留）", async () => {
    fake.detailedRequests.length = 0;
    await client().createGist({ "a.json": "x" });
    const createReq = fake.detailedRequests.at(-1);
    expect(createReq?.query.get("access_token")).toBe("good-token");
    expect(createReq?.authorization).toBe("Bearer good-token");
  });

  test("自检：没建过 Gist 时验令牌，建过时报文件数", async () => {
    const fresh = await client().ping();
    expect(fresh.ok).toBe(true);
    expect(fresh.fileCount).toBe(0);

    const created = await client().createGist({ "a.json": "1", "b.json": "2" });
    const existing = await client(created.id).ping();
    expect(existing.ok).toBe(true);
    expect(existing.fileCount).toBe(2);
  });

  test("列表返回 id / 描述 / 文件名 / 更新时间（选一条已有 Gist 的依据）", async () => {
    const created = await client().createGist({
      "_general.json": "{}",
      "banks-0.json": "{}",
    });
    const list = await client().listGists();

    const mine = list.find((g) => g.id === created.id);
    expect(mine, "刚建的这条应该出现在列表里").toBeDefined();
    expect(mine?.htmlUrl).toContain(created.id);
    expect(mine?.description).toBe("quiz-app sync");
    expect([...(mine?.fileNames ?? [])].sort()).toEqual([
      "_general.json",
      "banks-0.json",
    ]);
    expect(mine?.updatedAt ?? 0).toBeGreaterThan(0);
  });

  test("列表按更新时间倒序（最近的在最前面）", async () => {
    await client().createGist({ "a.json": "1" });
    clock += 1000;
    const second = await client().createGist({ "b.json": "2" });

    const list = await client().listGists();
    expect(list[0].id).toBe(second.id);
  });

  test("自检遇到不存在的 Gist 时给出可读原因", async () => {
    const result = await client("gone").ping();
    expect(result.ok).toBe(false);
    expect(result.error).toContain("不存在");
  });
});
