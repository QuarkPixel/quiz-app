/**
 * TTS 外部模型下载与浏览器持久缓存层（Cache API）。
 *
 * - 统一以稳定缓存键（`https://tts-cache.local/<key>`）存入 Cache API，
 *   无论实际命中官方源还是国内镜像，后续访问均直接命中本地缓存，零网络请求。
 * - 支持多源交错回退（staggered race）：优先官方源，若在 `headStartMs` 内未拿到
 *   响应头或连接失败，立即并发拉起镜像源，取最先成功返回的一路并中止其余请求，
 *   兼顾海外直连与国内无代理环境。
 */

import { MILI_CACHE_PREFIX, miliCacheKeys } from "./miliManifest";
import type { TtsEngineKey } from "./types";

export const TTS_MODEL_CACHE_NAME = "quiz-tts-models-v1";
const CACHE_ORIGIN = "https://tts-cache.local/";
const DEFAULT_HEAD_START_MS = 3500;

let persistRequested = false;

/** 尽力向浏览器申请持久化存储配额，减少模型缓存被自动清理的概率。 */
function requestPersistentStorage(): void {
  if (persistRequested) return;
  persistRequested = true;
  try {
    const storage = globalThis.navigator?.storage;
    if (storage && typeof storage.persist === "function") {
      void storage.persist().catch(() => {});
    }
  } catch {
    // Worker 或隐私模式下可能不可用，静默忽略
  }
}

async function openModelCache(): Promise<Cache | null> {
  try {
    if (typeof globalThis.caches?.open !== "function") return null;
    return await globalThis.caches.open(TTS_MODEL_CACHE_NAME);
  } catch {
    return null;
  }
}

function toCacheUrl(cacheKey: string): string {
  return `${CACHE_ORIGIN}${encodeURIComponent(cacheKey)}`;
}

/** 构造 Hugging Face 资源的官方源 + 国内镜像双地址。 */
export function buildHfUrls(repo: string, filePath: string): string[] {
  const cleanRepo = repo.replace(/^\/+|\/+$/g, "");
  const cleanPath = filePath.replace(/^\/+/, "");
  return [
    `https://huggingface.co/${cleanRepo}/resolve/main/${cleanPath}`,
    `https://hf-mirror.com/${cleanRepo}/resolve/main/${cleanPath}`,
  ];
}

export interface FetchFallbackOptions {
  /** 主源未在此时长内返回响应头则并行拉起下一候选源（毫秒）。 */
  headStartMs?: number;
  /** 外部注入的 fetch（便于单测）。 */
  fetchImpl?: typeof fetch;
}

/**
 * 按候选列表顺序交错并发请求，返回最先成功的 `Response`，其余请求自动 abort。
 */
export async function fetchFirstAvailable(
  urls: readonly string[],
  options: FetchFallbackOptions = {},
): Promise<Response> {
  if (urls.length === 0) {
    throw new Error("未提供可用的模型下载地址");
  }
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const headStartMs = options.headStartMs ?? DEFAULT_HEAD_START_MS;

  if (urls.length === 1) {
    const res = await fetchFn(urls[0]);
    if (!res.ok) throw new Error(`下载失败（${res.status}）：${urls[0]}`);
    return res;
  }

  return await new Promise<Response>((resolve, reject) => {
    const controllers: AbortController[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    const errors: string[] = [];
    let settled = false;
    let startedCount = 0;
    let failedCount = 0;

    const cleanup = (winnerController?: AbortController): void => {
      for (const timer of timers) clearTimeout(timer);
      timers.length = 0;
      for (const ctrl of controllers) {
        if (ctrl !== winnerController) {
          try {
            ctrl.abort();
          } catch {
            // ignore
          }
        }
      }
    };

    const launch = (index: number): void => {
      if (settled || index >= urls.length) return;
      if (index < startedCount) return;
      startedCount = index + 1;

      const url = urls[index];
      const ctrl = new AbortController();
      controllers.push(ctrl);

      // 如果还有备用源，在 headStartMs 后自动拉起下一源（防止国内直连卡死）
      if (index + 1 < urls.length) {
        const timer = setTimeout(() => {
          launch(index + 1);
        }, headStartMs);
        timers.push(timer);
      }

      fetchFn(url, { signal: ctrl.signal })
        .then((res) => {
          if (settled) {
            void res.body?.cancel?.().catch(() => {});
            return;
          }
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          settled = true;
          cleanup(ctrl);
          resolve(res);
        })
        .catch((err: unknown) => {
          if (settled) return;
          const msg = err instanceof Error ? err.message : String(err);
          errors.push(`${url}: ${msg}`);
          failedCount += 1;
          // 主源提前失败时立刻拉起下一个源，不干等 headStartMs
          if (index + 1 < urls.length) {
            launch(index + 1);
          }
          if (failedCount >= urls.length) {
            settled = true;
            cleanup();
            reject(new Error(`所有模型源均下载失败：${errors.join("；")}`));
          }
        });
    };

    launch(0);
  });
}

async function readResponseWithProgress(
  response: Response,
  expectedSize: number,
  onProgress?: (loaded: number, total: number) => void,
): Promise<Uint8Array> {
  const headerTotal = Number(response.headers.get("content-length")) || 0;
  const total = headerTotal > 0 ? headerTotal : expectedSize;

  if (!response.body || !onProgress) {
    const buf = await response.arrayBuffer();
    const bytes = new Uint8Array(buf);
    onProgress?.(bytes.byteLength, Math.max(total, bytes.byteLength));
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onProgress(loaded, Math.max(total, loaded));
    }
  }

  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export interface DownloadCachedOptions extends FetchFallbackOptions {
  /** 预估字节数（服务端未返回 content-length 时用于进度计算）。 */
  expectedSize?: number;
  /** 存入 Cache API 时的 MIME 类型。 */
  contentType?: string;
  /** 进度回调。 */
  onProgress?: (loaded: number, total: number) => void;
}

/**
 * 优先从浏览器 Cache API 读取模型/资产字节；未命中时从外部源下载并持久缓存。
 */
export async function downloadCachedBytes(
  cacheKey: string,
  urls: readonly string[],
  options: DownloadCachedOptions = {},
): Promise<Uint8Array> {
  const cache = await openModelCache();
  const syntheticUrl = toCacheUrl(cacheKey);
  const expectedSize = options.expectedSize ?? 0;

  const readCached = async (): Promise<Uint8Array | null> => {
    if (!cache) return null;
    try {
      const hit = await cache.match(syntheticUrl);
      if (!hit) return null;
      return new Uint8Array(await hit.arrayBuffer());
    } catch {
      return null; // 缓存损坏或读取异常时回退重新下载
    }
  };

  const cached = await readCached();
  if (cached) {
    options.onProgress?.(cached.byteLength, cached.byteLength);
    return cached;
  }

  const response = await fetchFirstAvailable(urls, options);
  const bytes = await readResponseWithProgress(
    response,
    expectedSize,
    options.onProgress,
  );

  // 代理 / 镜像可能以 200 返回错误页或被截断的内容：体积明显不符则拒绝，绝不写入缓存
  if (expectedSize > 0 && bytes.byteLength < expectedSize * 0.9) {
    throw new Error(
      `下载内容不完整（${bytes.byteLength}/${expectedSize} 字节）：${urls[0]}`,
    );
  }

  if (cache && bytes.byteLength > 0) {
    const copy = bytes.slice();
    const cachedResponse = new Response(copy.buffer, {
      headers: {
        "Content-Type": options.contentType ?? "application/octet-stream",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
    try {
      await cache.put(syntheticUrl, cachedResponse);
    } catch {
      // 存储配额不足或隐私模式拒绝写入时忽略
    }
    requestPersistentStorage();
  }

  return bytes;
}

export async function downloadCachedText(
  cacheKey: string,
  urls: readonly string[],
  options: DownloadCachedOptions = {},
): Promise<string> {
  const bytes = await downloadCachedBytes(cacheKey, urls, {
    contentType: "text/plain; charset=utf-8",
    ...options,
  });
  return new TextDecoder("utf-8").decode(bytes);
}

export async function downloadCachedJson<T>(
  cacheKey: string,
  urls: readonly string[],
  options: DownloadCachedOptions = {},
): Promise<T> {
  const text = await downloadCachedText(cacheKey, urls, {
    contentType: "application/json; charset=utf-8",
    ...options,
  });
  return JSON.parse(text) as T;
}

/** 删除 `prefix` 下不在 `keep` 集合内的缓存条目（清理上游已下线的旧版本文件）。 */
export async function pruneCachedKeys(
  prefix: string,
  keep: ReadonlySet<string>,
): Promise<void> {
  const cache = await openModelCache();
  if (!cache) return;
  try {
    const keepUrls = new Set([...keep].map(toCacheUrl));
    for (const req of await cache.keys()) {
      if (
        decodeURIComponent(req.url).startsWith(`${CACHE_ORIGIN}${prefix}`) &&
        !keepUrls.has(req.url)
      ) {
        await cache.delete(req);
      }
    }
  } catch {
    // 清理失败不影响使用
  }
}

/**
 * 清除某个端侧语音引擎的本地缓存（保留其他音色 / 共享词典），
 * 用于缓存内容损坏导致初始化失败后恢复到「可重新下载」状态。
 */
export async function deleteCachedTtsEngine(
  engineKey: TtsEngineKey,
): Promise<void> {
  const cache = await openModelCache();
  if (!cache) return;
  try {
    const keys = await cache.keys();
    const voiceId = engineKey.slice("zh:".length);
    const modelKind = engineKey === "en:tiny" ? "tiny" : "micro";
    const isEn = engineKey === "en:micro" || engineKey === "en:tiny";
    await Promise.all(
      keys.map((req) => {
        const u = decodeURIComponent(req.url);
        const isOtherVoice =
          u.includes(MILI_CACHE_PREFIX) &&
          u.endsWith(".film.gguf") &&
          !u.includes(voiceId);
        const hit = isEn
          ? u.includes(`voca-en/${modelKind}/`)
          : u.includes(MILI_CACHE_PREFIX) && !isOtherVoice;
        return hit ? cache.delete(req) : false;
      }),
    );
  } catch {
    // 清理失败不影响后续重新下载流程
  }
}

/**
 * 检查某个端侧语音引擎所需的全部核心资产是否均已完整缓存在浏览器 Cache API 中。
 */
export async function hasCachedTtsEngine(
  engineKey: TtsEngineKey,
): Promise<boolean> {
  const cache = await openModelCache();
  if (!cache) return false;
  try {
    if (engineKey === "en:micro" || engineKey === "en:tiny") {
      const modelKind = engineKey === "en:tiny" ? "tiny" : "micro";
      const [modelJson, modelOnnx, lex] = await Promise.all([
        cache.match(toCacheUrl(`voca-en/${modelKind}/model.json`)),
        cache.match(toCacheUrl(`voca-en/${modelKind}/model.onnx`)),
        cache.match(toCacheUrl("voca-en/shared/lexicon.tsv")),
      ]);
      return Boolean(modelJson && modelOnnx && lex);
    }
    // 中文 mili-tts：以已缓存清单推导的精确文件名为准（旧版本残留文件不算数）
    const voiceId = engineKey.slice("zh:".length) as
      "suqing" | "linxi" | "luchuan";
    const hits = await Promise.all(
      miliCacheKeys(voiceId).map((k) => cache.match(toCacheUrl(k))),
    );
    return hits.every(Boolean);
  } catch {
    return false;
  }
}
