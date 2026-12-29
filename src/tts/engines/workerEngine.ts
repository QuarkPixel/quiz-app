import type {
  TtsEngine,
  TtsEngineKey,
  TtsProgressCallback,
  TtsSynthesizeRequest,
  TtsSynthesizeResult,
} from "../types";
import type {
  TtsWorkerInboundMessage,
  TtsWorkerLoadConfig,
  TtsWorkerOutboundMessage,
} from "../workers/protocol";

interface PendingSynthesis {
  resolve: (result: TtsSynthesizeResult) => void;
  reject: (error: Error) => void;
}

type WorkerLoadState =
  | { kind: "idle" }
  | {
      kind: "loading";
      promise: Promise<void>;
      resolve: () => void;
      reject: (err: Error) => void;
    }
  | { kind: "ready" };

/**
 * 基于 Web Worker 的通用 TTS 引擎壳。
 * 中文（mili-tts）与英文（tiny/micro-voca-english）共用同一生命周期与消息协议。
 */
export class WorkerTtsEngine implements TtsEngine {
  readonly key: TtsEngineKey;
  private readonly createWorker: () => Worker;
  private readonly loadConfig: TtsWorkerLoadConfig;

  private worker: Worker | null = null;
  private loadState: WorkerLoadState = { kind: "idle" };
  private progressListeners = new Set<TtsProgressCallback>();
  private nextRequestId = 1;
  private pending = new Map<number, PendingSynthesis>();

  constructor(
    key: TtsEngineKey,
    loadConfig: TtsWorkerLoadConfig,
    createWorker: () => Worker,
  ) {
    this.key = key;
    this.loadConfig = loadConfig;
    this.createWorker = createWorker;
  }

  preload(onProgress?: TtsProgressCallback): Promise<void> {
    if (this.loadState.kind === "ready") {
      onProgress?.(1, "已就绪");
      return Promise.resolve();
    }
    if (onProgress) this.progressListeners.add(onProgress);

    if (this.loadState.kind === "idle") {
      let resolveFn!: () => void;
      let rejectFn!: (err: Error) => void;
      const promise = new Promise<void>((resolve, reject) => {
        resolveFn = resolve;
        rejectFn = reject;
      });
      this.loadState = {
        kind: "loading",
        promise,
        resolve: resolveFn,
        reject: rejectFn,
      };
      try {
        this.ensureWorker();
        this.post({ type: "load", config: this.loadConfig });
      } catch (err) {
        this.failLoad(err instanceof Error ? err : new Error(String(err)));
      }
    }

    const activePromise =
      this.loadState.kind === "loading"
        ? this.loadState.promise
        : Promise.resolve();
    return activePromise.finally(() => {
      if (onProgress) this.progressListeners.delete(onProgress);
    });
  }

  async synthesize(
    request: TtsSynthesizeRequest,
  ): Promise<TtsSynthesizeResult> {
    await this.preload();
    const id = this.nextRequestId++;
    return await new Promise<TtsSynthesizeResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.post({
          type: "synthesize",
          id,
          text: request.text,
          speed: request.speed,
          voice: request.voice,
        });
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  dispose(): void {
    const err = new Error("语音引擎已释放");
    this.failLoad(err);
    for (const entry of this.pending.values()) {
      entry.reject(err);
    }
    this.pending.clear();
    this.progressListeners.clear();
    this.loadState = { kind: "idle" };
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  private ensureWorker(): void {
    if (this.worker) return;
    const worker = this.createWorker();
    worker.onmessage = (event: MessageEvent<TtsWorkerOutboundMessage>) => {
      this.handleMessage(event.data);
    };
    worker.onerror = (event: ErrorEvent) => {
      const msg = event.message || "语音引擎 Worker 启动失败";
      const err = new Error(msg);
      this.failLoad(err);
      for (const entry of this.pending.values()) {
        entry.reject(err);
      }
      this.pending.clear();
      this.worker?.terminate();
      this.worker = null;
    };
    this.worker = worker;
  }

  private post(message: TtsWorkerInboundMessage): void {
    if (!this.worker) {
      throw new Error("语音引擎未初始化");
    }
    this.worker.postMessage(message);
  }

  private handleMessage(msg: TtsWorkerOutboundMessage): void {
    switch (msg.type) {
      case "progress": {
        for (const listener of this.progressListeners) {
          listener(msg.progress, msg.label);
        }
        return;
      }
      case "ready": {
        const prev = this.loadState;
        this.loadState = { kind: "ready" };
        if (prev.kind === "loading") prev.resolve();
        return;
      }
      case "result": {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        entry.resolve({ audio: msg.audio, sampleRate: msg.sampleRate });
        return;
      }
      case "error": {
        const err = new Error(msg.message);
        if (msg.id !== null) {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            entry.reject(err);
          }
          return;
        }
        this.failLoad(err);
      }
    }
  }

  private failLoad(err: Error): void {
    const prev = this.loadState;
    this.loadState = { kind: "idle" };
    if (prev.kind === "loading") {
      prev.reject(err);
    }
  }
}

/** 按引擎键创建对应的懒加载 Worker 引擎实例。 */
export function createTtsEngine(key: TtsEngineKey): TtsEngine {
  switch (key) {
    case "zh:suqing":
    case "zh:linxi":
    case "zh:luchuan": {
      const voice = key.slice("zh:".length) as "suqing" | "linxi" | "luchuan";
      return new WorkerTtsEngine(
        key,
        { engine: "mili-zh", voice },
        () =>
          new Worker(new URL("../workers/miliZh.worker.ts", import.meta.url), {
            type: "module",
          }),
      );
    }
    case "en:micro":
      return new WorkerTtsEngine(
        key,
        { engine: "voca-en", model: "micro" },
        () =>
          new Worker(new URL("../workers/vocaEn.worker.ts", import.meta.url), {
            type: "module",
          }),
      );
    case "en:tiny":
      return new WorkerTtsEngine(
        key,
        { engine: "voca-en", model: "tiny" },
        () =>
          new Worker(new URL("../workers/vocaEn.worker.ts", import.meta.url), {
            type: "module",
          }),
      );
  }
}
