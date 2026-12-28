/**
 * 云同步测试脚手架：内存 Gitee 替身（fetch 拦截）+ 多设备 localStorage + 可控时钟 + 单例重置。
 *
 * 「多设备」是真的多份 localStorage 快照：`use(name)` 把某台设备的快照装回来，
 * 写完再 `save(name)` 存回去。这样一台设备上跑完同步，另一台设备看到的就是
 * 真实的结果。
 *
 * 网络层走 `vi.stubGlobal("fetch", ...)` 内存路由，不绑定真实端口、不触发 TCP/CORS，
 * 仍完整经过 `GiteeClient` 的 URL、请求头、JSON 编解码与状态码处理路径。
 */

import { vi } from "vitest";

import { SyncEngine, syncEngine } from "@/features/sync/engine.svelte";
import {
  SyncConfigStore,
  syncConfigStore,
} from "@/features/sync/config.svelte";
import { activeWork } from "@/features/sync/activeWork.svelte";
import { installStorageHook, writeLocal } from "@/features/sync/storage";
import { decodePayload } from "@/features/sync/payload";
import {
  GIST_GENERAL_FILE,
  shardFileName,
  shardIndexOf,
  type GeneralSnapshot,
  type ShardSnapshot,
} from "@/features/sync/types";
import { toastStore } from "@/features/toast.svelte";
import { uiStateStore } from "@/features/uiState/uiStateStore";

export const EMPTY_GENERAL: GeneralSnapshot = {
  activeBank: null,
  defaultSettings: {},
  library: [],
  globalSettings: {},
};

export const FAKE_GITEE_BASE = "https://fake-gitee.test";

export interface RecordedGiteeRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  authorization: string | null;
  files?: unknown;
}

interface StoredGist {
  files: Map<string, string>;
  description: string;
  updatedAt: string;
}

// ── 内存 Gitee 替身 ──────────────────────────────────────────────────────────

export class FakeGitee {
  private gists = new Map<string, StoredGist>();
  private counter = 0;
  private readonly expectedToken: string;
  private readonly now: () => number;

  /** 简写请求日志（`GET /gists` 形式），用于断言「关掉同步后不发请求」等。 */
  readonly requests: string[] = [];
  /** 结构化请求日志，用于客户端契约测试核对 query / header / body。 */
  readonly detailedRequests: RecordedGiteeRequest[] = [];

  constructor(options: { token?: string; now?: () => number } = {}) {
    this.expectedToken = options.token ?? "tok";
    this.now = options.now ?? (() => Date.now());
  }

  private authorized(url: URL, authHeader: string | null): boolean {
    const fromHeader = authHeader?.replace(/^Bearer\s+/i, "");
    const fromQuery = url.searchParams.get("access_token");
    return (
      fromHeader === this.expectedToken || fromQuery === this.expectedToken
    );
  }

  private jsonResponse(status: number, payload?: unknown): Response {
    if (status === 204 || payload === undefined) {
      return new Response(null, { status });
    }
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  private gistBody(id: string, gist: StoredGist) {
    return {
      id,
      html_url: `https://gitee.com/tester/codes/${id}`,
      description: gist.description,
      updated_at: gist.updatedAt,
      files: Object.fromEntries(
        [...gist.files.entries()].map(([name, content]) => [name, { content }]),
      ),
    };
  }

  /** 符合 `globalThis.fetch` 签名的内存路由处理器。 */
  fetch: typeof globalThis.fetch = async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(rawUrl, FAKE_GITEE_BASE);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const authHeader = headers.get("authorization");
    const bodyText = typeof init?.body === "string" ? init.body : "";

    this.requests.push(`${method} ${url.pathname}`);
    const detail: RecordedGiteeRequest = {
      method,
      path: url.pathname,
      query: url.searchParams,
      authorization: authHeader,
    };
    if (bodyText) {
      try {
        detail.files = (JSON.parse(bodyText) as { files?: unknown }).files;
      } catch {
        // 非 JSON 请求体忽略解析
      }
    }
    this.detailedRequests.push(detail);

    if (method === "OPTIONS") return this.jsonResponse(204);
    if (!this.authorized(url, authHeader)) {
      return this.jsonResponse(401, {
        message: "401 Unauthorized: Access token does not exist",
      });
    }

    // POST /gists —— 创建
    if (method === "POST" && url.pathname === "/gists") {
      const parsed = JSON.parse(bodyText || "{}") as {
        files?: Record<string, { content?: string }>;
        description?: string;
      };
      const id = `g${++this.counter}`;
      const files = new Map<string, string>();
      for (const [name, entry] of Object.entries(parsed.files ?? {})) {
        if (typeof entry?.content === "string") files.set(name, entry.content);
      }
      const gist: StoredGist = {
        files,
        description:
          typeof parsed.description === "string"
            ? parsed.description
            : "quiz-app sync",
        updatedAt: new Date(this.now()).toISOString(),
      };
      this.gists.set(id, gist);
      return this.jsonResponse(201, this.gistBody(id, gist));
    }

    // GET /gists —— 列表
    if (method === "GET" && url.pathname === "/gists") {
      const summaries = [...this.gists.entries()].map(([id, gist]) => ({
        id,
        html_url: `https://gitee.com/tester/codes/${id}`,
        description: gist.description,
        updated_at: gist.updatedAt,
        files: Object.fromEntries(
          [...gist.files.keys()].map((name) => [name, { filename: name }]),
        ),
      }));
      return this.jsonResponse(200, summaries);
    }

    const match = /^\/gists\/([^/]+)$/.exec(url.pathname);
    if (match) {
      const id = decodeURIComponent(match[1]);
      const gist = this.gists.get(id);
      if (!gist) return this.jsonResponse(404, { message: "Not Found" });

      if (method === "GET")
        return this.jsonResponse(200, this.gistBody(id, gist));

      if (method === "PATCH") {
        const parsed = JSON.parse(bodyText || "{}") as {
          files?: Record<string, { content?: string } | null>;
        };
        for (const [name, entry] of Object.entries(parsed.files ?? {})) {
          if (entry === null) gist.files.delete(name);
          else if (typeof entry?.content === "string")
            gist.files.set(name, entry.content);
        }
        gist.updatedAt = new Date(this.now()).toISOString();
        return this.jsonResponse(200, this.gistBody(id, gist));
      }

      if (method === "DELETE") {
        this.gists.delete(id);
        return this.jsonResponse(204);
      }
    }

    return this.jsonResponse(404, { message: "Not Found" });
  };

  /** 云端当前所有文件内容。 */
  filesOf(id: string): Record<string, string> {
    return Object.fromEntries(this.gists.get(id)?.files ?? []);
  }

  /** 直接往云端写入一个文件（模拟另一台设备或损坏数据）。 */
  put(id: string, name: string, content: string): void {
    const gist = this.gists.get(id);
    if (gist) {
      gist.files.set(name, content);
      gist.updatedAt = new Date(this.now()).toISOString();
    }
  }

  /** 云端是否存在该 Gist。 */
  has(id: string): boolean {
    return this.gists.has(id);
  }

  /** 清空全部云端数据与请求日志。 */
  reset(): void {
    this.gists.clear();
    this.counter = 0;
    this.requests.length = 0;
    this.detailedRequests.length = 0;
  }
}

// ── 全局单例重置 ─────────────────────────────────────────────────────────────

/**
 * 重置同步与全局 UI 单例状态。
 *
 * 新增纳入 `syncIndicator` 或同步状态机判定的字段时，必须同步在此处重置，
 * 避免跨用例污染。
 */
export function resetSyncSingletons(): void {
  syncEngine.dispose();
  localStorage.clear();
  uiStateStore.resetCache();
  activeWork.reset();
  toastStore.dismiss();
  syncConfigStore.reload();
  syncEngine.pendingChanges = false;
  syncEngine.targetMissing = false;
  syncEngine.status = {
    phase: "idle",
    message: "",
    at: 0,
    lastSyncAt: 0,
    remoteCount: 0,
    remoteBanks: 0,
    conflicts: [],
  };
}

// ── 多设备脚手架 ─────────────────────────────────────────────────────────────

interface DeviceEntry {
  storage: Record<string, string>;
  engine: SyncEngine;
  store: SyncConfigStore;
}

export class SyncHarness {
  readonly fake: FakeGitee;
  apiBase = FAKE_GITEE_BASE;

  private clock = 1_700_000_000_000;
  private devices = new Map<string, DeviceEntry>();
  private current: string | null = null;

  constructor(options: { token?: string } = {}) {
    this.fake = new FakeGitee({
      token: options.token,
      now: () => this.clock,
    });
  }

  async start(): Promise<void> {
    vi.stubGlobal("fetch", this.fake.fetch);
    vi.spyOn(Date, "now").mockImplementation(() => this.clock);
    installStorageHook();
  }

  async stop(): Promise<void> {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    localStorage.clear();
  }

  reloads = 0;

  /** 每个用例之间彻底隔离：设备、云端、时钟全部重来。 */
  reset(): void {
    this.devices.clear();
    this.current = null;
    this.fake.reset();
    localStorage.clear();
    this.reloads = 0;
    this.clock = 1_700_000_000_000;
  }

  /** 推进模拟时钟。 */
  tick(ms = 1000): void {
    this.clock += ms;
  }

  now(): number {
    return this.clock;
  }

  // ── 设备 ──

  /** 全新设备：只有应用启动时写下的默认 general 配置。 */
  freshDevice(name: string): void {
    this.use(name);
    localStorage.setItem("quiz_app_general", JSON.stringify(EMPTY_GENERAL));
    this.tick();
    this.save(name);
  }

  /**
   * 装载某台设备的 localStorage 快照。
   * 必须走原始 `writeLocal`，避免刷新 mtime 破坏时间线。
   */
  use(name: string): void {
    if (this.current === name) return;
    localStorage.clear();
    for (const [key, value] of Object.entries(
      this.devices.get(name)?.storage ?? {},
    )) {
      writeLocal(key, value);
    }
    this.current = name;
  }

  /** 将当前 localStorage 存回指定设备快照。 */
  save(name = this.current): void {
    if (name === null) throw new Error("还没有 use(device)");
    const storage: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key !== null) storage[key] = localStorage.getItem(key) ?? "";
    }
    const existing = this.devices.get(name);
    this.devices.set(name, {
      storage,
      engine: existing?.engine ?? (undefined as unknown as SyncEngine),
      store: existing?.store ?? (undefined as unknown as SyncConfigStore),
    });
    this.current = name;
  }

  /** 在某台设备上「打开应用」：装载快照并创建指向内存替身的引擎。 */
  open(
    name: string,
    init: Partial<{ gistId: string; autoSync: boolean; token: string }> = {},
  ): SyncEngine {
    this.use(name);
    const store = new SyncConfigStore();
    store.update({
      enabled: true,
      token: "tok",
      autoSync: true,
      ...init,
    });
    const engine = new SyncEngine(store, this.apiBase);
    this.devices.set(name, {
      storage: this.devices.get(name)?.storage ?? {},
      engine,
      store,
    });
    this.current = name;
    this.save(name);
    return engine;
  }

  engine(name: string): SyncEngine {
    const entry = this.devices.get(name);
    if (!entry?.engine) throw new Error(`设备 ${name} 还没 open()`);
    this.use(name);
    return entry.engine;
  }

  store(name: string): SyncConfigStore {
    const entry = this.devices.get(name);
    if (!entry?.store) throw new Error(`设备 ${name} 还没 open()`);
    return entry.store;
  }

  /** 切到某台设备 → 执行逻辑 → 推进时钟并存回快照。 */
  async on<T>(
    name: string,
    fn: (engine: SyncEngine) => Promise<T>,
  ): Promise<T> {
    const engine = this.engine(name);
    const result = await fn(engine);
    this.tick();
    this.save(name);
    return result;
  }

  // ── 本地数据 ──

  seedBank(
    hash: string,
    name: string,
    marker: string,
    options: { withState?: boolean } = {},
  ): void {
    const withState = options.withState ?? true;
    localStorage.setItem(
      `quiz_app_questions_${hash}`,
      JSON.stringify([
        { id: "q1", type: "memory", question: marker, answer: marker },
        {
          id: "q2",
          type: "memory",
          question: `${marker}2`,
          answer: `${marker}2`,
        },
      ]),
    );
    if (withState) {
      localStorage.setItem(
        `quiz_app_state_${hash}`,
        JSON.stringify({ currentRound: 1, memory: { progress: {} } }),
      );
    }
    const general = JSON.parse(
      localStorage.getItem("quiz_app_general") ?? "{}",
    );
    general.library = [
      ...(general.library ?? []).filter((b: { id: string }) => b.id !== hash),
      { id: hash, name, mode: "memory", count: 2, addedAt: this.clock },
    ];
    localStorage.setItem("quiz_app_general", JSON.stringify(general));
    this.tick();
  }

  setActive(hash: string | null): void {
    const general = JSON.parse(
      localStorage.getItem("quiz_app_general") ?? "{}",
    );
    general.activeBank = hash;
    localStorage.setItem("quiz_app_general", JSON.stringify(general));
    this.tick();
  }

  editBank(hash: string, name: string, marker: string): void {
    this.seedBank(hash, name, marker);
  }

  studyBank(hash: string, round: number): void {
    localStorage.setItem(
      `quiz_app_state_${hash}`,
      JSON.stringify({
        currentRound: round,
        memory: { progress: { q1: { level: round } } },
      }),
    );
    this.tick();
  }

  moveBankToTop(hash: string): void {
    const general = JSON.parse(
      localStorage.getItem("quiz_app_general") ?? "{}",
    );
    const library = (general.library ?? []) as Array<{ id: string }>;
    const entry = library.find((item) => item.id === hash);
    if (!entry) throw new Error(`题库不在列表里：${hash}`);
    general.library = [entry, ...library.filter((item) => item.id !== hash)];
    localStorage.setItem("quiz_app_general", JSON.stringify(general));
    this.tick();
  }

  deleteBank(hash: string): void {
    localStorage.removeItem(`quiz_app_questions_${hash}`);
    localStorage.removeItem(`quiz_app_state_${hash}`);
    const general = JSON.parse(
      localStorage.getItem("quiz_app_general") ?? "{}",
    );
    general.library = (general.library ?? []).filter(
      (b: { id: string }) => b.id !== hash,
    );
    localStorage.setItem("quiz_app_general", JSON.stringify(general));
    this.tick();
  }

  localLibrary(): Array<{ id: string; name: string }> {
    const general = JSON.parse(
      localStorage.getItem("quiz_app_general") ?? "{}",
    );
    return general.library ?? [];
  }

  localQuestionText(hash: string): string | null {
    return localStorage.getItem(`quiz_app_questions_${hash}`);
  }

  // ── 云端 ──

  cloudFiles(gistId: string): Record<string, string> {
    return this.fake.filesOf(gistId);
  }

  async cloudShard(
    gistId: string,
    hash: string,
  ): Promise<ShardSnapshot | null> {
    const raw = this.cloudFiles(gistId)[shardFileName(shardIndexOf(hash))];
    if (!raw) return null;
    const json = await decodePayload(raw);
    return json === null ? null : (JSON.parse(json) as ShardSnapshot);
  }

  async cloudGeneral(gistId: string): Promise<GeneralSnapshot | null> {
    const raw = this.cloudFiles(gistId)[GIST_GENERAL_FILE];
    if (!raw) return null;
    const json = await decodePayload(raw);
    return json === null ? null : (JSON.parse(json) as GeneralSnapshot);
  }

  async cloudBanks(gistId: string): Promise<string[]> {
    const hashes: string[] = [];
    for (const name of Object.keys(this.cloudFiles(gistId))) {
      if (name === GIST_GENERAL_FILE) continue;
      const raw = this.cloudFiles(gistId)[name];
      const json = await decodePayload(raw);
      if (json === null) continue;
      const snapshot = JSON.parse(json) as ShardSnapshot;
      hashes.push(...Object.keys(snapshot.banks ?? {}));
    }
    return hashes.sort();
  }
}
