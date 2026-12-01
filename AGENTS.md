# AGENTS.md

This file provides guidance to coding agents working in this repository.

## Project Overview

中文题库刷题应用，基于间隔重复算法。Svelte 5 + Vite + TypeScript。

应用是单一形态：浏览器内导入 / 管理多份题库，题库与学习进度存在 localStorage，**没有**编译期打包题库的构建模式。

题库模式（bank mode）：

- `quiz` — **刷题模式**。题目带 `type` / `options` / `answer`，参与间隔重复算法。
- `memory` — **记忆模式**，已实现。题目是第五种题型 `type: "memory"`（只有题干和答案），用户自评「知道 / 模糊 / 忘记」。两个入口：
  - 「学习新的题目」：活动题目池里练题，连对 N 次算学会并补一道新题进来；一轮掌握 `roundTarget`（默认 5）题就结束，可中断续学。**每轮的目标会收敛到「题库里真能学出来的数量」**（只剩 3 道可学 → 这一轮就是 3 题），见「记忆模式（memory）」
  - 「复习」：按 1/2/4/8… 天翻倍间隔复习，默认答对一次过；答「忘记」→ 阶梯归零、答「模糊」→ 阶梯退一级，两者本轮都要重新连对 N 次才算复习完；走完 M（`graduateLevel`）次变已掌握
  详见「记忆模式（memory）」章节。

题型：`judgment` / `single` / `multiple` / `blank`（刷题模式四型）+ `memory`（记忆模式）。
记忆题型与另外四种走同一套注册表和 UI 机制，只是不参与刷题模式的题型筛选与总览分组。

## Commands

```bash
pnpm dev                       # 开发服务器
pnpm build                     # → dist/index.html + assets
pnpm preview                   # 预览最近一次构建
pnpm check                     # svelte-check --tsconfig ./tsconfig.json
pnpm test                      # vitest run
pnpm test:watch                # vitest watch
pnpm verify                    # check + test + build
```

跑单个测试：`pnpm vitest run tests/answerMatcher.test.ts -t '<name>'`。

**pnpm 由 Homebrew 统一管理**（升级走 `brew upgrade pnpm`；12.x 是 Rust 重写的 "pacquet"）。

- **`brew upgrade` 在 agent 沙箱里跑不了**：Homebrew 解压 bottle 时会 `sandbox-exec`，
  而 macOS 不允许在已被沙箱的父进程里再套一层，报 `sandbox-exec: sandbox_apply: Operation
  not permitted`（`HOMEBREW_NO_SANDBOX=1` 也没用，这条路径不看它）。升级 pnpm 这类操作
  请让用户在自己的终端里跑，不要反复重试。

- **`package.json` 里不要写 `packageManager` 字段。** pnpm 12 读到它就会去自动下载 / 切换到那个版本
  （落在 `~/Library/pnpm/.tools/pnpm/<版本>/`），哪怕它和本机装的版本一致也照切——于是 `pnpm --version`
  报的可能是旧版，而你以为是新版。删掉字段后 brew 装的二进制是唯一来源。
- 那条自动切换路径在本机**死锁过**：连 `pnpm --version` 都没有任何输出，`sample` 显示主线程卡在
  `_pthread_join` 等一个停在 `__psynch_cvwait` 的线程。隔离验证：空目录正常、只放 `package.json` 就卡、
  删掉 `packageManager` 字段就正常。
- 它还会往 `pnpm-lock.yaml` 里写一段 `packageManagerDependencies`（+158 行 `@pnpm/exe.android-arm64`
  这类 pnpm 自己的二进制条目，与真实依赖无关）。字段删掉后锁文件保持干净——已实测。
- **别指望 `.npmrc` 里的 `manage-package-manager-versions=false` 兜底**：pnpm 12 不认这个键
  （项目 `.npmrc` 确实被读到了，但 `pnpm config list` 里根本没有它，设成 `false` 后 `pnpm --version`
  仍会去解析 `packageManager` 指的版本）。唯一可靠的办法是不要那个字段。
- 排查历史：曾用一个 `~/Library/pnpm/bin/pnpm` wrapper 硬编码 11.5.2 绕过死锁，现已全部撤掉，
  `~/Library/pnpm/pnpm` 只剩一个 `exec /opt/homebrew/bin/pnpm "$@"` 的转发脚本（它在 PATH 里排在
  `/opt/homebrew/bin` 之后，不抢）。

## 架构

### 数据流

用户在 UI 导入题库 → `BankStore.importBank` → `parseBankFileJson` 解析并校验 → 计算 `hash` → 写入 localStorage → UI 订阅刷新。

```
src/lib/bankFile.ts       统一解析 { mode?, state?, questions }
  └─ src/quiz/modes/      按 mode 分发校验（quiz / memory 均已实现）
src/source/bankStore.ts   BankStore：维护 general 配置里的 library + activeBank
src/generalConfig.ts      general 配置读写（含旧版拆分键的一次性迁移）
```

### 关键模块

- `src/types.ts` — 核心类型：`BankMode`、`Question`、`MemoryQuestion`、`BankSettings`、`MemoryBankSettings`、`GlobalSettings`、`StoredState`、`MemoryStoredState`、`MemoryProgress`、`RuntimeState`
- `src/config/` — **跨模块的全局调参只放这里**：时长（`ui.ts`）、断点与层级（`layout.ts`）、
  存储键（`storage.ts`）、同步间隔（`sync.ts`）、快捷键注册表（`shortcuts.ts`）、算法与匹配默认值。
  判据是「改动它会不会影响多处 / 别人要不要知道它的存在」；只服务一个模块的实现细节
  （Gist 文件名、虚拟列表的估算行高）留在原模块，不要搬进来。详见 `config/index.ts` 开头的说明
- `src/features/appShortcuts.ts` — **两个模式共用的窗口级键盘分发**（`createAppKeyboardHandler`）。
  应用级按键读 `@/config/shortcuts` 的注册表（`Record<ShortcutId, …>`，少写一个 id 编译不过），
  题目级按键走题型注册表；某个模式独有的能力（活动池 / 本轮会话 / 答案页降级）声明成可选成员，
  宿主没实现就自然跳过。**新增快捷键只改注册表 + 这一个分发表**，两个模式一起生效。
  例外是**跟会话无关**的应用级键（⌘⇧I 全局设置、⌘Y 同步）：它们的宿主在没有题库时也挂载，
  所以各有自己的窗口监听，在这张表里写 `null` 并**从 `MOD_KEY_TO_ID` 排除**
  （不排除会在题目级分发之前先占掉那个字母）
- `src/generalConfig.ts` — general 配置：`{ activeBank, defaultSettings, library, globalSettings }`
- `src/bankSettings.ts` / `src/globalSettings.ts` — 两层设置的默认值与净化（`sanitizeBankSettings` / `sanitizeGlobalSettings`）
- `src/lib/bankFile.ts` — 题库文件统一解析 / 序列化：`parseBankFileJson` / `parseBankFile` / `formatBankFile`
- `src/lib/validateQuestions.ts` — 刷题模式 `questions` 数组的校验（`validateQuizQuestions`）
- `src/quiz/modes/` — 题库模式注册表
  - `types.ts`：`BankModeDef`（`validateQuestions` + `buildOverview`）
  - `quiz.ts`：刷题模式实现（`buildOverview` 返回 `null`，总览走 `components/overview/QuizOverview.svelte` 的「按题型分组」）；`memory.ts`：记忆模式实现（校验走 `validateMemoryQuestions`，`buildOverview` 同样返回 `null`——总览走 `components/overview/MemoryOverview.svelte`）；`index.ts`：`BANK_MODES`
- `src/quiz/types/` — 题型注册表（新增 `memory/` 题型）
  - `registry-logic.ts`：`QUIZ_QUESTION_TYPES_LOGIC`（刷题四型）、`QUESTION_TYPES_LOGIC`（含 memory）、`QUESTION_TYPE_ORDER`（只列刷题四型，供筛选 / 分组）
  - `memory/`：`logic.ts`（校验 + 判分（只有「知道」算答对）+ 三选自评编码 `MEMORY_ANSWER_CODE` + 答案页降级矩阵 `memoryAnswerDowngrades` + 快捷键：`Space`·`Enter` 知道 / `'` 模糊 / `;` 忘记）、`Input.svelte`（答案卡片）、`Review.svelte`（总览里的答案展示）、`index.ts`
  - `src/lib/validateQuestions.ts`：通用校验（`validateQuestionsWithType`）+ `validateQuizQuestions` / `validateMemoryQuestions`（记忆模式允许省略 `type`，统一补成 `"memory"`）
- `src/features/memory/` — 记忆模式的算法、会话与设置
  - `algorithm.ts`：纯算法与常量（`memoryIntervalDays` 的 2^(level-1) 天曲线、`advanceReview` / `resetReview` / `reviewProgress` / `isDue`、默认值与边界）
  - `round.ts`：**学习轮的模型（纯函数，不碰 Svelte / 存储）**——`createMemoryRound`（目标 = min(设置, 这一批数量)）/ `addMemoryRoundCards` / `markMemoryRoundMastered` / `memoryRoundRemaining` / `isMemoryRoundComplete` / `pruneMemoryRound` / `normalizeMemoryRound` / `migrateLegacyMemoryRound`。三条不变式见文件头；**要动「本轮」只走这里**
  - `MemorySession.svelte.ts`：会话层，骨架与 `QuizSession` 一致（`appState: RuntimeState` + `currentQuestion` / `showResult` / `isCorrect` / `selectedAnswers` / `submit()` / `advanceQuestionFlow()`），额外持有记忆模式自己的 `run` / `progress` / `memorySettings`；两条流见「记忆模式（memory）」章节
  - `settings.ts`：`MemoryBankSettings` 默认值与净化（`createDefaultMemorySettings` / `sanitizeMemorySettings` / `MEMORY_SETTINGS_BOUNDS`）
  - `normalize.ts`：`StoredState.memory` 的净化（`normalizeMemoryState` / `normalizeMemoryProgressMap` / `normalizeMemoryRetry` / `normalizeMemoryReview`）
  - 窗口级快捷键**不再有记忆模式专属实现**：刷题与记忆共用 `src/features/appShortcuts.ts`
    （见「键盘 / 快捷键」一节）。记忆模式只提供能力（`isSessionActive` / `exitSession` / `markAsWrong` / `markAsFuzzy`）
  - `context.ts`：`provideMemorySession` / `useMemorySession`
- `src/source/` — 题库仓库
  - `bankStore.ts`：`BankStore`（唯一 `QuizSource` 实现），维护 general 配置里的 library / activeBank，负责 import / export / rename / remove / moveToTop
  - `types.ts`：`QuizBank` / `MemoryBank` / `Bank`（判别联合）、`BankSummary`（含 `mode`）、`QuizSource`
  - `context.ts`：`provideQuizSource` / `useQuizSource`
- `src/store.ts` — **每个题库**的状态读写（按 `hash` 分 key）：`StoredState` 加载 / 保存 / 重置；`saveState` 原样携带 `memory` 段。`buildRuntimeState` 会丢掉题库里已不存在的 `activePool` 条目 / `memory.progress` 条目，以及 `memory.sessions` 里这些题的队列 / 过关 / 待办 / 连对记录（`pruneLearningSession` / `pruneReviewSession`）——统计与导出都只认题库里真实存在的卡
- `src/features/importExport.ts` — 进度编码：`{hash}.{base64url-deflate}`，`exportProgress` / `importProgress`。只依赖题目 `id`（`ProgressQuestion`），刷题 / 记忆模式通用；`FORMAT_VERSION = 9` 起记忆模式走第 10 个元素，记忆设置数组的**第 3 项**是 `lockRoundPool`（后加的，老备份那里是预留位 → 读不到就按关处理，所以没升版本号）
- `src/algorithm.ts` — 纯算法：加权随机选题、`processAnswer`、`computeLearningSegments`
- `src/features/quiz/` — UI 与算法之间的胶水层（`runtime.ts`、`answer.ts`、`answerMatcher.ts`、`filters.ts`、`settings.ts` …）
- `src/features/bankFiles.ts` — 文件 / 剪贴板导入会话（`BankImportSession`）与导出（`exportBank`）
- `src/features/bankPrompts.ts` — 各模式「给 LLM 的生成题库 Prompt」（quiz + memory，`BANK_PROMPTS`）
- `src/features/globalSettings.svelte.ts` — **全局设置的响应式单例**（`globalSettingsStore`）。跨题库、无 activeBank 也可读写；变更经 `persist()` 写回 general 配置
- `src/features/globalSettingsDialog.svelte.ts` — **全局设置对话框的开关**（`globalSettingsDialog.open / show() / close()`）。
  三个入口分属不同的组件树分支（侧边栏左下角的按钮、页头那颗变红的同步指示点、⌘⇧I），
  所以开关不能留在某个组件里；对话框本身仍由 `Sidebar.svelte` 渲染（`bind:open={globalSettingsDialog.open}`）
- `src/features/routing/` — **路由**：URL 是「当前题库 + 记忆模式子模式」的第二个真相（第一个是 `general.activeBank`）
  - `route.ts`：纯函数（不碰 `window`）。路径形状 `/<题库 hash>`、`/<hash>/learn`、`/<hash>/review`；
    `parseRoute` / `formatRoute` / `sameRoute` / `resolveInitialRoute` / `routePathFromLocation`（路径式与 `#/...` 式都认）
  - `router.svelte.ts`：`Router` 壳。`start(source)` 对账（URL 指名 → 听 URL；没写 / 失效 → 读本地 `activeBank` → 跳 `/<hash>`；
    都没有 → 退到列表第一个），`setActiveBank`（侧边栏点击，`push`）/ `setMode`（会话进出学习复习，`replace`）/
    `syncFromSource`（题库被删等）。**读 URL 时会摘掉 `import.meta.env.BASE_URL` 前缀，写回去时再加回来**
  - `context.ts`：`provideRouter` / `useRouter`（组件测试可以塞假的进来）
  - **`Router.setActiveBank` 与 URL 里那一个相同时什么都不做**：写一次盘会让 `App.svelte` 用 `{#key}` 重建整个会话
- `src/features/sync/activeWork.svelte.ts` — **「此刻正在做哪个题库」**（`activeWork` 单例）。
  只有两个字段：`hash`（当前挂载的视图）与 `busy`（有没有**未提交的投入**：
  刷题是"已判分 / 选过选项 / 填过空"，记忆模式是"这一轮不在首页"——**不是**"屏上有题"，
  刚打开还没作答时换题不该打扰）。视图挂载时 `enter(hash)`、`session.hasWorkInProgress`
  变化时 `setBusy(hash, …)`、卸载时执行 `enter` 返回的清理函数。
  同步只在写本地之前问一句 `isBusy(hash)`。
  **不要**从落盘状态里猜（`quizSession` 存在只说明"上次停在这道题"），也不要再长成
  `answering` / `overlayOpen` / `hidden` 那种多布尔单例——那正是被删掉的旧 `userActivity`。
- `src/features/globalSettingsShortcut.ts` — **⌘⇧I（Ctrl+Shift+I）打开全局设置**（`isGlobalSettingsShortcut` / `handleGlobalSettingsShortcut`）。
  应用级：跟具体题库无关，窗口监听挂在 `Sidebar.svelte` 的 `<svelte:window onkeydown>` 上（它始终挂载，且已经持有对话框开关）；
  焦点在对话框里时不吃这次按键，免得在题库设置上面再叠一个全局设置。与 `SHORTCUTS.toggleSettings`（⌘I = 当前题库设置）只差一个 ⇧，别写混。
  **共用的键盘分发必须先放行它**（`src/features/appShortcuts.ts` 里一行早退）：题目级分发不认修饰键，
  `i` 在第 9 个选项存在时正好是它的字母——拦不住就会顺手选中 I 选项，开着自动提交还会直接提交
- `src/features/sync/` — **云同步**（Gitee Gist，详见「云同步（Gitee Gist）」章节）
  - `types.ts`：常量与类型（存储键、表名、防抖 20 秒 / 轮询 3 分钟、`SyncStatus` / `SyncMeta` / `SyncConfig`）
  - `config.svelte.ts`：`syncConfigStore`（令牌 + Gist ID 的响应式单例，`subscribe()` 供引擎感知总开关）、`sanitizeSyncConfig`（丢弃旧版存储后端的凭据）
  - `target.ts`：`giteeApiBase`（可用 `VITE_GITEE_API_BASE` 指向 mock）、`resolveSyncTarget`、`maskToken`
  - `storage.ts`：`isSyncableKey` 白名单、mtime 记录、同步元数据（`loadSyncMeta` / `saveSyncMeta`）、localStorage 包装（`installStorageHook` / `writeLocal` / `removeLocal`）、**存储健康探针**（`probeStorageHealth`）
  - `payload.ts`：`encodePayload` / `decodePayload`（deflateRaw + base64url，带版本号）
  - `collect.ts`：`collectLocalState`（键 → **逐题库**）、`filesOfState` / `collectLocalFiles`（题库装进分片后的样子）、
    **三个哈希**（`bankContentHash` 只含题目 + 模式、`bankProgressHash` 只含 `state`、`bankFullHash` 两者都含）、`stableHash`。
    **冲突判定只认第一个**，`computePendingChanges` 用第三个——混用会让「两台设备各答各的题」变成一次冲突（踩过）
  - `decision.ts`：**一个题库这一轮做什么的唯一决定处**（`decideBankSync` → `BankSyncKind`）。
    只看内容（两边的题目 / 进度哈希 + 上次同步的基准），不看 mtime；输出是一支判别联合，
    调用方不许改写。完整判定表见「云同步」章节
  - `planner.ts`：把上面的决定装成计划（`buildSyncPlan` / `applyResolution` / `forcePushPlan` / `forcePullPlan`），
    并算出哪些分片要重建上传、哪些云端文件该回收。
    「题目一样、进度两边都动过」交给 `progressMerge.ts`（见下一条）。
    云端读回来的快照在 `remote.ts`（`buildRemoteState` / `remoteReadDamage`），
    general 段的合并与「一轮同步说成人话」在 `general.ts`（`mergeGeneral` / `summarize`）
  - `progressMerge.ts`：**进度按卡合并**（`planProgressMerge` / `mergeBankSnapshots`；底层算子
    `mergeProgressMap` / `mergeBankState` / `sameProgress` 在同目录 `model/merge.ts`，只有这里用）。
    内容冲突给人、进度冲突自动解——这是「两台设备都做过同一份题库」不再报冲突的全部实现
  - `gitee.ts`：Gitee Gists API 客户端（`GiteeClient` 的 `createGist` / `getGist` / `listGists` / `updateFiles` / `deleteFiles` / `deleteGist` / `ping`）+ `GistSummary` + `describeHttpError`
  - `engine.svelte.ts`：`syncEngine` 单例（打开页面即对账 / 防抖上传 20 秒 / 焦点与轮询检查 / 冲突状态机 / 拉取后刷新）
  - `src/features/toast.svelte.ts`：**全局提示**的单例（`toastStore`）。整个应用只在
    `App.svelte` 里渲染一份 `<AlertToast>`：以前每个视图各挂一份，同一个提示可能弹好几次，
    挂在设置弹窗里的那份还会被 Dialog 的层级 / `overflow-hidden` 夹住、关掉弹窗就跟着没了。
    谁都可以 `toastStore.show(标题, 说明?, 变体?)`；悬停暂停由 `<AlertToast>` 调 `hold/release`。
  - `src/lib/time.ts`：`formatRelativeTime`（「20 秒前」）/ `formatAbsoluteTime`（title 用）/
    `formatShortDate`。相对时间由调用方把 `now` 传进来，跟着页面的心跳刷新。
  - `src/lib/identicon.ts`：DiceBear 头像的**唯一入口**，动态加载（见「首屏体积」那节）
  - `summary.ts`：`describeSyncResult()`——把一轮同步说成人话（新增 / 删除 / 上传 / 下载 / **合并进度** + 设置），状态行与 Toast 共用这一份文案
  - `shortcut.ts`：**⌘Y（Ctrl+Y）立即同步**（`isSyncNowShortcut` / `handleSyncNowShortcut`）——**等价于点页头那颗同步指示点**。
    窗口监听挂在 `AppShell.svelte` 上（指示点住在那儿，而且空题库状态也挂载——新设备打开正是为了拉云端题库），
    **不进** `features/appShortcuts.ts` 的分发表（那张表的宿主「答题视图」在没有题库时根本不挂载）。
    **云同步关掉时这个键一起消失**（那时指示点也没了）：⌘Y 完全不碰，留给浏览器；红点（冲突 / 报错）时它跟点击
    一样是**打开全局设置**——所以宿主传的 `run` 就是指示点那个 `onClick`，这套规则不写第二遍
- `src/components/settings/SyncSettings.svelte` — 全局设置面板底部的同步区块，常规态分两段：
  **信息展示**（「目标仓库」卡片：identicon + Gist id + 上次同步时间 / 出错原因 + 本地题库数 · 本地大小 · 云端题库数）
  与**操作**（打码令牌 + 测试连接 + 修改配置、立即同步、「更多设置」里的自动同步与双向覆盖、**逐题库的冲突选择**）
  - **编辑态是纯草稿，只有「保存」会落盘**：令牌填在 `draftToken` 里，测试连接走
    `syncEngine.testConnection(draftToken)`（引擎那侧也**不写配置、不写状态**），
    取消或直接刷新页面什么都不生效。这是踩过的坑：以前「测试连接」会先
    `update({ token })` 再试，于是没点保存令牌也被换掉了。
  - **保存配置后立刻 `syncNow()`**：选新建就马上把 Gist 建出来并回填 id，
    选已有的就马上把云端拉下来。否则面板会一直停在「第一次同步时新建」。
  - **「换一条云端」只有一条路：铅笔图标（修改配置）**。它进编辑态之后会
    **自动跑一次「测试连接」**（`startEditing()` 末尾的 `if (draftValid) testConnection()`），
    成功后列出候选片段；不再有单独的「切换目标 Gists」按钮，也不再有只读令牌那种模式。
  - **「测试连接」按钮自己就是回执**（两个模式都是）：失败 → `destructive`（红）+
    一条**全局**提示写清原因；成功 → 图标换成绿色的 `IconRosetteDiscountCheckFilled`，
    **不弹提示**。区别只在「绿勾留多久」：
    - 编辑态：一直留着（`data-state="ok"`），直到改令牌 / 保存 / 取消；
    - 展示页：只亮 `VERIFIED_FLASH_MS`（2 秒）就变回云朵勾——那个按钮平时只是个入口，
      不需要一直挂着一个「已完成」的状态（`data-state="verified"` → 变回 `"ok"`）。
    两个按钮都带 `data-state`（`idle` / `ok` / `error` / `verified`）：测试靠它判断状态
    ——展示页成功时**类名不变**，只看类名是看不出来的。
  - **文案规矩（踩过很多次）**：
    - **面板里不写解释**。卡片只放结构化事实（目标是谁、上次同步何时、两边多少题库）；
      出错交给**通知**（全局 toast）+ 页头那颗红点（tooltip 里带原因）。
      把「云端那条 Gist 不见了（被删了，或令牌换了账号）。在设置里点……」这种句子
      写进面板，就是贴狗皮膏药——用户不会读，还挡住真正有用的信息。
      目标被删的表现是：那条 id **加删除线** + 旁边一个「（已被删除）」（`targetMissing`）。
    - **一句能说清就别写两句**：`status.message` 一律控制在十几个字以内，
      `describeSyncResult` 只列非零项；确认按钮的 title 也只写「再次点击以删除（不可恢复）」这种。
    - **语体是官方书面语，不是口语**：写「连接 Gitee 失败」不写「连不上 Gitee」；
      写「停手 20 秒」→「停止编辑 20 秒后自动上传」。凡是带「一下 / 别 / 搞定 / 就没了」
      的，都改成陈述句。
    - **说明抽屉可以长，UI 不行**：`SyncGuideDrawer.svelte` 是**说明书**——成段文字、
      讲清为什么，都放那儿（面板里一个字都不多写）。它按「做什么 / 配置 / 同步了什么 /
      什么时候同步 / 冲突与覆盖 / 换一条云端 / 清空配置 / 常见疑问」分节，语句连贯，
      只有配置步骤按 1、2、3 列。
  - **两种「测试连接」不是一回事**（踩过：目标被删之后用户改不了配置，钥匙锁在门里）：
    - 展示模式（不传草稿）＝ 令牌 **+ 当前目标仓库**都在不在；
    - 编辑模式（传草稿令牌）＝ **只验令牌**（`ensureTarget({ token, gistId: "" })`，走列表接口）。
      编辑态绝不能带上旧 gistId：目标被删时用户正是要换一条，否则会卡在
      「测试不通过 → 选不了新的 → 存不了」。草稿自检也不许改 `targetMissing`
      （它压根没看目标）——那两行守卫在 `testConnection` 里，别顺手合并掉。
  - **`status.lastSyncAt` ≠ `status.at`**：`at` 是「最近一次操作完成」，自检 / 对账都会写它；
    `lastSyncAt` 只在**真的同步**（`finishStatus`）时更新，卡片上的「上次同步」只认它。
    线上疑问「点一下测试连接，上次同步就跳到刚刚，是不是偷偷同步了」就是这两者混用的结果——
    自检只**读**云端（外加回填 `gistUrl`），一个字节都不写。`init()` 会先把盘上
    `quiz_app_sync_meta.lastSyncedAt` 读进来，所以重开页面也能立刻显示真实的上次同步时间。
  - **「上次同步」是相对时间**（下面这条）（`$lib/time.ts` 的 `formatRelativeTime`）：卡片里那个
    `now` 每秒走一下（`setInterval`，面板只在弹窗打开时挂载，代价可以忽略），
    hover 的 `title` 给绝对时间（`formatAbsoluteTime`）。
  - **面板底下不再有状态小字**：`题库没有改动 · 09/15 10:41` 那行连同数据量一起取消了，
    需要知道的都在「目标仓库」卡片里（`localBankCount` / `localBytes` 由
    `collectLocalState()` 一次算出来）。卡片第二行平时是「上次同步 …」，
    **出错 / 离线时换成 `status.message`**——否则报错就只剩页头那颗红点，面板上看不到原因。
    编辑态的自检结果仍然只在编辑区那个 `[data-slot="sync-check-result"]` 里，
    两条信息两个 DOM，不会互相漏。
  - **保存按钮的可用性 = `verified`**（`checkResult.ok && gists !== null`）：
    首次配置（`firstEdit`）验过之前**按钮都不出现**（那时也没有列表可挑）；
    再次编辑时按钮一直在，但验过之前是灰的，**改一下令牌立刻又变灰**（列表一起收起来）。
    自检与列表都带 `attempted` 令牌做守卫：令牌在请求飞行途中变了，这份结果直接作废。
  - **「清空配置」（在编辑态里）**：`syncEngine.clearSyncState()` +
    `syncConfigStore.clear()`——**连 `localStorage` 的键一起删**（只写一遍空值
    不够：键还在盘上，下次打开仍会读出一份「配过但都是空的」记录），并关掉总开关。
    本地题库与进度不动，Gitee 上那条 Gist 也不会被删。
  - **列表每行右边的垃圾桶**（`ConfirmActionButton` + `tabler:trash-x`，点两下才真删）
    会 `deleteGist()` 整条删掉云端片段。删掉的正好是当前在用的那条时顺手 `forgetGist()`
    断开（留着 id 只会一直报「Gist 不见了」）。**垃圾桶必须待在那行的 `<label>` 外面**：
    在 label 里点任何东西都可能顺带选中这一行，而删片段不该改「同步到哪条」。
  - **面板里的浮层必须抬 z-index**：全局设置是 `Dialog`（`Content` 与遮罩都是 `z-(--z-dialog)`），
    而 `Select.Content` / `Popover.Content` 默认是 `z-50`——直接放进面板里会**渲染在弹窗背后**，
    表现成「下拉点不开」。所以说明抽屉写的是 `class="z-(--z-drawer)"`；
    同理：Tooltip `z-(--z-tooltip)`、Toast `z-(--z-toast)`。
    **层级阶梯只在 `src/app.css` 的 `--z-*` 变量里定义一次**（`@/config/layout` 的 `Z_LAYER`
    是同一份的名字表），组件里不要再写 `z-[60]` 这种裸数字。
  - **Gist 选择器不用浮层**（`SyncSettings.svelte` 里的 `gistOption` snippet）：
    它是一条常驻的单选列表，每项两行（一行标题、一行元信息），行里是原生 `<input type="radio">`
    （方向键能在组内切换，选中/hover 的底色走 `bg-accent`，键盘焦点靠 `focus-within`）。
    行的结构是 `div[data-slot=gist-option]` **里面**才是 `<label>`（radio + 图标 + 文字），
    右边依次是选中勾和垃圾桶——垃圾桶在 label 外，见上一条。
    每行主信息是**片段 id**（等宽），第二行是更新时间；**当前在用的那条**再带上
    「云端 N 个题库」（那个数只有它是现成的）。别的条目要数题库数就得逐条拉内容——
    打开一次列表就是十几个请求，不值当，所以不显示（文件数那种低信息量的也一并去掉了）。
    之所以不用 shadcn 的 `Select`：弹层得在 `overflow-hidden` 的 Dialog 里开，
    既抢 z-index 又被祖先的 `overflow` 裁；条目还是单行 `nowrap`，一条 32 位的 id
    就把弹层撑得比面板还宽，触发器里的字也被硬切掉。没有浮层，就没有层级 / 裁剪 / 宽度这三件事。
- `scripts/gitee-probe.mjs` / `gitee-cors-probe.mjs` / `gitee-limits-probe.mjs` / `gitee-live-check.mjs` — Gitee 接口、限制与「写入是否真落盘」的探针（改接口或撞到新限制时先跑它们）
- `src/components/settings/SyncGuideDrawer.svelte` — 云同步说明抽屉（配置步骤 / 数据范围 / FAQ）。
  从设置面板里的 info 图标打开；`z-(--z-drawer)`（要盖住 Dialog 的 `z-(--z-dialog)`，
  但低于 Toast 的 `z-(--z-toast)`）
- `src/lib/components/ui/drawer/` — shadcn-svelte 的 drawer（vaul-svelte）。**手动装的**：
  registry 里的占位符 `$UTILS$` 要替换成 `$lib/utils`，否则编译不过
- `src/lib/components/AnimatedNumber.svelte` — **会滚的数字的唯一入口**（`value` / `format` / `class`）：
  `{#await preloadNumberFlow()}` + `formatNumberFallback` 的兜底写在这一处，`$lib/numberFlow.ts`
  只管拉包。进度条那三个数字与「掌握阈值」那行文案（`MemorySettings.svelte`）都用它；
  要显示会滚的数字**不要再内联抄一遍 `{#await}`**，否则数字滚动只在抄过的地方有
- 「更多设置」是个自己写的折叠区：`detailsOpen` 决定内容在不在 DOM 里，
  再交给 `transition:slide` 做进出场（试过官方 Collapsible / 原生 `<details>`，
  都没有进出场动画）。展开后**就一行**：`自动同步 [switch] ｜ 覆盖按钮 ×2`，
  自动同步的说明 Tooltip 直接挂在它的 `<Label>` 上（不再单独放一个问号按钮）。
- `src/sound/` — 音效服务（uisfx `minimal` 包）。`appSound` 是全应用**唯一**的播放器：
  首个真实手势（pointerdown / keydown / click）解锁 Web Audio，手势之前丢弃 cue 而不是排队；
  开关 / 音量从 `GlobalSettings` 同步，关闭时先 `stopAll()` 再 `setEnabled(false)`。
  `cues.ts` 是「语义事件 → cue」的**唯一映射表**，业务代码只说 `appSound.play("answer-correct")`，
  不写 cue 名、不直接 new 播放器；`settings.ts` 收口设置面板的三类交互音
  （开关 / 单选 / 数值档位），`overlay.svelte.ts` 的 `attachOverlaySound(() => open)`
  给对话框开合配音。
  **`app.ts` 是懒加载门面、`service.ts` 才是引擎**（唯一 import uisfx 的地方，见「首屏体积」）：
  业务只认识 `appSound`，引擎由 `preloadSound()` 在页面空闲时动态加载。
- `src/App.svelte` — 根组件。按 `activeBank.mode` 收窄：`quiz` 渲染 `QuizView`，`memory` 渲染 `MemoryView`（用 `{#key bank.hash}` 重建会话）。
  **当前题库由路由决定**：`provideRouter(router)` + `router.start(source)`（打开页面就对一次账，见「路由」），
  `source.subscribe` 里除了读 `activeBank` 还要 `router.syncFromSource()`（反向：仓库变了 URL 跟上）；
  `onMount(watchPageVisibility)` 把「页面在后台」也算成「不能打断」（云同步的挂起刷新靠它）
- `src/components/layout/AppShell.svelte` — 外壳（页头 / 内容区）。页头右侧那颗**云同步指示点**，
  只在云同步开着时出现，三种状态（`tone`）各自一套底色 + 光晕（主题变量）：
  | tone | 来自 `indicator` 的哪几支 | 颜色 | 可点 | 点了干什么 |
  |---|---|---|---|---|
  | `ok` | `synced` | 绿 `--success` | ✅ | 手动同步一次 |
  | `pending` | `disabled` / `busy` / `offline` / `unknown` / `pending` | 黄 `--warning` | ✅ | 手动同步一次 |
  | `danger` | `conflict` / `target-missing` / `failed` / `blocked` | 红 `--destructive` | ✅ | **打开全局设置** |
  - **颜色与文案都不在这里判断**：引擎把「为什么是这个颜色」压成一支判别联合
    （`syncEngine.indicator`，见 `sync/indicator.ts`），`toneOf` / `labelOf` 只做翻译。
    以前这里另排了一遍 `hasConflicts || failed || storageBlocked ? 红 : inSync ? 绿 : 黄`，
    与引擎里那份平行存在——改一处忘一处就会出现「红点配着『已同步』」，而且 `checking`
    那一段谁都没认领，最后被兜底说成「还没同步」。**新增同步状态时只改 `indicator.ts`。**
  - 红色 = 「需要你操心」，所以这些都算：**冲突**要在设置里选保留哪一边，**目标仓库没了**
    （Gist 被删 / 换了账号）得重新选一条，**报错**（令牌失效、限流……）也是在那儿修
    ——它们再同步一次都解决不了。**离线不算红**：那不是数据问题，联网后下一次同步自己会好，
    标红只会让人白紧张。
  - 三种 tone 都可点（`clickable = enabled && !syncing`）：**绿也点得动**——已经一致时
    主动同步一次是常见需求（想把云端改动拉下来）。不可点（正在同步）时用
    `aria-disabled` 而不是 `disabled`——后者会让原生 `title` 提示失效；同时 hover
    class 也不会加到 DOM 上。
  - **几何尺寸照搬「Spinner 之前」那一版**（`git show 8f3e809^:src/components/layout/AppShell.svelte`）：
    圆点恒为 `size-1.5`（6px）、光晕是**圆点自己的 `box-shadow`**
    （`shadow-[0_0_6px_var(--tone-color)]`，能点时 hover 加到 12px）、按钮只是
    `size-8` 的命中区域、不吃任何缩放。**改动这一块之前先把那个版本翻出来对一遍**——
    踩过的坑：把光晕挪到按钮的 `::before` 上（`size-1.5` + `blur-[3px]` 的实心圆），
    视觉直径比 `box-shadow` 大一圈，看着就是「指示灯变大了」；给按钮挂 `scale-125`
    同理。**光晕要留在圆点身上**。
  - **跑的过程中不变色，但会呼吸**：`phase === "syncing"` 本身不进 `tone` 的计算，
    而是用 `toneWhileRunning`（`$state` + `$effect`，只在没同步时更新）记住跑之前
    那个颜色，**圆点自己**（不是按钮）套 `animate-breathe`（关键帧在 `app.css`：
    1.4s 明暗 `1 → .3` + 极轻的 `scale 1 → 1.15`）。缩放幅度**故意压得很小**：
    那颗点只有 6px，`scale` 一大就不是呼吸、是「变大了」。否则从绿点一下会先闪
    一下黄再变回绿（那一瞬间的黄来自 `phase === "syncing"`，可黄的意思是
    「有没传上去的改动」），报错后重试期间也会先闪成别的颜色再回到红。
  - **颜色只有一个来源**：按钮上写一个内联变量
    `--tone-color: var(--success|--warning|--destructive)`，圆点底色与光晕都读它
    （`bg-(--tone-color)`、`shadow-[0_0_6px_var(--tone-color)]`）。以前三种状态各写一套
    `bg-success` / `shadow-[0_0_6px_var(--success)]`，加一处颜色要改三处。
    **不要**再为「更亮的同色」加第二个变量（曾经有过 `--tone-flash-color` +
    按亮 / 暗主题各配一遍 `color-mix` 比例）：提亮用 `filter: brightness()` 就够了。
  - **两种「跑完」的收尾不一样**（这是需求里明确的一条）：
    - **自动同步**（打开页面对账 / 防抖上传 / 轮询）：呼吸灯自己亮自己灭，跑完直接是
      那一色，没有额外动作，也不出声
    - **手动点击**（点圆点或 ⌘Y）：呼吸灯跑完还要**亮一下 + 跳一下**——圆点挂
      `animate-wink`（700ms `forwards`，关键帧在 `app.css`）：底色不变，
      靠 `filter: brightness(2)` 提亮、同时 `scale 1 → 1.5 → 1` 弹一下、
      光晕跟着放到 20px。成功失败**都亮**：这是「点过了」的回执，
      落点是什么颜色由那一轮的结果决定（红了就亮红）
    - **成功时再加一声轻量确认**（`appSound.play("sync-succeeded")` → uisfx 的 `reaction`，
      不是答对的 `check`，也不是「一轮学完」的 `complete`）：音效开关关着就只亮不响；
      失败 / 冲突时同样只亮不响——那会儿响确认音是说反话。指示点与 QuizView / MemoryView
      共用 `appSound`，不再自己创建播放器，也不再有「页头一份、答题区一份」的重复实例。
    - **缩放只能写在关键帧里**：动画一跑 `transform` 整条归关键帧管，同一元素上的
      `scale-*` class 会被按住不动，所以别用「加个 `scale-110` class」来实现这一跳
      （`syncIndicator.test.ts` 直接读 `app.css` 把这条钉住了），
      静止尺寸也因此仍是 `size-1.5`——放大只发生在动画中间那一帧
    - **关键帧的首末帧不要写 `filter: brightness(1)`**：cssnano 会把它压成
      `brightness()`（空参数，非法），整条声明被丢掉，动画就完全不亮——而且源码
      看着正常，只有构建产物才看得出来（真踩过）。两端省掉 `filter`，基线交给圆点
      自己的 `brightness-100` class；`syncIndicator.test.ts` 有一条用例专门钉这个
    - 判定用 `syncing` 的下降沿 + 一个一次性的 `manualSync` 标记（`onClick` 里置位）；
      「算不算成功」看下降沿那一刻的 `settledTone === "ok"`；
      清 `flashTone` 的定时器比动画**晚 60ms**，否则动画会被从半路掐断
  - 点了**不弹任何提示**：成功了它自己变绿就是反馈；报错会变红并保持，
    悬浮看标题（标题里带着错误信息和「点击重试」）。所以这个组件里不碰 toast。
  - hover 不用背景色：圆点 `group-hover:brightness-125 group-hover:size-2`
    （`group` 挂在按钮上）+ 光晕从 6px 加到 12px；正在同步（不可点）时这些 class 不加上去。
  - 命中区域（`size-8`，正好填满页头那格 2rem）和圆点（`size-1.5`）是分开的两个尺寸：
    点起来够大，看着仍是小圆点。
  - 颜色取自 `toneOf(syncEngine.indicator)`（见「云同步」章节），不是「打开页面那一刻的快照」
  - **⌘Y（Ctrl+Y）就是「点一下这颗点」**（`sync/shortcut.ts`）：动作与点击共用同一个 `onClick`，
    所以红点同样是去设置；云同步关着时它跟着指示点一起消失（⌘Y 完全不碰，留给浏览器）。
    悬浮标题 / `aria-label` 里也带上这个键（只在真的按得动、即 `clickable` 时挂）
- `src/components/quiz/QuizView.svelte` — **装配层**：只决定「哪几块放进 `ViewShell` 的哪个槽」。
  业务全在 `QuizSession`；版面全在 `ViewShell`；题型相关的内容拆成
  `QuestionMeta`（固定顶栏）/ `QuestionBody`（滚动区）/ `QuestionActions`（固定底栏）
- `src/components/layout/` — 两个模式共用的外壳（**记忆模式不要再抄一份**）
  - `ViewShell.svelte`：**唯一的版面实现**——`header` / `actions` / `progress` 三块固定、
    `children` 是唯一滚动区、`aside` 是活动池（宽版面并排一列；窄版面由 `QuizView`
    换成底部抽屉，外壳不渲染它）、`left` / `right` 是工具栏。
    版面模型、为什么「放得下居中、放不下贴边」不需要量高度、池子为什么必须靠右钉住、
    遮罩为什么是常量高度——全在「版面（`ViewShell`）」一节
  - `ToolbarIconButton.svelte`：工具栏上的圆图标按钮。传 `shortcut="toggleSettings"` 就会
    自动带上 `<Kbd>` 提示——**提示文案来自 `@/config` 的快捷键注册表**，不会两边写得不一样
  - `AppShell.svelte`：更外层（页头 / 内容区）。页头的滚轮转发认的是
    `[data-main-scroll-viewport="true"]`，这个属性由 `ViewShell` 打在滚动容器上
- `src/components/shared/SwapFade.svelte` + `src/lib/transitions/swap.ts` — **「换一屏」的唯一实现**
  （换题 / 换题库 / 记忆模式进出学习·复习）。时长只有 `SWAP_MS` 一个值；`css` 里只能写可动画属性，
  退场层的定位必须写内联样式——原因见「动效（过渡 / 缓动）」一节
- `src/components/settings/` 里两个模式共用的三块
  - `ImportProgressDialog.svelte`：导入进度的二次确认（覆盖全部进度且不可撤销）。
    两个 session 各自持有一个 `importConfirmText`，弹窗与文案共用这一份
  - `ShortcutHelp.svelte`：设置面板底部的快捷键表。**应用级那部分直接由注册表渲染**
    （按键、说明、分发同源），题目级那部分由调用方以 `answerRows` 传入
  - `BankNameSetting.svelte` / `QuestionOrder.svelte` / `QuestionFilters.svelte`：按库设置里
    两边同构的行与控件
- `src/components/memory/` — 记忆模式 UI（全部复用刷题模式的组件与样式）
  - `MemoryView.svelte`：**装配层**，版面与 `QuizView` 完全同构（同一个 `ViewShell`、同一套工具栏按钮、
    同一个导入确认弹窗）。三块固定内容：`MemoryRoundActions` + `MemoryQuestionMeta`（顶栏）、
    `MemoryQuestionActions`（底栏）、`MemoryProgressBar`（进度条）；滚动区里只有
    `MemoryQuestionBody` 与首页 `MemoryHome` 二选一，**且只有这一层进 `SwapFade`**。
    另有四个 effect：两个给云同步的刷新让路（`answering` / `overlayOpen`），两个把子路径与会话对上
    （`会话 → URL`、`URL → 会话`）。**那对路由 effect 的顺序与判据见「记忆模式」一节的「子路径」**——
    写错就会出现「刷新之后又回到首页」
  - `MemoryQuestionMeta` / `MemoryQuestionBody` / `MemoryQuestionActions` / `MemoryRoundActions`：
    分别对应顶栏（题号 + 掌握指示）、滚动区（题干 + 答案卡）、底栏（知道 / 模糊 / 忘记）、
    本轮操作（退出 / 结束本轮）。拆开的理由与刷题模式那三个一样：以前 `MemoryQuestionArea`
    把版面、交互、动效写在一个文件里，换版面时两个模式各改一遍
  - `MemoryHome.svelte`：首页，两个入口 + 一排卡片。那排卡片**就是总览那一排**
    （`components/overview/MemoryOverviewCards.svelte`，连热力图一起；首页也传 `onJump`，
    点了由 `MemoryView` 打开总览并跳到那张卡，同时把 `overviewOpenedByJump` 置位——
    总览不再补一声开窗音），外面套 `OverviewRail` 所以窄屏也能横向滚；每种状态各配水印图标
  - 总览对话框**已迁出**：`src/components/overview/MemoryOverview.svelte`（两个模式共用同一套外壳，见「总览窗口」一节）
  - `MemoryMasteryButton.svelte`：卡片右侧那句状态文字，**它同时是「标熟」按钮**（点两下确认，
    形态照刷题模式的 `StreakIndicator`）。只出现在总览里——答题区不给记忆模式掌握入口
  - `MemoryProgressBar.svelte`：**只是 `ProgressBar` 的适配器**（把「本轮已完成 / 总数」映射成
    stats），数字滚动动画、完成时的庆祝高亮、细条样式全部来自那一份实现
  - `src/components/settings/MemorySettings.svelte`：设置面板，与 `Settings.svelte` 同构（`Input` / `Switch` / `Separator` / `ConfirmActionButton` / 复用 `QuestionOrder`），掌握阈值用 `$lib/components/ui/slider`，最底部是共用那份快捷键说明
    - 掌握阈值是**离散档位**：`onValueChange` 先 `Math.round` 再与当前档比较，只有真的换档才响；
      音高随档位升高（3→10 = 0→7 个半音），拖动中同一档反复发值不会再响
- `src/quiz/session/` — 答题流状态层（Pinia 等价物，纯 Svelte 5 runes）
  - `ProgressSessionBase.svelte.ts`：**两个模式共用的会话外壳**（`exportProgress` / `startImport` / `commitImport` /
    `copyQuestion` 的剪贴板出口 / `toggleSound` / `toggleAutoNext` / 复制状态计时器）。子类只回答四个问题：
    `sessionHash` / `sessionQuestions` / `sessionState` / `applyImportedState`。
    **凡是两个模式一模一样的行为都加在这里**，不要再往两个 Session 里各抄一份（记忆模式曾因此漏过 ⌘N / ⌘S）
  - `QuizSession.svelte.ts`：持有 reactive state，继承上面那个基类；`globalSettings` 是**指向共享 store 的 getter**（不自己持有副本）。屏上状态机在 `quizFlow.ts`（`empty` / `asking` / `judged` / `preview`），**跨刷新的那一份在 `StoredState.quizSession`**（见「刷题模式的屏上会话」）
  - `quizFlow.ts`：刷题模式的状态机（纯函数，只活在内存里）；`quizSession.ts`：跨刷新的那条记录（纯函数，**只落盘、不同步**）
  - `types.ts`：两个 session 共享的类型（复制题目相关、`KeyboardUiActions`）。
    **不要**再从 `QuizSession.svelte.ts` 里 import 类型——记忆模式并不依赖刷题会话
- 设置面板分两处（入口与图标都不同，避免混淆）：
  - `src/components/settings/Settings.svelte` — **当前题库设置**（刷题模式），答题界面底部工具栏左侧的齿轮图标；只有按库设置 + 进度备份/重置
  - `src/components/settings/MemorySettings.svelte` — **记忆模式设置**，记忆界面底部的齿轮图标（与刷题模式工具栏同位置）；每轮学习数 / 顺序 / N / M + 让题库名 + 快捷键说明 + 重置记忆进度
  - `src/components/settings/GlobalSettings.svelte` — **全局设置**，侧边栏左下角滑块图标（`IconAdjustments`）；直接读写 `globalSettingsStore`，不依赖 QuizSession
    - 音效开关是主项，**音量只在音效打开时出现**（`mt-1.5` 的子项；关掉时整行不渲染，与其他项恢复统一间距）
    - 音量滑杆按**每一档**落盘并试听（`volume-changed`，45ms 冷却 + `restart`），不是松手才响；这是「所见即所听」的刻意选择，别改回 commit-only
    - 设置里的 switch / 单选 / 数值档位分别走 `playSettingToggle` / `playSettingChoice` / `playSettingStep`
      （`src/sound/settings.ts`）；普通按钮不要用这三声，它们有自己的结果音
- `src/components/layout/Sidebar.svelte` — 题库列表 + 导入（文件选择 / 剪贴板 / 拖入文件）/ 导出 / 重命名 / 删除 / 排序 / 复制 Prompt（子菜单：生成刷题题库 / 生成记忆题库） + 左下角全局设置入口（开关走 `globalSettingsDialog`，收成图标栏时 tooltip 里带 ⌘⇧I 提示；那个快捷键的窗口监听也挂在这个组件的 `<svelte:window>` 上）
  - 有未裁决的**冲突**或同步**报错**时，「全局设置」图标右上角点一个**红点**（`bg-destructive`，与页头指示点
    同一个颜色语义），悬浮提示写明是什么问题；点那个按钮本来就是打开全局设置，正好对上。
    总开关关掉时一律不显示（引擎也会把状态清空），与其他地方口径一致
  - **导出降级**：`BankStore.exportBank` 里进度编码失败（例如盘上留着题库已不存在的进度 id）时不再整体失败——题目照常导出、`state` 留空，并带一个 `warning` 交给 UI 说明（`BankExportFile.warning` → `BankExportResult.warning` → 侧栏用现有的提示对话框展示）
  - 拖入文件导入挂在 window 级 drag/drop 上（`ondragenter` / `ondragover` / `ondragleave` / `ondrop`），拖到应用任意位置即可；与文件选择共用 `importFiles()`，只处理 `dataTransfer.types` 含 `Files` 的拖拽，并且必须 `preventDefault` 避免浏览器直接打开文件
  - **不做按文件类型的拦截**：浏览器在 `dragenter` / `dragover` 阶段不暴露被拖文件的名称（`dataTransfer.files` 为空），无法可靠判断是不是 JSON，所以拖拽提示与导入流程对任何文件都一视同仁；文件类型校验发生在解析层（`parseBankFile`）

### 状态模型

- `GeneralConfig`（`quiz_app_general`）
  - `activeBank: string | null`
  - `defaultSettings: BankSettings` — 新题库的按库设置模板
  - `library: BankSummary[]` — 题库索引（含 `mode`）
  - `globalSettings: GlobalSettings` — `{ soundEnabled, soundVolume, autoSubmitOnSelection, autoNextOnCorrect }`
- `BankSettings`（按题库，刷题模式）— `{ activePoolSize, correctStreakToMaster, correctStreakAfterMistake, selectionMode, notifyNewQuestionInPool }`
- `StoredState`（按题库）— `masteredIds` / `masteredMistakes` / `activePool` / `currentRound` / `filterType` / `settings` / `ui` / `memory?`。
  顶层的 `round` 已经是**历史字段**：读盘时由 `normalizeStoredLearningSession` 一次性搬进 `memory.sessions.learning`，写盘不再产出
- `RuntimeState = StoredState & { pendingIds }`，`pendingIds` 不入存

掌握门槛（刷题模式）：从未答错 → `correctStreakToMaster`（默认 3）；曾错过 → `correctStreakAfterMistake`（默认 4）。`src/config/algorithm.ts` 定默认，按库设置覆盖。

**题目阶段只有一份判据**：`stageOf(state, id)`（`src/store.ts`）回答 `mastered` / `active` / `pending` / `absent`。三份集合本身没变（`masteredIds` / `activePool` 落盘，`pendingIds` 由 `computePendingIds` 按当前筛选算出、不入存），但**不要**再在各处自己写 `masteredIds.includes(...)` 那一套——加阶段 / 改语义时只有这一处要跟。

**重置会传播**：`StoredState.resetRev`（`nextRev` 盖的戳）。`masteredIds` 是 highWaterSet（只涨不落），没有它一次重置会被另一台设备的旧值原样复活。合并时戳大的那一侧整段赢：它的 `masteredIds` / `masteredMistakes` 作基，另一侧只贡献 `rev > resetRev` 的池子条目。代价（有意接受）：重置后在**另一台**设备上新掌握的题会被这次覆盖丢掉（`masteredIds` 没有逐条时间戳）。**重置与导入都盖戳**（`resetStoredState` / `MemorySession.reset` / 两个 `applyImportedState`）。

**新增 `StoredState` 字段要同时看四处**：`persistedState`（`store.ts`，落盘白名单）、`toStoredStateLike`（`features/quiz/settings.ts`，设置变更后的重建）、`rebuildRuntimeState` / `rebuildRuntimeStateForFilterChange`（`features/quiz/runtime.ts`，切筛选 / 导入）、以及同步登记表。`resetRev` 漏在任何一处都会让重置失效（旧进度又被并集回来）；`quizSession` 有意**不**进 `rebuildRuntimeState`（导入后应该重新开始），但必须进 `toStoredStateLike`（调一下连对门槛不该换一道题）。

### 刷题模式的「屏上会话」（`StoredState.quizSession`）

刷题模式没有「轮」的概念（池子是连续流），所以只有一条记录：**屏上停在哪一道、答到哪一步**。

- `QuizSessionState = { currentId, phase: "asking" | "judged", correct?, selectedAnswers, blankAnswerInputs, optionOrder, lastAskedId?, rev }`，纯函数在 `src/quiz/session/quizSession.ts`
- `initialize()` 先试 `restoreQuizSession()`：这道题还在 `activePool` 里就恢复（题干页 / 答案页）；否则正常出题。`fillActivePool` 在恢复**之前**跑，所以「刚被补回池子的题」也会恢复——它确实在池子里
- 选项顺序（`optionOrder`）必须原样还原：答案页要标「你选了哪个」，顺序变了等于换了一道题。题库改过（数量对不上 / 下标越界）就重新打乱
- 判分页可以恢复（对错 + 作答），但**判分前快照不落盘**（它是一整份 `RuntimeState`），所以恢复之后「视作正确」不可用：`canTreatAsCorrect` 为 `false`，`QuestionActions` 不渲染那个按钮（不是点了没反应）
- **设备本地**（`DEVICE_LOCAL_BANK_FIELDS`）：它是「我在哪」，和 `activeBank` / `ui` 同族。
  不跨设备，也不参与 `progressHash`——否则换一道题就被判成「这个题库变了」，
  每轮白传一次分片、还会把正在做题的人弹一次「云端有更新」。写回时 `attachDeviceLocal` 贴回本机那份
- **不进进度备份**（`exportProgress` 只装长期进度）；`buildRuntimeState` 会丢掉指向已删除题目的记录
- `advanceQuestionFlow()` 进入「新题预告」时清掉记录——那是展示，不是「停在某道题等作答」

记忆模式的状态段：

- `StoredState.memory?: MemoryStoredState` — `{ progress, settings, sessions?, learnedDay? }`。只有记忆模式题库有这段；刷题模式题库保持 `undefined`（`normalizeMemoryState` 不会凭空造空段）
- `MemoryProgressMap = Record<string, MemoryProgress>`，按题目 `id` 索引；**没有条目 = 未学习**
- `MemoryProgress = { state: "learning" | "reviewing" | "mastered", level, streak, nextDue, lapses, rev }`
  - `level`：掌握阶梯，从 1 开始；尚未进入阶梯（学习中 / 本轮还在连对）时为 0
  - `streak`：**只有学习模式的轮内连对**。复习轮的连对存在 `sessions.review.streaks`（按天作废），不再借用这个字段
  - `nextDue`：下次复习到期**日期**的锚点（本地当天 0 点的毫秒时间戳）；非复习中为 0。「今天」按凌晨 5 点换日，判断到期用 `isDue()`，见「日期与『今天』」
  - `lapses`：累计答错次数（**只有「忘记 / 记错了」算**，`模糊` 不算答错），仅用于统计；毕业进入复习时不清零
- `masteredIds` 在记忆模式里只是 `progress[].state === "mastered"` 的投影（导出文件名会数它）：`MemorySession.withSyncedMasteredIds()` 在载入 / 导入时同步一次，不要把它当成第二份真相
- `StoredState.memory.learnedDay?: DayKey` — 最近一次「学完一轮」发生在哪个学习日（`YYYYMMDD`）。首页据此把学习入口降一档颜色（今天学过一轮 → 白底按钮但仍可点）；跨过凌晨 5 点自然失效
- `MemorySessionsState = { learning?, review? }`（`StoredState.memory.sessions`）— **两份「当日 / 本轮」会话**，模型在 `src/features/memory/session.ts`。没有进行中的会话时整个字段不存在
  - `MemoryLearningSession = { id, day, round, queue, currentId, answered, rev }`。`round` 就是原来的 `{ goal, cardIds, masteredIds }`；`id` 标识「是不是同一轮」，`rev` 用于合并裁决
  - `MemoryReviewSession = { day, queue, currentId, answered, doneIds, touchedIds, targets, failed, streaks, rev }`。`day` 是 `DayKey`；`doneIds` = 今天**过关**的卡（进度条分子，也是墓碑），`touchedIds` = 今天**答过**的卡（含忘记 / 模糊），`targets` = 本轮还要连对几次，`streaks` = 本轮已连对几次。`queue` **只是「上次排的顺序 / 停在哪张」**，不是「今天要复习哪些卡」——那个由 `reviewQueueToday()` 在开轮时算
  - 两者都**可同步**（`memory.sessions` 已登记进 `SYNCED_BANK_FIELDS`），换设备能接着 3 / 5；合并规则见 `mergeSessionsWithBase`
  - **不进进度备份**：它们是「今天 / 本轮」的短周期状态（`exportProgress` 只装长期进度）
  - 读盘时按题库现有 id **收敛**（`store.ts` 的 `cleanMemoryState`）：`progress` 与
    `sessions` 里指向已删题目 / 已改 id 的条目一起剔掉，否则队列里永远走不完那几张。
    旧的 `memory.retry` / `memory.review` 必须**显式 `delete`**——用 `{ ...memory }`
    会把它们原样带下去，于是「删了一道题」之后那道题的待办仍挂在盘上，同步一次还可能
    被旧快照复活
- `MemoryBankSettings`（按题库，记忆模式）— `{ graduateLevel: 7, roundTarget: 5, lockRoundPool: false }`（掌握阶梯阈值 M / 一轮要掌握几题 / **每轮限定题数**），由 `sanitizeMemorySettings` 净化（`lockRoundPool` 只认真正的 `true`）
  - 连对次数 / 顺序**不重复存**，直接复用刷题模式的 `BankSettings`（`correctStreakToMaster` / `selectionMode`）；UI 在同一个面板里，但落的是同一个 `settings` 对象
  - 记忆模式**不用** `BankSettings.activePoolSize`：池子容量与本轮目标共用 `roundTarget`（见「两条流」）

### 日期与「今天」（`src/features/memory/day.ts`）

两套时间，分工明确：

- `DayKey`（`YYYYMMDD` 整数）回答「这是哪一天」：`sessions.*.day`、`learnedDay`。它只由本地日历决定，跟时区偏移无关，比较大小就是比较日期
- `nextDue`（本地 0 点毫秒戳）回答「什么时候到期」：`isDue()` / `addDays()` 用

`dayKeyOf(t)` 先拨回 5 小时再取日历日 —— **凌晨 5 点换日**：凌晨 3 点算前一天。`normalizeDayKey()` 认两种来源：新 `YYYYMMDD`，以及旧版「学习日 0 点毫秒戳」（按 `calendarKeyOf` 取日历日，**不能再减 5 小时**，否则日期整体前移一天）。
页面跨 5 点要自动刷新：`MemorySession` 的 `now` getter 订阅 `clockTick`，由 `MemoryView` 的 interval 每分钟 +1（调试偏移也走同一条路）。

### 存储键布局

```
quiz_app_general              { activeBank, defaultSettings, library, globalSettings }
quiz_app_questions_<hash>     某份题库的题目数组 JSON（canonical，minified）
quiz_app_state_<hash>         某份题库的 StoredState
quiz_app_sync_config          { enabled, token, gistId, gistUrl, autoSync }（Gitee 令牌 + 同步用的 Gist，不上传）
quiz_app_sync_meta            { lastSyncedAt, bootstrapped, rows, generalBaseline }（同步元数据，不上传）
                               rows 的键：`bank:<hash>`（逐题库）+ 老格式的 `banks-N.json`（迁移兜底）
quiz_app_sync_mtime:<key>     某个可同步键最后一次本地改动的时间戳（不上传）
```

同一个 `quiz_app_state_<hash>` 键同时承载两种模式的数据：刷题字段在顶层，记忆模式的进度与设置在 `memory` 段（`state.memory`）。记忆进度**不做** run-length / 位图编码，每道有进度的题逐条存一个 `MemoryProgress`。

旧版把配置拆成 `quiz_app_library` / `quiz_app_active_bank` / `quiz_app_default_settings`；
`loadGeneralConfig()` 在首次加载时会一次性迁移到 `quiz_app_general` 并删除旧键（见 `src/config/storage.ts` 的 `LEGACY_STORAGE_KEY_*`）。

### 云同步（Gitee Gist）

详见 [`docs/cloud-sync-setup.md`](./docs/cloud-sync-setup.md)。
**合并规矩的唯一真相是 [`docs/sync-redesign.md`](./docs/sync-redesign.md)**，
重构的来龙去脉与验证情况见 [`docs/sync-refactor-report.md`](./docs/sync-refactor-report.md)。

```
浏览器 ──► gitee.com/api/v5/gists
    └── Authorization: Bearer <私人令牌>
```

**不需要任何服务器**：实测 Gitee 返回 `access-control-allow-origin: *`、预检放行
`authorization`，且 `Authorization: Bearer` 对读写都有效，所以浏览器直连即可，
令牌不进 URL、不经过第三方。曾经为 Supabase 写过一层 Vercel 中转，现在已删除。

- **一条 Gist、固定 10 个文件**：`_general.json` + `banks-0.json` … `banks-8.json`。
  **新设备必须能选到已有那条**：没有本地记的 Gist ID 时，绝不能闷头新建 ——
  否则「同一个令牌在别处同步」永远拿不到数据（这是线上踩过的坑）。
  所以编辑态点「测试连接」会 `listGists()` 列出账号里的片段让用户挑。
  识别判据是 `looksLikeSyncGist`：描述 === `quiz-app sync` **且**含 `_general.json`
  （只看描述会被手改描述骗过，只看文件名会撞上别人的同名文件）。
  实测列表接口会返回 `description` 与 `files` 的文件名，够用。
  **Gitee 一条 Gist 最多 10 个文件**（实测：10 个成功、11 个报「文件不能超过 10 个」），
  所以按 hash 把题库归到 9 个分片里（`shardIndexOf`），文件数恒定不超限。
  分片让「上传时同片题库一起传」，但**冲突检测仍是逐题库的**（比内容哈希），
  同片题库不会互相误判。`tests/syncShards.test.ts` 把「文件数永不超 10」钉住了。
- **每个文件是压缩的**：`payload.ts` 的 `encodePayload` / `decodePayload`，
  `deflateRaw` + base64url 包一层 `{v, d}`。实测 200 张卡 44.2 KB → 5.6 KB。
  **不要**用字典树之类的方式再压缩：实测只省 13.6% raw，deflate 之后归零
  （deflate 本来就是靠引用前面出现过的字符串工作的）。
- **同步单元是「题库」，不是「文件」**（`decision.ts` + `merge.ts`，纯函数，重点测试对象）。
  分片只是容器：合并 / 冲突 / 删除都按题库逐条判定。
  **判据只有内容，不看时钟**（旧版这里写的是「本地 mtime vs `syncedAt`」+「云端
  `contentHash`」两个信号，那正是单设备被回写的根源，已经删掉）：
  - 题目是不是同一份 → `contentHash`（只含 `{mode, questions}`）
  - 进度是不是一样 / 谁是谁的超集 → `progressHash` + 三方比较，见下面
    `planProgressMerge` 那条
  - 上次同步时它长什么样 → `SyncRowMeta.snapshot`（三方参照）与 `contentHash`
  `localAt` / `syncedAt` 现在**只用于展示**，不参与方向判定。
  用内容哈希而不是 `updated_at`，是因为 Gitee 的时间戳只在 Gist 级别：改了题库 A，
  整个 Gist 时间就变，题库 B 不该被误判成冲突。内容哈希 = `bankContentHash`，
  只覆盖 `{mode, questions}`，**不含题库名**（名字在 general 的题库列表里，
  算进去会让「改个名」变成「题库内容变了」），**也不含进度**——见下一条。
- **进度不参与冲突判定，按卡自动合并**（`progressMerge.ts`）：
  从前 `state`（全部进度 + 设置）也算进内容哈希，于是「你在两台设备上先后做了同一份
  题库」和「两边把题目改得不一样了」在判定里长得一模一样：报冲突 → 用户在「保留本地 /
  保留云端」里二选一 → 怎么选都要丢掉另一边的进度（线上反馈「总是莫名其妙冲突」的根因）。
  现在：题目一样就走合并。**规矩的完整说明在 [`docs/sync-redesign.md`](./docs/sync-redesign.md)**，
  代码在 `src/features/sync/model/`（`card.ts` 卡片全序、`policy.ts` 字段归属表、
  `merge.ts` 三方合并）。要点：
  - 每张卡带一个**修订戳** `MemoryProgress.rev`（`src/lib/rev.ts`），
    合并时**取整条更"新"的那份**（全序：已掌握 → rev → nextDue → level → 档位 →
    规范化 JSON）。**必须取整条**：`level` 与 `nextDue` 是耦合的，只取其中一个
    就会让"档位来自云端、到期日却是云端那条过期的"错配。
  - **不要用"档位高低"当"谁更晚"的替身**（踩过三次）：`level` 既不是时钟，
    也不单调（答「忘记」会把它降下来），而复习时答「模糊 / 忘记」正是**故意往下退**。
    按档位挑会让云端那份旧的高档位赢，**连同它旧的 `nextDue` 一起拿回来** →
    刚复习完的卡立刻又变回「待复习」，每同步一次复发一次。
  - `mergeCard` 必须满足**交换律 / 结合律 / 幂等**（`tests/syncMergeAlgebra.test.ts`
    用随机卡片两两组合钉住）。违反它就会出现"A 算出 X、B 算出 Y"的隐形 bug。
    注意排序兜底键**要排除 `lapses`**（它选完赢家再取大），否则结合律会破。
  - 已掌握是**终态**（排在比较的第一位），`lapses` 取两边最大值。
  **「一样」的判据必须与键序无关**：`model/same.ts` 的 `same()` 走 `canonicalJson`
  （递归排序键名），不要用 `JSON.stringify` 比——本地那份是内存对象、云端那份是
  解码出来的 JSON 文本，键序天然可能不同。用 stringify 比的话，
  「其实一模一样」会被判成「变了」：多写一次盘、多传一次分片，还会报成一次
  「合并进度」；更糟的是 `pickScalar` 里本地只是键序不同却被当成「改过」，
  落到「两边都改过 → 取规范化 JSON 较大的那份」那条分支就会**丢掉云端真正的改动**。
- **`state` 的 `null` 与「缺字段」是同一件事**（`hasNoState` / `hasState`）：
  `bankProgressHash` 用 `state ?? null` 归一（两者哈希相同）、`progressMerge.stateOf`
  用 `asRecord`（`null` → `undefined`）——判定这里也必须一起归一，别只判 `=== undefined`
  （`BankView.hasState` 用的是 `state != null`）。
  它真的会出现：`writeBankLocally` 拉取云端那份 `state: null` 时若只判 `undefined`，
  会把 `null` 原样 `JSON.stringify` 成字符串 `"null"` 写进 localStorage，再收集起来
  就成了一份「有进度」的空壳。后果是「本地没进度、云端有进度」被读成「本地有进度」，
  走 `upload` 把云端那份真进度**覆盖成空**（数据丢失）。
  归一的位置一共四层，缺一层就会漏：收集本地（`collectLocalState`）、解云端分片
  （`buildRemoteState`）、判定（`decideBankSync`）、写回（`writeBankLocally`）。
- **`SyncRowMeta` 的四个字段各管一件事**（往它加字段时**同时改 `storage.ts` 的
  `normalizeRowMeta`**，否则写进去读不回来——这个坑真踩过）：
  `remoteHash` = 完整哈希（有没有没推上去的东西，`computePendingChanges` 用）、
  `contentHash` = 只含题目（判定"云端有没有改过内容"用）、`syncedAt` = 本机记账时间
  （**不再用于判方向**：方向只由内容决定）、`snapshot` = 进度合并的三方参照、
  `mode` = 拉取时保住题库模式
  （`collectLocalState` 是从库列表取 `mode` 的，库列表还没有这个题库时会按 `quiz`
  算内容哈希，同一份题库于是在两边算出两个哈希）。
- **一个题库这一轮做什么，只有一支判别联合**（`decision.ts` 的 `decideBankSync`
  → `types.ts` 的 `BankSyncKind`）：

  | kind | 含义 | 会不会写本地 |
  |---|---|---|
  | `in-sync` | 两边内容 + 进度都一致 | 否 |
  | `upload` | 本地是云端的超集 | **否**（只上传） |
  | `download` | 云端是本地的超集 | 是（用云端覆盖） |
  | `reconcile` | 两边各有一份对方没有的 | 是（写合并结果 + 上传） |
  | `conflict` | 题目分叉且两边都改过 / 没有可信基准 | 否 |
  | `remove-local` | 云端删了它 | 是（删本地） |
  | `remove-remote` | 本机删了它 | 否（删云端） |

  **判据只有内容**：两边的 `contentHash`（题目 + 模式）、`progressHash`、上次同步的
  `snapshot` / `contentHash`。`localAt`（mtime）只用于展示，**不参与判定**。
  旧版先按 `mtime > syncedAt` 猜 `verdict`、再用内容改判、最后还可能被
  `buildSyncPlan` 改一次——三个地方都能"决定"，于是单设备也会被判成 pull、
  把云端写回本地。现在没有 `verdict`，也没有 `upload` 布尔：要不要上传由
  `actionUploads(kind)` 推出来，要不要写本地由 `actionWritesLocal(kind)` 推出来。
  **判定结果不许再被调用方改写**。
- **「超集」是三方比较算出来的，不是靠大小猜的**（`progressMerge.ts` 的
  `planProgressMerge`）：把「只有本地」「只有云端」各自跟自己合一遍当基线，再看
  真合并结果 `merge(base, local, remote)` 落在哪边——
  `== 只有本地` → 云端没给出新东西（`upload`，本地只读）；
  `== 只有云端` → 本地没给出新东西（`download`）；
  两边都不是 → 各有一份对方没有的（`reconcile`）。
  拿「跟自己合」当基线是为了抵消 `mergeBankState` 补齐缺省字段（`settings: {}`、
  `masteredIds: []`）的影响，否则「其实没从云端取到东西」会被误报成一次合并，
  用户只在一台设备上做过题却看到「合并进度 1」。
  **这条依赖一个不变量**：合并算子对「只有一侧有」与「两侧都有」必须产出同一种
  形状，见下面「合并结果必须与这份数据出现在几侧无关」。
- **本地默认只读**：`upload` 那一支在 `execute` 里**什么都不做**——不重写状态、
  不清 mtime、不动池子。这是"我在同一台设备上做题，云端不该反过来覆盖我"的
  结构性保证：上传成功后本地与云端内容相等，下一轮必然落在 `in-sync`。
  只有 `download` / `reconcile` / `remove-local` 会写本机的题库存储。
- **只有两种情况会打断用户**（`SyncPromptState`，弹窗是 `SyncPromptDialog`，
  冲突列表 `SyncConflictPanel` 由它和设置面板共用）：
  - `conflict`：题目分叉、两边都改过（或没有可信基准）→ 选保留哪一边；
  - `remote-write`：云端要写本地，但 `activeWork.isBusy(hash)`（屏上正在做这个题库）
    → 先问"现在更新 / 稍后"。
  云端更新而用户没在做 → **直接落地，不弹**；本地是超集 → 只上传，不弹。
  「稍后」只在"还在做这个题库"期间生效（`dismissedWrites`），离开后下一次同步
  静默落地；同一批冲突关掉弹窗后也不重复弹（`dismissedConflictSignature`）。
  **等用户点的那一轮要显式收尾**：被问到的题库记进 `outcome.awaiting`
  （`SyncStatus.phase = "awaiting"`，指示点是黄的、**不显示「已同步」**），
  这一轮不算完成；用户点「现在更新」→ `acceptRemoteWrite()` 记进 `approvedWrites`
  再跑一轮，`execute` 跳过 `busyWrites` 里被批准的那些。
  `approvedWrites` 只对当前这一轮有效（`finally` 里清空，否则等于替用户把以后
  每次覆盖都预先答应了）；所以 `resolveConflicts` 若赶上有一轮在跑，必须**先
  `await` 它结束再记**——提前记会被那轮的 `finally` 顺手抹掉，表现成「点了保留
  云端却什么都没发生」（线上踩过）。
- **`activeWork` 是唯一回答"用户正在做哪个题库"的地方**（`sync/activeWork.svelte.ts`）：
  视图挂载时 `enter(hash)`、`currentQuestion` 变化时 `setBusy(hash, …)`、卸载时清理。
  **不要**再从落盘状态里猜（`quizSession` 存在只说明"上次停在这道题"），也不要
  再造一套 `userActivity` 式的多布尔单例。
- **设备本地的字段不参与同步，也不能被同步擦掉**（`model/policy.ts` 的
  `DEVICE_LOCAL_BANK_FIELDS`）：只剩 `ui` / `filterType`（纯视图：面板开合、题型筛选）；
  general 那侧的 `activeBank` 同理（`DEVICE_LOCAL_GENERAL_FIELDS`——「当前打开哪个题库」
  是设备本地导航，URL 才是第二真相，传过去会让另一台设备启动时被动跳到你在手机上开的题库）。
  会话（`memory.sessions`）与刷题池（`activePool`）都**可同步**，各自有确定的合并规则
  （`mergeSessionsWithBase` / `mergeActivePool`），不再靠 `local ?? remote`
  （那种写法**违反交换律**）。两条边界都要顾：
  **收集本地与解云端都要剥**（只剥一边会让进度哈希永远对不上 → "永远待同步"，
  而且老快照会把别的设备的界面状态灌回本地），写回本地统一走引擎的
  `applyRemoteState`（唯一落盘入口），它用 `attachDeviceLocal` 贴回**本机那份**。
- **修订戳是逻辑计数，不是墙上时钟**（`src/lib/rev.ts`）：
  `nextRev(previous) = previous + 1`，从 `REV_COUNTER_EPOCH + 1`（4e12+1）起算，
  保证任何新写入都晚于旧版存下的毫秒时间戳，不需要迁移。以前是
  `max(Date.now(), previous + 1)`——手机的表快几秒，它写出的每个戳就永远更大，
  电脑每次同步都算"云端更新"。戳表达的是**因果顺序**，不是"几点几分"。
- **合并算子的具体规矩**（归属表在 `model/policy.ts` 文件头，实现在 `merge.ts`）：
  - `activePool` 按 id 合，**逐字段**：`consecutiveCorrect` 先比 `rev`（大的那侧赢），
    `rev` 相等时看 `hasEverMistaken`（答错的那侧一定更新，它会把连对清零），
    双方都答错过取 `min`、都没答错过取 `max`；`hasEverMistaken` / `hasBeenShown` 取 OR，
    `lastSelectedRound` 取 max。**不能拿 `lastSelectedRound` 当排序依据**——它是本地计数器，跨设备不可比
  - `memory.sessions`：**先按基准裁决「谁改过」，再决定要不要合**（`mergeSessionsWithBase`
    → `mergeLearningSession` / `mergeReviewSession`，内部统一走 `resolveSide`）：
    云端那份 == 基准 → 云端没动，合并结果就是本地那份；本地 == 基准 → 用云端；
    两边都相对基准改过（真并发）或没有基准 → 才逐字段合。
    **这一步不能省**：`targets`（答对一次 -1）/ `streaks`（答错清零）/ `queue`（过关后收缩）
    都是**会变小**的量，逐字段「取大 / 并集」等于假设它们只涨不落，于是「本地在推进、
    云端还是上次同步的旧快照」会被算成"两边各有一份" ⇒ `reconcile` ⇒ 复习中途弹
    「云端也有新进度」并把旧 `targets` 写回本地（要求反而变多）。
    真并发时：同一天集合类（`doneIds` / `touchedIds` / `failed`）取并集，
    `targets` / `streaks` **整组取 `rev` 较大那侧**（它们是"现在还差几次"，不是计数器）；
    不同天则**新的一天全赢**（计数 + 队列都只认新的那天）。队列只是「上次排的顺序」，
    旧那天的队列里会留着已经推到未来的卡，并进来只会让一份计划越滚越大。
    `doneIds` 是墓碑，旧 `targets` 复活不了已过关的卡。
    学习轮那边：同一 `learning.id` 并 `masteredIds` / `cardIds`、队列 = 并集 − 已掌握；
    不同 `id`（两台各开了一轮）取 `rev` 大的那一轮。
    「一边把会话删了」（学完 / 复习轮结束）也由同一套裁决处理：另一侧**就是基准那份**
    说明它只是还没拉到删除 → 删除赢，结束过的一轮不会被旧快照复活。
  - **合并结果必须与「这份数据出现在几侧」无关**（这条踩过，别再犯）：
    `mergeProgressMap` / `mergeActivePool` / `mergeSessionsWithBase` 的「只有一侧有」分支
    也必须走同一个构造器（`mergeCard(x, x)` / `poolItem(x, x)` / `merge(x, x)`），
    不能原样返回输入。因为 `planProgressMerge` 判断「本地是不是云端的超集」用的是
    **三方比较**：拿「只有本地跟自己合一遍」当基线，再看真合并结果是否等于它。
    只要两边的形状不同（单侧原样 = 没补 `lapses` / 没排序），基线就永远对不上
    ⇒ 每轮都判成「两边各有一份」（`reconcile`）：既不上报上传也不上报下载，
    本地还会被多余地写回一次。
- **新增可同步字段必须登记**（`model/policy.ts`）：那里有**编译期穷尽护栏**，
  给状态加字段忘了登记 → `pnpm check` 直接不过。四项（卡片 / `StoredState` 顶层 /
  `MemoryStoredState` / `GeneralSnapshot`）都验证过会红。
  **护栏必须放在 `src/` 里**：`tsconfig.json` 的 `include` 只有 `src/**`，
  `tests/` 根本不参与类型检查（这是流水线里一个既有缺口，写在测试里等于没有护栏）。
- **只在一侧存在的题库**（对称的两条，删除靠它们传播）：
  - 有题库行的基准、且**另一边相对基准没动** → 那边删过它 → 跟着删
    （`remove-remote` / `remove-local`）
  - 没有基准 → 那边新导入的 → 传过去（`upload` / `download`）
  **绝不能反过来**：把「云端有、本地没有、又没见过」当成删除，就会把别的设备
  刚导入的题库删掉。
- **删除不能压过编辑**（`decideBankSync` 里那两段）：
  「有基准行」只说明上次同步时两边都有它，**不说明另一边是删了它还是改了它**。
  直接跟着删就会出现「A 删掉题库、B 改过它的题目 → B 的编辑从本地和云端一起消失」
  （真的踩过，最坏的一种数据丢失）。所以还要比一次**另一边的内容哈希**：
  - 只有云端有：`baseContentHash !== remote.contentHash` → 云端在基准之后被改过
    → `conflict`（让用户裁决），否则才是 `remove-remote`
  - 只有本地有：云端题库表里已经没有它了，得从**当前云端分片快照**里按 hash
    再查一次（`bankContentHashInRemoteFiles`）——那边改了题目就匹配不上
    `remote.banks`，但分片里仍在。查得到且与基准不同 → `conflict`
- **没有任何可信基准时先看「哪边是空的」**：内容不同但本地没有进度、云端有 → `download`；
  只有本地有进度 → `upload`；两边都有进度且不同 → `conflict`。这样「同一份题库 + 一边刚导入」
  不会平白撞冲突，又不会丢掉任何一边的进度。
- **不再有文件级兜底**：旧版元数据里 `banks-N.json` 的行（文件级哈希）不能冒充
  题库级的 `contentHash`——口径不同，比出来的"改过"是假的。这种行第一次同步后
  会被题库行替换；在那之前，内容一致的题库照常按内容合并，内容真的分叉时问一次。
- **新设备的空壳绝不能推上云端**（`mergeGeneral`）：刚打开应用时本地 general 是个
  默认空壳（题库列表为空），而 `_general.json` 一启动就被重写过、mtime 永远是新鲜的。
  只看 mtime 会把它判成「本地改过」并推上去，于是**所有设备的题库列表被清空**——
  这是线上真实发生过的数据丢失。所以：
  - `general` 走**逐字段**三方合并（`defaultSettings` / `globalSettings` 比字段，
    `library` 按题库条目逐条比），没有基准时「本地是空壳就听云端的」；
  - `library` 的真相是**合并之后的题库集合**：两边各自导入的都在，删掉的消失，
    云端独有的接在后面。它由题库动作推导出来，不是从哪一边整体拷贝。
  - **顺序也要三方合并**：只比较「还活着的题库」的顺序，谁动过听谁的（都动过听本地）。
    早期版本无脑用本地顺序，于是「在 A 上把题库拖到最前面」永远传不到 B——
    两边条目内容一模一样，只有数组顺序变了，逐条比字段是看不出来的。
- **推上去的必须是「应用完拉取之后」重新收集的内容**（`engine.execute` 的第 ④ 步）：
  先落 general、再落题库，最后用 `collectLocalState()` 的结果重建分片才上传。
  拿同步开始时那份旧快照去推，就会把刚拉下来的东西又推回旧版本（同上，线上踩过）。
  重建之后**内容没变就不传**（同片的别的题库可能刚好把内容凑回原样）。
- **只要还有未裁决的冲突，这一轮同步什么都不做**（`runOnce` 里直接 return）：
  不拉、不推、不改本地、不写元数据——只弹冲突对话框（同一批冲突只弹一次），
  红点与设置面板里的选择项一直留着。
  这一点是踩出来的：早期版本「冲突的题库不动、其余照常同步」，于是拉到别的题库之后
  用户看到的是「还没选就自己过去了」。宁可停一轮，也不能让用户的选择落空。
- **裁决按题库记账**（`resolutions: Map<hash, ConflictResolution>`），不是一次性开关：
  用户只对他在面板上**看见过**的那些冲突负责；两次同步之间新冒出来的冲突继续问。
  `applyResolution(plan, resolutions)` 只改这些题库的判定，剩下的仍是 `conflict`。
  用户点按钮时如果正好有同步在跑，`resolveConflicts` 会先 `await` 它再重新跑一次，
  免得那一下白点。冲突提示只在**冲突集合变化时**才弹（轮询每 3 分钟一次，否则会刷屏）。
- **含未裁决冲突的分片整片冻结**：分片是整体上传的，为了传同一片里的另一个题库
  而把它一起推上去，就等于替用户选了「保留本地」。
- **关掉总开关 = 立刻把内存里的同步状态清干净**（`onConfigChanged` → `clearDisabledState`）：
  冲突提示、待裁决（`resolutions`）、错误信息、排队中的防抖上传一起清，状态行变成
  「云同步已关闭」。不清就会出现「云同步都关了，侧边栏还在提示有冲突待处理」这种自相矛盾的状态。
  重新打开时按「打开页面」的规格先对一次账——冲突如果还在会**重新报出来**（数据确实分叉了，
  不能假装没事）。
  **盘上的东西一个都不动**：`quiz_app_sync_meta`（基准线）与 `sync_app_sync_mtime:*` 都留着，
  它们是下次同步判断「谁改过」的依据，删掉只会让下次同步把一切都当成没同步过。
  要连记账一起忘掉，用「清空配置」（`clearSyncState` → `clearSyncMeta`，面板那条路
  还会把 `quiz_app_sync_config` 这个键本身删掉），或者 `forgetGist()`（丢掉 Gist id + 记账）。
- **一轮同步干了几件事，分开数**（`summary.ts` 的 `describeSyncResult`，`SyncOutcome` 里带着计数）：
  `新增`（某一侧新出现的题库，两个方向合计）/ `删除`（某一侧删掉、传播到另一侧的）/
  `上传` `下载`（**已有**题库的内容改动，两个方向各算各的）+ `合并进度` + `设置已更新`。
  只有「真的从云端取到了新东西」才算合并：云端那份压根没有进度、或本地本来就是
  两者中更靠前的那个，都不报「合并进度」（用户只在一台设备上做过题，报合并会让他
  以为两台都做过）。
  前四项互斥：新题库只算「新增」，`pushed` / `pulled` 里扣掉它才是「上传 / 下载」。
  只列非零项，四项全零就说「题库没有改动」。
  `设置已更新` 来自 `plan.settingsChanged`（`sameSettings()` 三方比：当前题库 / 全局设置 /
  默认设置 + **两边都在**的列表条目的字段与相对顺序）——题库的增删不算，否则「导入一个题库」
  也会顺带报「设置已更新」；而「拖了一下顺序 / 改了个名」正是四个数全是 0 却真的同步了东西的情况。
- **`runOnce` 第一件事就是查 `isOn()`**：关着就什么都别做。别指望调用方都记得判断——
  `online` 事件、组件里的按钮、以及「关开关那一瞬间已经排上队的防抖任务」都会走到这里。
- **`dispose()` 会摘掉配置订阅**（`watchConfig`），所以 `init()` 要能重新订上；
  测试里 init / dispose 要成对出现，否则后面的用例收不到「总开关被关掉」的通知。
- **「本地脏了」不能只靠 localStorage 钩子**（`probeStorageHealth` + 兜底轮询）：页头那颗点
  之所以会变黄，是因为 `installStorageHook()` 包了 `localStorage.setItem`，写入时通知引擎。
  **iOS 上见过两种失灵**：覆盖 `setItem` 没生效（写得进去但没人通知 → 指示点永远不变黄、
  也不会自动上传），或者 `setItem` 直接被拦（隐私模式 / 系统拦截 → 连进度都存不下来）。
  所以 `init()` 里先跑一次探针（写一个 `quiz_app_state___probe__` 再删掉，看有没有通知）：
  - `ok`     正常，什么都不用做；
  - `silent` 装 `SYNC_LOCAL_POLL_MS`（5 秒）的兜底轮询：按**内容哈希**比一遍本地有没有没同步的改动，
             脏了就标黄并排队上传（`storage = "hook-silent"`，只在页面可见且同步开着时跑）；
  - `blocked` `storage = "blocked"` → 指示点标红（`indicator` 落在 `blocked` 支）、侧边栏点红、
             设置面板顶部直接写「写不了本地存储，进度不会保存」。
  探针必须在引擎注册自己的监听**之前**跑，否则它会顺带把 `delta` 标脏。
  两个结论是**互斥**的，所以它们共用 `storage` 这一个三态，而不是两个布尔
  （`storageBlocked` / `localChangeFallback` 只是它的只读投影）。
- **指示点的颜色 = `syncEngine.indicator`**，不是几条 `&&` 拼出来的判断。引擎把
  「本地差多少（`delta`）/ 目标还在不在（`target`）/ 存储能不能写（`storage`）」三份事实
  压成一支判别联合（`sync/indicator.ts` 的 `indicatorOf`），`inSync` 就是「这一支是不是
  `synced`」。`delta` 的语义是「本地和上次同步成功的基准对不上」——本地一写入就置
  `dirty`（在 `onLocalChange` 里，便宜），每次同步正常收尾后由 `computePendingChanges()`
  按**内容哈希**重算（比 mtime 准：应用启动会把配置原样重写一遍，mtime 永远新鲜，
  只看 mtime 会一直黄着）。它默认 `unknown`：没验证过之前绝不上来就报「已同步」。
  冲突 / 待裁决（`awaiting`：云端要写本地但用户正在做，等一句「现在更新」）/
  报错 / 离线 / 正在跑各有自己的一支，谁也盖不住谁。`awaiting` 落黄点，
  **不算「已同步」**——事情还没落地。
- **拉取不写 mtime**（`applyRemoteValue` 只写内容）：拉下来的内容不是这台设备改的，
  记成「本地改动」会让下一轮白推一遍甚至撞成冲突。拉取还会顺手清掉该题库的 mtime。
  连带的：`schedulePush()` 先看一眼「本地到底动过没有」（`mtime > 0`），拉取不排队上传。
  注意 `installStorageHook` 只包 `localStorage.setItem` —— 测试里装快照要用
  `writeLocal`（原始写入），否则每装一次设备快照就等于把所有键都"改"了一遍。
- **强制覆盖是显式计划**：`forcePushPlan` / `forcePullPlan` 无条件按一边来，
  不算冲突、不做三方判定。用逐题库判定实现「用本地覆盖云端」是不对的——
  没有基准时它会认为「本地改过、该上传」，于是「用云端覆盖本地」变成空操作。
- **写本地之前先看「用户是不是正在做这个题库」**（`runOnce` 的让路判断 +
  `@/features/sync/activeWork.svelte`）：只有 `actionWritesLocal(kind)` 的那些动作
  需要问。用户正在做（屏上有题 / 卡）→ 弹 `remote-write` 问"现在更新 / 稍后"；
  没在做 → 直接落地，**不弹窗**。点了「稍后」之后，只要用户还在做这个题库，
  这一轮就整个不执行（连别的题库也不动，免得"等会儿"的那一份被顺手覆盖）；
  离开之后下一次同步静默落地。**没有整页刷新**：落盘走 `applyRemoteValue`，
  它广播键名，持有内存副本的各自重读（见 `@/lib/storageBus`）。
- **判定出问题时先开取证开关**：Console 里
  `localStorage.setItem("quiz_app_debug", "1")` → 刷新（关掉就 `removeItem`）。
  `src/lib/debug.ts` 只打三类一行式摘要，默认零噪声：
  `[sync:decide]` 每个题库这一轮的 kind / reason / 三侧会话摘要；
  `[sync:merge-diff]` 判成 `reconcile` 时**具体是哪个字段**让合并结果既不同于本地、
  也不同于云端（`vs local: memory.sessions.review.targets | vs remote: ...`）；
  `[sync:write]` / `[session:reload]` 写回了哪份会话、重读之后队列多长。
- **`tests/syncEngine.test.ts` / `tests/syncTwoDevice.test.ts` 是这一层的护栏**：
  用真模块 + 内存替身 Gitee 跑完整的推送 / 拉取 / 双设备来回。上面这些 bug
  几乎都是它们抓出来的，改同步逻辑前先看它们。
  `tests/syncProgressMerge.test.ts` 专门守「两台设备都做过同一份题库」：
  不冲突、两边进度都在、同一张卡取更靠前的、题目分叉才报冲突。
  造冲突要用 `h.editBank()`（改题目）——只改进度现在会自动合并，
  用 `h.studyBank()` 造冲突的旧用例已经全部改掉了。
- **`config.svelte.ts` 丢弃旧版凭据**：Supabase 时代的 `supabaseUrl` / `supabaseKey` /
  `credentials` / `relayUrl` 在新的存储后端上毫无意义，留着只会让人以为还在生效。
- **Gist 的网页地址用 Gitee 给的 `html_url`**（`GiteeGist.htmlUrl` → `SyncConfig.gistUrl`）：
  它是 `https://gitee.com/<用户名>/codes/<id>`，自己拼用户名容易拼错。
  老配置里只有 id 没 url 时，会在下次自检 / 同步时顺手补上。
- **`scripts/gitee-probe.mjs` / `gitee-cors-probe.mjs`** 是接口探针：Gitee 改接口时
  先跑它们确认（创建 / 只更新单文件 / 删除 / CORS 是否仍放行）。
  `tests/giteeClient.test.ts` 把探针学到的约定固化成不碰网络的契约测试。
- 不做「同源或中转」这类分支：Gitee 直连在国内是稳的，没有 Supabase 那个问题。

### 部署（静态托管必须配 SPA 回退）

应用是纯静态产物（`dist/index.html` + `dist/assets/*`），但**路由是路径式的**
（`/<题库 hash>`、`/<hash>/learn`、`/<hash>/review`，见「路由」一节），所以托管方
必须把「找不到文件的路径」回退到 `index.html`——否则用户在这三个地址上按刷新
（或把地址发给别人打开）就是托管方的 404 页。

- **Vercel：`vercel.json` 里那一条 rewrite**（仓库里已经有了）：

  ```json
  { "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }] }
  ```

  判定顺序是「文件系统 → rewrite」，所以 `assets/*.js`、`site.webmanifest`、图标
  这些真实文件照旧按文件给；rewrite 只吃掉深链接，而且**地址栏不变**，
  前端路由才拿得到 `/<hash>/learn`。`outputDirectory` 不用写（Vercel 认 Vite 的 `dist`）；
  若在面板里改过 Root Directory / Output Directory，那两个设置优先，别在这里重复一遍。
- **根路径部署**：`vite.config.ts` 没设 `base`、PWA manifest 的 `start_url` / `scope`
  都是 `/`，所以子路径部署本来就跑不起来（题库地址会变成 `/子路径/<hash>`，
  rewrite 也会把 `/子路径/index.html` 再套一层）。要换路径得三处一起改。
- **`#/...` 只是读的退路**：`routePathFromLocation` 认 `#/<hash>/learn`，但 `Router.write()`
  永远写路径式，所以在没有回退的托管上，`#/...` 只能手敲进去看一眼，站内一点又会变回路径。
  换句话说：**rewrite 不是可选项**。
- **本地怎么验**：改完路由或托管配置，起 `pnpm preview`（或任何静态服务器）后直接
  访问 `/<hash>/learn` 与 `/<hash>/review` 刷新一次——能出应用、且地址栏不被改写才算对。

### 题库哈希

`hashQuestionsJson` = SHA-1 hex 前 16 字符，**只覆盖 `questions` 数组**（不含 `mode` / `state`）：

- 调用方先 `JSON.parse` 再 `JSON.stringify(questions)` 得到 canonical 字符串再传入
- 与历史上导入过的题库 hash 兼容，进度可继承
- 同一份题目在本地和导入回灌时 hash 稳定

### 选题（`selectNextFromPool`）

- `selectionMode === "sequential"`：题库原顺序，跳过当前题
- 否则加权随机：权重 = 平滑斜坡 `1 - exp(-4x/(L/2))` 关于「距离上次选中轮次（封顶 2L）减 L/3」

### 音效

音效只走 `appSound` 一个出口，包是 uisfx 的 `minimal`（干、准、几乎不可见，和这个
文字密集的系统 UI 同构）。**不新增 hover / 普通点击 / 滚动音**；设置与总览筛选里的
开关 / 单选 / 数值档位是明确要配的（见 `src/sound/settings.ts`）。**唯一的例外是选择题
的选项行**（单选 / 多选 / 判断）：选中 / 取消各有一声，而且**和筛选里的多选同一个声音**
（`select` / `deselect`）——「一项被选上 / 被取消」在全应用只该有一种听感，不按控件分家。
因为「选中之后会不会自动提交」在三种题型、两种设置下都不一样，不给反馈反而像没点上——
规则收在 `src/quiz/types/optionFeedback.ts`，别把 `option-*` 扩散到别的按钮。选项行
**不配悬停音**（一屏四五行，扫过去就是机关枪），悬停音只留给热力图。一次交互通常只响
一声，破坏性操作只在**提交之后**响。

| 事件 | 触发点 | cue |
|---|---|---|
| `answer-correct` | 刷题判分正确 / 记忆「知道」/ 视作正确 | `check` |
| `answer-wrong` | 刷题判分错误 / 记忆「忘记」/ 改判 | `error` |
| `memory-fuzzy` | 记忆「模糊」（含答案页改判成模糊） | `warning` |
| `option-select` | 选择题选中一项（多选任何时候；单选 / 判断仅在**没开**自动提交时） | `select` |
| `option-deselect` | 多选里取消一项 | `deselect` |
| `question-mastered` | 手动标熟（顶栏 / 活动池 / 总览） | `checkpoint` |
| `round-complete` | 记忆一轮学完 / 复习完 | `complete` |
| `session-start` / `session-end` | 进入 / 退出记忆学习或复习 | `start` / `stop` |
| `bank-switch` | 侧边栏点了**另一个**题库 | `select` |
| `bank-renamed` | 重命名已保存 | `reaction` |
| `banks-moved` | 题库（或选中项）移到顶部 | `swipe` |
| `bank-exported` | 题库导出成功且没有汇总对话框 | `success` |
| `bank-deleted` | 删除题库已提交 | `delete` |
| `sidebar-expand` / `sidebar-collapse` | 侧边栏展开 / 收起（rail、页头按钮、⌘B、移动端抽屉） | `open` / `close` |
| `pool-expand` / `pool-collapse` | 活动池展开 / 收起（工具栏、键盘 P、抽屉下滑 / 遮罩 / Esc） | `drag-start` / `drop` |
| `dialog-open` / `dialog-close` | 全局设置 / 题库设置 / 总览 / 侧边栏四张对话框（重命名、导入汇总、删除确认、覆盖询问）开合 | `open` / `close` |
| `clipboard-copy` | 复制题目 / 导出进度 / 复制 Prompt | `copy` |
| `data-imported` | 进度导入成功 | `success` |
| `sync-succeeded` | 手动同步成功（不是自动同步） | `reaction` |
| `heatmap-hover` | 鼠标划过一格热力图（换格才响，55ms 冷却） | `hover`（不变调） |
| `heatmap-jump` | 点击热力图格子跳转 | `swipe` |
| `next-question` | 手动「下一题 / 我知道了」（按钮与键盘） | `forward` |
| `progress-reset` | 重置当前题库进度已提交 | `delete` |
| `setting-toggle-on` / `setting-toggle-off` | 设置里的 switch、总览筛选面板展开 / 收起（按结果状态） | `toggle-on` / `toggle-off` |
| `setting-choice` | 设置里的单选 / 分段选择（顺序、筛选、Gist）、总览筛选里**选中**一项 | `select` |
| `setting-deselect` | 总览筛选里**取消**一项（多选才有方向） | `deselect` |
| `setting-step` | 设置里的数值档位（掌握阈值、池大小、连对次数） | `snap`（掌握阈值按档位升调） |
| `sound-enabled` / `volume-changed` | 打开音效的试听 / 音量拖动（每一档都试听） | `toggle-on` / `volume-change` |
| `action-failed` | 复制 / 导入 / 导出失败 | `error` |

`option-select` 有一处**故意的缺席**：单选 / 判断在「选中答案自动提交」开着时不响，
因为同一下点击紧接着就判分（`answer-correct` / `answer-wrong`），再补一声 `select`
就是一次操作两声；关掉自动提交时才需要 select 告诉用户「选上了，去按提交」。多选
没有自动提交这回事，所以选中 / 取消永远各有一声。

`next-question` 只由「用户主动按下一题」的三处发出（两个模式的按钮 + `appShortcuts`
的 `next` 分支）；**不要塞进 `advanceQuestionFlow()`**——答对自动下一题、标熟后自动推进
也走那条路，它们已经有自己的结果音，塞进去就会一次操作响两声。

「一次交互只响一声」落到 `attachOverlaySound` 的两个一次性开关上：

- `skipOpen`：记忆首页点热力图 → 已经响过 `heatmap-jump`（swipe），紧接着打开的
  总览不再补 `dialog-open`。调用方在 `open` 变 true **之前同步置位**（`MemoryView`
  的 `overviewOpenedByJump`），**不要**在窗口 effect 里从 `focusId` 现推——那个值
  会被跳转处理立刻清掉，推出来永远是 false；
- `skipClose`：删除 / 重命名在关闭对话框的同一下给结果音（`bank-deleted` /
  `bank-renamed`），不再叠 `dialog-close`。侧边栏四张对话框共用一个 `anyDialogOpen`
  状态，`closeSoundHandled` 标记只活到本次 effect 之后。

侧边栏开合音**盯状态**（`sidebar.open` / 移动端的 `sidebar.openMobile`），不要给
rail、页头按钮、⌘B 各挂一次点击监听：入口多一个就漏一次。活动池同理——声音放在
`QuizSession.togglePool` / `setPoolOpen` 里（展开 `drag-start`、收起 `drop`），
工具栏按钮、键盘 P、抽屉下滑 / 遮罩 / Esc 自动一致；不要在按钮上再挂一次。

**引擎本身也是懒加载的**：`app.ts` 只是一层门面，`uisfx` + `service.ts` 在
`preloadSound()` 的 `import()` 之后才进页面（页面 `load` 之后走
`requestIdleCallback`，2s 超时兜底；没有这个 API 的老 Safari 用 `setTimeout`）。
主包里只有几十行路由代码，所以 `src/sound/index.ts` **不要**再 export `service.ts`
的任何东西，门面里也**不要**静态 import 它——那会把整份合成配方拉回首屏（实测
12.4 kB gzip）。加载之前 `play()` 一律返回 `false`（丢弃、不排队），页面照常可用；
加载完成后的那次点击就是引擎眼里的「第一次手势」，解锁不会漏。

生命周期：播放器**懒创建**（模块加载 / SSR / 测试都不碰 AudioContext）；第一次真实手势
之前 `play()` 一律返回 `false`（不排队，避免补播过期反馈）；关闭音效时 `stopAll()` →
`setEnabled(false)`，音量与开关都只存在 general 配置里（uisfx 自带的 localStorage 用空
存储关掉）。`appSound` 在 HMR dispose 时销毁；测试用 `createSoundService` + 假播放器，
门面的路由由 `tests/soundLazy.test.ts` 单独守。

**iOS 切后台回来会静音**：系统会打断 AudioContext，它不会自己回到 `running`，而 uisfx
的 `play()` 不检查上下文状态——听起来就是「回来之后一直没声」。所以 `service.ts` 还盯
`visibilitychange`（回到 `visible`）与 `pageshow`（bfcache 恢复）：把 `unlocked` 作废并
顺手试一次 `unlock()`，失败就保持作废，**下一次手势**（捕获阶段，仍在用户手势里）再
`resume()`。别把这件事挪进 `play()` 之外的地方，也别指望「解锁过一次就永远好了」。

### 构建约束

- 题库文件最外层必须是 `{ "questions": [...] }` 对象；裸数组会被 `parseBankFile` 拒绝
- 题目 `id` 必须唯一
- `Bank = QuizBank | MemoryBank` 是判别联合：新增消费 `bank.questions` 的代码时，先按 `bank.mode` 收窄
- 音效由 `uisfx`（Web Audio 合成，运行时不需要静态音频文件）提供；旧的
  `assets/sounds/*.webm` 已不再被任何代码引用，不要恢复那条静态 import 路径

### 首屏体积（别再往主包里塞东西）

主包（`dist/assets/index-*.js`）是**首屏关键路径**，目前 gzip 约 207 kB。加依赖前先问一句
「首页 / 刷题界面真的用得到吗」。已经拆出去的（都在 `dist/assets/` 里各占一个 chunk）：

| 什么 | 谁在用 | 什么时候加载 | gzip |
|---|---|---|---|
| `@dicebear/core` + `slice` 样式 | 只有头像（`$lib/identicon.ts`） | **用户打开云同步**（`SyncSettings` 里 `enabled` 一为真就 `preloadIdenticon()`；`<Identicon>` 自己也会兜底拉） | 28.8 kB |
| `GlobalSettings.svelte`（设置 + 云同步两整块 UI） | 侧边栏那个对话框 | 首屏之后 `requestIdleCallback` 预热；点齿轮 / ⌘⇧I 时确保加载，chunk 到了才挂载 | 10.3 kB |
| `SyncGuideDrawer.svelte`（+ `vaul-svelte`） | 说明抽屉 | 点「云同步说明」时 `import()` | 16.3 kB |
| `uisfx` + 音效引擎（`src/sound/service.ts`） | 全应用的反馈音 | 页面 `load` 之后 `requestIdleCallback` → `preloadSound()`；加载前 `play()` 返回 false | 12.4 kB |

- **`@lucide/svelte` 已经全部换成 `@tabler/icons-svelte`**（两个图标库同时进包纯属浪费，
  差的 24 kB gzip 就在那儿）。改 shadcn 生成组件里的图标时记得继续用 tabler。
- 图标一律**深路径**引入（`@tabler/icons-svelte/icons/check`）；从包根 `import { … }` 虽然
  目前也能被 tree-shake，但没有必要赌构建器的行为。
- 想量体积别加可视化依赖：临时写个 vite 配置把 `node_modules` 按包名 `manualChunks` 拆开，
  跑一次 `vite build --config <那个配置>` 就能看出每个包占多少（测完把 `dist-analyze/` 删掉——
  Tailwind v4 会扫项目目录，留着它会把构建产物里的类名也当成源码再生成一遍 CSS）。
- **vitest 里动态 import 某些包会挂住**（`import("bits-ui")`、`import("vaul-svelte")` 直接超时，
  因为测试跑的是 Svelte 的浏览器构建、而这些包默认被 externalize）。已经在
  `vite.config.ts` 的 `test.server.deps.inline` 里 inline 了 `bits-ui` / `vaul-svelte` /
  `runed` / `svelte-toolbelt`；`bits-ui` 的**根入口**仍然挂，所以测试里要验一个懒加载的
  对话框时，先静态 `import` 一次把它塞进模块缓存（见 `tests/globalSettingsShortcut.test.ts`）。

### 版面（`ViewShell`）

**两个模式共用同一份版面**；装配层（`QuizView` / `MemoryView`）只决定「往哪个槽里放什么」，
内容层（`QuestionMeta` / `QuestionBody` / `QuestionActions` 及记忆模式的对应四块）只负责自己那一行。

```
┌ 固定：header（题型图标 / 题号 / 掌握进度）─────────────────┐
│ ↑ 遮罩                                                     │
│ 题干 + 作答            ← 唯一滚动的地方        活动池一列   │
│ ↓ 遮罩                                     （≥64rem 才并排）│
├ 固定：actions（提交答案 / 下一题 / 知道·模糊·忘记）────────┤
├ 固定：progress（进度条）──────────────────────────────────┤
└ 工具栏：设置 总览 … 活动池 ───────────────────────────────┘
```

- 槽位：`header` / `actions` / `progress` / `aside` / `left` / `right` / `children`（滚动区）/
  `scrollTopButton`。不给某个 snippet 就不占高度（记忆模式首页就是 `header` / `actions` / `progress` 全空）。
- **「放得下就居中、放不下才上下贴边」不需要量高度**：`header` + 滚动区 + `actions` 装在同一个
  `justify-center` 的 flex 列里，滚动区是唯一可收缩项（`min-h-0 flex-1`）。内容矮时这一坨整体居中；
  内容高时滚动区先被压到剩余高度并开始滚动，上下两行自然贴边。**不要**再引入「量一下够不够高」的
  JS 判断——那正是下面「尺寸预留」那条 ResizeObserver 反馈回路的入口。
- `progress` 在那一坨**之外**（贴底），否则居中时进度条会跟着往上飘。
- 列宽由 `columnClass`（默认 `max-w-2xl`）统一控制；主列与活动池列是同一条网格线
  `minmax(0, 42rem) 280px`，池子靠 `grid-template-columns` 做 0 ↔ 280px 的过渡。
- **活动池那一列刻意不写 `overflow-hidden`**。写了就等于「窗口慢慢变宽」，池子是被一条边
  一点点擦出来的（`width: 0 → 100%` 的闪现感）。不裁的话池子是一整块在动：轨道变宽把它
  带着往左走 140px（= 280 的一半，正好是主列让出的距离），再叠上 `.pool-rail` 自己的
  40px 位移和 0 → 1 的淡入——相对主列也在动，才像「从右边被推进来」。溢出屏幕的部分由
  `#app` 的 `overflow: hidden` 兜住，不会出横向滚动条。
  - 内容仍然**靠右钉住**（内层 `ml-auto w-[280px] shrink-0 pl-8`），让它靠左会从右边溢出。
  - 渐变 mask 挂在**内层那 280px** 上，不要挂在 `aside` 上：`aside` 收起时宽度是 0，
    `mask-image` 会跟着缩成 0 宽并按 `repeat` 平铺，过渡中间会看到条纹。
  - **进出用同一条曲线**（`--ease-emphasized`，先快后慢）：池子的 `transform` / `opacity`
    和主列让位那条（`.session-grid` 的 `grid-template-columns`）都是它，两个方向都一样。
    一段运动在最后一刻必须是减速的，否则收尾就是「急刹」；换成先慢后快（镜像曲线）的话，
    主列会慢慢挪、最后猛地冲到终点再顿一下（踩过）。
- 窄版面（`COMPACT_LAYOUT_QUERY`）的池子**不是这一列**：它是底部抽屉
  （`components/quiz/PoolDrawer.svelte`，vaul），由 `QuizView` 懒加载、按同一个断点二选一。
  两套摆法读同一个 `ui.showPool`，任何时刻只有一份池子的 DOM。
- 遮罩高度是常量（32px）：滚动区被裁在自己盒子里，内容到不了 header / footer 底下，遮罩只负责
  柔化裁切边。**两条各自只看「自己那一头贴不贴边」**：贴顶 → 上遮罩灭，贴底 → 下遮罩灭；
  判据里**没有「能不能滚」**，所以「放得下」（两头都贴边）自然就落到两条都灭。别把它改成
  「内容超出就一起亮」——那会让读数一有风吹草动就在顶上压出一条不该有的渐变。
- 底部工具栏是**正常 flex 行**，不是浮层：内容在它上面就被裁住，所以「footer 让位」「工具栏滚轮转发」
  这些补丁都不需要了（只保留 `forwardWheelToScrollViewport`——固定区上的滚轮事件不会落到滚动容器上）。
- 拆出 `ViewShell` 的动机：以前 `QuestionArea` / `MemoryQuestionArea` 把「版面 + 交互 + 动效」写在
  一个文件里、两个模式各抄一份，于是记忆模式漏了遮罩、窄屏池子高度算了两遍。

### 总览窗口（`src/components/overview/`）

两个模式的「总览」是同一套外壳，差别全在两个适配器里：

- `OverviewDialog.svelte` — 弹窗外壳。版面只有上下两块：上面一条横向 rail（整排卡片，等高），
  下面「展示题目 / 展示卡片」标题 + 筛选栏 + 虚拟列表。**窗口自己 `overflow-hidden`，只有列表可滚**——
  以前一个窗口里有两个滚动区，触摸屏上根本分不清手指划的是哪一块。顶部那排卡片整段由调用方给
  （`cards` snippet），外壳不认识「统计卡」「热力图」这些概念
- `OverviewRail.svelte` + `rail.svelte.ts` — 横向滚动带。**没有左右箭头**（那套翻页数学
  `railMath.ts` 已删）：它和滚轮抢同一件事，一次跳大半屏在触控板上也突兀。可滚动的提示只剩
  一层 28px 的边缘渐变遮罩（`w-7`）。遮罩**常驻 DOM**，只在 `canScrollLeft/Right` 之间切
  `opacity` + `transition-opacity duration-200`（与 `ViewShell` 的上下遮罩同一套写法）——
  用 `{#if}` 挂载 / 卸载会让那 28px 在滚动开始与结束的瞬间「啪」地出现，比遮罩本身还显眼。
  遮罩颜色由 `surface` 决定（`popover` = 弹窗里、`background` = 记忆首页）：它是「从这层底色
  渐变到透明」，**必须与 rail 底下那一层同色**。一律写 `from-card` 时浅色看不出，深色下
  `--card`/`--popover`（0.205）比 `--background`（0.145）亮一档，首页边上就是一条灰带。
  滚轮映射的规矩见下；内容不满一屏时 `justify-between` 把卡片铺开（首页那排、窄屏之外都会走到这条）
- `OverviewCard.svelte` — **所有卡片的共同外壳**：透一档的底色、无描边、`h-full`（与 rail 等高）、
  标题行、水印装饰层。宽度由调用方给（`w-44` / `w-54` / `min-w-44`）
- `MemoryOverviewCards.svelte` / `QuizOverviewCards.svelte` — 每个模式**一整个文件就是一排卡片**：
  「未学习 / 学习中 / 已掌握 + 今日待复习 + 卡片热力图」「已掌握 / 活动题池 / 未学习 + 正确率 + 答题次数 +
  答题热力图」。卡片里的 DOM 一张一张手写（不走「每张卡一个对象 + 一个模板」，那样字号与间距会走形）。
  卡片**自己取数据**（`useMemorySession` / `useQuizSession`），所以没有「传不传热力图」这种分支：
  首页用的就是总览那一排，连热力图一起，一个像素都不差；`onJump` 也是同一个：
  首页点了打开总览并跳到那张卡，不另做一套「点了没反应」的分支
- `HeatmapCard.svelte` — 卡片内热力图（壳来自 `OverviewCard`）。格子**列优先**（每列 `OVERVIEW_CELL_ROWS` 格），
  宽度随题量增长 → 正好交给 rail 去滚；只渲染视口附近的列（视口信息经 `railContext` 注入）；
  首帧只画占位，下一帧之后才算颜色。**占位与真格子是同一批 DOM**，只换 class / style，不重建节点
- 热力图的渲染模型（改动前先读这一条，几个决定互相咬着）：
  - **一格一个根节点**，没有 `button`。以前每格是 `<button>` 套 `<div>`：300 个格子
    就是 300 个 Tab 停靠点（键盘根本穿不过去），而且一个 `button` 带着整套 UA 样式与焦点环当色块用太重。
    没有标记的格子**零子节点**；只有点 / 对勾才多一个图标
  - **格子 = 底色 + 标记，两个轴互相独立**（`features/overview/types.ts` 的 `HeatmapCell`）：
    `paint`（不给 = 中性灰）说的是「这道题现在什么状态」，`mark`（不给 = 没有标记）说的是
    「在状态之上再多说什么」。五种组合：灰底 = 还没进度；色块 = 有进度但不用动手；
    色块 + 点 = 现在轮到你；灰底 + 点 = 记忆模式的学习中（灰是「还没进复习」，点才是掌握度）；
    色块 + 对勾 = 记忆模式的已掌握（**刷题模式的已掌握不画标记**，绿 / 黄本身就是终态）。
    **不要**退回「五种面」的判别联合：那两个轴真的正交，
    硬合并就得再给 `dot` 加一个「点的颜色从哪来」的开关
  - 标记也是两个轴：`kind`（点 / 对勾）与 `ink`（`HeatmapInk`：`cutout` 挖出来的 /
    `accent` 调用方给的掌握度色）。**「要不要半透明」由 `ink.tone` 说清楚**，
    不靠 `color === "var(--background)"` 这种字符串比对（那就是隐式状态机）。
    `markInk()` 把两种墨收口成同一个返回值，所以点和对勾在模板里都只写
    `style="color: {markInk(mark)}"`——调「挖」那种墨的深浅 / 透明度只改 `CUTOUT` 一处
  - 标记用 Tabler 图标（`circle-filled` 画点、`check` 画对勾），颜色走 `style="color: …"` +
    `currentColor`——`var()` 在 presentation attribute（`fill="var(--x)"`）里不保证会被替换。
    「挖」那种墨是 `--heat-cutout` = `color-mix(in oklab, var(--background) 60%, transparent)`
    （浅色主题白、深色主题黑，像在色块上挖出来的形状），挂在网格上只声明一次；
    **透明度写在颜色里，不要再给图标挂 `opacity-*`**（两处写法不一致，调的时候得记两个地方）。
    想换图标 / 大小只改 `HeatmapCard` 的 `marks` snippet（尺寸在 `config/overview.ts`，
    文档里不写死像素——那是随时会调的观感值）。对勾落在右下角
  - **命中靠坐标**：`pointermove` / `click` 挂在网格上，`floor(offset / OVERVIEW_CELL_STRIDE)` 算格子。
    事件从 300 个降到 1 个，**4px 缝也是活的**（鼠标落在两个方块中间照样命中最近那格）。
    tooltip 用格子中心算（`grid.left + col×stride + stride/2`、`grid.top + row×stride − 6`），
    **钉在格子正上方**，不跟鼠标跑
  - **调色板变量化**：颜色值去重后挂成网格上的 `--heat-1..N`，格子只写 `background-color: var(--heat-k)`。
    去重**每次从数据现算**，不要假设「只有 1..7 档」——档位数来自 `graduateLevel` / 连对目标，用户随时能改
  - **hover 只有一块高亮元素**（`animate-heat-pop`）：格子身上没有 `transition` / `hover:` 规则，
    `{#key}` 让高亮块换格子时重新挂载、重放一次动画。300 个节点各挂一条 transition 变成 1 个
  - **hover 音与跳转音**：换格且没有按住鼠标时 `playHeatmapHover()`（就是那一个
    `hover`，55ms 冷却，**不做变调**，触摸滑动不响）；点击跳转是 `playHeatmapJump()`。
    两者都在 `src/sound/heatmap.ts` 里，**不要**在模板里直接写 cue 名或另算一套音阶
  - 每列挂 `contain: layout paint style`，视口外的列浏览器可以直接跳过（虚拟化之外的第二道）
  - 网格是 `role="img"` + 一句 `aria-label`（读屏当它是一张图）；点击/指针事件在非交互元素上，
    三个 a11y 提示是**有意 ignore** 的，别当 bug 去"修"
- `OverviewFilterBar.svelte` / `OverviewList.svelte` — 两个模式共用的筛选栏与虚拟列表（`list/` 下是布局数学）。
  筛选栏的交互音都落在 `FilterBar` 外壳里：面板展开 / 收起是 `playSettingToggle`，分组选项
  选中是 `playSettingChoice`、取消是 `playSettingDeselect`——两个模式自动一致，不要加到
  各自的适配器里。方向在 `click` / `keydown` 的**捕获阶段**读按钮自己的 `data-state`
  （空格 / 回车不会派发 click），不要拿 `group.values` 现推：那一轮事件里它还是旧值
- `QuizOverview.svelte` / `MemoryOverview.svelte` — 适配器：数字怎么算、格子怎么上色、每行画什么

几条硬约束：

- 版面常量只在 `config/overview.ts`：rail 高度、格子尺寸、间距、每列几格**必须一起重算**
  （高度 = 上下内边距 + 标题行 + 间距 + `rows × 尺寸 + (rows-1) × 间距`，否则格子到左右与到下的留白对不上）。
  格子的几何写进 `CELL_STYLE` 内联样式（`size` + 半个 `gap` 的外边距），**不要**改成 `size-3 m-0.5`
  这类类名——那几个数得跟着常量走，写死在类名里就会悄悄对不上
- 热力图的插值色：`color-mix(…)` **不能**直接拼进 `background-color`（样式解析器会判成非法值整条丢掉），
  但 `background-color: var(--heat-k)` 可以。所以颜色以 `--heat-1..N` 声明在网格上，格子只写 `var()` 引用
- 格子的 tooltip 必须 portal 到 `body` + `position: fixed`：rail 是 `overflow-x: auto`，留在原地一定被裁
- **卡片标题是 `sticky left-8` 的**（= rail 的 `px-5` + 卡片的 `px-3`，与标题没滚动时的位置一致，
  贴边那一刻不跳）：卡片比视口宽时（热力图），滚到右半边标题要贴住视口左边停住，
  别让它跟着内容跑出去。sticky 有两个前提，少一个就静默失效：
  1. 卡片自己**不能** `overflow-hidden`——`Card.Root` 默认带，必须在 `OverviewCard` 里用
     `overflow-visible` 盖掉（`overflow: hidden` 会被当成一个不会滚的滚动容器，sticky 贴它等于没写）
  2. 中间不能有别的 `overflow` 祖先；水印图标的裁切因此单独放在 `decor` 那层
     `absolute inset-0 overflow-hidden rounded-md` 里（它不包标题，不影响 sticky）
- **滚轮只拦鼠标滚轮**（`rail.svelte.ts` 的 `wheel` / `shouldScrollRail`）：
  - `deltaX ≠ 0` 一律 return。触控板斜着滑时 `deltaX`、`deltaY` 同时非零，浏览器按
    `deltaX` 原生滚一次、我们又按 `deltaY` 滚一次，两个量互相拉扯——这就是「抽搐」的根因
  - 纵向滑动是否映射成横向，看**这次手势**里有没有出现过斜滑（`deltaX`、`deltaY` 同时非零
    只可能是触控板，鼠标拨轮只给 `deltaX`）。出现过 → 这次手势的纵向滑动不翻这一排
  - 「认定」只活在一次手势里：两次 wheel 间隔超过 `GESTURE_GAP_MS`（300ms）就重来。
    **不要**把它存成实例级 / 会话级变量——触控板和鼠标经常来回换，认死一个会让换回来的那个失效
  - 也别按 `deltaY` 的「整数 / 小数」分辨设备：平滑滚动鼠标给的也是小数，会被当成触控板，
    滚轮直接失效

### 填空题的下划线（`BlankField`）

`src/components/quiz/BlankField.svelte` 是**唯一**的填空输入位，`src/quiz/types/blank/Input.svelte`
只负责「每个空一条线 + 答错时换成 diff」。以前是带边框的输入框（`h-12 rounded-lg border`），看起来像
设置面板里的表单控件；填空是**答题**，字要大、框要轻：

- 没有背景 / 圆角 / 边框，只有一条 `1px` 的底线（`color-mix` 取的 `--foreground` 18%）；
- 聚焦时底线之上叠一条 2px 的深色线，用 `scaleX(0→1)` 从中间展开（`transform` 不触发布局），
  底线本身也加深一档；对答案时（`disabled`）这条线不再闪；
- 字号 `--blank-font`：1.25rem，`≥40rem` 时 1.5rem（比题干小一档，但明显大于表单控件）；
- 传 `children` 就换成只读内容（diff / 预览答案），**壳与下划线完全一样**，所以「我写的」和
  「错在哪」在同一个位置、同一个字号，不需要在两块 UI 之间来回看；
- `tone` 只影响那条线：预览 / 模糊 = `warning`，答对 = `success`，答错 = `destructive`。

### 动效（过渡 / 缓动）

- **「换一屏」只有一份实现**：`src/lib/transitions/swap.ts` 的 `swapIn` / `swapOut`，外层容器是
  `components/shared/SwapFade.svelte`（`{#key seq}` + 两个方向）。用在换题、换题库、
  记忆模式进出学习 / 复习。时长只有 `SWAP_MS = 200` 一个值（换题原本是 100ms，合并掉了——
  同样是「换内容」，快慢不一只会让人觉得别扭）。
- **`css` 里只能写真正可动画的属性。** Svelte 5 把过渡的 `css` 字符串转成 **Web Animations 关键帧**
  交给 `element.animate()`（`svelte/src/internal/client/dom/elements/transitions.js` 的
  `css_to_keyframe`），WAAPI 只认可动画属性，`position` / `inset` / `pointer-events` 会被**静默丢掉**
  ——不生效、也不警告。所以退场层的定位写在 `swapOut` 里（内联样式），`css` 只留 `opacity` / `scale`。
  踩过的坑：写进 `css` 时退场层压根没脱离文档流，新旧两层各占一半高度，换题库 / 进出复习时内容被
  挤成上下两半再弹回来，看着像「元素跑到左上 / 左下角」。`tests/swapTransition.test.ts` 钉住了这一条。
- **Svelte 过渡的默认缓动是 `linear`**（不写就是匀速）。所有 `in:` / `out:` / `transition:` 都要显式给
  缓动：`swap` 用 `cubicOut`；`slide` / `fly` 用 `circOut`；`flip` 默认已是 `cubicOut`；CSS 动画
  （`PoolPanel` 那条 3s 答案淡出）用 `ease-in`——匀速的话它从第一帧就开始变淡，三秒里一直「正在消失」，
  反而看不清答案。
- 缩放用**独立的 `scale` 属性**，不用 `transform`：`transform` 会顶掉弹窗的 `translate(-50%, -50%)`
  居中，也会盖住别处写的 `translateX`。
- **收尾一定要减速**。`--ease-emphasized`（`cubic-bezier(0.42, 0, 0, 1)`，先快后慢）是默认选择：
  展开 / 收起、进场 / 退场都可以用它，**布局尺寸（列宽、宽高）两个方向必须都用它**——
  换成先慢后快（把两个控制点绕中心翻过来的镜像曲线）看着就是慢慢挪、最后猛地冲过去再急刹。
  - 内容进出可以配一对 `cubicOut` / `cubicIn`（Svelte 过渡里「一收就走」），但那是**内容消失**
    的语义，别套到尺寸过渡上。
  - **CSS 过渡读的是变化之后那一份 `transition`**，所以「收起」的曲线写在基础规则里、
    「展开」的写在 `[data-open="true"]` / `[data-revealed]` 这类状态属性上
    （`MemoryRoundActions` 就是这个写法）。两个方向用同一条曲线时，一套规则就够，
    别再挂状态属性——`data-open` 只为了切曲线才值得存在。
- 退场层要**脱离文档流**，否则容器高度先变成两层之和再缩回去，抖动比过渡本身还显眼。
  写内联样式的时机是安全的：`{#key}` 的分支先建新的、再提交旧的退场，两步在同一次 flush 里、
  **在浏览器绘制之前**，「两层挤在一起」的那一帧不会被看见。
- 同一个 key 在过渡期间切回来时 Svelte 会**复用**正在退场的那份 DOM，它身上还留着 `swapOut` 写的
  内联样式——所以 `swapIn` 第一件事是把它们清干净（`clearOutroStyles`）。
- 弹窗开关动画写在 `app.css`（`[data-slot="dialog-content"][data-state="open|closed"]`），所有
  shadcn Dialog 共用一份。**注意 bits-ui 输出的是 `data-state="open|closed"`**，不是 shadcn 模板里的
  `data-open:` 变体，照模板写不会生效（踩过）。
- `prefers-reduced-motion` 一律把 duration 归零（`SWAP_MS` 的消费点用 `$derived` 判一次）。

### 尺寸预留：不要用 ResizeObserver 的结果驱动尺寸

答案区 / 反馈条的「预留高度」是为了紧凑版面下不跳（反馈条一出现就把整组内容顶上去，一题一跳）。
但**不能拿「当前可不可滚」当这个开关**：预留改变滚动区高度 → 改变「可不可滚」→ 改变预留，卡在
临界高度上就是无限抖动，控制台刷满 `ResizeObserver loop completed with undelivered notifications`，
表现成「UI 在特定高度抽搐」。正确做法是纯 CSS 按视口高度收到 0：

```css
.feedback-slot { min-height: 4.25rem; }            /* 高屏：全额预留（h-16 + mb-1） */
@supports (height: 100svh) {
    .feedback-slot { min-height: clamp(0rem, calc(100svh - 30rem), 4.25rem); }
}
```

减掉的那个常量是「固定外框（页头、题号行、按钮行、进度条、工具栏、内边距）+ 留给题面的最小高度」。
`.question-stage`（记忆模式题干 + 答案区）用的是同一套。**任何由 ResizeObserver 状态驱动的「尺寸」
都会反噬**——要自适应就用 `clamp()` + `svh`，别回头问 JS。

### 负 z-index 会穿到祖先背后

水印图标用 `-z-1` 想「垫在文字下面、但在卡片底色之上」。卡片自己**没有层叠上下文**时，负 z-index
会一路穿到祖先（`#app` / `Inset` 那层 `bg-background`）后面，平时根本看不见；只有在换屏过渡那一刻，
动画层带 `opacity < 1` 凭空生成了一个层叠上下文，它才突然冒出来——症状就是「小图标只在过渡动画播放
时显示」。修法是给卡片加 `isolate`（总览那排卡片统一在 `OverviewCard` 里做，一处管全部）。

## 题库格式

统一结构：

```json
{
  "mode": "quiz",              // 可选，默认 "quiz"
  "title": "计算机基础",        // 可选，题库标题；省略时用文件名 / 剪贴板名
  "state": "hash.payload",     // 可选，进度备份；LLM 生成的题库应省略
  "questions": [ /* 必需 */ ]
}
```

- `questions` — 必需。按 `mode` 校验（`src/quiz/modes/`）。
- `mode` — 可选，`"quiz"`（默认）或 `"memory"`。非法值报错。**省略时按 `"quiz"` 解析**，所以记忆题库必须显式写 `"mode": "memory"`，否则会因为题目没有 `type` 而校验失败；两份 LLM Prompt 都要求输出 `mode`。
- `title` — 可选字符串。导入时优先用作题库名称；缺失 / 空串 / `null` 时回退到文件名（文件导入）或「剪贴板题库」（剪贴板导入）。两份 LLM Prompt 都允许 AI 顺手生成它。
- `state` — 可选字符串。导入时若解出的 hash 已存在，UI 会询问是否用文件里的进度覆盖当前进度。

导出（`formatBankFile`）写出 `{ mode, title?, state?, questions }`；`exportBank` 会把题库名称写进 `title`、并把当前进度编码进 `state`，所以导出再导入能带回名称与进度。

## 记忆模式（memory）

记忆模式的题目是**第五种题型**：`type: "memory"`，没有 `options`、`answer` 恒为字符串。它和刷题四型共用同一套注册表、判分接口与 UI 组件，所以记忆模式几乎没有专属样式——答题卡片、总览列表、进度条、设置面板全部复用刷题模式的实现。

题库文件示例（`type` 可省略，导入时补成 `"memory"`）：

```json
{
  "mode": "memory",
  "questions": [
    { "id": "m1", "type": "memory", "question": "取得进步", "answer": "make progress" }
  ]
}
```

校验：`memoryModeDef.validateQuestions` → `validateMemoryQuestions`（`src/lib/validateQuestions.ts`）→ 通用层 `validateQuestionsWithType` + `src/quiz/types/memory/logic.ts` 的 `validate`。`questions` 非空、`id` 唯一、`question` / `answer` 非空字符串；写了 `type` 就只能是 `"memory"`。

### 两个必须分开的概念

- **复习完成（轮内）**：这一轮里这张卡还要连对几次。学习模式要求 N 次；复习模式默认 1 次，**答「忘记」或「模糊」后提到 N 次**。目标次数在 session 上是 `reviewTarget`，落盘副本是 `sessions.review.targets`（见「复习」小节）。
- **掌握（阶梯）**：`level` / `nextDue` 那条 1/2/4/8… 曲线。**忘记**把它归零（回第 1 级）、**模糊**让它退一级；答对本身不推进它——推进发生在「本轮复习完成」那一刻。走完 M（`graduateLevel`）次才变成「已掌握」，此时 `level` / `streak` 一起清零。

> 一句话：学习流的 `progress.streak` = 轮内连对计数（复习流的连对在 `sessions.review.streaks`），`progress.level` = 掌握阶梯。两者互不干扰。

### 三条必须分开的计数（复习进度条）

| 计数 | 含义 | 存在哪 |
|---|---|---|
| `doneIds` | 今天**过关**的卡（连对达标） | `sessions.review.doneIds`（进度条分子） |
| `touchedIds` | 今天**答过**的卡（含忘记 / 模糊） | `sessions.review.touchedIds`（只做统计） |
| `queue` | 上次排的顺序 / 停在哪一张 | `sessions.review.queue`（**只是顺序提示**） |

- 分子 = `doneIds.length`；分母 = 分子 + **今天还能复习的数量**（`reviewQueueToday` − `doneIds`）。
  首页 `reviewableCount`、复习入口的队列、进度条分母**必须是同一个判据**，
  否则就会出现「首页说 3 道、点进去 39 道」（真踩过）。
- **盘上的 `queue` 不是计划本身**：跨天续做时它会留着已经被推到未来的卡。
  开轮时按 `reviewQueueToday` 重建（盘上那份只贡献顺序与 `currentId`），
  不能拿 `queue.length` 当分母。
- **答过 ≠ 过关**：答「忘记 / 模糊」只进 `touchedIds`，不进 `doneIds`；那张卡留在队列里等连对。否则会出现「进度条 5 / 5，但队列里还有卡、首页说还有一道待复习」。
- `doneIds` 同时是**墓碑**：一张卡一旦过关，任何旧 `targets` 都不能把它复活。

### 会话要跟着盘上那份走（外部写入必须广播）

`MemorySession` / `QuizSession` 都持一份**内存快照**：构造时读一次盘，之后靠自己的
`save()` 单向下写。而同步（`applyRemoteState`）是**第二个写入方**——它写完盘，
内存里那份不知道。线上表现就是「手机上复习到 1 / 10，同步到电脑还是 0 / 9」：
屏上还是构造时那份「今天没开过复习」，点「复习」便按旧快照新建一轮（今天到期 9 道），
还把盘上的 1 / 10 覆盖回去。

所以规矩是：**任何外部落盘都要广播，持有副本的一方自己重读**。

- `applyRemoteState`（唯一的外部落盘入口）写完后 `notifyStorageWrite(key)`
  （`src/lib/storageBus.ts`）；`store.ts` 的 `subscribeStoredStateWrite` 把键级
  通知转给订阅者
- `MemoryView` / `QuizView` 在 `onMount` 订阅、卸载退订；键对得上就调
  `reloadFromStorage()`
- 会话里那些要驱动界面的字段（`MemorySession.savedSessions`）必须是 `$state`：
  普通字段即使内容换了也不会触发重渲染，表现成「盘上已经 1 / 10，屏上还是旧的那份」
- `reloadFromStorage()`：**空闲时以盘上为准**（这才是「换设备接着做」的落点）；
  正在跑（学习 / 复习进行中）时与盘上那份 `mergeSessions` 合并且**保留本机队列
  顺序**，不打断用户
- 重读期间 `isReloading = true`，`save()` 一律不写——否则半成品会把刚合并好的
  那份盖回去
- `startLearning` / `startReview` 入口**再读一次盘**：判据只能是「盘上有没有能
  接上的会话」，不能信内存里那份旧快照

### 两条流（`MemorySession.svelte.ts`）

会话骨架与 `QuizSession` 一致：`appState: RuntimeState` + `currentQuestion` / `showResult` / `isCorrect` / `selectedAnswers` / `submit()` / `advanceQuestionFlow()` / `copyCurrentQuestion()`，所以 `QuestionBody` / `QuestionActions` 式的 UI 可以直接套用（每个动作要在同一帧内写入 `selectedAnswers` 再 `submit()`，答案页才会出现）。额外多一个 `run: "idle" | "learning" | "reviewing"`（首页 / 学习 / 复习），它是 `flow.run.kind` 的投影。

**会话模型**（`src/features/memory/session.ts`，纯函数）：学习与复习各一份记录，存在 `StoredState.memory.sessions`，**可同步**。判据统一是「盘上有没有一份能接上的会话」——不靠内存里的标记位。

- **学习新的题目**（`startLearning` → `run = "learning"`）
  - **本轮 = 一个对象**（`sessions.learning.round`，模型在 `src/features/memory/round.ts`）：
    `{ goal, cardIds, masteredIds, answers }`。三条不变式**构造 / 读盘时都成立**：
    `masteredIds ⊆ cardIds`、`1 ≤ goal ≤ cardIds.length`、池子 = `cardIds - masteredIds`
  - **进入时先看有没有能接上的会话**：同一轮（`round.cardIds` 一致）且还没学完 → 接着打开，队列 / 当前题 / 已掌握原样恢复；否则开新的一轮
  - **活动题目池 = 本轮这一批还没学完的卡**：`syncPoolToRound()` 按 `round.cardIds - round.masteredIds`
    重建 `activePool`（保留原有的 `consecutiveCorrect`）。池子**不是**第二份真相，别直接往里加卡；
    **记忆模式的 `activePool` 不落盘**（`save()` 永远写空池子），学习池由 `round` 重建、复习队列由 `sessions.review` 恢复
  - **任何「整份替换 appState」之后都要把运行态池子接回来**（同步写回、导入、重读）：
    `reloadFromStorage` 里先留一份内存里的 `activePool`，学习轮再按新的 `round` 走一遍
    `syncPoolToRound()`。盘上那份池子对记忆模式恒为空，直接整份替换会丢轮内连对
  - **出题判据不能看池子**（`selectNext`）：复习看 `review.reviewed`（今天已过关）、
    学习看 `round.masteredIds`（本轮已掌握）、题目不存在就看 `lookupQuestion`。
    以前要求「id 必须还在 `activePool` 里」，于是同步写回把池子清空之后，队列里每一张卡
    都被判成"不在池子里"逐个丢弃——点完「现在合并」，点「下一题」就说今天复习完了
  - **每掌握一题就补一题**（默认）：`graduateInLearning()` 记进 `round.masteredIds` 后调 `refillRound()`，
    从「没学过的 + 学到一半的」里补一道进 `round.cardIds`（`selectionMode` 只决定补进来的顺序，
    **池内出题一律随机**），新卡同时排进本轮队列
  - **「每轮限定题数」（`lockRoundPool`）**：打开后开轮时挑一批就把这一轮定死，`refillRound()` 直接返回、
    绝不引新卡，于是池子只会随着毕业变小，这一批学完本轮结束。这一批就是 `round.cardIds`（落盘、
    只收不放：毕业 / 被标熟的卡仍留在里面，否则刚被 `masterQuestion` 摘掉的卡会被补位逻辑立刻捞回来）。
    关掉开关时中途改设置不影响已经开着的那一轮
  - **本轮判定**：`memoryRoundDone(round) >= round.goal` 就结束（`graduateInLearning` 里判）。
    目标是**开轮时收敛过的**——`createMemoryRound` 取「设置里的 `roundTarget`」与「这一批有几道」的小值，
    所以「设置 5 题、题库只剩 3 道可学」时这一轮的目标就是 3，进度条 0/3、结束 3/3。
    **别再让目标停留在设置值**：那正是「学两题后结束本轮，下次学到第 3 题就突然结束」那条 bug。
  - `finishLearningRound("bank" | "pool")` 只剩兜底（题库被改 / 这一批的卡在总览里被标熟 / 旧数据）：
    `"bank"` =「题库里没有更多新卡片了」、`"pool"` =「本轮这一批就这些了」——两者都**不报成功音效**
  - 本轮结束时把 `memory.learnedDay` 写成当天（`dayKeyOf(now)`）并落盘：首页据此把学习入口降一档颜色。中途退出（`exitSession`）不算学完一轮，`learnedDay` 不动
  - **可中断续学 / 可跨天**：`sessions.learning` 整份落盘，学到一半退出、刷新、换设备都能接着学；**只有学完这一轮或点「结束本轮」才删掉这份会话**（跨过凌晨 5 点不删——一轮就是一轮）
  - **「学到一半」属于这一轮**（`state: "learning"`）：`streak` 是轮内连对、`lapses` 是这一轮答错几次。所以「结束本轮」会把**这一批**的「学到一半」退回「未学习」（`endRound` → `resetLearningCards(round.cardIds)`）——「未学习」在模型里只有一种表达：**没有那条进度**。以前只把 `streak` 清零、状态留着，于是热力图 / 总览里它们永远显示「学习中」，那几张卡其实哪儿也不在。只动这一批：别的卡上的「学到一半」是它们自己那一轮的账（跨轮继承连对，学完一轮留下的就属于这种情况）
  - **退出时一道都没答的一轮会被丢掉**（`exitSession` → `dropUntouchedRound`）：判据是轮自己的账 `isMemoryRoundUntouched(round)`（`answers === 0` 且没掌握过一张），**不看 `progress`**——这批卡里可能带着上一轮留下的「学到一半」，拿进度当判据的话「点开学了又退出」会永远被当成「接着上一轮 · 已掌握 0 / N」。`submit()` 里每答一次自评就 `markMemoryRoundAnswered()`
  - 更彻底的一步：整份存档在退出时如果 `isUntouchedStoredState`（没进度、没会话、没墓碑戳、设置与 UI 都还是默认值）成立，**连 key 一起删掉**（`removeStoredState`），题库回到「刚导入、还没开始」。判据刻意整份对比——设置被改过就不删，别让一次退出把调好的值带走；只剩 `currentRound`（答题计数，记忆模式不读它）不算内容
  - **学到一半去复习，池子不会被顶掉**：复习轮借 `activePool` 当到期队列；学习轮**不需要暂存位**，
    它随时能由 `round` 重建（`startLearning()` 里 `syncPoolToRound()` 一次就恢复），
    成员与顺序（`cardIds` 的顺序）都跟去复习之前一样
  - 要拿「学习池」**一律**用 `session.round`（或 `startLearning` 之后的 `activePool`），
    不要在复习轮里直接读 `activePool`——那时它是到期队列
  - 题干页只有大字号题干 + 「忘记 / 模糊 / 知道」三个按钮（`outline` / `secondary` / `default`）；点任意一个都只做两件事：题干回到常规字号、展示答案
  - **三档自评**（编码见 `src/quiz/types/memory/logic.ts` 的 `MEMORY_ANSWER_CODE`）：
    - `知道`（1）→ 轮内连对 +1
    - `模糊`（2）→ 轮内连对**不变**（不加也不减），复习阶梯 `level - 1`（最低停在第 1 级），按新阶梯安排下次复习；本轮目标和「忘记」一样提到 N，完成本轮时同样不推进阶梯（否则退掉的那一级立刻被加回来）
    - `忘记`（0）→ 轮内连对清零、复习阶梯归零（`level = 1` / 明天）、`lapses` +1
  - **反馈是一档对一档的**（`MemorySession` 的 `FEEDBACK_BY_KIND`，档位类型 `FlashTone` = `correct` / `fuzzy` / `wrong`）：
    知道 = 绿光 + `check`、模糊 = **黄光 + `warning`**（两声同音的轻推，不升不降）、忘记 = 红光 + `error`。
    模糊**不是**「答对的一种」——它不进连对、不计错，所以既不该亮绿光，也不该借答对的音。
    以前把它折进 `correct`，结果三种自评只有两种反馈；`FlashContainer` 按档位选动画类名，
    `isCorrect` 只管判分 / 连对，不再兼任「反馈长什么样」
  - 「下一题」时连对达到 N（`correctStreakToMaster`）→ 结算为「复习中」（`level = 1`，第 1 次复习安排在明天）并离开 `activePool`；没连够则排到队尾，本轮继续
  - **答案页的反悔入口按刚选的那一档给**（`memoryAnswerDowngrades`，与刷题模式的「视作正确」方向相反：那边是错→对，这边是对→错）：
    - 选了「知道」→ 「记错了」（改判成忘记）/「模糊」（改判成模糊）/「下一题」
    - 选了「模糊」→ 「记错了」/「下一题」
    - 选了「忘记」→ 只有「下一题」
    - 改判基于 `preSubmitState` 重算，反复点不会叠加；`markAsWrong` / `markAsFuzzy` 各自带一档守卫（忘记不能再降级、非「知道」不能改判成模糊）
- **键盘**（`src/quiz/types/memory/logic.ts` 的 `getKeyboardAction`；`MemoryView` 只做窗口级动作，题目级动作统一从题型注册表分发）：
  - 题干页：`Space` / `Enter` = 知道，`'` = 模糊，`;` = 忘记
  - 答案页：`Space` / `Enter` = 下一题，`'` = 改判成模糊，`;` = 记错了
  - 四个动作的统一说明（设置面板最底部那份列表就是照这个写的，**只列这四条**）：知道 / 下一题 = `Space`·`Enter`、模糊 = `'`、忘记 / 记错了 = `;`、复制当前题目 = `⌘/Ctrl+C`。按键常量在 `src/quiz/types/memory/logic.ts`（`MEMORY_KEY_FUZZY` / `MEMORY_KEY_WRONG`），**不要**在组件里另抄一份
  - `Esc` = 退出本轮（回首页，下次接着这一轮）；`⌘/Ctrl+C/W/E/I/O` = 复制题目 / 导入 / 导出 / 设置 / 总览；`⌘/Ctrl+⇧+I` = 全局设置（应用级，必须赶在下面那个 `mod` 分支前放行，否则会连记忆设置一起切了）
  - 「该不该拦这次按键」的判定**只有一份**：`src/features/appShortcuts.ts` 的 `createAppKeyboardHandler`，两个视图各自装上（`createAppKeyboardHandler(session, uiActions)`）。输入框 / 对话框 / 输入法组词不介入，`Space` / `Enter` 落在按钮等交互目标上时让给原生点击。**不要**在组件里重写一套判定——漏掉 `isInteractiveTarget` 会让答案页的 `Space` 双触发（原生点击 + 全局处理器各跳一题），而两份实现分头演化正是 ⌘S / ⌘N 在记忆模式里失效的原因
- **复习**（`startReview` → `run = "reviewing"`）
  - 进入时按 `sessions.review.day` 分两种：
    - **今天**的 → 接着打开：队列顺序、当前题、`doneIds` / `targets` / `streaks` 全部留着（这就是「3 / 5，换设备还是 3 / 5」）
    - **不是今天**（昨天 / 没有 / 时钟偏快留下的未来记录）→ 新建今天这一份，**计数归零**（`doneIds` / `touchedIds` / `targets` / `failed` / `streaks` 全部清空）——今天是一轮新的，卡片按常规到期重来。连对要求跨天作废，别让「昨天差一次没补完」变成今天的包袱
  - **队列一律由 `reviewQueueToday()` 重建**：盘上那份 `queue` 只贡献顺序与 `currentId`，里面不属于今天这一批的 id（已经被推到未来的 / 已掌握的）必须剔掉。以前跨天时把旧队列整份并进来，于是它每天只增不减，出现「首页说 3 道、进度条 1 / 39」
  - `createReviewSession` **保持传入的顺序**，只有合并（`mergeReviewSession`）时才为了收敛而排序——`doneIds` 的顺序就是「今天先过了哪几道」，别在创建时顺手排掉
  - 队列 = 今天到期的（`state === "reviewing"` 且 `nextDue` ≤ 今天）+ 今天还没补完连对的（`retryTargetsToday()`，**只认今天的会话**）。`reviewQueueToday()` 是唯一判据，首页 `reviewableCount` = 它减去今天的 `doneIds`，进度条分母 = `doneIds` + 它
  - 答对：只把本轮连对次数 +1（`sessions.review.streaks`），**不动掌握阶梯**；连对达到本轮目标（默认 1）才算「复习完成」→ 加进 `doneIds`
    - **本轮没失败过** → 完成时才推进阶梯（`level + 1`，下次隔 `2^(level-1)` 天）；`level` 超过 M → 已掌握（`level` / `streak` 清零，不再出现）
    - **本轮失败过** → 阶梯保持 `resetReview` 写下的 `level = 1`、明天到期，**完成时不再推进**（并把轮内连对清零）。否则答错那张会被推成和一次答对那张同样的间隔
  - 忘记：掌握阶梯 `resetReview` 归零（`level = 1`、`nextDue = 明天`）、`lapses` +1，**并把本轮目标提到 N**——这张卡必须在本轮里重新连对 N 次才算复习完；中途再答错就再清零。它进 `touchedIds`，**不进 `doneIds`**
  - 模糊：`fuzzyReview` 把阶梯**退一级**（`level = max(1, level - 1)`，最低停在第 1 级）并按新阶梯安排下次复习；**轮内连对次数不变**，但和「忘记」一样把本轮目标提到 N、计入 `failed`——补完连对时同样不推进阶梯。`lapses` 不动
  - **降级的卡不推进阶梯**：`failed` 只用来决定「本轮完成时要不要推进阶梯」；它和 `targets` / `streaks` 一起落盘，退出 / 刷新 / 换设备后仍然生效
  - 失败**不会**回到「学习中」
  - **收尾不删会话**：队列走完后 `sessions.review` 留着（`doneIds` 就是「今天过了哪几道」这个事实，进度条停在 5 / 5）。第二天开轮时整份换成新的一天（`startReview` 里按 `day !== today` 重建），不并旧队列
  - **首页标熟要同时剔落盘会话**（`dropFromSavedReview`）：`buildReviewSession` 只在复习轮跑着时读 `flow`，在首页点「标熟」时 `flow` 是 `idle`，那条路径不经过它。不直接改盘上那份的话，「标熟一张还欠连对的卡」之后待办仍在，下次复习又把它拉回来（并带上新的 `rev`，否则同步时被旧快照盖掉）
  - `reset()` / 导入进度会清掉整份 `sessions`（先 `finishRun()` 再清，否则 `exitSession` 的第一步会把「重置前那一轮」又写回盘上）
  - 判分流里**不要**先改 `appState` 再 `writeProgress`：后者是从 `base` 重建整个 `memory` 段的。会话记账一律走 `flow`（`setReviewTarget` / `addTouched` / `addReviewed`），由 `save()` 的 `buildReviewSession` 收成落盘那份

会话的落盘由 `save()` 统一收口：`buildLearningSession()` 收 `round + flow`，`buildReviewSession()` 收 `flow.review`，合成 `memory.sessions`。读完这一节请记住一句话：**`progress` 是长期进度，`sessions` 是「今天 / 本轮」的脚手架，两者都要落盘。**

> **落盘时机**：`submit()` / `startReview()` / `exitSession()` 会 `save()`，`advanceQuestionFlow()` 里的结算（复习晋升一级、学习轮 `markMemoryRoundMastered`、补题、清待办）也**必须立刻 `save()`**——否则答完题点「下一题」后直接关页面会丢掉这次推进（表现为卡片又回到今天到期、本轮少算一张）。

### 出题顺序

- 「顺序刷题」**只影响挑哪一批新题入池**（按题库原顺序取前 N 张还没学过的卡）；随机就是随机抽 N 张
- **入池之后本轮内部一律随机出题**，复习模式同样打散（不再按逾期天数排序）

### 子路径（`/<hash>/learn`、`/<hash>/review`）

刷新页面不再把人踢回首页，靠的就是 URL 上这两段（路由本体见「关键模块」里的 `src/features/routing/`）。

- 会话 → URL（`MemoryView` 里第一个路由 effect）：`run` 变 learning / reviewing 就 `router.setMode(...)`，
  回 `idle` 时**只有 `previousRun !== "idle"` 且 URL 还停在子路径上**才跟回首页
- URL → 会话（第二个）：`/learn` 且 `session.run === "idle"` 时，
  **`hasOngoingRound` 为真（池子里还有没学完的卡）才 `startLearning()`**，否则回首页——
  刷新不该凭空开一轮新的；`/review` 直接 `startReview()`，它今天就没什么要复习的自然什么都不做
- **顺序有讲究**：`URL → 会话` 那条**不能**依赖对面先跑。早期版本让「会话 → URL」无条件写
  `run === "idle" ⇒ home`，而应用打开那一刻会话必然是 `idle`，于是 `/learn` 刚读出来就被冲成
  首页，整条功能静默失效（两个 effect 的执行顺序在 Svelte 里没有保证，别赌）
- 这两段是**同一次会话的一部分**，所以 `setMode` 走 `replaceState`：后退键该回到「上一个题库」，
  而不是在首页 / 答题区之间反复横跳

### 状态机

`未学习`（`progress[id]` 不存在）→ `学习中`（`state: "learning"`，看 `streak`）→ `复习中`（`state: "reviewing"`，看 `level` / `nextDue`）→ `已掌握`（`state: "mastered"`，之后不会再出现）。

- 复习降级只调整复习阶梯（忘记归零 / 模糊退一级），不回退到「学习中」
- 学习中失败只清零 `streak`
- 已掌握是终态，`mastered` 的题不再进入任何一条队列
- **「学习中」的卡不能掉队**：它有进度条目、进不了「未学习」，所以只要它不在活动池里，`fillActivePool()` 就要把它收回来（判据是 `state === "learning"`，不只是 `progress[id] === undefined`），并且把 `progress.streak` 接回池子条目的 `consecutiveCorrect`。首页「学习」入口的可点击性也按 `learnableCount`（未学习 + 学习中）算，不然孤儿卡会变成永远点不到的死卡

### 复习曲线

- 第 `level` 次复习的间隔 = `2^(level-1)` 天：1、2、4、8、16…（`memoryIntervalDays`），单级封顶 `MEMORY_MAX_INTERVAL_DAYS = 365` 天
- 默认掌握阈值 `MEMORY_DEFAULT_GRADUATE_LEVEL = 7` → 第 7 次复习隔 64 天，整条曲线累计 127 天（`cumulativeIntervalDays`）
- `reviewProgress` 给 UI 用：`(level - 1) / graduateLevel`，已掌握恒为 1

### 日期与「今天」（凌晨 5 点换日）

两套表示（`DayKey` 与 `nextDue`）的定义与换日规则在「状态模型 · 日期与「今天」」那一节，
这里只写记忆模式侧的用法：

- `studyDay(timestamp)` 留在 `algorithm.ts`（返回学习日 0 点锚点），只给 `nextDue` 那套用：`isDue` = `startOfDay(nextDue) <= studyDay(now)`，排下次复习 = `addDays(studyDay(now), 间隔天数)`。**新代码不要再拿它当日期键**（换时区就对不上，见 `day.ts` 文件头）
- UI 侧（`MemoryOverview`）算「今天 / 明天 / N 天后 / 逾期 N 天」用 `overdueDays(item, session.now)`，别自己减时间戳
- 推论（有意为之，和 Anki 的「次日开始时间」一致）：**凌晨 2 点学出来的卡，凌晨 5 点就到期**——因为 2 点还算「昨天」，它的「明天」指的就是从 5 点开始的这一天
- 这个 5 点只作用于**记忆模式**的复习到期判断；刷题模式没有日期逻辑

### 设置

记忆模式的设置分两处存放，但 UI 在同一个面板里：

| 设置 | 存放位置 | 默认 / 边界 |
|------|----------|-------------|
| 连续正确次数 N | `BankSettings.correctStreakToMaster` | 3 / 1–10 |
| 学习顺序 | `BankSettings.selectionMode` | `random` / `sequential` |
| 掌握阈值 M（复习几次算已掌握） | `MemoryBankSettings.graduateLevel` | 7 / 3–10 |
| 一轮掌握题目数（= 池子容量） | `MemoryBankSettings.roundTarget` | 5 / 1–50 |

> 记忆模式**不提供**「每次学习数量」：池子容量跟着 `roundTarget` 走。面板里也没有这一项。
> 复习答错**没有**可设置的次数：答错就把本轮目标提到 N（同时在原地继续出现，直到连对 N 次），掌握阶梯归零、明天从 1 天重来。

`MemorySession.updateBankSettings` / `updateMemorySettings` 改完立即 `saveState`；`reset()` 只清 `progress`、保留设置，并把调试用的时间偏移一起清零。

调试用的「时间修改」控件（`src/features/memory/devClock.ts` + `MemorySession.debugAddDay/debugDayOffset/debugResetDays`）只在 `debugOn()`（`@/lib/debug`）时显示；删掉这三处即与原始代码一致。

### UI

- `src/App.svelte` 按 `activeBank.mode === "memory"` 渲染 `MemoryView`
- **对话框焦点**：总览（`QuizOverview` / `MemoryOverview`）用 `onOpenAutoFocus` 阻止默认行为后聚焦搜索框，且 `isCoarsePointer` 时（触屏）不聚焦，免得弹键盘；**设置面板（`Settings` / `MemorySettings`）只 `preventDefault()`**——默认行为会把焦点丢给第一个可聚焦元素，也就是「修改名称」输入框，打开设置不该直接进输入态
- `src/components/memory/`：
  - `MemoryView`：版面与 `QuizView` 一致（同一个 `ViewShell`：三块固定 + 一块滚动 + 底部工具栏：左设置、右总览）；窗口级快捷键（复制 / 导入 / 导出 / 设置 / 总览 / Esc 退出本轮）也在这里。**`ViewShell` 本身不参与换屏过渡**，只有滚动区那层内容进 `SwapFade`（否则底部工具栏会跟着缩放淡出，看着像「图标抖了一下」）；三块固定内容各自只写 `in:swapIn`、**不写 `out`**——退场时若淡出，这两百毫秒里它们还占着高度，收起来时刚居中的首页内容又得跳一下
  - **答题区那一行**（`MemoryRoundActions`，`data-slot="memory-round-actions"`）：左边「退出本轮」（`IconArrowLeft`，`exitSession`：回首页、这一轮留着；**一道都没答就退出是例外——这一轮一并作废，见 `dropUntouchedRound`**），中间一条半透明分割线，右边「结束本轮」（`ConfirmActionButton` + `hand-stop`，点两下确认 → `endRound()`：本轮作废，**同样回首页**，下次点「学习新的题目」是新的一轮；第一下只把文案换成「确认结束」，字数一样所以宽度不跳）。两个词不能混：退出留着这一轮，结束把它作废
    - **「结束本轮」只有学习轮有**：复习队列就是「今天还欠什么」，没有可以结束的一轮，所以 `session.run !== "learning"` 时分割线与那颗按钮整块不渲染，整行只剩「退出本轮」
    - 两颗按钮各带一句 tooltip：退出 = 「暂时退出 + `Esc` 键帽 / 保留进度」，结束 = 「完全退出 / 下次开启新一轮」
    - **平时只有箭头露着**（100%，点了不生效），分割线与「结束本轮」藏在原位（`opacity: 0`）；指到箭头上（或焦点进来）三部分才依次向右就位、两颗按钮到 60%，鼠标再压到哪一颗上它才回到 100%
    - **触发区只有箭头那颗按钮本身**，不是整行：`onmouseenter` 挂在按钮上、`onmouseleave` 留在整行上——从箭头移到右边的「结束本轮」不会中途收起来，而指针从这一行的别处扫过也不会点亮
    - **版面模型：壳不动，动的是壳里的元素**。三部分各有自己的壳（`data-reveal-part="exit|divider|stop"`，flex 项，占的就是最终位置），壳本身不参与动画；未点亮时里面的元素往左挪 8px 待命、`opacity: 0`，点亮后 `translateX(0)` 并淡入。**全部动画只有 `transform` 与 `opacity`**——没有宽度 / margin 动画，也就没有 slider 那种「擦出来」的效果
    - **唯一的例外是「退出本轮」的文案**：它必须现量宽度（Svelte 过渡 `expandLabel`，宽度 0 → 自然宽度 ＋ 淡入），长出来的这点宽度会把后面两个壳一起推向右（`min-width: 0` 不能省——flex 项的 `min-width: auto` 会把宽度动画顶回去）
    - **三档透明度**：未点亮 → 只有箭头 100%（其余全 0）；点亮 → 箭头与「结束本轮」60%、分割线 100%；鼠标压在某颗按钮上 → 它自己 100%
    - **未点亮时两颗按钮都点不动**，但两条路的做法不同：分割线与「结束本轮」的壳是 `pointer-events: none`；箭头那颗的壳必须一直可命中（它就是触发区，拦了指针就 hover 不开），所以「未点亮不可点」判在它的 `onclick` 里。两处都用「不可点」而不是 `disabled`——后者会让键盘 Tab 不进来，而这条路的键盘入口正是 `focusin` 点亮
    - 节奏：`cubicOut` 进场 / `cubicIn` 退场（样式块里写成同值的 `cubic-bezier`），相邻 55ms 延迟。**进场从左往右**（文案 → 分割线 → 结束按钮），**退场反过来**（最后出现的先走、文案垫底）。所以每部分挂着两套延迟：`--reveal-delay-enter` / `--reveal-delay-leave`，别合并成一个。时长与间隔在脚本里定，再注入成 `--reveal-*` 变量给 CSS 用（数值只此一份）
    - `data-reveal-part` 必须打在本组件模板里的**壳元素**上：样式块是带作用域的，子组件（`Button` / `ConfirmActionButton`）渲染出来的 `<button>` 拿不到作用域类，选择器匹配不上（svelte-check 会报 Unused CSS selector）
    - tooltip 挂在**按钮自己**身上时，`{...props}` 必须排在 `onclick` 前面，而且 `ConfirmActionButton` 那侧要先用 `tooltipProps()` 把 trigger 属性里的 `onclick` 摘掉——它的 `{...restProps}` 排在自己的 `onclick` 之后，整包透进去会让按钮点不动
    - 别在 `<script>` 的注释里写「见文件末尾的 `<style>`」这种字面量：Svelte 解析器会把它当成真标签，报一句莫名其妙的「`<script>` was left open」（同一句话坑过一次，改说「样式块」）
    - `isCoarsePointer`（触屏）时直接常亮：没有 hover，压暗 / 藏起来就等于永远点不到「结束本轮」；键盘则靠 `focusin` / `focusout` 点亮（`data-revealed` 是这一行的抓手，测试也用它）
  - `MemoryHome`：首页（顶部是题库名大字），两个入口与统计卡都用现有 `Button` / `Card`。每种状态配一个水印图标（沿用 `QuestionBody` 空状态那种大图标 + `opacity-20 -z-1`，**卡片上必须加 `isolate`**，见「负 z-index 会穿到祖先背后」）
    - **学习入口四态**（`learnableCount` 是否 > 0 × `session.learnedToday`）：
      | 状态 | 条件 | 外观 | 可点 |
      |---|---|---|---|
      | `due` | 还有得学，今天还没学过一轮 | `variant="default"`（黑底白字） | ✅ |
      | `extra` | 还有得学，今天已经学过一轮 | `variant="outline"`（白底） | ✅（点了就是再学一轮 / 加学） |
      | `done` | 没有新卡了，今天学过一轮 | `variant="ghost"` + `disabled` | ❌ |
      | `empty` | 没有新卡了，今天也没学 | `variant="ghost"` + `disabled` | ❌ |
    - **复习入口三态**（`reviewableCount` = 到期 + 待补连对）：有得复习 → 黑底可点；没有到期但还有复习中的卡 → 「今日已复习完」灰掉；连复习中的卡都没有 → 「没有到期的卡片」灰掉
    - 学习入口的提示：「接着上一轮 · 已掌握 X / Y」（续未完成的轮）／「还有 N 张没学完 · 这次 M 张」（新开一轮）／「今天已经学过一轮 · 还有 N 张没学完」（`extra`）
    - **可点击性**：学习入口的 `due` / `extra` 与复习入口的「待复习」可点，其余状态 `disabled`
    - **颜色**：可点击且今天还没学过 → `variant="default"`（`--primary` = 黑底白字）；学过一轮但还能加学 → `variant="outline"`（白底）；没得学 → `variant="ghost"` + `disabled`。**不要自己写黑底白字的 class**，颜色一律走 shadcn variant / 主题变量
  - `MemoryQuestionMeta`（固定顶栏）/ `MemoryQuestionBody`（滚动区）/ `MemoryQuestionActions`（固定底栏）/
    `MemoryRoundActions`（本轮操作行）：记忆模式的内容层，三块分别对应 `ViewShell` 的三个槽。
    顶栏是题型图标 + 题号 + 复制 + `StreakIndicator`（**传 `readonly`**：刷题模式那个「双击标记为已掌握」
    在记忆模式没有对应语义——掌握只能靠连对够次数毕业，接了 `onMaster` 只会把卡从本轮队列里静默丢掉）。
    滚动区里**没有选项**，题干在「只展示题干」时放大、进入答案页回到常规字号（动效见下面「答题区的动效」）
  - `MemoryStatsCards`：首页与总览共用的三张统计卡（第一张是四类数字 **未学习 / 学习中 / 复习中 / 已掌握**，加起来等于「共 N 张卡片」；另外两张是「今日待复习」=`reviewableCount`、「目前」= 学习中 + 复习中）。**DOM 是手写的三份**，不是「每张卡一个对象 + 一个共用模板」——后者一抽就走形（字号 / 间距全变）。卡片只负责底色与 `h-full`，宽度交给调用方（首页网格 / 总览 rail 的 `min-w-52`）
  - `MemoryProgressBar`：**只是 `ProgressBar` 的适配器**——把「本轮已完成 / 本轮总数」映射成
    `stats`（已完成 → `mastered`、剩下的算 `learning`），并传 `interactive={false}`（记忆模式不做聚焦放大）
    与 `rightValue`（记忆口径的右数字是总数，刷题是「进度范围末端」）。数字滚动动画、完成时的庆祝高亮、
    细条样式全部来自那一份 `ProgressBar`；学习轮用 `label` 传「3/5」，复习轮留空显示百分比
  - 热力图：**两个模式共用 `components/overview/HeatmapCard.svelte`**（卡片内标题 + 列优先网格 + 按列虚拟化 + tooltip），
    模式差异只剩「状态 → 底色 + 标记」：记忆模式在 `features/memory/overview.ts`
    （`未学习` = 灰底、`学习中` = 灰底 + 一个掌握度色的点（`streak/streakToLearn`，越接近学出来越绿）、
    `复习中` = 橙→绿按 `(level-1)/graduateLevel` 插值（**今天到期才加点**）、`已掌握` = 绿底 + 对勾），
    刷题模式在 `features/quiz/overview.ts`
    （答错过未掌握 = 红 + 点、答错过已掌握 = 黄（不画标记）、全程对未掌握 = 黄 + 点、
    全程对已掌握 = 绿（不画标记）、没排进活动题池 = 灰底）。
    `cells` 是函数而不是数组：首帧只画占位，下一帧之后才算颜色（打开总览先看见窗口）
  - 筛选栏：**两个模式共用 `components/overview/OverviewFilterBar.svelte`**（图标 + 「展示卡片」+ 点线 + 搜索框 + 筛选按钮，展开后成组 ToggleGroup）；分组与文案由调用方给，记忆模式的分组是「学习进度」与「复习进度」，筛选状态在 `src/features/memory/filters.ts`
  - `MemoryOverview`（在 `src/components/overview/`）：总览，与刷题模式的 `QuizOverview` 共用同一套外壳（见「总览窗口」一节）；每行是「题干 + 复制按钮 + 一句话状态 + 题号」，**不放连对圆点指示器**（状态用文字表达），点热力图小方块会滚到对应卡片。那句状态文字本身是 `MemoryMasteryButton`（点两下「标熟」）
    - 列表直接复用 `components/overview/OverviewList.svelte`：`withHeaders={false}`（记忆模式只有一种题型，不要那条 sticky 分组头）+ 一个 `row` snippet 画自己的行。**自定义行的根节点必须自己打 `data-review-question-id`**（虚拟滚动的跳转收敛靠它认「已挂载的行」）；用了 `row` 时列表不会去取 `QuizSession`（记忆模式没有 provide 它，硬取会抛错）
    - `QuestionGroup[].type` 在无头模式下没人读，但仍要给（`"memory"`）；结果为空时传 `[]`，列表据此显示 `emptyText`
    - 关闭总览要重置搜索词与筛选（与 `QuizOverview` 同一段 `$effect`），否则下次打开会看到一份「少了半题库」的列表
- 总览列表每张卡只显示**一句话**状态：`未学习` / `学习中` / `已掌握`，复习中的直接写「今天复习」「明天复习」「N 天后复习」「逾期 N 天」，不再出现「复习中」这个词，也不显示轮次进度；最右侧显示题号（与刷题模式的 `QuestionCard` 一致）
- **总览里的状态文字是「标熟」按钮**（`MemoryMasteryButton`）：第一下只是确认态（绿底 `bg-success` + `text-success-foreground` 白字「标熟」，原状态文字 `invisible` 留在原地，「标熟」绝对定位盖上去——连点两下时按钮宽度不变），第二下才 `session.masterQuestion(id)`。已掌握的卡不给这个入口（终态，只留一句绿色的「已掌握」）。**这个功能只在总览里有**，答题区、热力图、设置面板都不放第二个入口
- **算「还有几天到期」必须用 `session.now`**（它带上调试的时间偏移），不要直接 `Date.now()`；同理 `this.now` 是 getter 而不是函数，生产路径每次现算 `Date.now() + debugOffset`，这样调试里「加一天」能对已挂载的会话立刻生效（不要把偏移捕获进闭包）
- `src/components/settings/MemorySettings.svelte`：与 `Settings.svelte` 同构，顺序设置直接复用 `QuestionOrder` 组件；掌握阈值用 `$lib/components/ui/slider`（**官方 shadcn-svelte 源码原样落地**，含 `slider-track` 那层横条，别自己重写）；最底部是快捷键说明
- 记忆题型的 `Input.svelte`：只负责答案卡片（按钮在 `MemoryQuestionActions` 的按钮区，与刷题模式的「提交答案 / 视作正确」同一位置）；**不显示「答案」标签**
- 答案多段的约定：`answer` 里一个换行符 `\n` = 一个段落（`splitAnswerParagraphs`，`src/quiz/types/memory/paragraphs.ts`），答题页与总览的 `Review.svelte` 都按段落渲染并留段间距（`my-3 first:mt-0 last:mb-0`）。Prompt 只要求 LLM 输出单个 `\n`，段间距由渲染层负责
- 本轮操作行（`MemoryRoundActions`）在**固定顶栏**里、题号行之上，不随题干滚动：两颗按钮平时压到 60%、悬停点亮并向右就位（见上）
- **答题区的动效**（`MemoryQuestionBody`）：
  - **题干字号用 `Tween`（`svelte/motion`）驱动，不用 CSS transition**：字号动画要与答案 slide 共用同一条缓动（`circOut`），而 CSS 的 `transition-timing-function` 只能写 cubic-bezier / steps / linear()，没法引用 JS 缓动函数。Tween 把 0–1 的进度写进 `--reveal`（`style:--reveal={textReveal.current}`），字号档位（`--question-font` / `--answer-font` + line-height + 字重）留在组件 `<style>` 里插值，`@media (width>=40rem)` 覆盖 sm 档——响应式断点不跑到 JS 里
  - **「换了一次展示」和「同一次展示内部」必须分开**：Tween 是组件状态，不像 CSS transition 那样按元素各算。组件用 `$effect.pre` 比对 `presentationSeq` / `showResult`：序号变了就 `textReveal.set(1, { duration: 0 })` 直接落位（在 DOM 更新前，免得新题先以小字号闪一帧），只有同一次展示里 `showResult` 翻转才 `.target = 0 | 1` 走 200ms。**不要**用题目 id 当分界：同一张卡被排回队尾时元素复用，「从小变大」的假动画就回来了
  - **注意换题时元素是复用的**：`SwapFade` 换的是它内层那层 DOM，`MemoryQuestionBody` 组件本身不重建，所以 Tween 实例跨题共享——想「换题时直接落位」只能靠上面那个 `lastSeq` 比较，不能靠重新构造 Tween（早期版本试过「退场时冻结 Tween」，结果它被永久冻死，从第二题起字号再也大不了）
  - 答案卡片用 `in:slide`（只写 `in:`，没有 `out:`）滑入：高度一起动画，下方按钮是被平滑推下去而不是瞬移；`prefersReducedMotion` 时两条动画 duration 都是 0
  - 题干 + 答案区（`.question-stage`）有一段**自适应预留**：`min-height: clamp(0rem, calc(100svh - 27rem), 14rem)`。高屏留 14rem（一段答案之内展开时按钮完全不动，更长的答案才由 slide 推开），矮屏一路收到 0——**判据必须是视口高度，不能是「可不可滚」**（见「尺寸预留」一节）
  - 注意：`<script>` 里不要出现字面量 `<style>` 之类的标签文本（哪怕写在 JS 注释里），Svelte 解析器会当成真标签并报「`<script>` was left open」
- 热力图的布局 class（`.heatmap-*` / `.dotted-leader` / `.filter-collapsible`）统一放在 `app.css`，刷题与记忆两个模式共用，不要再写第二份

### 进度导出 / 导入（v9）

`src/features/importExport.ts` 的 `FORMAT_VERSION = 9`；**有 `memory` 段就走记忆分支**（一张卡都没学过的记忆题库也算，否则第 10 项不会写出、导入时 `graduateLevel` / `roundTarget` 会被重置成默认值），没有才走原来的刷题分支（刷题在 v9 仍是 9 个元素）。`memory.retry` 与学习轮的 `round` 一样**不进备份**（都属于「本轮」这种短周期状态）；`memory.settings` 里那个 `lockRoundPool` 是设置，照常跟着备份走。

```
刷题：[version, questionCount, masteredBitmapHex, activePool[][], currentRound,
      filterTypeCode, settings[], ui[], masteredMistakesBitmapHex]

记忆：[version, questionCount, "", [], currentRound, 0, settings[], ui[], "", memoryPayload]
memoryPayload = [progress[][], memorySettings[], trailing]
```

- 前 9 项结构共用，记忆分支把刷题专属字段填空值；解码端按数组长度 9 / 10 区分两种模式
- **记忆分支不能碰刷题专属字段**：`masteredIds` / `filterType` 只在刷题分支里算。提前算 `getExportedMasteredIds()` 会让「题库里已不存在的旧 id」这类刷题侧的问题把记忆模式的导出一起带崩（旧数据 / 改过题库之后很常见）
- **压缩流必须读写并发**：`deflateRaw` / `inflateRaw` 用 `Promise.all([读, 写])`。写成「先 `await writer.write()` 再开始读」会在有背压的实现上**永久挂住**（Deno 的实现就是这样，浏览器同理），表现成「点了导出没反应」——`tests/importExport.test.ts` 里用带背压的替身流锁住了这个回归
- `progress` 每项：`[questionIndex, stateCode(0=learning / 1=reviewing / 2=mastered), level, streak, nextDue, lapses]`
- `memorySettings`：`[graduateLevel, roundTarget]`
- 解码端对 `nextDue` 用 `requireTimestamp` 校验（非负**安全整数**且不超过 `MAX_DUE_TIMESTAMP`）：只查 `Number.isInteger` 会放过 `1e30`，那会让卡片永不到期并渲染出「NaN 天后复习」
- `MIN_SUPPORTED_FORMAT_VERSION = 4`，解码端保留 v4–v9 的分支

### Prompt

- `src/features/bankPrompts.ts` 的 `BANK_PROMPTS`：`quiz` → `assets/prompts/quiz.md?raw`，`memory` → `assets/prompts/memory.md?raw`；`BANK_PROMPT_META` 提供菜单文案（「生成刷题题库」/「生成记忆题库」）
- 入口：只有题库列表导入菜单 →「复制 Prompt」子菜单（两个模式各一项）；记忆模式总览里没有复制入口
- 答案多段：Prompt 让 LLM 用**单个** `\n` 分段，段间距由渲染层负责（见上文 UI 小节的 `splitAnswerParagraphs`）
- Prompt 要求 LLM 输出 `mode` + `questions`；记忆模式可以省略 `type`。`mode` 必须显式写出，否则记忆题库会被当成刷题题库解析而失败

### 测试

- **`vite.config.ts` 的 `testTimeout` 是 20s**：85 个文件并发时，`syncSettings` / `syncLedgerFailure`
  这两个「挂整页组件」的用例会超过默认 5s 被判定超时（单独跑只要 2–3s）。看到它们红先单独重跑，
  别当成回归。

**视图级冒烟（先看这一条）**

- `tests/viewSmoke.test.ts` — 真的把 `QuizView` / `MemoryView` 挂进 happy-dom 点一遍：
  两个模式的「点齿轮 / ⌘I 打开设置、弹窗里 ⌘I 不再切换、关闭按钮能关」、
  总览能打开且筛选面板能展开、活动池开关、**两个模式都有底部渐变遮罩**、
  按键答一题出「回答正确」、记忆模式开始一轮后进度条与自评出答案。
  它守的是**类型检查 / 单测 / 构建都看不见的那一类**：模板运行期抛异常。
  真实教训：`ShortcutHelp` 里两行快捷键同名撞了 `{#each}` 的 key，Svelte 抛
  `each_key_duplicate`，整个设置弹窗渲染失败，表现成「刷题模式设置打不开」，
  而当时 `check` / `test` / `build` 全绿。**改动共享外壳后请跑它。**
- `tests/memoryRouting.test.ts` + `tests/MemoryViewHarness.svelte` — **子路径的接线**：
  从 `/<hash>/learn` 挂起来时真的开了会话（接着学到一半的那一轮）、`/review` 今天没到期的退回首页、
  首页点「学习新的题目」地址跟着变成 `/learn`、Esc 退出后地址跟回 `/<hash>`。
  它守的是「地址解析对了」到「会话真的开起来」之间那一跳（没有类型检查兜底的那种）。
- `tests/route.test.ts` / `tests/router.test.ts` — 路由的纯函数与壳（假 `history` / `location`）：
  没参数打开时读本地 `activeBank`、URL 里的题库失效时退回、`push` 还是 `replace`、
  子模式不被仓库变动抹平、子路径挂载前缀。
- `tests/syncSettled.test.ts` — **分片冻结时不给别的题库写新基准**（`settledThisRound`）。
- `tests/sync.test.ts` 的「逐题库三方合并」——判定表的纯函数护栏：
  内容一致 / 本地超集 / 云端超集 / 两边各有一份 / 题目分叉 / 删除传播 /
  没有基准时"哪边是空的"。**它是"本地什么时候会被写"的唯一真相**，改 `decision.ts`
  必须同步改它。
- `tests/ViewHarness.svelte` / `tests/ViewShellHarness.svelte` / `tests/SharedListHarness.svelte` /
  `tests/SettingsPrimitivesHarness.svelte` /
  `tests/MemoryOverviewHarness.svelte` / `tests/ToolbarIconButtonHarness.svelte` /
  `tests/ProgressBarHarness.svelte` — 组件测试外壳。写新的组件测试时照着抄：
  bits-ui 的 Tooltip / Dialog 需要 `Tooltip.Provider`，弹窗断言要在 `document.body` 上找。
- 注意两条环境事实：`<number-flow-svelte>` 是自定义元素，happy-dom 不会升级它，
  **数字文本读不到**（数值口径请断言 `aria-*`）；`color-mix()` 会被 happy-dom 的
  CSS 解析丢掉（要断言插值色得另想办法）。测试里**不要**依赖计时与随机
  （踩过：题库选项会打乱，写死「按 a 一定答对」会偶发失败）。
- **过渡的残影不算「屏上是哪一屏」**：`SwapFade` 退场的那一层在 DOM 里还留着旧内容
  （`flushSync()` 不等动画），断言「现在显示的是不是新内容」时要先剔掉 `[data-swap-leaving]`
  （`tests/memoryRouting.test.ts` 的 `questionOnScreen()` 就是先克隆 body 再移除它们）。
- **比「哪一天」用 `dayKeyOf()`，比「到期」用 `studyDay()`，别用 `startOfDay()`**：记忆模式的
  「今天」按凌晨 5 点换日，0–5 点跑用例时 `startOfDay(now)` 落在还没到的学习日上，`isDue` 会判否、
  用例莫名变红（`tests/viewSmoke.test.ts` 的 `dueToday()`）。会话的 `day` / `learnedDay` 都是 `DayKey`，
  用例里要构造「昨天」就 `addDayKeys(dayKeyOf(now), -1)`，不要拿时间戳去减。
- **别写死时钟**：`makeSession(ids, { now })` 传固定时间源，`sessions.*.day` 与 `learnedDay` 都从它推；
  用 `Date.now()` 会让「跨天」「跨时区」两类用例在半夜 / CI 上飘。

**共享层与配置**

- `tests/config.test.ts` — 快捷键注册表完整且不漏项、浮层层级变量存在且严格递增、
  **禁止再写裸 `z-[数字]`**（扫 `src/**`），以及层级只定义一次
- `tests/viewShell.test.ts` — 共享版面：三块固定内容都在滚动区**外**、两条遮罩按位置显隐、
  池子列宽在 0 ↔ 280px 之间、`data-main-scroll-viewport` 打在滚动容器上、工具栏滚轮转发、
  回到顶部按钮只在需要时出现
- `tests/swapTransition.test.ts` — 「换一屏」过渡的三条硬约束：退场层用**内联样式**脱离文档流、
  `css` 里**只有可动画属性**（断言不含 `position` / `inset` / `pointer-events`——WAAPI 会静默丢掉）、
  进场先清掉复用节点上残留的退场样式，两个方向都是 `cubicOut`、默认时长一致
- `tests/toolbarIconButton.test.ts` — 工具栏圆按钮：点击回调、`aria-expanded/pressed`，
  以及 **tooltip 的快捷键提示来自注册表**
- `tests/shortcutHelp.test.ts` — 快捷键说明表：**两行同名不许炸**（那条真事故的回归）、
  收起时不显示题目级分组、应用级那段的文案与按键都来自注册表
- `tests/settingsPrimitives.test.ts` — `SettingsDialog` / `SettingsSection` / `SettingNumberRow`：
  `label.for === input.id`、`bind:value` 双向、`onChange` 只由 `change` 触发、
  `class` 覆盖间距、`open` 双向（子 → 父的关闭也算）
- `tests/sharedList.test.ts` — 共享筛选栏（折叠态、勾选回传、`scopeApplied` 的图标与配色，
  以及展开 / 选项的两种交互音）与虚拟列表的**无分组头模式**（记忆模式不要那条 sticky 标题条）、自定义行、空态文案
- `tests/progressBar.test.ts` — 进度条：可交互形态的聚焦语义、非交互形态的
  `role="progressbar"` 数值、`label` / `rightValue` 覆盖、完成时的庆祝动效，以及记忆模式适配器的夹取
- `tests/sound.test.ts` / `tests/soundWiring.test.ts` — 音效服务（手势前静音、单一播放器、
  开关 / 音量同步、关闭先 stopAll、`play()` 返回 null、dispose、回到前台重新解锁）与
  「业务事件 → cue」接线（答对 / 答错 / 视作正确 / 标熟 / 记忆会话开始结束）
- `tests/soundLazy.test.ts` — 懒加载门面：加载前 `play()` 返回 false 且不建引擎、空闲后
  自己加载、加载后原样转发、并发只建一个
- `tests/optionFeedback.test.ts` — 选择题选项的两声：多选 select / deselect、单选与
  判断在自动提交开时静音
- `tests/overlaySound.test.ts` — 浮层开合音的两条「不要叠音」规则：`skipOpen`（跳转已经响过
  swipe，窗口不再补 open）与 `skipClose`（删除 / 重命名带结果音，不再补 close）
- `tests/globalSettingsActions.test.ts` — 音效 / 音量 / 自动下一题的统一实现：落盘、提示文案、试听顺序，
  且**两个 session 的可观察结果逐字一致**
- `tests/globalSettingsPanel.test.ts` — 音量子项只在音效打开时渲染（更小更淡 + 额外上边距）、
  音量滑杆每一档落盘并试听、普通开关按结果状态响开 / 关
- `tests/heatmapCard.test.ts` — 卡片内热力图：首帧只画占位（不算颜色）、占位与真格子是同一批节点、
  一格一个根节点（没有 `button`；没有标记的格子零子节点）、底色 × 标记两个轴各自画对
  （「挖」的墨只在网格上声明一次且含 `60%` 透明度、点和勾取同一个 `--heat-cutout`、
  学习中的点走实心调色板色且不吃那个透明度、对勾走 `OVERVIEW_CELL_CHECK_SIZE` / 笔画够粗 /
  右下角 / 不挂 `opacity-*`）、
  列优先 5 格一列、调色板 `--heat-N` 去重且档位数现算、
  命中按坐标（缝里也算）、tooltip 钉在格子正上方且不跟鼠标跑、触摸不触发 hover、点击跳转
- `tests/overviewRail.test.ts` / `tests/overviewModels.test.ts` — rail 的滚轮判定
  （触控板的连续小数增量不算「鼠标滚轮」）+ 热力图版面常量自洽，以及两个模式的热力图「状态 → 底色 + 标记」
  （刷题：红 = 答错过且还没掌握「是**反过来的**那一条」，已掌握不画标记；记忆：到期才有点）
- `tests/importProgressDialog.test.ts` / `tests/memoryOverview.test.ts` / `tests/memoryFilters.test.ts` —
  导入确认弹窗；记忆总览的「导出为新题库」（含只导出筛选结果）、首页热力图 `focusId` 跳转与高亮、关闭后重置搜索 / 筛选

**领域逻辑**

- `tests/memoryMode.test.ts` — 校验与总览模型
- `tests/memorySession.test.ts` — 两条流的状态流转、曲线、持久化；会话续做（学到一半 / 复习到一半退出再进来）、跨天合并、复习口径「连对达标才算」
- `tests/memoryReviewProgressBar.test.ts` — **组件级**的进度条：答「忘记」之后那一格不变成已过关、退出重挂仍是 1 / 3、分母不跟着补连对涨
- `tests/quizSessionResume.test.ts` — 刷题模式屏上会话：题干页 / 判分页恢复、选项顺序还原、题目已不在池子里就不恢复、`lastAskedId` 不重复出题、判分前快照缺失时「视作正确」不可用
- `tests/syncResetRev.test.ts` — 重置传播：`resetRev` 大的一侧整段赢、另一侧只贡献戳之后的池子条目、`memory.progress` 里旧 `rev` 的条目丢掉
- `tests/memoryImportExport.test.ts` — 记忆进度的导出 / 导入 round-trip
- `tests/appShortcutsMemory.test.ts` — 记忆模式走**同一份**键盘分发：三档自评按键、答案页降级、`Esc` 退出本轮、⌘S / ⌘N 不再漏，以及输入框 / 对话框 / 交互目标的守卫
- `tests/globalSettingsShortcut.test.ts` — 全局设置快捷键：⌘⇧I 的键位识别（与 ⌘I / 裸 ⇧+I / ⌘⇧⌥I 区分）、打开对话框并 `preventDefault`、对话框里与输入法组词时不介入
- `tests/appShortcuts.test.ts` — 共用的窗口级快捷键派发；含「⌘⇧I 必须整套让给应用级处理」的回归（9 个选项时 `i` 正好是第 9 个选项的字母，拦不住会顺手选中并提交），以及「宿主没有的能力（活动池 / 会话）不该被误触发」
- `tests/syncNowShortcut.test.ts` — 同步快捷键 ⌘Y：键位识别、**关掉云同步时完全不碰按键**、
  接线到页头（按一下真的 `syncEngine.sync` / 红点是打开全局设置 / 跑着时是空操作）
- `tests/sync.test.ts` — 云同步纯逻辑：配置校验与掩码（令牌绝不能进云端）、压缩往返、
  **逐题库**三方合并（含删除 / 无基准 / 老格式兜底）、general 逐字段合并、冲突裁决、元数据净化
- `tests/syncSupport.ts` — 同步测试脚手架：内存 Gitee 替身 + **多设备 localStorage** + 可控时钟。
  装设备快照必须走 `writeLocal`（原始写入），否则每切一次设备就等于把所有键都"改"了一遍
- `tests/giteeClient.test.ts` — Gitee 客户端契约测试（用内存替身固化探针学到的请求形状与「只更新单文件」语义，不碰网络）
- `tests/syncShards.test.ts` — 分片收集：文件数永不超 10、题库一个不漏、片内命名正确
- `tests/syncEngine.test.ts` — **端到端**：真模块 + 内存替身 Gitee，跑「推送 → 拉取 → 双向覆盖 → 删除回收」，
  连状态行报的数字（`新增 N` / `题库没有改动`、云端题库数）一起钉住；
  「草稿令牌自检不写配置也不动状态」「按 id 删掉某条云端片段，不牵连配置里那条」
  「同步跑到一半时清空配置，在飞的请求不许把配置键写回来」（`patchConfig`）也在这一层；
  还有「关掉总开关后冲突状态清空且一个请求都不再发」「重新打开会把冲突重新报出来」
  「Gist 被删之后断开云端再同步会新建一条并把本地推上去」。
  替身 `FakeGitee.requests` 记录收到过的请求，专门用来断言「关掉之后没碰云端」
- `tests/syncTwoDevice.test.ts` — 双设备来回：A 推 → B 拉 → A 再导入 → B 能看到、
  删除双向传播、同片题库互不牵连、题库顺序、冲突裁决、打开页面自动对账。
  「同步看起来成功但本地纹丝未动」「新设备清空云端题库列表」这类 bug 就是它抓出来的
- `tests/syncIndicator.test.ts`（+ `tests/SidebarHarness.svelte`）— 页头那颗指示点与侧边栏那颗冲突点：
  关掉同步不显示（侧边栏那颗点也不显示，且引擎状态已清空）、没同步是黄的、
  同步成功变绿、本地一改立刻变黄、点一下就手动同步一次且**不弹提示**、
  **绿色也点得动**（点了同样同步一次：不弹提示、不打开设置、有 hover class）、
  **有冲突 / 报错时变红且点击是打开全局设置（不是再同步一遍）**、离线仍是黄的。
  引擎是模块级单例，`beforeEach` 里要把它重置成「刚打开页面」的样子（含 `pendingChanges`），
  并且要 `init()` / `dispose()` 成对——`dispose()` 会摘掉配置订阅
- `tests/syncStorageHealth.test.ts` — 本地存储探针与 iOS 兜底：正常 / 写不进去 / 写得进去但钩子
  不通知（含只通知一半）、引擎在 `silent` 时装兜底轮询且真能看出「本地脏了」、
  在 `blocked` 时 `inSync` 永远 false。
  模拟「钩子没生效」要用原型上的 `setItem.call(localStorage, …)`——直接 `proto.setItem(...)`
  会以原型为 `this` 而抛错，测出来是 `blocked` 而不是 `silent`
- `tests/time.test.ts` — 相对时间的分档（刚刚 / 秒 / 分钟 / 小时 / 天 / 超过一个月退回日期）、
  时钟回拨不显示负数、绝对时间给 title
- `tests/toast.test.ts` — 全局提示的状态机：自己消失（先淡出再从 DOM 拿掉）、悬停暂停、
  后一条顶掉前一条并重新计时、`dismiss()` 立刻收掉
- `tests/syncSummary.test.ts` — 「这一轮同步干了什么」这句话本身（纯函数）：
  只列非零项、新题库不算上传、四件都没发生就说「题库没有改动」、设置单独提一句
- `tests/syncSettings.test.ts`（+ `tests/SyncSettingsHarness.svelte`）— **组件级**：
  面板显示的东西必须跟引擎状态实时一致（Gist id 回填、云端数量、冲突列表、
  点「保存」后真的建出 Gist 并显示 id）；以及几条交互契约：
  「再次编辑：进来就自动测试连接，验过才出列表、保存才能点；改了令牌列表收起、
  保存重新变灰」「首次配置：没测通之前连保存按钮都不出现」「编辑态的自检信息
  不会漏进常规态的状态行」「目标仓库在标题旁且点它不会切开关」、
  「立即同步是主按钮、覆盖按钮收进更多设置」、
  「目标仓库卡片 = identicon + id + 时间 + 两边规模，点它不会切开关」
  「出错时卡片那行换成引擎的说明」、
  「片段行主信息是 id、不再显示文件数」、
  编辑态里试令牌**不落盘**（`reload()` 之后还是旧的）、清空配置把
  `quiz_app_sync_config` / `quiz_app_sync_meta` 两个键都删掉并关掉同步、
  列表每行的垃圾桶点两下才删且不顺手改选中项、同步完成的提示按四件事说。
  mount 组件需要两件事：
  `vite.config.ts` 在测试模式下加 `resolve.conditions: ["browser"]`（否则拿到 Svelte 的
  server 构建，`mount()` 直接报错），以及 `tests/_setup.ts` 里的 `element.animate` 替身
  （happy-dom 没有 Web Animations API，`transition:slide` 会炸）

## 约定

- 组件里通过 `useQuizSession()` 拿 session，链式访问 `session.appState.xxx` / `session.globalSettings.xxx`（**不要 destructure**，会切断 `$state` proxy reactivity）；记忆模式同理用 `useMemorySession()`
- 所有对 general 配置的增量修改走 `updateGeneralConfig(patch)`（读-改-写），不要自己拼整个对象覆盖
- 做题流里的持久化要容错（`saveState` / `saveDefaultSettings` / general 写入都只 warn）；导入题库这条路径需要能识别配额错误并回滚，所以 `saveGeneralConfig` 会抛异常
- 记忆模式的进度必须经 `MemorySession.save()`（内部走 `saveState`）落盘：`saveState` 会把 `memory` 段原样带出去，绕过它保存状态会丢掉记忆进度
- 一轮会话的队列 / 过关 / 待办 / 连对（`flow.review` 里的 `target` / `reviewed` / `touched` / `failed` / `streaks`）只在 session 上操作，**不要**塞进 `RuntimeState`；要跨会话的，由 `save()` 的 `buildLearningSession` / `buildReviewSession` 收进 `StoredState.memory.sessions`。`saveState` 只序列化 `StoredState` 的字段，塞进 `RuntimeState` 的临时字段会在下一次保存时被丢掉
- 记忆模式的 `activePool` 是**运行时投影**（学习池由 `round` 重建、复习队列由 `sessions.review` 恢复），`save()` 永远写空池子；别把它当第二份真相，也别往盘上写
- 学习流里，卡片连对到门槛时会在 `submit()` 阶段就毕业并离开 `activePool`，所以 `advanceQuestionFlow()` 里 `activePool.find()` 查不到 = 已学会（`MemoryProgress` 已变成 `reviewing`），要按「毕业」处理并计入 `completed`；不要当成「没连够」
- `src/features/importExport.ts` 的 `FORMAT_VERSION` 每次 bump 都要保留旧版本的解码分支，并接受对应长度的紧凑数组
- 新增题库模式时按 `BankModeDef` 的五步注释执行（`src/quiz/modes/types.ts`）
- **「同一块位置换内容」一律用 `swapIn` / `swapOut`**（或包一层 `SwapFade`），不要另写一份过渡；时长只改 `SWAP_MS`
- **过渡一律显式给缓动**（Svelte 默认 `linear`），默认用 `--ease-emphasized`（先快后慢，
  收尾减速）；尺寸 / 布局过渡两个方向都用同一条，不要套镜像曲线；
  缩放用 `scale` 而不是 `transform`；退场层的定位写内联样式，不要写进过渡的 `css`
- **不要用 ResizeObserver 的结果去决定某个尺寸**（预留 / padding / 高度），那会形成反馈回路；自适应用 `clamp()` + `svh`
- 元素要「垫在父级底色之上、内容之下」时，父级必须有层叠上下文（`isolate`），否则负 `z-index` 会穿到祖先背后
