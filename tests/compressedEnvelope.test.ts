// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  COMPRESSED_ENVELOPE_VERSION,
  decodeEnvelope,
  encodeEnvelope,
  isCompressedEnvelopeObject,
} from "@/lib/compressedEnvelope";

describe("compressedEnvelope", () => {
  it("编码并解码任意 JSON 载荷，默认使用 COMPRESSED_ENVELOPE_VERSION", async () => {
    const payload = {
      kind: "example",
      nested: { count: 42, items: ["a", "b", "c"] },
    };
    const encoded = await encodeEnvelope(payload);
    const outer = JSON.parse(encoded) as { v?: unknown; d?: unknown };

    expect(outer.v).toBe(COMPRESSED_ENVELOPE_VERSION);
    expect(typeof outer.d).toBe("string");
    expect(outer.d).toMatch(/^[A-Za-z0-9_-]+$/);

    const decoded = await decodeEnvelope(encoded);
    expect(decoded).not.toBeNull();
    expect(JSON.parse(decoded!)).toEqual(payload);
  });

  it("支持显式版本号并拒绝高于 maxVersion 的信封", async () => {
    const encoded = await encodeEnvelope({ ok: true }, 5);
    expect(await decodeEnvelope(encoded, 4)).toBeNull();
    expect(JSON.parse((await decodeEnvelope(encoded, 5))!)).toEqual({
      ok: true,
    });
  });

  it("损坏输入、非信封对象与非法 base64url/deflate 返回 null", async () => {
    expect(await decodeEnvelope("not json")).toBeNull();
    expect(await decodeEnvelope("[]")).toBeNull();
    expect(await decodeEnvelope('{"v":2}')).toBeNull();
    expect(await decodeEnvelope('{"v":2,"d":123}')).toBeNull();
    expect(await decodeEnvelope('{"v":2,"d":"!!!!"}')).toBeNull();
    expect(await decodeEnvelope('{"v":2,"d":"YWJj"}')).toBeNull();
  });

  it("isCompressedEnvelopeObject 准确区分外层形状", () => {
    expect(isCompressedEnvelopeObject({ v: 2, d: "abc" })).toBe(true);
    expect(isCompressedEnvelopeObject({ d: "abc" })).toBe(true);
    expect(isCompressedEnvelopeObject({ v: "2", d: "abc" })).toBe(false);
    expect(isCompressedEnvelopeObject({ v: 2 })).toBe(false);
    expect(isCompressedEnvelopeObject(null)).toBe(false);
    expect(isCompressedEnvelopeObject([])).toBe(false);
  });
});
