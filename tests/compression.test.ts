// @vitest-environment node
/**
 * 共享压缩与 Base64url 编解码单元测试（`src/lib/compression.ts`）。
 * 覆盖空载荷、跨 32 KiB 分块的大载荷、各种 padding 长度与损坏压缩流报错。
 */

import { describe, expect, it } from "vitest";
import {
  deflateRaw,
  fromBase64url,
  inflateRaw,
  toBase64url,
} from "@/lib/compression";

describe("toBase64url / fromBase64url", () => {
  it("空数组、各类 padding 长度（1/2/3/4 字节）与 URL 安全字符往返一致", () => {
    for (const sample of [
      new Uint8Array([]),
      new Uint8Array([0]),
      new Uint8Array([0xff, 0xfe]),
      new Uint8Array([0xfb, 0xff, 0xbf]),
      new Uint8Array([1, 2, 3, 4]),
    ]) {
      const encoded = toBase64url(sample);
      expect(encoded).not.toMatch(/[+/=]/);
      expect(fromBase64url(encoded)).toEqual(sample);
    }
  });

  it("超过 BASE64_CHUNK_SIZE (32 KiB) 的大字节数组不栈溢出且完整往返", () => {
    const big = new Uint8Array(70_000);
    for (let i = 0; i < big.length; i++) {
      big[i] = (i * 31 + 7) & 0xff;
    }
    const encoded = toBase64url(big);
    expect(fromBase64url(encoded)).toEqual(big);
  });
});

describe("deflateRaw / inflateRaw", () => {
  it("空数据与大文本（>64 KiB）压缩解压无死锁且内容一致", async () => {
    const empty = new Uint8Array(0);
    const deflatedEmpty = await deflateRaw(empty);
    expect(await inflateRaw(deflatedEmpty)).toEqual(empty);

    const text = "中文题库压缩往返测试-0123456789-".repeat(3000);
    const input = new TextEncoder().encode(text);
    const compressed = await deflateRaw(input);
    expect(compressed.length).toBeLessThan(input.length);
    const restored = await inflateRaw(compressed);
    expect(new TextDecoder().decode(restored)).toBe(text);
  });

  it("损坏的 deflate 流会显式 reject", async () => {
    const garbage = new Uint8Array([0xff, 0x00, 0xde, 0xad, 0xbe, 0xef]);
    await expect(inflateRaw(garbage)).rejects.toThrow();
  });
});
