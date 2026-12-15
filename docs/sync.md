# 云同步设计说明

> 本文档记录云同步层的合并语义、核心不变量、传输布局与模块职责。改动同步语义时须与 `src/features/sync/` 及对应测试保持一致。

云同步基于**逻辑修订戳**、**内容驱动的判别联合决策**与**满足格运算性质的三方合并模型**，通过 Gitee 私有 Gist 实现无服务端中转的多端同步。

## 1. 核心不变量

- **I1 不撤销复习**：某台设备复习推进或降级后的卡，与更旧副本合并后不得退回旧到期状态。
- **I2 已掌握是终态**：`mastered` 一旦达成，与任何副本合并后不回退（除非显式重置 `resetRev` 覆盖）。
- **I3 计数不倒退**：`lapses` 取两边最大值。
- **I4 合并满足格运算**：`merge` 满足**交换律、结合律、幂等律**，且单侧与双侧产出同构形状。
- **I5 收敛**：任意两台设备交换副本后得到逐字节一致的结果。
- **I6 本地默认只读**：本地为云端超集时只上传不写本地，不丢失本地改动。
- **I7 删除不压过编辑**：一侧删除、另一侧修改题目内容时判为 `conflict` 交用户裁决。
- **I8 设备本地字段隔离**：纯视图与本地会话字段不参与同步，落盘时保留本机值。

## 2. 模型

### 2.1 逻辑修订戳（`src/lib/rev.ts`）

修订戳表达**因果顺序**而非墙上时间：

```ts
nextRev(previous) = Math.max(previous + 1, REV_COUNTER_EPOCH + 1) // 4e12 + 1 起算
```

高于任何历史毫秒时间戳，无需迁移即可自然接管旧数据，并彻底消除设备时钟快慢导致的假覆盖。

### 2.2 卡片全序合并（`src/features/sync/model/card.ts`）

```text
order(a, b) 依次比较：
  ① state === "mastered"   （true 在前）    ← I2
  ② rev                    （大的在前）    ← 并发更新裁决
  ③ nextDue                （大的在前）    ← I1
  ④ level                  （大的在前）
  ⑤ state 档位             （mastered > reviewing > learning）
  ⑥ 规范化 JSON（不含 lapses，纯确定性兜底）

mergeCard(a, b) = { ...max_by_order(a, b), lapses: max(a.lapses, b.lapses) }
```

取整条记录保证 `level` 与 `nextDue` 同源；`lapses` 排除在兜底排序键外以保持结合律。

### 2.3 字段策略表（`src/features/sync/model/policy.ts`）

`policy.ts` 是字段归属的唯一声明处，附带编译期穷尽护栏：

| 归属 | 语义 | 算子 | 现有字段 |
|---|---|---|---|
| `card` | 记忆模式单卡进度 | `mergeCard` 全序合并 | `memory.progress[*]` |
| `highWater` | 只涨不落集合（受 `resetRev` 截断） | 并集（高 `resetRev` 整段赢） | `masteredIds`、`masteredMistakes` |
| `counter` | 单调计数 | `max` | `currentRound`、`resetRev` |
| `lww` | 标量三方比较 | 相对基准改动方胜出；双改取 `canonicalMax` | `settings`、`memory.settings` |
| `pool` | 刷题活动池 | 按 ID 逐字段合并（`rev` → `hasEverMistaken` → min/max） | `activePool` |
| `sessions` | 记忆学习/复习当日会话 | `resolveSide` 先按基准裁决，真并发再按规则合 | `memory.sessions` |
| `highWaterNumber` | 只涨不落日期键 | `max` | `memory.learnedDay` |
| `list` | 有序题库列表 | 三方条目合并 + 存活项顺序三方合并 | `general.library` |
| `deviceLocal` | **不同步**，落盘贴回本机值 | — | `ui`、`filterType`、`quizSession`（以及 `general.activeBank` 声明） |

### 2.4 判定层（`src/features/sync/decision.ts`）

`decideBankSync` 只看内容（`contentHash`、`progressHash`、上次同步基准），输出唯一的判别联合 `BankSyncKind`（`in-sync` / `upload` / `download` / `reconcile` / `conflict` / `remove-local` / `remove-remote`），下游不许改写。

- 云端相对基准未变时直接判 `upload` / `in-sync`，不依赖进度合并反推。
- 双方均改进度时经 `planProgressMerge` 做三方比较（与「单侧自合基线」对比，依赖单/双侧同构不变量）区分 `upload` / `download` / `reconcile`。
- `null` 与缺失的 `state` 在收集、解包、判定、落盘四层统一归一；单侧存在且有基准时，必要时从当前云端分片回查 `bankContentHashInRemoteFiles`，若被改过则判 `conflict` 而非静默删除。
- `SyncRowMeta` 基准字段包含 `remoteHash` / `contentHash` / `syncedAt` / `remoteUpdatedAt` / `shard` / `snapshot` / `mode`（往 `SyncRowMeta` 加字段须同步更新 `storage.ts` 的 `normalizeRowMeta`）；`localAt` / `syncedAt` 仅用于展示。

## 3. 传输层与存储布局

远端为无中转的哑 blob 存储（浏览器直连 Gitee Gists API，单条私有 Gist，描述为 `quiz-app sync`，硬限制最多 10 个文件），无服务端合并与文件级版本号：

- **分片与压缩**：`_general.json`（题库列表、顺序、默认与全局设置）+ `banks-0.json`..`banks-8.json`（按 `shardIndexOf(hash)` 归类的 9 个分片，空分片自动回收）。每个文件经 `deflateRaw` + base64url 压缩为 `{ "v": 1, "d": "..." }`。
- **不上传的本地键**：`quiz_app_sync_config`（令牌与 Gist ID）、`quiz_app_sync_meta`（本地同步基准账本）、`quiz_app_sync_mtime:*`（本地修改时间戳）。
- **并发写竞态恢复**：并发写同一分片的读-改-写竞态靠本地基准账本 `quiz_app_sync_meta` 检测；当 `local.fullHash === row.remoteHash && remote.fullHash !== row.remoteHash` 时不误判覆盖，而是合并补回。
- **鉴权与识别**：请求同时携带 `Authorization: Bearer <token>` 与 `?access_token=<token>`（兼容官方 OpenAPI spec）；识别同步 Gist 的判据是 `description === "quiz-app sync"` 且包含 `_general.json`（`looksLikeSyncGist`）。
- **CORS 与限流**：Gitee CORS 放行任意源并仅暴露 `Etag, total_count, total_page`；限流由 403/429 状态码反推。

## 4. 执行、交互与调试取证

- **打断控制与并发约束（`engine.svelte.ts` + `activeWork.svelte.ts`）**：
  - 只有两种情况弹 `SyncPromptDialog`：`conflict`（题目分叉）与 `remote-write`（要写本地且 `activeWork.isBusy(hash)` 为真，即刷题有已判分/草稿或记忆不在首页）。
  - 存在未裁决冲突时整轮中止；含冲突分片整片冻结。云同步关闭时不启动轮询定时器，也不在启动时扫描全部本地题库。
  - 写本地唯一入口为 `localwrite.ts` 的 `applyRemoteState`（不写 mtime，用 `attachDeviceLocal` 贴回本机设备本地字段，并通过 `storageBus` 广播键名供会话重载，不做整页刷新）。上传前须在落盘完成后重新 `collectLocalState()`；文件编解码通过 `Promise.all` 并发执行。
- **存储健康探针（`probeStorageHealth`）**：启动探测 `localStorage` 钩子状态（`ok` / `hook-silent` 装 5s 内容哈希兜底轮询 / `blocked` 标红提示）。
- **指示点（`indicator.ts` + `AppShell.svelte`）**：所有同步事实收敛为 `SyncIndicator` 判别联合，经 `toneOf` / `labelOf` 映射为绿（`ok`）/ 黄（`pending`）/ 红（`danger`，点开全局设置）。离线标黄不标红；手动同步跑完播放 `animate-wink`，成功追加 `sync-succeeded`（`reaction`）。
- **编辑态草稿（`draft.ts` + `SyncSettings.svelte`）**：纯草稿态 `TokenDraft`（`idle | editing | testing | verified | failed`），仅「保存」落盘并立即 `syncNow()`；编辑态测试连接仅验令牌不带旧 `gistId`；展示页自检亮绿勾 `SYNC_VERIFIED_FLASH_MS`（2s）。`status.lastSyncAt` 仅在真实同步完成时更新。
- **调试取证**：Console 执行 `quizDebug(true)` 或 `localStorage.setItem("quiz_app_debug", "1")` 后刷新，可查看 `[sync:decide]` / `[sync:merge-diff]` / `[sync:write]` / `[session:reload]` 日志及 `quizDump()`。探针脚本在 `scripts/gitee-*.mjs`。

## 5. 模块划分

```text
src/lib/rev.ts                 逻辑修订戳（nextRev / revOf）
src/features/sync/
  hash.ts                      canonicalJson / stableHash
  model/
    card.ts                    卡片全序与 mergeCard
    policy.ts                  字段策略表、设备本地剥离/贴回与编译期穷尽护栏
    operators.ts               通用三方算子
    same.ts                    键序无关相等判定
    merge.ts                   三方合并实现
  decision.ts                  唯一判定处（decideBankSync → BankSyncKind）
  progressMerge.ts             三方进度合并门面
  planner.ts                   计划构建、强制覆盖、冲突裁决与分片回收
  general.ts                   general 三方合并（含空壳保护与顺序合并）
  remote.ts                    云端分片解包与损坏检测
  localwrite.ts                唯一本地落盘入口（applyRemoteState）与基准记账
  collect.ts                   本地快照收集与分片打包
  indicator.ts                 同步指示点判别联合（SyncIndicator）与投影
  draft.ts                     设置面板草稿状态机（TokenDraft）
  activeWork.svelte.ts         正在作答的题库追踪
  engine.svelte.ts             同步编排、调度、弹窗与状态管理
  storage.ts / gitee.ts / payload.ts / types.ts / summary.ts / target.ts / config.svelte.ts / shortcut.ts
```

## 6. 测试护栏

- **矩阵与性质测试**：`tests/syncMergeMatrix.test.ts`、`tests/syncMergeAlgebra.test.ts`、`tests/syncProgressMerge.test.ts`、`tests/syncResetRev.test.ts`。
- **判定与策略护栏**：`tests/sync.test.ts`、`tests/syncPolicy.test.ts`、`tests/syncSettled.test.ts`、`tests/syncShards.test.ts`。
- **端到端与组件护栏**：`tests/syncEngine.test.ts`、`tests/syncTwoDevice.test.ts`、`tests/syncIndicator.test.ts`、`tests/syncSettings.test.ts`、`tests/syncStorageHealth.test.ts`、`tests/syncLedgerFailure.test.ts`、`tests/syncRemoteDamage.test.ts`。
