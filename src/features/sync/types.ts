/**
 * 云同步的常量与类型 —— Gitee Gist 版。
 *
 * ── 架构 ────────────────────────────────────────────────────────────────────
 *
 *   浏览器 ──► gitee.com/api/v5/gists
 *       └── Authorization: Bearer <私人令牌>
 *
 * **不需要任何服务器**：Gitee 的 CORS 放行任意源（`access-control-allow-origin: *`）
 * 且预检允许 `authorization` 头，所以浏览器可以直接读写 Gist。令牌走请求头，
 * 不进 URL、不经过第三方。
 *
 * ── 数据怎么组织（分片打包）────────────────────────────────────────────────
 *
 * **Gitee 一条 Gist 最多 10 个文件**（实测：10 个成功、11 个报
 * 「文件不能超过 10 个」）。所以「每个题库一个文件」在超过 9 个题库时就崩了。
 *
 * 现在的布局是 1 + `SHARD_COUNT` 个文件，永不超限：
 *
 *   _general.json         题库列表 + 顺序 + 激活题库 + 全局设置
 *   banks-0.json          { banks: { <hash>: {mode, name, questions, state} } }
 *   …
 *   banks-8.json          同上
 *
 * ── 同步单元是「题库」，不是「文件」────────────────────────────────────────
 *
 * 这一点是整个同步的正确性根基：分片文件只是**容器**，合并 / 冲突 / 删除
 * 全部按题库逐条判定（比内容哈希），同片的题库不会互相牵连。
 *
 * 题库落在哪一片是 `shardIndexOf(hash)` 算出来的**纯函数**，两台设备各算各的、
 * 结果必然一致，所以不需要在云端存一张「哪个题库在哪片」的映射表——
 * 那种表是派生数据，一旦和真实分片漂移就是新的 bug 来源。
 *
 * 每个文件的内容是压缩过的：`deflateRaw` + base64url，外面包一层版本号。
 */

/** 存放全局配置的文件名。 */
export const GIST_GENERAL_FILE = "_general.json";

/**
 * 题库分片的数量。
 *
 * 取 9 是因为「1 个 `_general.json` + 9 个分片 = 10 个文件」正好卡在
 * Gitee 的上限（实测 11 个就报错）。改这个数会让已同步的云端判定成
 * 「文件全变了」——不是不能改，但要知道代价。
 */
export const SHARD_COUNT = 9;

/** 分片文件名，如 `banks-0.json`。 */
export function shardFileName(index: number): string {
  return `banks-${index}.json`;
}

/** 文件名 → 分片下标；不是分片文件时返回 null。 */
export function shardIndexFromFileName(name: string): number | null {
  const match = /^banks-(\d+)\.json$/.exec(name);
  if (!match) return null;
  const index = Number(match[1]);
  return Number.isInteger(index) && index >= 0 && index < SHARD_COUNT ? index : null;
}

/**
 * 这个文件名是不是**早期按题库分文件**的格式（`<hash>.json`）？
 *
 * 那一版已经废弃（一条 Gist 装不下 10 个以上的题库），但云端可能还留着，
 * 所以在对账时要认出来并回收掉，免得永远当垃圾文件躺着。
 */
export function isLegacyBankFileName(name: string): boolean {
  const match = /^([0-9a-f]{16})\.json$/.exec(name);
  return match !== null;
}

/**
 * 题库 hash → 它落在哪个分片。
 *
 * 用字符串自带的稳定哈希（djb2 变体）：只需要「同一题库永远落同一片」，
 * 不要求密码学强度。`% SHARD_COUNT` 保证落在合法范围内。
 */
export function shardIndexOf(bankId: string): number {
  let h = 5381;
  for (let i = 0; i < bankId.length; i += 1) {
    h = ((h << 5) + h + bankId.charCodeAt(i)) | 0;
  }
  return Math.abs(h) % SHARD_COUNT;
}

/** 每个同步文件的内容格式版本。改结构时 +1，解码端保留旧分支。 */
export const SYNC_PAYLOAD_VERSION = 2;

/** 压缩后的文件内容。`d` = deflateRaw + base64url。 */
export interface SyncFilePayload {
  v: number;
  d: string;
}

/** `_general.json` 的内容。 */
export interface GeneralSnapshot {
  activeBank: string | null;
  defaultSettings: unknown;
  library: LibraryEntry[];
  globalSettings: unknown;
}

/** 题库列表里的一条。`id` 是必有的，其余字段随版本演进。 */
export interface LibraryEntry {
  id: string;
  name?: string;
  mode?: string;
  count?: number;
  addedAt?: number;
  [key: string]: unknown;
}

/** 单个题库的内容（存在分片文件里）。 */
export interface BankSnapshot {
  mode: "quiz" | "memory";
  name: string;
  questions: unknown[];
  /** 该题库的 StoredState；没导入过进度时为 undefined */
  state?: unknown;
}

/** 一个分片文件的内容：按题库 hash 索引的一批题库。 */
export interface ShardSnapshot {
  banks: Record<string, BankSnapshot>;
}

/** Gitee API 基地址（官方 OpenAPI v5 的 server）。 */
export const GITEE_API_BASE = "https://gitee.com/api/v5";

/** Gist 描述。Gitee 限制 1~30 字符。 */
export const GIST_DESCRIPTION = "quiz-app sync";

/**
 * 这条代码片段看起来是不是本应用建的？
 *
 * 两个判据**都要**满足：描述是我们写死的那句，**并且**含 `_general.json`。
 * 只看描述会误判（用户可能手改过描述）；只看文件名也会误判（别人也可能用这个名字）。
 */
export function looksLikeSyncGist(gist: {
  description: string;
  fileNames: readonly string[];
}): boolean {
  return (
    gist.description === GIST_DESCRIPTION &&
    gist.fileNames.includes(GIST_GENERAL_FILE)
  );
}

/**
 * 同步配置。
 *
 * 两项都存在 `quiz_app_sync_config` 里、**不上传**。
 * `gistId` 在第一次同步时自动创建并回填，用户不需要填。
 */
export interface SyncConfig {
  /**
   * 云同步总开关。
   *
   * 关掉它只是「不显示、不自动跑」，**不会**清掉令牌——所以再打开时不用重填。
   * 真要清空用设置面板里的「清空配置」。
   */
  enabled: boolean;
  /** Gitee 私人令牌（勾 `gists` 权限即可） */
  token: string;
  /** 同步用的 Gist ID；首次同步后自动写入 */
  gistId: string;
  /**
   * 那条 Gist 的网页地址（由 Gitee 的 `html_url` 原样存下来）。
   * 自己拼用户名容易拼错，直接用它给的。
   */
  gistUrl: string;
  /** 是否在改动后自动上传 / 定时拉取 */
  autoSync: boolean;
}

/**
 * 解析出来的同步目标。
 * 由 `target.ts` 合成，不落盘。
 */
export interface SyncTarget extends SyncConfig {
  /** Gitee API 基地址（留出覆盖余地，测试时指向本地 mock） */
  apiBase: string;
}

/**
 * 一行同步元数据：记录「上次同步时，这一行两边各是什么状态」。
 *
 * 行的粒度是**题库**（键 = `bank:<hash>`），另有一行是 `_general.json`。
 * 早期那版是按文件记的（`banks-3.json`），解码时仍然留着当兜底基准——
 * 升级上来的设备在第一次同步时还能据此判断方向。
 *
 * 冲突检测需要两个独立的信号：
 *   - 本地有没有改过 → 比 `syncedAt` 和这一行的本地修改时间（mtime）
 *   - 云端有没有改过 → 比 `remoteHash` 和这次读回来的**内容哈希**
 *
 * 用**内容哈希**而不是时间戳判断云端改动，是因为 Gitee 的 `updated_at` 只在
 * Gist 级别、不区分文件：整体时间变了但某个文件其实没变，逐文件比对哈希才不会误报。
 */
export interface SyncRowMeta {
  /**
   * 上次同步成功时，该行内容的**完整**哈希（题目 + 进度，`bankFullHash`）。
   *
   * `computePendingChanges` 拿它回答「还有没有没推上去的东西」——进度也算。
   * **冲突判定不要读它**：那边只认题目（见 `contentHash`），混用会让「两台设备
   * 各答各的题」平白变成一次冲突。
   */
  remoteHash: string;
  /**
   * 题库行专用：上次同步成功时该题库的**内容**哈希（题目 + 模式，不含进度）。
   *
   * 与 `remoteHash` 分开是踩出来的：一个字段兼两种用途时，「进度变了」会被
   * 冲突判定当成「题目变了」。老记账里没有这个字段，读不到时退回 `remoteHash`
   * 比（那时的 `remoteHash` 正好就是内容哈希）。
   */
  contentHash?: string;
  /** 上次成功同步的时间（本机时钟，毫秒）——判断「本地改过没有」的基准线 */
  syncedAt: number;
  /** 上次同步时 Gist 的 `updated_at`（毫秒），仅用于展示 */
  remoteUpdatedAt: number;
  /** 题库行专用：它当时落在哪个分片（排查用） */
  shard?: number;
  /**
   * 题库行专用：这份题库是哪个模式（`quiz` / `memory`）。
   *
   * 拉取时要靠它：那一刻题库还没进 `general.library`，而 `collectLocalState`
   * 是从库列表里取 `mode` 的——缺了它就按默认的 `quiz` 算**内容哈希**，于是
   * 「同一份题库」在本地与云端算出来是两个哈希，下一轮同步会莫名其妙地判成
   * 「题目不一样」（踩过：题库看起来没变，却一直对不上）。
   */
  mode?: "quiz" | "memory";
  /**
   * 上次同步成功时这个题库的快照（题库行专用）。
   *
   * 用于三方比对（`decision.ts` 的 `sameProgress`），判断相对基准究竟是哪一侧
   * 改过进度。旧版记账里没有这段，读不到时按无基准处理。
   *
   * **只存 `mode` + `state`**（见 `localwrite.ts` 的 `ledgerSnapshot`）：
   * 唯一读它的地方（`buildSyncPlan` → `decideBankSync` → `sameProgress`）只读 `state`。
   * 以前存的是**整份快照**，于是账本把每个题库的题目又存了一遍——实测 200 题的
   * 题库本地占用直接翻倍，而 `quiz_app_sync_meta` 正是最容易先撞上配额的那个键。
   */
  snapshot?: unknown;
}

/** 题库行的键：`bank:<bankId>`。 */
export function bankRowKey(bankId: string): string {
  return `bank:${bankId}`;
}

/** `bank:<bankId>` → bankId；不是题库行时返回 null。 */
export function bankIdFromRowKey(key: string): string | null {
  return key.startsWith("bank:") ? key.slice("bank:".length) : null;
}

/**
 * 本地同步元数据。存在 `quiz_app_sync_meta`，不上传。
 */
export interface SyncMeta {
  /** 最近一次成功同步的时间（毫秒）；从没同步过就是 0 */
  lastSyncedAt: number;
  /** 是否至少成功同步过一次（仅用于文案 / 排查） */
  bootstrapped: boolean;
  /** 逐题库（+ `_general.json`）的元数据 */
  rows: Record<string, SyncRowMeta>;
  /**
   * 上次同步成功时 `_general.json` 的内容。
   *
   * 存整份而不是只存哈希，是因为 general 要做**逐字段**三方合并
   * （题库列表按条目、全局设置按字段）：只有拿到基准值才知道哪一边真的改过。
   * 它不大（题库索引而已），而且不上传。
   */
  generalBaseline: GeneralSnapshot | null;
  /**
   * 题库行（`bank:<hash>`）→ 这台设备**第一次看到这个冲突**的时间（毫秒）。
   *
   * 为什么要落盘：面板上「冲突发生时间」那行小字只有跨刷新不变才有意义。
   * 只放在引擎内存里的话，用户一刷新页面它就变成「刚刚」——而那个时间正是
   * 他要拿来判断「云端那份是不是我改之前的样子」的依据。
   *
   * 一条记录什么时候失效（见 `pruneConflictSeen`）：这一行的基准线比它新，
   * 说明那次冲突已经裁决并同步过了；或者本地已经没有这个题库。
   */
  conflicts: Record<string, number>;
}

/** 远端一个文件：文件名 + 内容哈希 + 解出来的 JSON。 */
export interface RemoteFile {
  /** 文件名，如 `_general.json` / `banks-3.json` */
  name: string;
  /** 内容的哈希（对解出来的内容取 `stableHash`；解不出来时退化成 sha1） */
  hash: string;
  /** 解压后的 JSON 文本；解析失败时为 null */
  json: string | null;
}

/** 上传 / 下载的结果。 */
export interface SyncTransferResult {
  pushed: number;
  pulled: number;
}

/** 解决冲突时偏向哪一边。 */
export type ConflictResolution = "keepLocal" | "keepRemote";

/** 一条冲突：同一个题库两边都改过。 */
export interface SyncConflict {
  /** 题库 ID */
  bankId: string;
  /** 给人看的题库名 */
  name: string;
  /** 更细的说明（哪一边改了什么） */
  detail: string;
  /** 本地这份最后一次改动的时间（毫秒） */
  localAt: number;
  /** 云端这份的内容哈希（不是时间戳，仅用于排查） */
  remoteHash: string;
  /**
   * 这台设备**第一次看到这个冲突**的时间（毫秒）。
   *
   * 面板上要给用户看的是它，不是 `localAt`：冲突发生后用户往往还在继续改，
   * mtime 于是跟着往前跑，显示的永远是「刚刚」——那个时间没有任何信息量。
   * 这个时间点写一次就不再变，直到冲突被裁决（同一个题库再次冲突会重新记）。
   */
  detectedAt?: number;
  /**
   * 云端那份快照的最后改动时间（毫秒）＝ Gist 的 `updated_at`，也就是
   * 另一台设备最后一次上传的时间。
   *
   * 粒度是**整条 Gist**（Gitee 不提供单文件时间戳）：同一条 Gist 里的题库
   * 谁先谁后分不出来，但「云端这份是什么时候传上来的」是准的。
   */
  remoteAt?: number;
}

/**
 * 需要用户拍板的一件事——**显式的两支**，不是散落的布尔。
 *
 * 只有两种情况会打断用户（其余一律按内容方向静默处理）：
 *
 *   1. `conflict`：题目分叉、两边都改过 → 选保留哪一边；
 *   2. `remote-write`：云端有本地没有的内容，需要写本地，但用户**正在做**
 *      这个题库 → 现在更新会替换屏幕上那一轮，先问一句。
 *
 * 「云端更新、用户没在做」不弹窗，直接落地（`remote-write` 根本不会产生）。
 */
export type SyncPromptState =
  | {
      kind: "conflict";
      conflicts: SyncConflict[];
      /** 这批冲突的稳定签名，用于"关掉弹窗后别每轮都再弹一次" */
      signature: string;
    }
  | {
      kind: "remote-write";
      bankId: string;
      name: string;
      /** 这次写本地会做什么（决定文案） */
      operation: "replace" | "remove";
      /** 远端快照指纹（contentHash + progressHash），用于防新版/升级操作被旧确认或旧「稍后」静默吞掉 */
      remoteHash?: string;
    };

/** 同步引擎对外暴露的状态。 */
export interface SyncStatus {
  phase:
    | "disabled"
    | "idle"
    | "checking"
    | "syncing"
    | "offline"
    | "error"
    | "conflict"
    /**
     * 云端有本地没有的内容、要写本地，但用户正在做这个题库：
     * 已经弹窗问了，等他确认（「稍后」也算这一态）。
     */
    | "awaiting";
  /** 最近一次操作的结果说明（成功 / 失败） */
  message: string;
  /** 最近一次操作完成的时间（毫秒）——自检、对账也算，只用于排查 */
  at: number;
  /**
   * 最近一次**真的同步**完成的时间（毫秒）；从没同步过就是 0。
   *
   * 和 `at` 分开是必须的：`testConnection` 也会写 `at`，于是「点一下测试连接，
   * 卡片上的『上次同步』就跳到刚刚」——看起来像它偷偷同步了一次。它没有：
   * 自检只读云端（外加回填 gistUrl），一个字节都不写。
   */
  lastSyncAt: number;
  /** 云端共几个文件 */
  remoteCount: number;
  /** 云端共几个题库（上次同步时读到的数量） */
  remoteBanks: number;
  conflicts: SyncConflict[];
}

/** 默认同步配置：全新安装时没有令牌，只有自动同步开着。 */
export const EMPTY_SYNC_CONFIG: SyncConfig = {
  enabled: false,
  token: "",
  gistId: "",
  gistUrl: "",
  autoSync: true,
};

/*
 * 存储键（`STORAGE_KEY_SYNC_*`）统一放在 `@/config/storage.ts`。
 * 这里只留与同步协议绑定的常量（Gist 文件名、分片数、payload 版本）；
 * 引擎调度间隔（防抖 / 轮询 / 节流）就近写在 `engine.svelte.ts`。
 */

/** 云端一个文件都没有时的元数据默认值。 */
export function emptySyncMeta(): SyncMeta {
  return {
    lastSyncedAt: 0,
    bootstrapped: false,
    rows: {},
    generalBaseline: null,
    conflicts: {},
  };
}

/**
 * 把任意来源的 general 值净化为 `GeneralSnapshot`。
 *
 * 放在 types.ts 而不是 collect.ts，是为了让 storage.ts 也能用而不产生循环依赖：
 * 收集远端 / 本地 / 元数据基准时都要把 general 归一成同一个形状。
 */
export function normalizeGeneralSnapshot(value: unknown): GeneralSnapshot {
  const record =
    value !== null && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};

  const library: LibraryEntry[] = [];
  if (Array.isArray(record.library)) {
    for (const item of record.library) {
      if (item === null || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      // 兼容 v1 payload / 旧版 localStorage 中以 `hash` 存储的题库 ID
      const rawId =
        typeof entry.id === "string" && entry.id.length > 0
          ? entry.id
          : typeof entry.hash === "string" && entry.hash.length > 0
            ? entry.hash
            : null;
      if (rawId === null) continue;
      const { hash: _legacyHash, ...rest } = entry;
      library.push({ ...rest, id: rawId });
    }
  }

  return {
    activeBank:
      typeof record.activeBank === "string" && record.activeBank.length > 0
        ? record.activeBank
        : null,
    defaultSettings: record.defaultSettings ?? {},
    library,
    globalSettings: record.globalSettings ?? {},
  };
}

/** 同上，但「不是对象」时返回 null（元数据里的基准用 null 表示「没有」）。 */
export function normalizeGeneralOrNull(value: unknown): GeneralSnapshot | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return normalizeGeneralSnapshot(value);
}

// ── 计划与云端形状 ──────────────────────────────────────────────────────────

export interface RemoteBank {
  bankId: string;
  /** 它落在哪个分片 */
  shard: number;
  /** **内容**哈希（题目 + 模式，与 `BankRecord.contentHash` 同一套口径） */
  contentHash: string;
  /** **进度**哈希（`state` 整段）；与内容哈希分开，冲突判定只认内容 */
  progressHash: string;
  name: string;
  snapshot: BankSnapshot;
}

/** 从 Gist 文件解出来的云端状态。 */
export interface RemoteState {
  /** 云端那份 `_general.json`；解不出来时是 null */
  general: GeneralSnapshot | null;
  generalHash: string;
  files: RemoteFile[];
  banks: Map<string, RemoteBank>;
  /** 分片下标 → 该文件里的题库 hash */
  shardBanks: Map<number, string[]>;
  /** 认不出来 / 解不开的分片文件名，原样留着不动 */
  unreadableShards: string[];
}

// ── 判定 ────────────────────────────────────────────────────────────────────

/**
 * 一个题库这一轮做什么——**一支判别联合，没有第二个字段来表示"方向"**。
 *
 * 旧版同时存 `verdict`（按 mtime 猜的方向）与 `kind`（按内容改判的结果），
 * 两者会互相覆盖；调用方有时读这个、有时读那个，"本地会不会被写"就没有
 * 单一答案了。现在只有 `kind`，由 `decision.ts` 的 `decideBankSync` 一次算出。
 */
export type BankSyncKind =
  /** 两边一致，什么都不用做 */
  | "in-sync"
  /** 本地已更新、云端未改：只上传覆盖云端，本地只读 */
  | "upload"
  /** 云端已更新、本地未改：用云端整份覆盖本地 */
  | "download"
  /** 需要用户裁决（题目或进度两边都改过 / 没有基准） */
  | "conflict"
  /** 云端删掉了这个题库：本地跟着删 */
  | "remove-local"
  /** 本机删掉了这个题库：云端跟着删 */
  | "remove-remote";

/**
 * 冲突的三种结构形状：决定「保留本地 / 保留云端」各自应落到什么动作。
 * 显式区分后，`applyResolution` 用穷尽 `switch` 在编译期保证每支都映射到正确方向
 * （例如本机已删时选「保留本地」必须走 `remove-remote` 而非 `upload`）。
 */
export type BankConflictKind =
  /** 两边都有该题库（题目或进度分叉） */
  | "both-present"
  /** 本机已删除，云端改过题目 */
  | "local-deleted"
  /** 云端已删除或哈希不匹配，本机仍有该题库 */
  | "remote-deleted";

interface BankActionBase {
  bankId: string;
  /** 给人看的题库名 */
  name: string;
  /** 本地内容的哈希；本地没有这个题库时 undefined */
  localHash?: string;
  /** 云端内容的哈希；云端没有这个题库时 undefined */
  remoteHash?: string;
  /** 本地最后改动时间（毫秒）——只用于展示，不参与判定 */
  localAt: number;
  /** 判定理由（冲突面板的说明、排查日志都用它）。 */
  reason: string;
}

export type BankAction =
  | (BankActionBase & {
      /** **这一轮对这个题库做什么**（唯一的决定）。 */
      kind: Exclude<BankSyncKind, "conflict">;
    })
  | (BankActionBase & {
      kind: "conflict";
      /** 冲突结构形状：用于裁决时穷尽映射，防止删库冲突被误判成 upload/download。 */
      conflictKind: BankConflictKind;
    });

/**
 * 这一轮要不要把这个题库传上去。
 *
 * 从 `kind` 推出来，不另存一个布尔——"上传"和"本地怎么改"是两件事，
 * 但两件都只由 `kind` 决定（见 `decision.ts` 的表）。
 */
export function actionUploads(action: BankAction): boolean {
  return (
    action.kind === "upload" ||
    action.kind === "remove-remote"
  );
}

/** 这一轮会不会写本机的题库存储（进度 / 题目）。 */
export function actionWritesLocal(action: BankAction): boolean {
  return (
    action.kind === "download" ||
    action.kind === "remove-local"
  );
}

/** 云端某个分片文件里装了哪些题库（回收空文件时要重算）。 */
export interface RemoteShardRef {
  name: string;
  banks: string[];
}

/** 一份待执行的同步计划。 */
export interface SyncPlan {
  actions: BankAction[];
  /** 合并后的 `_general.json`（本地应该长成的样子） */
  general: GeneralSnapshot;
  /** 要不要把 general 推到云端 */
  generalPush: boolean;
  /** 本地的 general 需不需要改写 */
  generalChangedLocal: boolean;
  /**
   * 列表 / 设置是不是真的变了（**不看题库的增删**）。
   *
   * 只用来给用户报一句「设置已更新」：题库的增删已经有「新增 / 删除」在报了，
   * 再按 general 文件变没变来报，就会变成「导入了 1 个题库」也顺带说「设置已更新」。
   */
  settingsChanged: boolean;
  /** 需要重建并上传的分片下标（重建后内容没变就不传） */
  pushShards: number[];
  /** 应当从云端删掉的文件（分片空了 / 旧格式残留） */
  deleteRemoteFiles: string[];
  /** 还没裁决的冲突 */
  conflicts: BankAction[];
  /** 云端分片现状（裁决冲突后重算回收列表用） */
  remoteShards: RemoteShardRef[];
  /** 云端那些旧格式残留 / 认不出来的文件 */
  remoteJunkFiles: string[];
}
