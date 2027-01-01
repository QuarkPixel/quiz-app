# 云同步设计说明

> 本文档记录云同步层的覆盖判定语义、核心不变量、传输布局与模块职责。改动同步语义时须与 `src/features/sync/` 及对应测试保持一致。

云同步基于**内容驱动的判别联合决策**与**单边整份覆盖 / 双边冲突裁决**模型，通过 Gitee 私有 Gist 实现无服务端中转的多端同步。**绝不对单个题库的进度做逐字段合并**，避免多端状态拼合导致数据紊乱。

## 1. 核心不变量

- **I1 绝不合并进度**：同一题库若仅单边相对基准有改动，直接整份覆盖另一边；若两边均有改动（或缺少基准且进度不一致），一律判为 `conflict` 交用户二选一（「保留本地」或「保留云端」）。
- **I2 本地默认只读**：仅本地改过、云端未动时只上传不写本地，不丢失本地改动。
- **I3 删除不压过编辑**：一侧删除、另一侧修改题目内容时判为 `conflict` 交用户裁决。
- **I4 设备本地字段隔离**：纯视图与本地会话字段（`ui`、`filterType`、`quizSession`、`exam.activeAttempt`、`general.activeBank`）不参与同步；外部覆写本地进度时，纯视图偏好（`ui`、`filterType`）保留本机值，临时会话现场（`quizSession`、`exam.activeAttempt`）一并丢弃。
- **I5 覆盖前自动留档**：每次远程同步即将改写本地前，自动在当前会话 `sessionStorage` 中保留一份经 `src/lib/compressedEnvelope.ts` 压缩的同步前本地快照（`quiz_app_sync_pre_backup`，关闭标签页/浏览器后自动清除），支持在「全局设置 → 云同步 → 更多设置」（或关闭云同步时的临时提示行）中一键恢复。

## 2. 模型

### 2.1 字段策略表（`src/features/sync/model/policy.ts`）

`policy.ts` 是字段归属的唯一声明处，附带编译期穷尽护栏：

| 归属                                              | 说明                                                 | 现有字段                                                                                                                                                                                                                                |
| ------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 可同步题库字段（`SYNCED_BANK_FIELDS`）            | 参与进度哈希比对与同步传输                           | `masteredIds`、`masteredMistakes`、`activePool`、`currentRound`、`settings`、`resetRev`、`memory.progress`、`memory.settings`、`memory.learnedDay`、`memory.sessions`、`exam.records`、`exam.defaultConfig`、`exam.autoNextOnSelection` |
| 设备本地题库字段（`DEVICE_LOCAL_BANK_FIELDS`）    | **不同步**，落盘贴回本机值（临时会话字段覆写时丢弃） | `ui`、`filterType`、`quizSession`、`exam.activeAttempt`                                                                                                                                                                                 |
| 可同步全局字段（`SYNCED_GENERAL_FIELDS`）         | 经 `general.ts` 同步                                 | `library`、`defaultSettings`、`globalSettings`                                                                                                                                                                                          |
| 设备本地全局字段（`DEVICE_LOCAL_GENERAL_FIELDS`） | **不同步**，保留本机值                               | `activeBank`                                                                                                                                                                                                                            |

判定两份进度是否一致统一使用键序无关的 `sameProgress`（剥离设备本地字段后经 `model/same.ts` 深度比较）。

### 2.2 判定层（`src/features/sync/decision.ts`）

`decideBankSync` 只看内容（`contentHash`、`progressHash`、上次同步基准），输出唯一的判别联合 `BankSyncKind`（`in-sync` / `upload` / `download` / `conflict` / `remove-local` / `remove-remote`），下游不许改写。

- 内容与进度哈希完全一致 → `in-sync`。
- 题目一致、进度不同：分别对比本地 / 云端与上次同步基准（`sameProgress`）：
  - 仅本地改动 → `upload`；
  - 仅云端改动 → `download`；
  - 两边均改动，或无基准且两边均有不同进度 → `conflict`（无基准且仅一侧有进度时直接让路，不报冲突）。
- 题目内容分叉：仅一侧相对基准改动 → `upload` / `download`；两边均改动或无基准且双方均有进度 → `conflict`。
- `null` 与缺失的 `state` 在收集、解包、判定、落盘四层统一归一；单侧存在且有基准时，必要时从当前云端分片回查 `bankContentHashInRemoteFiles`，若被改过则判 `conflict` 而非静默删除。
- `SyncRowMeta` 基准字段包含 `remoteHash` / `contentHash` / `syncedAt` / `remoteUpdatedAt` / `shard` / `snapshot` / `mode`（往 `SyncRowMeta` 加字段须同步更新 `storage.ts` 的 `normalizeRowMeta`）；`localAt` / `syncedAt` 仅用于展示。

## 3. 传输层与存储布局

远端为无中转的哑 blob 存储（浏览器直连 Gitee Gists API，单条私有 Gist，描述为 `quiz-app sync`，硬限制最多 10 个文件），无服务端合并与文件级版本号：

- **分片与压缩**：`_general.json`（题库列表、顺序、默认与全局设置）+ `banks-0.json`..`banks-8.json`（按 `shardIndexOf(id)` 归类的 9 个分片，空分片自动回收）。每个文件经 `src/lib/compressedEnvelope.ts`（`sync/payload.ts` 委托并透传 `SYNC_PAYLOAD_VERSION = 2`）压缩为 `{ "v": 2, "d": "..." }`。
- **不上传的本地键**：`quiz_app_sync_config`（令牌与 Gist ID）、`quiz_app_sync_meta`（本地同步基准账本）、`quiz_app_sync_mtime:*`（本地修改时间戳）；另在 `sessionStorage` 临时保存 `quiz_app_sync_pre_backup`（当前会话内最近一次远程同步覆盖本地前的自动存档快照，直接复用 `src/lib/compressedEnvelope.ts`）。
- **鉴权与识别**：请求同时携带 `Authorization: Bearer <token>` 与 `?access_token=<token>`（兼容官方 OpenAPI spec），并显式设置 `cache: "no-store"` 防止浏览器缓存返回陈旧 Gist 快照；识别同步 Gist 的判据是 `description === "quiz-app sync"` 且包含 `_general.json`（`looksLikeSyncGist`）。
- **CORS 与限流**：Gitee CORS 放行任意源并仅暴露 `Etag, total_count, total_page`；限流由 403/429 状态码反推。

## 4. 执行、交互与调试取证

- **打断控制与并发约束（`engine.svelte.ts` + `activeWork.svelte.ts`）**：
  - 只有两种情况弹 `SyncPromptDialog`：`conflict`（题目或进度双边改动）与 `remote-write`（要写本地且 `activeWork.isBusy(id)` 为真，即刷题有已判分/草稿、记忆不在首页或考试正在作答中，提供「稍后 / 现在更新·现在删除」）。
  - 存在未裁决冲突时整轮中止；含冲突分片整片冻结。云同步关闭时不启动轮询定时器，也不在启动时扫描全部本地题库。
  - **自动上传触发与退出落盘**：普通本地写入走 20 秒防抖上传（`schedulePush`）；纯设备本地字段写入（如考试 10 秒计时器落盘 `exam.activeAttempt` 或 `quizSession`）在 `clean` 与 `dirty` 状态下均被哈希比对忽略，不重置防抖定时器。以下关键节点会调用 `engine.flush()` 立即上传并取消防抖定时器：
    - 记忆模式：退出学习/复习（`exitSession`）、结束本轮（`endRound`）、完成学习轮（`finishLearningRound`）、完成复习（`finishSession`）、重置进度（`reset`）（先同步释放 `activeWork`）；
    - 考试模式：交卷归档（`submit`，先释放 `activeWork`）、批量批改（`applyGradesBatch`）、清空记录（`clearRecords`）；
    - 刷题模式 / 进度基类：重置进度（`QuizSession.reset`）、导入单份进度（`ProgressSessionBase.importProgress`）；
    - 题库管理（`BankStore`）：导入题库（`importBank`）、复制题库（`duplicateBank`）、覆盖写入进度（`applyStateToBank`）。
      窗口触发 `pagehide` 或 `visibilitychange → hidden` 时调用 `engine.flushOnExit()`：通过非阻塞 `navigator.locks`（`ifAvailable: true`）协调跨标签页并发（另一标签页持锁时直接跳过），并在 `GiteeClient` 中对无 body 或 UTF-8 body ≤ 60 KiB（`FETCH_KEEPALIVE_MAX_BYTES`）的请求启用 `keepalive: true`（超限平滑回退普通 `fetch`）。`flush` / `flushOnExit` 共用 `flushInternal()` 守卫，在未启用、关闭自动同步、无令牌、冲突态或无实际本地改动时不发请求。
  - 写本地唯一入口为 `localwrite.ts` 的 `applyPlanLocally`（不写 mtime，用 `attachDeviceLocal` 仅保留 `ui`/`filterType` 并丢弃旧 `quizSession` 与 `exam.activeAttempt`，通过 `storageBus` 广播键名供会话重载，不做整页刷新）。远程即将改写本地前由 `localBackup.ts` 的 `savePreSyncBackup` 自动留档；纯上传不冲掉既有同步前备份。已有 `gistId` 时先拉取并解包远端再采集本地快照；上传前须在落盘完成后重新 `collectLocalState()`，但基准账本（`nextMeta`）只记录本轮确认与云端对齐的快照（`settled`），绝不把网络飞行期间未上传的本地新改动写入基准；若收尾检测到同步期间产生了新改动则补排防抖上传；文件编解码通过 `Promise.all` 并发执行。
- **存储健康探针（`probeStorageHealth`）**：启动探测 `localStorage` 钩子状态（`ok` / `hook-silent` 装 5s 内容哈希兜底轮询 / `blocked` 标红提示）。
- **指示点（`indicator.ts` + `AppShell.svelte`）**：所有同步事实收敛为 `SyncIndicator` 判别联合，经 `toneOf` / `labelOf` 映射为绿（`ok`）/ 黄（`pending`）/ 红（`danger`，点开全局设置）。离线标黄不标红；手动同步跑完播放 `animate-wink`，成功追加 `sync-succeeded`（`reaction`）。
- **编辑态草稿（`draft.ts` + `SyncSettings.svelte`）**：纯草稿态 `TokenDraft`（`idle | editing | testing | verified | failed`），仅「保存」落盘并立即 `syncNow()`；编辑态测试连接仅验令牌不带旧 `gistId`；展示页自检亮绿勾 `SYNC_VERIFIED_FLASH_MS`（2s）。`status.lastSyncAt` 仅在真实同步完成时更新。
- **调试取证**：Console 执行 `quizDebug(true)` 或 `localStorage.setItem("quiz_app_debug", "1")` 后刷新，可查看 `[sync:decide]` / `[sync:write]` / `[session:reload]` 日志及 `quizDump()`。探针脚本在 `scripts/gitee-*.mjs`。

## 5. 模块划分

```text
src/lib/rev.ts                 逻辑修订戳（nextRev / revOf）
src/features/sync/
  hash.ts                      canonicalJson / stableHash
  model/
    policy.ts                  字段策略表、设备本地剥离/贴回、sameProgress 与编译期穷尽护栏
    operators.ts               general 三方标量算子
    same.ts                    键序无关相等判定
  decision.ts                  唯一判定处（decideBankSync → BankSyncKind）
  planner.ts                   计划构建、强制覆盖、冲突裁决与分片回收
  general.ts                   general 三方合并（含空壳保护与顺序合并）
  localBackup.ts               本地完整备份、覆盖恢复与同步前自动留档
  remote.ts                    云端分片解包与损坏检测
  localwrite.ts                唯一本地落盘入口（applyPlanLocally）与基准记账
  collect.ts                   本地快照收集与分片打包
  indicator.ts                 同步指示点判别联合（SyncIndicator）与投影
  draft.ts                     设置面板草稿状态机（TokenDraft）
  activeWork.svelte.ts         正在作答的题库追踪
  engine.svelte.ts             同步编排、调度、弹窗与状态管理
  storage.ts / gitee.ts / payload.ts / types.ts / summary.ts / target.ts / config.svelte.ts / shortcut.ts
```

## 6. 测试护栏

- **判定与策略护栏**：`tests/sync.test.ts`、`tests/syncPolicy.test.ts`、`tests/syncSettled.test.ts`、`tests/syncShards.test.ts`、`tests/syncQuizProgress.test.ts`。
- **端到端与组件护栏**：`tests/syncEngine.test.ts`、`tests/syncTwoDevice.test.ts`、`tests/syncExam.test.ts`、`tests/syncAutoSave.test.ts`、`tests/syncIndicator.test.ts`、`tests/syncSettings.test.ts`、`tests/syncStorageHealth.test.ts`、`tests/syncResilience.test.ts`、`tests/localBackup.test.ts`。
