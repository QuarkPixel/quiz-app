# 云同步（Gitee Gist）配置指南

定位：**把浏览器的 localStorage 同步到 Gitee 上的一条私有 Gist**，换设备时配置令牌即可恢复，无需服务器、数据库或第三方中转。

## 整体结构

```text
浏览器 ──► gitee.com/api/v5/gists
              ├── Authorization: Bearer <私人令牌>
              └── ?access_token=<私人令牌>
```

**无中转层、无第三方**：Gitee 的 CORS 放行任意源（`access-control-allow-origin: *`，预检允许 `authorization` 头），浏览器可直连读写 Gist（同时携带 Bearer 请求头与官方 spec 约定的查询参数以保证兼容）。

> 接口约定由 `scripts/gitee-*.mjs` 实测验证；Gitee 接口调整时优先运行这些探针脚本。

## 数据组织

**一条 Gist、最多 10 个文件**（Gitee 硬限制为单条 Gist 最多 10 个文件）：

```text
Gitee Gist（私有，描述 "quiz-app sync"）
├── _general.json     题库列表 + 顺序 + 默认与全局设置
├── banks-0.json      { banks: { <hash>: { mode, name, questions, state }, … } }
├── …
└── banks-8.json      9 个分片，题库按 shardIndexOf(hash) 归类
```

- **识别同步片段**：描述为 `quiz-app sync` **且**包含 `_general.json`（`looksLikeSyncGist`）。
- **逐题库判定、按分片打包**：合并、冲突与删除都以单个题库为粒度；上传时仅重建发生变动的分片，空分片会被自动回收。
- **压缩格式**：每个文件经 `deflateRaw` + base64url 压缩为 `{ "v": 1, "d": "..." }`（实测 200 张卡约 44.2 KB → 5.6 KB）。

## 一、Gitee 侧（一次性）

在 [gitee.com/profile/personal_access_tokens](https://gitee.com/profile/personal_access_tokens) 生成私人令牌，仅勾选 `gists` 权限并复制。Gist 无需手动创建，首次同步时可自动新建。

## 二、应用侧（每台设备一次）

1. 打开应用 → 侧边栏左下角 **全局设置**（或快捷键 `⌘⇧I` / `Ctrl+Shift+I`）→ 底部 **云同步**。
2. 开启云同步，填入私人令牌并点击 **测试连接**，验证通过后列出账号下可用的同步片段（或选择新建一条）。
3. 点击 **保存**（自动触发一次同步）。已有云端片段时两边题库取并集，题目一致的题库自动按卡合并进度；仅当同一题库的题目内容在两边都发生分叉时才弹窗请用户裁决。

换设备时重复上述步骤并选择已有的同步片段即可。之后每次打开页面、窗口重新获得焦点（30 秒节流）、每 3 分钟轮询、点击页头指示点或按 `⌘Y` / `Ctrl+Y` 均可触发同步。

## 同步范围

| 本地存储键 | 归属文件 | 说明 |
|---|---|---|
| `quiz_app_general` | `_general.json` | 题库列表、顺序、默认设置与全局设置 |
| `quiz_app_questions_<hash>` | `banks-<0..8>.json` | 题目数组 |
| `quiz_app_state_<hash>` | `banks-<0..8>.json` | 题库进度与设置（不含设备本地 UI 状态与刷题屏上会话） |

**不上传的键**：`quiz_app_sync_config`（令牌与 Gist ID）、`quiz_app_sync_meta`（本地同步基准账本）、`quiz_app_sync_mtime:*`（本地修改时间戳）。

## 同步语义

- **本地改动**：停止编辑 20 秒后防抖自动上传；本地数据默认只读，仅在云端确有新内容时才写入本地。
- **判定只看内容，不看时钟**：比对 `bankContentHash`（仅 `{ mode, questions }`）、`bankProgressHash`（剥离设备本地字段后的 `state`）及上次同步基准 `SyncRowMeta`；`mtime` 仅用于展示。
- **进度自动合并**：两台设备分别刷同一份题库**不报冲突**，按卡片修订戳（逻辑计数器 `rev`）与全序规则自动合并；「已掌握」为终态不回退，重置通过 `resetRev` 传播。
- **两种打断弹窗**：
  - **题目冲突**：同一题库在两边都改过题目内容时中止本轮同步，由用户逐题库选择「保留本地」或「保留云端」。
  - **云端写入确认**：云端要更新用户此刻正在作答的题库时先询问「现在更新 / 稍后」；离开该题库后下次同步静默落地。
- **无整页刷新**：云端数据经 `applyRemoteState` 落盘并通过 `storageBus` 通知内存中的会话自行重载。
- **新设备空壳保护**：新设备空的题库列表不会覆盖云端；删除传播需以「本机曾见过该题库且另一侧未修改内容」为前提，删除不会静默压过编辑。

## 手动操作（设置面板 →「更多设置」）

- **用本地覆盖云端**（二次确认）：强制将本地完整状态推送到云端并回收多余分片。
- **用云端覆盖本地**（二次确认）：强制用云端快照覆盖本地。
- **清空配置**（编辑态）：清除本地 `quiz_app_sync_config` 与 `quiz_app_sync_meta` 并关闭云同步，不动本地题库与远端 Gist。

## 故障排查

| 现象 | 原因 | 处理方式 |
|---|---|---|
| 换设备后未拉到旧题库 | 保存时选成了「新建一条」 | 点修改配置，改选原有的同步片段 |
| 列表里看不到已有片段 | 描述被修改或缺少 `_general.json` | 在 Gitee 上将描述改回 `quiz-app sync` |
| `令牌无效或已过期` / `权限不足` | 令牌错误、失效或未勾选 `gists` | 重新生成仅勾选 `gists` 的私人令牌 |
| 目标 ID 带删除线「（已被删除）」 | 云端 Gist 已被删除或更换了账号 | 点修改配置，重新选择或新建片段 |
| `连接 Gitee 失败` | 网络异常或服务不可达 | 检查浏览器能否正常访问 `gitee.com` |
| 出现题库冲突 | 两台设备分别修改了同一题库的题目内容 | 在弹窗或设置面板中逐题库选择保留哪一侧 |

## 相关代码

```text
src/features/sync/
  types.ts             类型与元数据定义（间隔与存储键在 src/config/）
  config.svelte.ts     令牌与 Gist ID 的响应式配置存储
  target.ts            Gitee API 基址解析与令牌掩码
  storage.ts           可同步键白名单、mtime、元数据读写、localStorage 钩子与健康探针
  payload.ts           压缩编解码（deflateRaw + base64url）
  hash.ts              canonicalJson / stableHash
  collect.ts           本地状态收集、三类哈希与分片组装
  model/               纯函数合并模型（card / operators / same / policy / merge）
  decision.ts          逐题库判定（decideBankSync → BankSyncKind）
  progressMerge.ts     三方进度合并计划
  planner.ts           同步计划、强制覆盖、冲突裁决与分片回收
  remote.ts            云端分片解析与损坏检测
  general.ts           general 三方合并与顺序合并
  localwrite.ts        唯一本地落盘入口（applyRemoteState）与基准线记账
  indicator.ts         同步指示点判别联合（SyncIndicator）与 tone/label 投影
  draft.ts             设置面板编辑态草稿状态机（TokenDraft）
  activeWork.svelte.ts 当前正在作答的题库追踪
  summary.ts           同步结果摘要文案
  shortcut.ts          ⌘Y / Ctrl+Y 立即同步快捷键
  gitee.ts             Gitee Gists API 客户端
  engine.svelte.ts     同步引擎编排
src/components/settings/
  SyncSettings.svelte / SyncConflictPanel.svelte / SyncPromptDialog.svelte / SyncGuideDrawer.svelte
scripts/
  gitee-probe.mjs / gitee-cors-probe.mjs / gitee-limits-probe.mjs / gitee-list-probe.mjs / gitee-live-check.mjs
```
