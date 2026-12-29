/**
 * 题库内容哈希、通用 SHA-1 摘要与随机题库 ID。
 *
 * - `generateBankId`：生成 16 位小写十六进制随机 ID（64 bit），作为每个题库的唯一身份。
 *   与题目内容解耦后，既可以在原题库上直接增删改题目，也允许导入内容相同的重复题库。
 * - `sha1Hex`：计算 UTF-8 字符串的 40 位小写十六进制 SHA-1 摘要。
 *   优先走 WebCrypto（`crypto.subtle.digest`），在非安全上下文（例如局域网 HTTP 源）
 *   `crypto.subtle` 不可用时无缝回落到纯 JS RFC 3174 实现，保证产出逐字节一致。
 * - `hashQuestionsJson`：对 canonical JSON 计算 SHA-1 hex 前 16 字符，保留用于内容校验。
 */
export function generateBankId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 纯 JS SHA-1（RFC 3174）实现，用作非 HTTPS 源下 `crypto.subtle` 缺失时的兜底。
 */
export function sha1HexFallback(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const len = bytes.length;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[len] = 0x80;

  const view = new DataView(padded.buffer);
  // 64 位大端比特长度（高位 / 低位各 32 位）
  view.setUint32(paddedLen - 8, Math.floor(len / 0x20000000), false);
  view.setUint32(paddedLen - 4, (len << 3) >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Uint32Array(80);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i += 1) {
      const n = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (n << 1) | (n >>> 31);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i += 1) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }

      const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
      e = d;
      d = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }

  return [h0, h1, h2, h3, h4]
    .map((v) => (v >>> 0).toString(16).padStart(8, "0"))
    .join("");
}

/** 计算 UTF-8 字符串的 40 位小写十六进制 SHA-1 摘要。 */
export async function sha1Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const data = new TextEncoder().encode(text);
    const buf = await subtle.digest("SHA-1", data);
    return bytesToHex(new Uint8Array(buf));
  }
  return sha1HexFallback(text);
}

/** 题库内容哈希格式（SHA-1 hex 前 16 位小写字符）。 */
export const CONTENT_HASH_RE = /^[0-9a-f]{16}$/;

/** 判断值是否为合法的 16 位小写十六进制题库内容哈希。 */
export function isContentHash(value: unknown): value is string {
  return typeof value === "string" && CONTENT_HASH_RE.test(value);
}

export async function hashQuestionsJson(
  canonicalJson: string,
): Promise<string> {
  return (await sha1Hex(canonicalJson)).slice(0, 16);
}
