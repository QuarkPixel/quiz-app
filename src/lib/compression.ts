/**
 * 共享压缩与 Base64url 编解码原语（`compressedEnvelope.ts` 与历史 `importExport.ts` 解码共用）。
 *
 * 读与写**必须并发**：TransformStream 的背压会让「先 await writer.write() 再开始
 * 读」永久挂住，用 `Promise.all` 同时驱动两端以彻底避免死锁。
 */

const BASE64_CHUNK_SIZE = 0x8000;

async function readAllChunks(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array[]> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  return chunks;
}

async function writeAllChunks(
  stream: WritableStream<BufferSource>,
  data: Uint8Array<ArrayBuffer>,
): Promise<void> {
  const writer = stream.getWriter();
  await writer.write(data);
  await writer.close();
}

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

export async function deflateRaw(
  data: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const cs = new CompressionStream("deflate-raw");
  const [chunks] = await Promise.all([
    readAllChunks(cs.readable),
    writeAllChunks(cs.writable, data),
  ]);
  return concatChunks(chunks);
}

export async function inflateRaw(
  data: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const ds = new DecompressionStream("deflate-raw");
  const [chunks] = await Promise.all([
    readAllChunks(ds.readable),
    writeAllChunks(ds.writable, data),
  ]);
  return concatChunks(chunks);
}

/** 字节数组 → 无 padding 的 Base64url（分块构造避免大数组逐字节拼接与栈溢出）。 */
export function toBase64url(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(i, i + BASE64_CHUNK_SIZE);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

/** 无 padding 的 Base64url → 字节数组。 */
export function fromBase64url(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + "=".repeat(pad));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
