// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { hashQuestionsJson, sha1Hex, sha1HexFallback } from "@/lib/hash";

function nodeSha1(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

function nodeHash(input: string): string {
  return nodeSha1(input).slice(0, 16);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("hashQuestionsJson / 基本性质", () => {
  it("同一输入 → 同一 hash（确定性）", async () => {
    const json = '[{"id":"q1","type":"judgment","question":"a","answer":true}]';
    const h1 = await hashQuestionsJson(json);
    const h2 = await hashQuestionsJson(json);
    expect(h1).toBe(h2);
  });

  it("不同输入 → 不同 hash", async () => {
    const h1 = await hashQuestionsJson("[]");
    const h2 = await hashQuestionsJson("[{}]");
    expect(h1).not.toBe(h2);
  });

  it("hash 是 16 字符 hex", async () => {
    const h = await hashQuestionsJson("[]");
    expect(h).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("hashQuestionsJson / 与 Node 端 SHA-1 算法一致", () => {
  it("空字符串", async () => {
    const input = "";
    expect(await hashQuestionsJson(input)).toBe(nodeHash(input));
  });

  it("纯 ASCII", async () => {
    const input =
      '[{"id":"q1","type":"single","question":"hello","answer":[0]}]';
    expect(await hashQuestionsJson(input)).toBe(nodeHash(input));
  });

  it("含 Unicode（中文）", async () => {
    const input =
      '[{"id":"中1","type":"judgment","question":"测试题目","answer":true}]';
    expect(await hashQuestionsJson(input)).toBe(nodeHash(input));
  });

  it("含 Unicode（Emoji + 中英混排）", async () => {
    const input =
      '[{"id":"q-emoji","type":"blank","question":"答案是 hello 世界","answer":"hello 世界"}]';
    expect(await hashQuestionsJson(input)).toBe(nodeHash(input));
  });

  it("空 JSON 数组", async () => {
    const input = "[]";
    expect(await hashQuestionsJson(input)).toBe(nodeHash(input));
  });

  it("大体积输入（多题）", async () => {
    const questions = Array.from({ length: 200 }, (_, i) => ({
      id: `q${i}`,
      type: "single" as const,
      question: `题目 ${i}：选择正确答案`,
      answer: [i % 4],
    }));
    const input = JSON.stringify(questions);
    expect(await hashQuestionsJson(input)).toBe(nodeHash(input));
  });
});

describe("hashQuestionsJson / 敏感性", () => {
  it("单字符差异 → 不同 hash", async () => {
    const a = await hashQuestionsJson('{"a":1}');
    const b = await hashQuestionsJson('{"a":2}');
    expect(a).not.toBe(b);
  });

  it("空白差异 → 不同 hash（约定调用方先 minify）", async () => {
    // 这是设计意图：调用方负责传 canonical（minified）JSON；
    // 输入的空白差异会反映在 hash 上
    const minified = '[{"id":"q1"}]';
    const pretty = '[\n  {\n    "id": "q1"\n  }\n]';
    const a = await hashQuestionsJson(minified);
    const b = await hashQuestionsJson(pretty);
    expect(a).not.toBe(b);
  });
});

describe("sha1Hex / 纯 JS 兜底与 WebCrypto 逐字节一致", () => {
  const cases: Array<[string, string]> = [
    ["空字符串", ""],
    ["短 ASCII", "abc"],
    ["55 字节块边界", "a".repeat(55)],
    ["56 字节块边界", "a".repeat(56)],
    ["63 字节块边界", "a".repeat(63)],
    ["64 字节块边界", "a".repeat(64)],
    ["65 字节块边界", "a".repeat(65)],
    ["128 字节双块边界", "b".repeat(128)],
    [
      "UTF-8 中文字符串",
      '[{"id":"中1","question":"操作系统与计算机网络","answer":"进程调度"}]',
    ],
    ["Emoji 与中英混排", "Quiz! aPP. 🧠 记忆模式 + 刷题模式 🚀"],
  ];

  it.each(cases)(
    "%s：纯 JS SHA-1 与 WebCrypto / Node SHA-1 完全一致",
    async (_label, input) => {
      const webCryptoHex = await sha1Hex(input);
      const fallbackHex = sha1HexFallback(input);
      const expected = nodeSha1(input);

      expect(webCryptoHex).toBe(expected);
      expect(fallbackHex).toBe(webCryptoHex);
    },
  );

  it("非 HTTPS 源（crypto.subtle 不可用）时 sha1Hex 与 hashQuestionsJson 自动回落且结果一致", async () => {
    const input =
      '[{"id":"lan1","question":"局域网非 HTTPS 题目","answer":"一致"}]';
    const expectedFull = nodeSha1(input);

    vi.stubGlobal("crypto", {
      getRandomValues: globalThis.crypto.getRandomValues.bind(
        globalThis.crypto,
      ),
      subtle: undefined,
    });

    expect(await sha1Hex(input)).toBe(expectedFull);
    expect(await hashQuestionsJson(input)).toBe(expectedFull.slice(0, 16));
    expect(await sha1Hex("")).toBe(nodeSha1(""));
  });
});
