/**
 * 同步文件的编解码：快照 ↔ 压缩后的 Gist 文件内容。
 *
 * 复用项目里已有的做法（`importExport.ts`）：`deflateRaw` + base64url。
 * 实测 200 张卡的题库 44.2 KB → 5.6 KB（去掉 87%），所以「每次传整份」其实
 * 也不大；分文件的意义在于**只传改动的那一份**，不是省流量。
 *
 * 格式（`SyncFilePayload`）：
 *
 *   { "v": 1, "d": "<base64url 的 deflateRaw 数据>" }
 *
 * 包一层版本号是为了以后改结构时还能读旧数据。
 */

import {
  deflateRaw,
  fromBase64url,
  inflateRaw,
  toBase64url,
} from "@/lib/compression";
import {
  SYNC_PAYLOAD_VERSION,
  type SyncFilePayload,
} from "./types";

// ── 公开 API ────────────────────────────────────────────────────────────────

/** 把一份快照编码成要写进 Gist 的文件内容。 */
export async function encodePayload(snapshot: unknown): Promise<string> {
  const json = JSON.stringify(snapshot);
  const bytes = new TextEncoder().encode(json) as Uint8Array<ArrayBuffer>;
  const compressed = await deflateRaw(bytes);
  const payload: SyncFilePayload = {
    v: SYNC_PAYLOAD_VERSION,
    d: toBase64url(compressed),
  };
  return JSON.stringify(payload);
}

/**
 * 把 Gist 文件内容解回快照的 JSON 文本。
 *
 * 返回 `null` 表示这个文件不是我们的格式（可能是别人手改过、或版本不认）。
 * 调用方应当跳过它而不是当成损坏数据删掉。
 */
export async function decodePayload(content: string): Promise<string | null> {
  let payload: unknown;
  try {
    payload = JSON.parse(content);
  } catch {
    return null;
  }
  if (payload === null || typeof payload !== "object") return null;

  const record = payload as Partial<SyncFilePayload>;
  if (typeof record.d !== "string") return null;
  if (typeof record.v === "number" && record.v > SYNC_PAYLOAD_VERSION) {
    // 更新的版本写出来的：宁可不动，也不要按旧规则解出错的数据
    return null;
  }

  try {
    const bytes = await inflateRaw(fromBase64url(record.d));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}
