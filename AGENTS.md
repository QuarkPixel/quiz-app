# AGENTS.md

This file provides guidance to coding agents working in this repository.

## 整体工程规范

### 架构与设计原则

- **永远不要狗皮膏药式的修改代码，当前架构不满足需求时，应该考虑重构代码，我们不想要太多技术债。**
- **规避隐式状态机，当代码明显有大量隐式状态机时，应当将其显化表示。** 用判别联合（discriminated union）+ 纯转移函数 + 穷尽 `switch`（不写 `default` 兜底）表达阶段与迁移；禁止用多个平行布尔值 / 可空字段拼装状态，禁止在多处维护平行优先级链（例如同步指示点的颜色与文案统一收敛到 `sync/indicator.ts`）。
- **单一真相来源（Single Source of Truth）**：派生数据走 `$derived` 或纯投影函数，不在多处缓存副本；跨模块调参常量集中放在 `src/config/`（判据：改动它是否影响多处或需被他人知晓；只服务单一模块的实现细节留在原模块）。
- **模式与题型收窄**：`Bank = QuizBank | MemoryBank` 是判别联合，新增消费 `bank.questions` 的代码必须先按 `bank.mode` 收窄。新增题库模式按 `src/quiz/modes/types.ts` 的 `BankModeDef` 注释执行。
- **不往首屏主包塞非必要依赖**：加依赖前先确认首页 / 答题主路径是否真的用到；重依赖与低频功能走动态 `import()` 懒加载。
- **定期更新本文件**：当进行一些修改后，应当自查 ./AGENTS.md 的描述是否与新的修改相冲突，并且进行一定的修改。

### Svelte 5 与 TypeScript 规范

- **禁止 destructure session**：组件通过 `useQuizSession()` / `useMemorySession()` 获取 session，链式访问 `session.appState.xxx` / `session.globalSettings.xxx`，解构会切断 `$state` proxy 响应性。
- **`$state` 初始化读取 `$derived` 一律包 `untrack(...)`**：避免触发 Svelte `state_referenced_locally` 警告，明确「只取初始快照」的意图。
- **严格类型与编译期护栏**：
  - 新增可同步字段必须在 `src/features/sync/model/policy.ts` 登记（内含编译期穷尽护栏；护栏必须放在 `src/` 下，因为 `tsconfig.json` 只检查 `src/**`）。
  - 新增 `StoredState` 字段时同步核查四处：`persistedState`（`src/store.ts`）、`toStoredStateLike`（`src/features/quiz/settings.ts`）、`rebuildRuntimeState` / `rebuildRuntimeStateForFilterChange`（`src/features/quiz/runtime.ts`）、以及同步字段策略表（`src/features/sync/model/policy.ts`）。
  - `src/features/importExport.ts` 每次升级 `FORMAT_VERSION` 都必须保留历史版本的解码分支（最低支持 v4）。
- **图标规范**：全应用统一使用 `@tabler/icons-svelte` **深路径导入**（如 `@tabler/icons-svelte/icons/check`），不混用第二套图标库。
- **Svelte 模板注意**：不要在 `<script>` 注释里出现字面量 `<style>` / `</script>` 等标签文本，否则 Svelte 解析器会误判标签闭合。

### UI、样式、动效与版面规范

- **浮层层级唯一定义**：所有 `z-index` 阶梯只在 `src/app.css` 的 `--z-*` 变量定义一次（`@/config/layout` 的 `Z_LAYER` 同步列名），严禁在组件里写裸 `z-[数字]` 或裸 `z-40` / `z-50`（`tests/config.test.ts` 扫描守卫）。阶梯：背景光晕（`--z-flash`）< 内容 < Dialog（`--z-dialog`）< 抽屉（`--z-drawer`）< Tooltip（`--z-tooltip`）< Toast（`--z-toast`）< 遮罩（`--z-blocker`）。
- **颜色与透明度**：颜色一律走主题 CSS 变量与 shadcn variant；透明度写进颜色本身（`color-mix` / CSS 变量，如 `--heat-cutout`），不要在同一元素上把颜色与 `opacity-*` 拆成两处维护。
- **换屏过渡唯一实现**：同一块位置换内容统一用 `SwapFade` / `swapIn` / `swapOut`（`src/lib/transitions/swap.ts`），时长统一为 `SWAP_MS = 200`。
- **过渡与关键帧铁律**：
  - Svelte `in:` / `out:` / `transition:` 默认是 `linear`，必须显式指定缓动（`swap` 用 `cubicOut`、`slide`/`fly` 用 `circOut`、布局/尺寸过渡两方向统一用 `--ease-emphasized` 先快后慢，禁用镜像急刹曲线）。
  - Svelte 5 过渡的 `css` 字符串经 WAAPI 执行，只能写可动画属性；退场层的定位（`position`/`inset`/`pointer-events`）必须写进内联样式，且进场前由 `clearOutroStyles` 清理（防节点复用残留）。
  - 缩放使用独立 `scale` 属性，避免覆盖 `transform` 里的居中位移。
  - CSS 关键帧首末帧**禁止写 `filter: brightness(1)`**（cssnano 会压成非法的 `brightness()` 导致声明被整条丢弃）。
  - `prefers-reduced-motion: reduce` 一律将动画 / 过渡时长归零。
- **布局防抖与层叠上下文**：
  - **禁止用 `ResizeObserver` 的测量结果反过来驱动布局尺寸**（会触发无限抖动回路），自适应预留用纯 CSS `clamp()` + `svh`。
  - 元素需要负 `z-index` 垫在父级底色之上、内容之下时（如水印图标），父级必须加 `isolate` 建立层叠上下文，否则负 `z-index` 会穿到祖先背景后。
- **统计卡片手写 DOM**：总览与首页的统计卡片按模式手写 DOM（`MemoryOverviewCards` / `QuizOverviewCards`），不强抽成「JSON 配置 + 共用模板」导致字号与间距走形。

### UI 文案规范

- **面板只放结构化事实，不写大段解释**：报错交给全局 Toast 与页头红点 Tooltip；成段说明书统一放进 `SyncGuideDrawer.svelte`。
- **克制、书面化**：一句能说清不写两句；`status.message` 保持简短；使用官方书面语陈述句（如「连接 Gitee 失败」「停止编辑 20 秒后自动上传」），不使用「一下 / 别 / 搞定 / 没了」等口语。

### 持久化、云同步、音效与时间规范

- **配置增量写入**：所有对 `general` 配置的修改统一走 `updateGeneralConfig(patch)`（读-改-写）；做题流持久化容错（warn 不抛），导入题库需识别配额错误并回滚。
- **外部落盘必须广播**：任何非当前会话发起的存储写入（如云同步 `applyRemoteState`、覆盖导入）都应经 `src/lib/storageBus.ts` 广播键名，由挂载中的会话调用 `reloadFromStorage()` 同步内存快照。
- **同步合并代数不变量**：同步合并算子必须满足**交换律、结合律、幂等性**，且「只有一侧有」与「两侧都有」必须经过同一构造器产出同构形状；判定相等使用键序无关的 `canonicalJson`（`model/same.ts`）；修订戳使用逻辑递增计数器 `nextRev`（`src/lib/rev.ts`），不依赖墙上时钟。
- **音效唯一出口**：业务代码只调用 `appSound.play("<semantic-event>")`，所有事件到 uisfx cue 的映射集中在 `src/sound/cues.ts`；一次交互原则上只响一声（叠音通过 `attachOverlaySound` 的 `skipOpen`/`skipClose` 或规则层收敛），破坏性操作仅在确认提交后发声。
- **时间口径（凌晨 5 点换日）**：记忆模式使用两套明确分工的时间原语——`DayKey`（`YYYYMMDD` 整数，`dayKeyOf`）表示「哪一天」，`nextDue` / `studyDay`（本地 0 点毫秒戳）表示「何时到期」。不直接用 `startOfDay` 或硬减时间戳，也不在测试里写死 `Date.now()`。

### 测试与工具链规范

- **状态机字段变更须同步测试夹具**：将新字段纳入状态机判定后，所有复用单例的测试夹具（如 `tests/syncIndicator.test.ts` 的 `beforeEach`）必须同步重置该字段，防止跨用例污染。
- **pnpm 由 Homebrew 统一管理，严禁在 `package.json` 写入 `packageManager` 字段**：
  - pnpm 12 读到 `packageManager` 会触发自动切换/下载路径，在本机曾导致进程死锁并向 `pnpm-lock.yaml` 注入大量 `packageManagerDependencies`；`.npmrc` 的 `manage-package-manager-versions=false` 在 pnpm 12 上无效。唯一可靠做法是不写该字段。
  - `brew upgrade` 在 macOS agent 沙箱中因嵌套 `sandbox-exec` 会失败，升级 pnpm 请由用户本机终端执行。
- **保持仓库整洁**：及时清理一次性调试脚本与临时测试文件；不提交 `.DS_Store` 或未使用的遗留资源。

---

## 项目概览与常用命令

中文题库刷题应用，基于间隔重复算法。技术栈：Svelte 5 + Vite 8 + TypeScript 6 + Tailwind CSS v4 + bits-ui + Vitest 5。

应用为纯前端单一形态：在浏览器内导入 / 管理多份题库，题库与学习进度保存在 `localStorage`（可选通过 Gitee Gist 云同步），**没有**编译期打包题库的构建模式。

两种题库模式（`BankMode`）：

- `quiz`（刷题模式）：`judgment` / `single` / `multiple` / `blank` 四种题型，基于活动题目池与加权间隔重复算法。
- `memory`（记忆模式）：第五种题型 `type: "memory"`（仅题干与答案），用户三档自评「知道 / 模糊 / 忘记」，分「学习新的题目」（按轮掌握 `roundTarget` 题）与「复习」（基于 FSRS-5 幂律遗忘曲线与 DSR 模型，首夜 1 天验货后动态拉长间隔，达到 `graduateReviews` 次对应的记忆稳定期即毕业）两个入口。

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

> `vite.config.ts` 中 `testTimeout` 为 `20_000`（90 个文件并发时，挂载整页的同步组件测试可能超过默认 5s；单独运行约 2–3s）。同步端到端测试会在 `127.0.0.1` 起本地 mock HTTP 服务，若在无回环网络权限的沙箱中运行会出现 `connect EPERM 127.0.0.1`，需在允许本地端口的环境下执行。

---

## 架构与模块索引

### 数据流

```
用户导入题库 → BankStore.importBank → parseBankFileJson 解析校验 → 计算 hash → 写 localStorage → 订阅刷新
```

```
src/lib/bankFile.ts       统一解析/序列化 { mode?, title?, state?, questions }
  └─ src/quiz/modes/      按 mode 分发校验（quiz / memory）
src/source/bankStore.ts   BankStore（QuizSource 唯一实现）：维护 library + activeBank
src/generalConfig.ts      general 配置读写（含旧版拆分键一次性迁移）
```

### 核心目录与关键文件

- `src/types.ts` — 核心领域类型（`BankMode`、`Question`、`MemoryQuestion`、`BankSettings`、`MemoryBankSettings`、`GlobalSettings`、`StoredState`、`MemoryStoredState`、`MemoryProgress`、`QuizSessionState`、`RuntimeState`）。
- `src/config/` — 跨模块全局调参集中地：`algorithm.ts`、`layout.ts`、`matcher.ts`、`overview.ts`、`progress-bar.ts`、`shortcuts.ts`、`sound.ts`、`storage.ts`、`sync.ts`、`ui.ts`，统一从 `config/index.ts` 导出。
- `src/generalConfig.ts` / `src/bankSettings.ts` / `src/globalSettings.ts` — general 配置与两层设置默认值及净化。
- `src/store.ts` — 按题库 `hash` 的状态读写、重置、未动存档判定（`isUntouchedStoredState` / `removeStoredState`）、阶段判据（`stageOf`）、`buildRuntimeState`（读盘收敛已删题目 ID）及外部写入订阅转发（`subscribeStoredStateWrite`）。
- `src/algorithm.ts` — 刷题模式核心算法：`fillActivePool`、`selectNextFromPool`、`processAnswer`、`applyAnswer`。
- `src/source/` — 题库仓库：`bankStore.ts`（import / export / rename / remove / moveToTop / 导出降级 warning）、`types.ts`（`Bank` 判别联合、`BankSummary`、`QuizSource`）、`context.ts`。
- `src/lib/` — 通用基础设施：
  - `bankFile.ts` / `validateQuestions.ts` / `compression.ts`（`importExport` 与 `sync/payload` 共用压缩与 Base64url 编解码）/ `hash.ts` / `rev.ts` / `storageBus.ts` / `debug.ts` / `time.ts` / `platform.ts` / `textDiff.ts` / `utils.ts`
  - `lazyComponent.svelte.ts`（显式三态按需组件加载器 `LazyComponent`）、`identicon.ts`（DiceBear `slice` 异步加载唯一入口）、`numberFlow.ts`（`@number-flow/svelte` 异步加载入口）、`scrollEdges.svelte.ts`（`<ScrollFade>` 共用边缘状态，`ResizeObserver` + `MutationObserver`）
  - `transitions/swap.ts`（`swapIn` / `swapOut`）
  - `hooks/createConfirmAction.svelte.ts` / `hooks/is-mobile.svelte.ts`
  - `components/AnimatedNumber.svelte` / `components/ConfirmActionButton.svelte` / `components/ui/*`（shadcn-svelte 原语；`drawer` 为手动安装，`$UTILS$` 已替换为 `$lib/utils`）
- `src/quiz/` — 题库模式、题型注册表与刷题会话：
  - `modes/`：`types.ts`、`quiz.ts`、`memory.ts`、`index.ts`（`BANK_MODES`）
  - `types/`：`registry-logic.ts`（纯逻辑注册表，含 `QUESTION_TYPE_ORDER` 仅刷题四型）、`registry.ts`（含 UI 组件）、`_choice.ts`（含 `evaluateChoiceAnswer`）、`_ChoiceReview.svelte`（单选/多选共用只读预览）、`activation.ts`、`copy.ts`、`optionFeedback.ts`、`optionSurface.ts`（单选/多选/判断共用五态透光表面）、五种题型子目录 `judgment/` / `single/` / `multiple/` / `blank/` / `memory/`
  - `session/`：`ProgressSessionBase.svelte.ts`（双模式共享基类：进度导入导出、复制、全局开关）、`QuizSession.svelte.ts`、`quizFlow.ts`（纯状态机 `empty | asking | retrying | judged | preview`）、`quizSession.ts`（跨刷新屏上记录，`phase: "asking" | "retrying" | "judged"` 判别联合）、`types.ts`（共享类型如 `FlashTone` / `KeyboardUiActions`）、`context.ts`、`uiContext.ts`
- `src/features/` — 业务特性层：
  - `appShortcuts.ts` — 双模式共用窗口级快捷键分发（`createAppKeyboardHandler`）；与会话无关的 ⌘⇧I（`globalSettingsShortcut.ts`）和 ⌘Y（`sync/shortcut.ts`）独立挂载
  - `bankFiles.ts`（文件/剪贴板导入状态机 `ImportSessionPhase`、判别联合 `BankImportFailure` 与导出）、`bankModeMeta.ts`（模式元信息）、`bankPrompts.ts`（LLM Prompt，`loadBankPrompt` 按需懒加载 / `BANK_PROMPT_META`）、`importExport.ts`（进度编解码 v4–v10，按需懒加载）
  - `globalSettings.svelte.ts` / `globalSettingsActions.ts` / `globalSettingsDialog.svelte.ts` / `globalSettingsShortcut.ts`
  - `sidebarSelection.ts`（侧边栏多选逻辑）、`toast.svelte.ts`（唯一全局提示单例 `toastStore`，显式三态 `idle | showing | fading`）
  - `routing/`：`route.ts`（纯路径解析，支持 `/<hash>`、`/<hash>/learn`、`/<hash>/review` 与 `#/...` 兼容读取）、`router.svelte.ts`（`Router`）、`context.ts`
  - `quiz/`：`runtime.ts`、`answer.ts`、`answerMatcher.ts`、`filters.ts`、`reviewFilters.ts`、`questionClassification.ts`、`learningProgress.ts`、`overview.ts`、`progressActions.ts`、`settings.ts`、`keyboard.ts`
  - `memory/`：`fsrs.ts`（FSRS-5 纯数学核心）、`algorithm.ts`、`answer.ts`（纯自评状态转移）、`day.ts`、`devClock.ts`、`round.ts`、`flow.ts`、`session.ts`、`sessionStore.ts`、`sessionQueries.ts`、`MemorySession.svelte.ts`、`normalize.ts`、`settings.ts`、`filters.ts`、`overview.ts`、`status.ts`、`context.ts`
  - `overview/`：`types.ts`（热力图 `HeatmapCell` / `HeatmapInk` / `HeatmapMark` 数据契约）、`exportBank.ts`（`exportFilteredAsNewBank`，双模式总览共享筛选导出）
  - `sync/`：云同步完整子系统：
    - `types.ts`、`config.svelte.ts`、`target.ts`、`storage.ts`、`payload.ts`、`hash.ts`、`collect.ts`
    - `model/`：`card.ts`、`operators.ts`、`same.ts`、`policy.ts`、`merge.ts`
    - `decision.ts`（`decideBankSync` → `BankSyncKind`）、`progressMerge.ts`、`planner.ts`、`remote.ts`、`general.ts`、`localwrite.ts`
    - `indicator.ts`（`SyncIndicator` 判别联合与 `toneOf` / `labelOf`）、`draft.ts`（`TokenDraft` 编辑态状态机）、`activeWork.svelte.ts`、`summary.ts`、`shortcut.ts`、`gitee.ts`、`engine.svelte.ts`
- `src/sound/` — 音效子系统：`app.ts`（懒加载门面 `appSound`）、`service.ts`（uisfx `minimal` 引擎）、`cues.ts`（唯一事件→cue 映射表）、`settings.ts`、`heatmap.ts`、`overlay.svelte.ts`、`types.ts`、`index.ts`（禁止导出 `service.ts` 避免拉回主包）。
- `src/components/` — UI 装配与表现层：
  - `App.svelte`（根组件，通过 `<SwapFade seq={viewKey}>` 切换 `QuizView` / `MemoryView` / 空态，渲染唯一 `<AlertToast>` 与 `<SyncPromptDialog>`）
  - `layout/`：`AppShell.svelte`、`ViewShell.svelte`、`Sidebar.svelte`、`sidebarState.ts`、`scrollMetrics.ts`、`AlertToast.svelte`、`HeaderSidebarTrigger.svelte`、`ToolbarIconButton.svelte`
  - `quiz/`：`QuizView.svelte`、`QuestionMeta.svelte`、`QuestionBody.svelte`、`QuestionActions.svelte`、`QuestionPreview.svelte`、`BlankField.svelte`、`CopyQuestionButton.svelte`、`FlashContainer.svelte`、`PoolPanel.svelte`、`PoolDrawer.svelte`、`ProgressBar.svelte`、`StreakIndicator.svelte`、`useQuestionCopyStatus.svelte.ts`
  - `memory/`：`MemoryView.svelte`、`MemoryHome.svelte`、`MemoryQuestionMeta.svelte`、`MemoryQuestionBody.svelte`、`MemoryQuestionActions.svelte`、`MemoryRoundActions.svelte`、`MemoryProgressBar.svelte`、`MemoryMasteryButton.svelte`
  - `overview/`：`OverviewDialog.svelte`、`OverviewRail.svelte`、`rail.svelte.ts`、`railContext.ts`、`OverviewCard.svelte`、`HeatmapCard.svelte`、`OverviewFilterBar.svelte`、`OverviewList.svelte`、`list/`、`QuizOverview.svelte`、`QuizOverviewCards.svelte`、`QuizOverviewRow.svelte`、`MemoryOverview.svelte`、`MemoryOverviewCards.svelte`
  - `settings/`：`SettingsDialog.svelte`、`SettingsSection.svelte`、`SettingNumberRow.svelte`、`Settings.svelte`、`MemorySettings.svelte`、`GlobalSettings.svelte`、`SyncSettings.svelte`、`SyncConflictPanel.svelte`、`SyncPromptDialog.svelte`、`SyncGuideDrawer.svelte`、`ImportProgressDialog.svelte`、`BankNameSetting.svelte`、`QuestionOrder.svelte`、`QuestionFilters.svelte`、`ShortcutHelp.svelte`
  - `shared/`：`FilterBar.svelte`、`ScrollFade.svelte`、`SwapFade.svelte`、`RichText.svelte`；以及 `Identicon.svelte`

---

## 核心机制详解

### 数据模型、存储键与题库格式

**存储键布局（`src/config/storage.ts`）**：

```
quiz_app_general              { activeBank, defaultSettings, library, globalSettings }
quiz_app_questions_<hash>     某份题库的 canonical minified JSON 数组
quiz_app_state_<hash>         某份题库的 StoredState（含刷题字段 + memory? 段）
quiz_app_sync_config          { enabled, token, gistId, gistUrl, autoSync }（不上传）
quiz_app_sync_meta            { lastSyncedAt, bootstrapped, rows, generalBaseline, conflicts }（不上传）
quiz_app_sync_mtime:<key>     本地键最后修改时间（不上传）
```

- 旧版拆分的 `quiz_app_library` / `quiz_app_active_bank` / `quiz_app_default_settings` 在 `loadGeneralConfig()` 首次加载时一次性迁移并清理。
- **题库哈希**（`hashQuestionsJson`）：SHA-1 hex 前 16 字符，**只覆盖 canonical 化的 `questions` 数组**（不含 `mode`/`title`/`state`），确保历史进度可继承。
- **题库文件格式**（`src/lib/bankFile.ts`）：最外层必须为对象 `{ "mode"?: "quiz" | "memory", "title"?: string, "state"?: string, "questions": [...] }`，裸数组会被拒绝；`mode` 缺省按 `"quiz"` 解析，因此记忆题库必须显式声明 `"mode": "memory"`，单题可省略 `type`（校验时补为 `"memory"`）；题目 `id` 必须唯一。导出（`formatBankFile`）写出 `{ mode, title?, state?, questions }`；`BankStore.exportBank` 进度编码失败时降级为空 `state` 并附带 `warning`。
- **进度备份（`src/features/importExport.ts`，`FORMAT_VERSION = 10`）**：格式 `{hash}.{base64url-deflate}`，仅装长期进度（不含短周期 `quizSession` / `memory.sessions`）。刷题为 9 元数组，记忆为 10 元数组（第 10 项 `memoryPayload = [progress[][], memorySettings[], trailing]`，其中 v10 `progress` 复习中条目含 `stability / difficulty / lastReview`，`memorySettings = [graduateReviews, roundTarget, lockRoundPool, targetRetention]`；保留 v4–v9 解码分支，v9 旧版 `graduateLevel` 无损迁移）。压缩流读写必须并发 `Promise.all` 防背压死锁；`nextDue` 校验须为非负安全整数且不超过 `MAX_DUE_TIMESTAMP`。
- **重置传播（`StoredState.resetRev`）**：`masteredIds` 是高水位集合，重置与导入进度时盖上递增 `resetRev`；合并时 `resetRev` 大的一侧整段作基，另一侧只贡献 `rev > resetRev` 的池子/记忆进度条目。

### 刷题模式（`quiz`）

- **掌握门槛**：从未答错为 `correctStreakToMaster`（默认 3），曾答错为 `correctStreakAfterMistake`（默认 4）。
- **入池与选题（`src/algorithm.ts`）**：
  - `selectionMode`（`"random"` / `"sequential"`）**仅控制 `fillActivePool` 从 `pendingIds` 补新题进活动池的顺序**。
  - 进入活动池后，`selectNextFromPool` 始终使用加权随机（跳过当前题）：冷却期 `cooldown = poolSize * 0.6`，`capped = min(roundsSinceSelected, poolSize)`，归一化 `t = clamp((capped - cooldown) / (poolSize - cooldown), 0, 1)`，权重 `w = t * t`。
- **题目阶段**：语义上分 `mastered` / `active` / `pending` / `absent`（`stageOf` 位于 `src/store.ts`）。
- **屏上会话（`StoredState.quizSession`）**：记录 `{ currentId, phase, correct?, selectedAnswers, blankAnswerInputs, optionOrder, lastAskedId?, rev }`，纯函数在 `src/quiz/session/quizSession.ts`。`initialize()` 先补池再尝试恢复（题目仍在 `activePool` 且选项数量匹配才原样还原顺序）；判分前快照不落盘，故恢复后的判分页 `canTreatAsCorrect` 为 `false`。属于设备本地字段（`DEVICE_LOCAL_BANK_FIELDS`），不跨设备同步。

### 记忆模式（`memory`）

- **卡片状态机**：`未学习`（`progress[id]` 不存在）→ `学习中`（`state: "learning"`，看轮内 `streak`）→ `复习中`（`state: "reviewing"`，看 FSRS 的 `stability` / `difficulty` / `lastReview` 与 `nextDue`）→ `已掌握`（`state: "mastered"`，终态）。复习降级不退回 `learning`。老数据缺少 FSRS 字段时由 `level`（`2^(level-1)`）与 `lapses` 无损推导，原有 `nextDue` 不变。
- **两个分开的概念**：
  - **轮内连对**：学习流用 `progress.streak`，复习流用 `sessions.review.streaks`（按天作废）。学习需连对 N 次；复习默认 1 次，答「忘记 / 模糊」后本轮目标 `targets[id]` 提到 N 次。
  - **FSRS-5 复习计划（`src/features/memory/fsrs.ts` + `algorithm.ts`）**：学完新题首夜固定隔 1 天验货（$S_0 = 1$），之后按幂律遗忘曲线与 DSR 模型动态推算间隔（默认目标留存率 `targetRetention = 0.90`、掌握阈值 `graduateReviews = 4` 次，典型节奏 `1 → 4 → 14 → 43` 天，单次间隔封顶 365 天）；支持逾期答对增益。答对本身不推进稳定性，**本轮复习达标且本轮未降级**才推进并在稳定期达到 `graduateDaysForSettings(graduateReviews, targetRetention)` 后毕业。
- **三档自评与反馈**：
  - `知道`（1）：连对 +1；复习达标按 FSRS Good（3）推进稳定性；绿光 + `check`。
  - `模糊`（2）：轮内连对不变；复习按 FSRS Hard（2）调高难度并施加折减、目标提至 N 且记入 `failed`（补完连对后不再额外推进）；黄光 + `warning`。
  - `忘记`（0）：连对清零、复习按 FSRS Again（1）调高难度并按原稳定性幂次保留部分底子（最低 1 天）、`lapses + 1`、目标提至 N 且记入 `failed`；红光 + `error`。
  - 答案页降级矩阵（`memoryAnswerDowngrades`）：选「知道」可改判「模糊 / 记错了」，选「模糊」可改判「记错了」，选「忘记」不可再降级；基于 `preSubmitState` 重算不叠加。
  - **同轮复习降级不叠加**：`MemoryReviewRun.penalties` 记录每张卡入轮基准与最严重档位（`fuzzy < forget`）；同轮复习中同一张卡多次出现（如「模糊 → 忘记 → 忘记」）只按最严重的一次基于入轮基准结算一次长期进度（$D$/$S$/`nextDue`/`lapses`），后续同级或更轻降级仅影响轮内连对。
- **学习轮（`src/features/memory/round.ts`）**：
  - `round = { goal, cardIds, masteredIds, answers }`，三条不变式：`masteredIds ⊆ cardIds`、`1 ≤ goal ≤ cardIds.length`（目标在开轮时收敛到 `min(roundTarget, 实际可学数)`）、池子投影 = `cardIds - masteredIds`。
  - 默认每毕业 1 题补 1 题（`selectionMode` 仅决定补题顺序，池内出题一律随机）；开启 `lockRoundPool` 时开轮定死该批不补新题。
  - **学完一轮**：记录 `learnedDay = dayKeyOf(now)` 并删除 `sessions.learning`；`finishLearningRound("bank" | "pool")` 仅作兜底且不播成功音。
  - **退出 vs 结束本轮**：`exitSession` 保留未完成的 `sessions.learning` 供跨刷新/跨天/跨设备续学；若一道未答（`isMemoryRoundUntouched`：`answers === 0 && masteredIds.length === 0`）则直接丢弃该轮，若整份 `StoredState` 未动过（`isUntouchedStoredState`，忽略 `currentRound`）连 key 一并删除。`endRound` 仅在学习轮提供，作废本轮并将本批「学到一半」的 `learning` 条目删回「未学习」。
- **复习与三条计数（`src/features/memory/session.ts`）**：
  - `doneIds`（今天已过关，进度条分子兼墓碑）、`touchedIds`（今天答过含模糊/忘记，仅统计）、`queue`（仅为顺序提示与当前题位置，**不是**今天待复习集合）。
  - 「今天要复习哪些卡」唯一判据是 `reviewQueueTodayOf`（到期 + 今日未补完连对）；首页 `reviewableCount`、开轮队列、进度条分母（`doneIds + reviewableCount`）共享同一口径。
  - 队列走完后保留当天 `sessions.review`；跨天开轮重置计数、按 `reviewQueueTodayOf` 重建队列。首页标熟需同步剔除落盘复习会话（`dropFromSavedReview`）。
- **记忆模式 `activePool`**：仅为运行时投影，`save()` 永远写空池；出题判据（`selectNext`）看会话事实（`review.reviewed` / `round.masteredIds` / `lookupQuestion`），不以 `activePool` 为真相。
- **查询参数路由**：`?bank=<hash>&mode=learn`、`?bank=<hash>&mode=review` 通过 `replaceState` 同步；`MemoryView` 的两个路由 effect 互不依赖执行顺序——`会话 → URL` 仅在从非 `idle` 退回 `idle` 时写回首页，`URL → 会话` 在 `mode=learn` 仅当 `hasOngoingRound` 为真才续学（防止刷新凭空开新轮）。
- **调试时钟**：`src/features/memory/devClock.ts` 与时间修改控件仅在 `debugOn()` 开启时可见；重置进度、导入带进度题库或覆盖导入进度时自动清零偏移；`MemoryView` 每分钟推进 `clockTick` 使跨凌晨 5 点自动刷新。

### 路由与部署

- `src/features/routing/`：URL 查询参数（`?bank=<hash>`、`?bank=<hash>&mode=learn|review`）为当前题库 + 记忆子模式的第二真相（第一真相 `general.activeBank`）。`Router.start(source)` 必须在 `App.svelte` 读取初始 `activeBank` 之前执行；侧边栏切题库走 `router.setActiveBank`（`pushState`）；`setMode` 使用 `replaceState`；不改写 `pathname`，同时只读兼容旧版 `/<hash>(/mode)` 与 `#/<hash>(/mode)` 书签并自动规整。
- **静态托管部署**：查询参数模式不依赖服务端 SPA 回退，无需 `vercel.json` 重写规则；`vite.config.ts` 未设子路径 `base`，PWA manifest 的 `start_url`/`scope` 均为 `/`。

### 云同步（Gitee Gist）

详细设计与合并语义见 [`docs/sync-redesign.md`](./docs/sync-redesign.md)。

- **传输层（`gitee.ts`）**：浏览器直连 `gitee.com/api/v5/gists`（Gitee 放行任意源 CORS）；请求同时携带 `Authorization: Bearer <token>` 与 `?access_token=<token>`（兼容官方 OpenAPI spec）。
- **固定最多 10 文件分片**：`_general.json` + `banks-0.json` … `banks-8.json`（Gitee 单 Gist 上限 10 文件），题库按 `shardIndexOf(hash)` 分配；每文件经 `deflateRaw` + base64url 打包为 `{ v, d }`；识别同步 Gist 的判据是 `description === "quiz-app sync"` 且包含 `_general.json`（`looksLikeSyncGist`）。
- **逐题库内容判定（`decision.ts` → `BankSyncKind`）**：
  - 7 支判别联合：`in-sync` / `upload`（本地只读）/ `download` / `reconcile` / `conflict` / `remove-local` / `remove-remote`。
  - **只看内容，不看时钟**：比对 `bankContentHash`（仅 `{ mode, questions }`）、`bankProgressHash`（仅剥离设备本地字段后的 `state`，`null` 与缺失在收集/解包/判定/落盘四层统一归一）、以及 `SyncRowMeta` 基准（`remoteHash` / `contentHash` / `syncedAt` / `remoteUpdatedAt` / `shard` / `snapshot` / `mode`；往 `SyncRowMeta` 加字段须同步更新 `storage.ts` 的 `normalizeRowMeta`）。`localAt` / `syncedAt` 仅用于展示。
  - **删除不压过编辑**：单侧存在且有基准时，必须校验另一侧内容哈希（必要时从当前云端分片回查 `bankContentHashInRemoteFiles`），若被改过则判 `conflict` 而非静默删除。
  - **进度按卡自动合并（`progressMerge.ts` + `model/`）**：题目一致时走三方合并；云端相对基准未变时直接判 `upload` / `in-sync`；记忆卡按全序（`mastered` → `rev` → `nextDue` → `level` → 档位 → `canonicalJson`）取整条赢家、`lapses` 取大；`memory.sessions` 先按基准裁决谁改过（`resolveSide`），真并发时同一天集合并集、`targets`/`streaks` 整组取 `rev` 大者、不同天新一天全赢；`activePool` 逐字段合（`consecutiveCorrect` 先比 `rev` 再比 `hasEverMistaken`）。
  - **`general` 三方合并（`general.ts`）**：新设备空壳不覆盖云端；`library` 由合并后题库集合推导，并三方合并存活题库的相对顺序。
- **执行与打断控制（`engine.svelte.ts` + `activeWork.svelte.ts`）**：
  - 只有两种情况弹 `SyncPromptDialog`：`conflict`（题目分叉）与 `remote-write`（要写本地且 `activeWork.isBusy(hash)` 为真，即刷题有已判分/草稿或记忆不在首页）。存在未裁决冲突时整轮中止；含冲突分片整片冻结。云同步关闭时不启动轮询定时器，也不在启动时扫描全部本地题库。
  - 写本地唯一入口为 `localwrite.ts` 的 `applyRemoteState`（不写 mtime，用 `attachDeviceLocal` 贴回本机设备本地字段，并通过 `storageBus` 广播键名供会话重载，不做整页刷新）。上传前须在落盘完成后重新 `collectLocalState()`；文件编解码通过 `Promise.all` 并发执行。
  - **存储健康探针（`probeStorageHealth`）**：启动探测 localStorage 钩子状态（`ok` / `hook-silent` 装 5s 内容哈希兜底轮询 / `blocked` 标红提示）。
  - **指示点（`indicator.ts` + `AppShell.svelte`）**：所有同步事实收敛为 `SyncIndicator` 判别联合，经 `toneOf` / `labelOf` 映射为绿（`ok`）/ 黄（`pending`）/ 红（`danger`，点开全局设置）。离线标黄不标红；手动同步跑完播放 `animate-wink`，成功追加 `sync-succeeded`（`reaction`）。
  - **编辑态草稿（`draft.ts` + `SyncSettings.svelte`）**：纯草稿态 `TokenDraft`（`idle | editing | testing | verified | failed`），仅「保存」落盘并立即 `syncNow()`；编辑态测试连接仅验令牌不带旧 `gistId`；展示页自检亮绿勾 `SYNC_VERIFIED_FLASH_MS`（2s）。`status.lastSyncAt` 仅在真实同步完成时更新。
  - **调试取证**：Console 执行 `quizDebug(true)` 或 `localStorage.setItem("quiz_app_debug", "1")` 后刷新，可查看 `[sync:decide]` / `[sync:merge-diff]` / `[sync:write]` / `[session:reload]` 日志及 `quizDump()`。探针脚本在 `scripts/gitee-*.mjs`。

### 键盘快捷键

- **注册表**：`src/config/shortcuts.ts` 定义所有应用级快捷键（`APP_SHORTCUTS`），菜单 Tooltip（`ToolbarIconButton`）、帮助表（`ShortcutHelp`）与分发器同源。
- **共用分发（`src/features/appShortcuts.ts`）**：刷题与记忆共用 `createAppKeyboardHandler(session, uiActions)`；输入框 / 对话框 / IME 组词期间不介入，`Space`/`Enter` 在按钮等交互目标上让给原生点击；模式独有能力声明为可选成员。
- **独立挂载的全局快捷键**：`⌘⇧I`（全局设置，`Sidebar.svelte` + `globalSettingsShortcut.ts`）与 `⌘Y`（立即同步，`AppShell.svelte` + `sync/shortcut.ts`，云同步关闭时自动失效），在无题库空态也可用，须在共用分发器里放行避免落入题目选项。
- **记忆模式题型键位（`src/quiz/types/memory/logic.ts`）**：`Space`/`Enter` = 知道 / 下一题，`'` = 模糊，`；`/`;` = 忘记 / 记错了，`Esc` = 退出本轮。

### 音效系统（`src/sound/`）

- 唯一播放器单例 `appSound`，引擎在 `service.ts`（uisfx `minimal` 包），由 `app.ts` 经 `import("./service")` 按需懒加载（仅在开启音效时于页面 `load` 后空闲加载，默认静音状态不下载）；加载前或首手势前 `play()` 返回 `false` 不排队；关闭时先 `stopAll()` 再禁用。
- **音量口径**：音量滑块 0–100% 即实际输出 0–200%（`SOUND_VOLUME_GAIN = 2`，滑块显示与存储不变）；uisfx 主音量上限为 1，倍率在 `service.ts` 的单次播放声源音量上施加。
- **iOS 后台静音恢复**：`service.ts` 监听 `visibilitychange`（回到 `visible`）与 `pageshow`，作废 `unlocked` 并尝试恢复，失败则在下一次捕获阶段手势时重新 `unlock()`。
- **发声克制**：不配普通 hover/点击/滚动音；选择题选项仅在「多选」或「单选/判断未开自动提交」时发 `option-select` / `option-deselect`（与总览筛选共用 `select`/`deselect`）；热力图 hover 固定 `hover`（55ms 冷却不变调）、点击 `swipe`；手动「下一题」发 `next-question`（不塞进 `advanceQuestionFlow` 防自动推进叠音）；侧边栏与活动池开合音盯状态变化而非分散挂点击回调。

### UI 共享层、热力图与首屏体积

- **`ViewShell.svelte`**：双模式唯一版面壳——固定 `header` / `actions` / `progress` + 唯一滚动区 `children`（由 `<ScrollFade>` + `ScrollEdges` 包裹 `[data-main-scroll-viewport="true"]`，通过 CSS `mask-image` 擦淡上下 32px 边缘而非实色覆盖，确保背景光晕自然透出；`MutationObserver` 在 `SwapFade` 退场节点移除后补测 `scrollHeight` 防残留遮罩）+ 宽屏 `aside` 活动池（`0 ↔ 280px` 网格过渡，刻意不 `overflow-hidden`，内容靠右钉住，渐变 mask 挂内层）+ 底部工具栏。窄屏活动池由 `QuizView` 懒加载 `PoolDrawer.svelte` 替代。
- **答题背景光晕与透光表面（`FlashContainer.svelte`）**：垫在题目内容之下（`--z-flash: 0`），显式三态（`idle | entering | exiting`）单实例防抖；使用 `assets/glow/*.svg` 预模糊有机云团遮罩（`mask-image`，零实时 blur）与 `app.css` 注册的 `@property --flash-glow-base/mid` 实现连击平滑切色；记忆答案卡与单选/多选/判断选项行共用 `.surface-translucent`（`backdrop-filter: saturate(180%)`）与半透明底色承接背景光效。
- **总览窗口（`src/components/overview/`）**：`OverviewDialog` 自身 `overflow-hidden`，上为横向 `OverviewRail`（无左右箭头，28px 常驻淡入淡出遮罩，颜色随 `surface` 对齐底色；滚轮映射按 300ms 手势窗口区分鼠标与触控板），下为共享 `OverviewFilterBar` + 虚拟列表 `OverviewList`（记忆模式传 `withHeaders={false}` + 自定义行须挂 `data-review-question-id`）。卡片标题 `sticky left-8` 依赖 `OverviewCard` 覆写 `overflow-visible`（水印裁切独立放 `decor` 层）。
- **热力图（`HeatmapCard.svelte`）**：一格一个最简 `div`（无 `button`，`role="img"`），占位与真格子复用同一批节点；格子 = 底色 `paint` × 标记 `mark`（`kind` × `ink`，点/勾用 Tabler 图标 + `currentColor`，`--heat-cutout` 与调色板 `--heat-1..N` 声明在网格上）；网格级坐标命中（`pointermove`/`click`），tooltip portal 到 `body` 钉在格子正上方；单块 hover 高亮 `animate-heat-pop`；每列 `contain: layout paint style`。常量全在 `src/config/overview.ts`。
- **填空题（`BlankField.svelte`）**：无框底线输入，只读 diff / 预览与输入态共用同一壳与字号。
- **首屏体积与已拆分 chunk**（`vite.config.ts` 中 `vendor` 组显式列举首屏依赖并包含其传递依赖，确保 `vendor` 为纯叶子 chunk、不与业务 chunk 产生 ES 模块循环依赖）：

| 懒加载块 | 使用者 | 触发时机 |
|---|---|---|
| `QuizView.svelte` / `MemoryView.svelte` | `App.svelte` | 按当前激活题库的模式动态加载 |
| `SyncPromptDialog.svelte` | `App.svelte` | 出现待裁决冲突或覆盖确认提示时 |
| `Settings.svelte` / `QuizOverview.svelte` | `QuizView` | 悬停/聚焦底部工具栏按钮或打开弹窗时 |
| `MemorySettings.svelte` / `MemoryOverview.svelte` | `MemoryView` | 悬停/聚焦底部工具栏按钮、热力图跳转或打开弹窗时 |
| `GlobalSettings.svelte` | `Sidebar` 全局设置弹窗 | 悬停/聚焦入口按钮、打开全局设置或 ⌘⇧I |
| `SyncGuideDrawer.svelte` + `vaul-svelte` | `SyncSettings` | 点「云同步说明」 |
| `PoolDrawer.svelte` + `vaul-svelte` | `QuizView` 窄屏活动池 | 窄屏进入刷题视图时 |
| `importExport.ts`（含 `bitset`） | `BankStore` / `progressActions` | 导入/导出题库或进度备份时 |
| `clipboard-polyfill` & `assets/prompts/*.md?raw` | `Sidebar` / `bankFiles` / `ProgressSessionBase` / `progressActions` | 复制题目、复制 Prompt 或剪贴板导入导出时 |
| `@dicebear/core` + `slice`（`$lib/identicon.ts`） | `Identicon` / `SyncSettings` | 打开云同步 / 渲染头像 |
| `@number-flow/svelte`（`$lib/numberFlow.ts`） | `AnimatedNumber` | 渲染滚动数字时动态加载（加载前静态格式化兜底） |
| `src/sound/service.ts` + `uisfx` | `appSound` | 开启音效时页面 `load` 后空闲加载（默认静音不下载） |

---

## 测试体系与验证约定

- **视图冒烟与路由护栏**：`tests/viewSmoke.test.ts`（双模式挂载点击全主路径，捕捉模板运行期异常）、`tests/memoryRouting.test.ts`、`tests/route.test.ts`、`tests/router.test.ts`。
- **共享外壳与配置护栏**：`tests/config.test.ts`（快捷键完整、层级严格递增、禁止 `z-[数字]`）、`tests/viewShell.test.ts`、`tests/scrollFade.test.ts`、`tests/flashContainer.test.ts`、`tests/swapTransition.test.ts`、`tests/toolbarIconButton.test.ts`、`tests/shortcutHelp.test.ts`、`tests/settingsPrimitives.test.ts`、`tests/sharedList.test.ts`、`tests/progressBar.test.ts`、`tests/heatmapCard.test.ts`、`tests/overviewRail.test.ts`、`tests/overviewModels.test.ts`。
- **音效与全局设置**：`tests/sound.test.ts`、`tests/soundWiring.test.ts`、`tests/soundLazy.test.ts`、`tests/optionFeedback.test.ts`、`tests/overlaySound.test.ts`、`tests/globalSettings*.test.ts`。
- **领域与同步护栏**：`tests/algorithm.test.ts`、`tests/answerMatcher.test.ts`、`tests/store.test.ts`、`tests/quizFlow.test.ts`、`tests/quizSession*.test.ts`、`tests/memory*.test.ts`、`tests/sync*.test.ts`、`tests/giteeClient.test.ts`（`syncSupport.ts` 装快照须走原始 `writeLocal`）。
- **测试环境须知（`tests/_setup.ts` & `vite.config.ts`）**：
  - `vite.config.ts` 在测试模式设 `resolve.conditions: ["browser"]` 并 inline `bits-ui`/`vaul-svelte`/`runed`/`svelte-toolbelt`（防动态 import 挂死）。
  - `tests/_setup.ts` 覆写 `Element.prototype.animate` 为微任务即时完成，并删除 `Element.prototype.getAnimations`；**bits-ui 2.22+ 关闭对话框会先排一帧 `requestAnimationFrame`**，断言弹窗关闭需等一帧 rAF + `tick()`。
  - `<number-flow-svelte>` 在 happy-dom 下不升级，数值断言看 `aria-*`；`color-mix()` 会被 happy-dom CSS 解析器丢弃；断言 `SwapFade` 当前屏内容须先剔除 `[data-swap-leaving]`；记忆模式日期测试统一使用 `dayKeyOf()` / `studyDay()` 与固定时钟。
