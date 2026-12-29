/**
 * 版本化压缩信封原语（云同步分片、`sessionStorage` 同步前备份与单份题库进度导出共用）。
 *
 * 格式：
 *
 *   { "v": <version>, "d": "<base64url(deflateRaw(json))>" }
 *
 * 零额外依赖，底层复用 `src/lib/compression.ts`。
 */

import {
  deflateRaw,
  fromBase64url,
  inflateRaw,
  toBase64url,
} from "./compression";

/** 压缩信封的当前默认格式版本（与云同步 Gist 文件保持一致）。 */
export const COMPRESSED_ENVELOPE_VERSION = 2;

/** 单份题库进度压缩信封内的业务载荷标识（由 `bankFiles.ts` 与 `importExport.ts` 共用）。 */
export const PROGRESS_ENVELOPE_KIND = "quiz-app-progress";

export interface CompressedEnvelope {
  v: number;
  d: string;
}

export type DecodeEnvelopeResult =
  | { ok: true; json: string }
  | {
      ok: false;
      reason: "not-json" | "invalid-shape" | "unsupported-version" | "corrupt";
    };

/** 将任意可 JSON 序列化的载荷编码为版本化压缩信封字符串。 */
export async function encodeEnvelope(
  data: unknown,
  version: number = COMPRESSED_ENVELOPE_VERSION,
): Promise<string> {
  const json = JSON.stringify(data);
  const bytes = new TextEncoder().encode(json) as Uint8Array<ArrayBuffer>;
  const compressed = await deflateRaw(bytes);
  const envelope: CompressedEnvelope = {
    v: version,
    d: toBase64url(compressed),
  };
  return JSON.stringify(envelope);
}

/**
 * 判断解析后的对象是否符合压缩信封 `{ v?: number, d: string }` 的外层形状。
 * 用于调用方区分「非信封文本」与「版本号不支持 / 载荷损坏的信封」。
 */
export function isCompressedEnvelopeObject(
  value: unknown,
): value is { v?: number; d: string } {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.d === "string" &&
    (record.v === undefined || typeof record.v === "number")
  );
}

/**
 * 将版本化压缩信封解回原始 JSON 文本，并以判别联合返回精确失败原因。
 *
 * 供需要区分「非信封 / 高版本拒读 / 解压损坏」提示的调用方使用（只做一次 `JSON.parse`）。
 */
export async function decodeEnvelopeResult(
  content: string,
  maxVersion: number = COMPRESSED_ENVELOPE_VERSION,
): Promise<DecodeEnvelopeResult> {
  let payload: unknown;
  try {
    payload = JSON.parse(content);
  } catch {
    return { ok: false, reason: "not-json" };
  }
  if (!isCompressedEnvelopeObject(payload)) {
    return { ok: false, reason: "invalid-shape" };
  }
  if (typeof payload.v === "number" && payload.v > maxVersion) {
    // 更高版本写出的信封：宁可拒读也不按旧规则误解
    return { ok: false, reason: "unsupported-version" };
  }

  try {
    const bytes = await inflateRaw(fromBase64url(payload.d));
    return { ok: true, json: new TextDecoder().decode(bytes) };
  } catch {
    return { ok: false, reason: "corrupt" };
  }
}

/**
 * 将版本化压缩信封解回原始 JSON 文本。
 *
 * 返回 `null` 表示输入不是合法信封、版本高于 `maxVersion` 或解压失败。
 */
export async function decodeEnvelope(
  content: string,
  maxVersion: number = COMPRESSED_ENVELOPE_VERSION,
): Promise<string | null> {
  const result = await decodeEnvelopeResult(content, maxVersion);
  return result.ok ? result.json : null;
}
