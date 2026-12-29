/**
 * 同步文件的编解码：快照 ↔ 压缩后的 Gist 文件内容。
 *
 * 复用共享原语 `src/lib/compressedEnvelope.ts`：`{ "v": 2, "d": "<base64url(deflateRaw(json))>" }`。
 * 实测 200 张卡的题库 44.2 KB → 5.6 KB（去掉 87%），分文件的意义在于只传改动的那一份。
 */

import { decodeEnvelope, encodeEnvelope } from "@/lib/compressedEnvelope";
import { SYNC_PAYLOAD_VERSION } from "./types";

// ── 公开 API ────────────────────────────────────────────────────────────────

/** 把一份快照编码成要写进 Gist 的文件内容。 */
export function encodePayload(snapshot: unknown): Promise<string> {
  return encodeEnvelope(snapshot, SYNC_PAYLOAD_VERSION);
}

/**
 * 把 Gist 文件内容解回快照的 JSON 文本。
 *
 * 返回 `null` 表示这个文件不是我们的格式（可能是别人手改过、或版本不认）。
 * 调用方应当跳过它而不是当成损坏数据删掉。
 */
export function decodePayload(content: string): Promise<string | null> {
  return decodeEnvelope(content, SYNC_PAYLOAD_VERSION);
}
