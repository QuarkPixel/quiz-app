# 架构与数据模型详解

> 本文档是 `AGENTS.md` 的架构延伸，记录完整模块索引、数据流、本地存储布局、题库与进度格式，以及路由与静态部署约定。

## 1. 数据流与核心链路

```text
用户导入题库 → BankStore.importBank → parseBankFileJson 解析校验 → 分配随机 id → 写 localStorage → 订阅刷新
```

```text
src/lib/bankFile.ts       统一解析/序列化 { mode?, title?, state?, questions }
  └─ src/quiz/modes/      按 mode 分发校验（quiz / memory / exam）
src/source/bankStore.ts   BankStore（QuizSource 唯一实现）：维护 library + activeBank
src/generalConfig.ts                  general 配置读写与归一化
src/features/migrations/storage/      版本化本地存储启动迁移（v1–v3，按版本号顺序执行）
src/features/migrations/progress/     版本化进度备份历史格式只读解码（v4–v10，仅由 importExport.ts 懒加载）
src/features/importExport.ts          进度导入导出门面（压缩信封编解码与历史 v4–v10 兼容解码，按需懒加载）
```

---

## 2. 目录与模块详细索引

- **`src/types.ts`** — 核心领域类型：`BankMode`、`Question`、`MemoryQuestion`、`ExamQuestion`、`ExamAnswerValue`、`BankSettings`、`MemoryBankSettings`、`GlobalSettings`、`StoredState`、`MemoryStoredState`、`MemoryProgress`、`QuizSessionState`、`ExamConfig`、`ExamHighlight`、`ExamGrade`、`ExamAttempt`、`ExamRecord`、`ExamStoredState`、`RuntimeState`。
- **`src/config/`** — 应用级跨模块契约常量集中地：`layout.ts`、`motion.ts`、`shortcuts.ts`、`sound.ts`、`storage.ts`、`ui.ts`，统一从 `config/index.ts` 导出；只服务单一模块或子目录的常量就近放在消费它的模块旁边（如 `components/overview/constants.ts`）。
- **`src/generalConfig.ts` / `src/bankSettings.ts` / `src/globalSettings.ts`** — `general` 配置与两层设置默认值及净化。
- **`src/store.ts`** — 按题库 `id` 的状态读写、重置、未动存档判定（`isUntouchedStoredState` / `removeStoredState`）、阶段判据（`stageOf`）、`buildRuntimeState`（读盘收敛已删题目 ID）及外部写入订阅转发（`subscribeStoredStateWrite`）。
- **`src/algorithm.ts`** — 刷题模式核心算法：`fillActivePool`、`selectNextFromPool`、`processAnswer`、`applyAnswer`。
- **`src/source/`** — 题库仓库：`bankStore.ts`（import / export / rename / remove / moveToTop / 导出降级 warning / 内容哈希缓存）、`bankExportMeta.ts`（加权进度百分比与导出文件名纯函数）、`types.ts`（`Bank` 判别联合、`BankSummary`、`QuizSource`）、`context.ts`。
- **`src/lib/`** — 通用基础设施：
  - 数据与工具：`bankFile.ts`、`validateQuestions.ts`、`compression.ts`（底层压缩与 Base64url 编解码）、`compressedEnvelope.ts`（共享版本化压缩信封 `{ v, d }`）、`hash.ts`、`rev.ts`、`storageBus.ts`、`debug.ts`、`time.ts`、`platform.ts`、`textDiff.ts`、`richText.ts`、`docMarkdown.ts`、`utils.ts`。
  - 懒加载与 DOM 观察：`lazyComponent.svelte.ts`（显式三态按需组件加载器 `LazyComponent`）、`identicon.ts`（DiceBear `slice` 异步加载唯一入口）、`numberFlow.ts`（`@number-flow/svelte` 异步加载入口）、`scrollEdges.svelte.ts`（`<ScrollFade>` 共用边缘状态，`ResizeObserver` + `MutationObserver`）。
  - 过渡与 Hooks：`transitions/swap.ts`（`swapIn` / `swapOut`）、`hooks/createConfirmAction.svelte.ts`、`hooks/is-mobile.svelte.ts`。
  - 通用原语组件：`components/AnimatedNumber.svelte`、`components/ConfirmActionButton.svelte`、`components/PointerBlurButton.svelte`、`components/ui/*`（shadcn-svelte 原语；`drawer` 为手动安装，`$UTILS$` 已替换为 `$lib/utils`）。
- **`src/quiz/`** — 题库模式、题型注册表与刷题会话：
  - `modes/`：`types.ts`、`quiz.ts`、`memory.ts`、`exam.ts`、`index.ts`（`BANK_MODES`）。
  - `types/`：`registry-logic.ts`（纯逻辑注册表，含 `QUESTION_TYPE_ORDER` 仅刷题四型）、`registry.ts`（含 UI 组件）、`_choice.ts`（含 `evaluateChoiceAnswer`）、`_ChoiceReview.svelte`（单选/多选共用只读预览）、`copy.ts`、`optionFeedback.ts`、`optionSurface.ts`（单选/多选/判断共用五态透光表面）、六种题型子目录 `judgment/` / `single/` / `multiple/` / `blank/` / `memory/` / `subjective/`。
  - `session/`：`ProgressSessionBase.svelte.ts`（双模式共享基类：进度导入导出、复制、全局开关、`isReloading` 守卫）、`QuizSession.svelte.ts`、`quizFlow.ts`（纯状态机 `empty | asking | retrying | judged | preview`）、`quizSession.ts`（跨刷新屏上记录，`phase: "asking" | "retrying" | "judged"` 判别联合）、`quizMastery.ts`（纯批量标熟/重学与新题入池 diff）、`quizSessionRestore.ts`（纯屏上恢复与题库原地更新收敛）、`types.ts`（共享类型如 `FlashTone` / `KeyboardUiActions`）、`context.ts`、`uiContext.ts`。
- **`src/features/`** — 业务特性层：
  - `migrations/`（版本化演进模块，按数据域平行分为两个兄弟子目录，不设合并 barrel 以防首屏拉入 `bitset`）：
    - `storage/`（本机 `localStorage` 启动迁移：`types.ts`、`v1-general-config.ts`–`v3-sync-pre-backup-cleanup.ts`、`index.ts`）：在 `src/main.ts` 挂载应用前按版本号顺序执行，完成后将最高版本记入 `quiz_app_storage_version`。
    - `progress/`（进度备份历史格式解码：`types.ts`、`primitives.ts`、`v4-quiz-base.ts`–`v10-memory-fsrs.ts`、`index.ts`）：按版本号分发解码 v4–v10 紧凑进度 payload，仅由 `importExport.ts` 按需懒加载。
  - 跨模式共享：`appShortcuts.ts`（刷题与记忆共用窗口级快捷键分发 `createAppKeyboardHandler`；与会话无关的 `⌘⇧I` 与 `⌘Y` 独立挂载）、`bankFiles.ts`（文件/剪贴板导入状态机 `ImportSessionPhase`、判别联合 `BankImportFailure` 与导出）、`bankModeMeta.ts`（模式元信息）、`bankPrompts.ts`（LLM Prompt，`loadBankPrompt` / `loadBankEditPrompt` 按需懒加载 `assets/prompts/*.md?raw`、`buildBankEditClipboardText` 与 `BANK_PROMPT_META`）、`importExport.ts`（进度导入导出门面，按需懒加载）。
  - 全局设置与提示：`globalSettings.svelte.ts`、`globalSettingsActions.ts`、`globalSettingsDialog.svelte.ts`、`globalSettingsShortcut.ts`、`sidebarSelection.ts`（侧边栏多选逻辑）、`toast.svelte.ts`（唯一全局提示单例 `toastStore`，显式三态 `idle | showing | fading`）。
  - `routing/`：`route.ts`（纯路径解析，支持 `?bank=<id>`、`?bank=<id>&mode=learn|review` 与旧版 `/<id>` / `#/...` 兼容读取）、`router.svelte.ts`（`Router`）、`context.ts`。
  - `quiz/`：`runtime.ts`、`answer.ts`、`answerMatcher.ts`、`filters.ts`、`reviewFilters.ts`、`questionClassification.ts`、`learningProgress.ts`、`overview.ts`、`progressActions.ts`、`settings.ts`、`keyboard.ts`。
  - `memory/`：`fsrs.ts`（FSRS-5 纯数学核心）、`algorithm.ts`、`answer.ts`（纯自评状态转移）、`masteryActions.ts`（纯批量标熟/重学与 FSRS 推进）、`roundActions.ts`（纯学习轮池同步与补卡）、`bankUpdate.ts`（纯题库原地更新与 `idle` 会话剪枝）、`day.ts`、`devClock.ts`、`round.ts`、`flow.ts`、`pool.ts`（本轮题目活动池纯投影）、`session.ts`、`sessionStore.ts`、`sessionQueries.ts`、`MemorySession.svelte.ts`、`normalize.ts`、`settings.ts`、`filters.ts`、`overview.ts`、`status.ts`、`context.ts`。
  - `exam/`：`ExamSession.svelte.ts`、`context.ts`、`state.ts`、`scoring.ts`、`settings.ts`、`highlights.ts`、`overview.ts`、`format.ts`、`exportData.ts`（JSON / Markdown 导出与 AI 批改 JSON 解析，按需懒加载）、`exportPrint.ts`（打印导出 PDF，按需懒加载）。
  - `overview/`：`types.ts`（热力图 `HeatmapCell` / `HeatmapInk` / `HeatmapMark` 数据契约）、`exportBank.ts`（`exportFilteredAsNewBank`，三模式总览共享筛选导出）、`questionMutations.ts`（总览单题/批量增删改与进度同步清理）、`bankVersionImport.ts`（新版本差异分析 `analyzeBankVersionImport`、进度清理 `pruneRemovedQuestionIdsFromState` 与覆盖导入 `applyBankVersionImport`）、`useOverviewSelection.svelte.ts`。
  - `sync/`：云同步完整子系统，详见 [`sync.md`](./sync.md)。
- **`src/sound/`** — 音效子系统：`app.ts`（懒加载门面 `appSound`）、`service.ts`（uisfx `minimal` 引擎）、`cues.ts`（唯一事件→cue 映射表）、`settings.ts`、`heatmap.ts`、`overlay.svelte.ts`、`types.ts`、`index.ts`（禁止导出 `service.ts` 避免拉回主包）。详见 [`ui-and-interactions.md`](./ui-and-interactions.md)。
- **`src/components/`** — UI 装配与表现层：
  - `src/App.svelte`（根组件，通过 `<SwapFade seq={viewKey}>` 切换 `QuizView` / `MemoryView` / `ExamView` / 空态，渲染唯一 `<AlertToast>` 与 `<SyncPromptDialog>`）。
  - `layout/`：`AppShell.svelte`、`ViewShell.svelte`、`Sidebar.svelte`、`SidebarBankItem.svelte`、`SidebarFilterBar.svelte`、`SidebarImportMenu.svelte`、`SidebarImportReportDialog.svelte`、`sidebarBanksController.svelte.ts`、`sidebarImportController.svelte.ts`、`sidebarState.ts`、`scrollMetrics.ts`、`AlertToast.svelte`、`HeaderSidebarTrigger.svelte`、`ToolbarIconButton.svelte`。
  - `quiz/`：`QuizView.svelte`、`QuestionMeta.svelte`、`QuestionBody.svelte`、`QuestionActions.svelte`、`QuestionPreview.svelte`、`BlankField.svelte`、`CopyQuestionButton.svelte`、`FlashContainer.svelte`、`PoolPanel.svelte`、`ProgressBar.svelte`、`StreakIndicator.svelte`、`useQuestionCopyStatus.svelte.ts`。
  - `memory/`：`MemoryView.svelte`、`MemoryHome.svelte`、`MemoryQuestionMeta.svelte`、`MemoryQuestionBody.svelte`、`MemoryQuestionActions.svelte`、`MemoryRoundActions.svelte`、`MemoryProgressBar.svelte`、`MemoryMasteryButton.svelte`、`MemoryPoolPanel.svelte`。
  - `exam/`：`ExamView.svelte`、`ExamHome.svelte`、`ExamQuestionMeta.svelte`、`ExamQuestionBody.svelte`、`ExamQuestionActions.svelte`、`ExamProgressBar.svelte`、`ExamPoolPanel.svelte`、`ExamGradingBar.svelte`、`ExamHighlightPopover.svelte`、`ExamTextWithHighlights.svelte`、`ExamTimeUpDialog.svelte`、`ExamAiImportDialog.svelte`（按需懒加载）、`ExamPrintView.svelte`（按需懒加载）。
  - `overview/`：`OverviewLayout.svelte`、`OverviewRail.svelte`、`rail.svelte.ts`、`railContext.ts`、`OverviewCard.svelte`、`HeatmapCard.svelte`、`OverviewFilterBar.svelte`、`OverviewList.svelte`、`list/`、`useOverviewFocus.svelte.ts`、`QuizOverview.svelte`、`QuizOverviewCards.svelte`、`QuizOverviewRow.svelte`、`MemoryOverview.svelte`、`MemoryOverviewCards.svelte`、`ExamOverview.svelte`、`ExamOverviewCards.svelte`、`QuestionEditorDialog.svelte`、`BankVersionImportDialog.svelte`。
  - `settings/`：`SettingsSection.svelte`、`SettingNumberRow.svelte`、`Settings.svelte`、`MemorySettings.svelte`、`ExamSettings.svelte`、`GlobalSettings.svelte`、`SyncSettings.svelte`、`SyncConflictPanel.svelte`、`SyncPromptDialog.svelte`、`SyncGuideDrawer.svelte`、`ImportProgressDialog.svelte`、`BankNameSetting.svelte`、`QuestionOrder.svelte`、`QuestionFilters.svelte`、`ShortcutHelp.svelte`。
  - `about/`：`AboutDialog.svelte`、`DocMarkdownInline.svelte`、`about.md`（关于窗口与使用教程数据源）。
  - `shared/`：`LazyDialog.svelte`、`PoolDrawer.svelte`、`FilterBar.svelte`、`ScrollFade.svelte`、`SegmentedProgressBar.svelte`、`SwapFade.svelte`、`RichText.svelte`；以及 `Identicon.svelte`。

---

## 3. 数据模型、存储键与题库格式

### 存储键布局（`src/config/storage.ts`）

```text
quiz_app_general              { activeBank, defaultSettings, library, globalSettings }
quiz_app_questions_<id>       某份题库的 canonical minified JSON 数组
quiz_app_state_<id>           某份题库的 StoredState（含刷题字段 + memory? 段 + exam? 段）
quiz_app_ui_state             设备本地 UI 状态（按题库子模式、弹层开关、总览筛选/搜索、侧栏状态等，不上传）
quiz_app_storage_version      本机已完成的本地存储迁移版本号（设备本地，不上传）
quiz_app_sync_config          { enabled, token, gistId, gistUrl, autoSync }（不上传）
quiz_app_sync_meta            { lastSyncedAt, bootstrapped, rows, generalBaseline, conflicts }（不上传）
quiz_app_sync_pre_backup      当前会话内远程同步覆盖本地前自动留存的快照（sessionStorage，不上传）
quiz_app_sync_mtime:<key>     本地键最后修改时间（不上传）
```

- 启动期本地存储迁移由 `src/features/migrations/storage/` 统一按版本顺序执行（`v1` 旧版拆分键合并与 `library.hash` 归一化、`v2` 旧版记忆模式状态字段收敛、`v3` 清理旧版残留于 `localStorage` 的 `quiz_app_sync_pre_backup`），完成后持久化至 `quiz_app_storage_version`。

- **同步前自动留档（`quiz_app_sync_pre_backup`）**：直接复用 `src/lib/compressedEnvelope.ts` 的 `encodeEnvelope` / `decodeEnvelope`（`{ "v": 2, "d": "<base64url(deflateRaw(json))>" }`）写入 `sessionStorage`，避免明文 JSON 触及配额上限。

### 持久化与存档编解码选型

全项目现行对外与持久化格式统一收敛为两种（底层压缩原语统一来自 `src/lib/compression.ts`）：**明文 JSON** 与**版本化压缩信封 `{ v, d }`**。新增存档 / 快照类功能前须对照本表选型：

| 场景                                                                                | 存储位置                                | 编解码格式                                                | 统一入口                                                                       | 选型原因                                             |
| ----------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------- |
| 日常运行态键（`general`、`questions_*`、`state_*`、`ui_state`、`sync_*`）           | `localStorage`                          | 明文 JSON                                                 | `store.ts` / `generalConfig.ts` / `bankStore.ts`                               | 高频同步读写，须保持同步 API                         |
| 用户导出的本地全量备份文件（`quiz-backup-*.json`）                                  | 本地磁盘文件                            | 明文 JSON（`LocalBackupData`）                            | `src/features/sync/localBackup.ts`（`createLocalBackup` / `parseLocalBackup`） | 不受浏览器配额限制，便于用户直接查看与排查           |
| 受配额 / 传输限制的快照（云同步 Gist 文件、同步前自动存档、新导出单份进度 `state`） | 远端 Gist / `sessionStorage` / 导出文本 | 版本化压缩信封 `{ v: 2, d: base64url(deflateRaw(json)) }` | `src/lib/compressedEnvelope.ts`（`encodeEnvelope` / `decodeEnvelope`）         | 压缩率高（实测 ~85%+），规避 5 MB 配额与网络流量浪费 |
| 历史单份题库进度码（**只读冻结兼容层**，不再写出）                                  | 导入文本 / 旧题库 `state`               | `{16字符hash}.{base64url(deflateRaw(compactArray))}`      | `src/features/migrations/progress/`（v4–v10）                                  | 兼容历史导出的所有旧版进度码与题库文件               |

### 题库身份、内容哈希与文件格式

- **题库身份与内容哈希**：题库身份为独立生成的随机 16 位小写十六进制 `id`；内容哈希（`hashQuestionsJson`）为 SHA-1 hex 前 16 字符，**只覆盖 canonical 化的 `questions` 数组**（不含 `mode`/`title`/`state`），用于进度备份匹配与内容一致性校验。
- **题库文件格式**（`src/lib/bankFile.ts`）：
  - 最外层必须为对象 `{ "mode"?: "quiz" | "memory" | "exam", "title"?: string, "state"?: string, "questions": [...] }`，裸数组会被拒绝。
  - `mode` 缺省按 `"quiz"` 解析，因此记忆题库必须显式声明 `"mode": "memory"`（单题可省略 `type`，校验时补为 `"memory"`），考试试卷必须显式声明 `"mode": "exam"`（支持 `judgment` / `single` / `multiple` / `blank` / `subjective`，单题 `answer` 与 `score` 均可选）。
  - 题目 `id` 必须唯一。
  - 导出（`formatBankFile`）写出 `{ mode, title?, state?, questions }`；仅导出进度（`formatProgressFile`）写出 `{ mode, title?, state }`（同为 `.json`，导入端同时兼容旧版纯文本进度码）；`BankStore.exportBank` 进度编码失败时降级为空 `state` 并附带 `warning`。

### 进度备份与重置传播

- **进度备份（`src/features/importExport.ts` + 只读冻结的 `src/features/migrations/progress/`）**：
  - 新导出格式统一使用 `src/lib/compressedEnvelope.ts` 的版本化压缩信封 `{ "v": 2, "d": "<base64url(deflateRaw(json))>" }`，载荷为 `ProgressEnvelopePayload`（`kind: "quiz-app-progress"`, `version: 1`, `hash`, `mode: "quiz" | "memory" | "exam"`, `state`），仅装长期进度（剥离短周期 `quizSession` / `memory.sessions` / `exam.activeAttempt` 与 `rev`）。
  - 导入端双路径识别：先按压缩信封解包校验（`verifyHash`、`expectedMode`、题目 ID 合法性与字段归一化），非信封格式时回退到冻结的只读历史兼容层 `src/features/migrations/progress/`（`v4-quiz-base.ts`–`v10-memory-fsrs.ts`，`LATEST_PROGRESS_FORMAT_VERSION = 10`，最低支持 `MIN_SUPPORTED_PROGRESS_FORMAT_VERSION = 4`，由 `PROGRESS_FORMAT_VERSION_ORDER_OK` 编译期护栏校验连续性）。
  - 压缩流读写必须并发 `Promise.all` 防背压死锁；`nextDue` 校验须为非负安全整数且不超过 `MAX_DUE_TIMESTAMP`。
- **重置代次（`StoredState.resetRev`）**：
  - 每次重置题库进度或覆盖导入进度时单调递增 `resetRev`，标记进度已发生代次切换。
  - `resetRev` 登记在 `SYNCED_BANK_FIELDS` 中，随整份题库快照一并参与云同步（不做逐字段合并）。

---

## 4. 路由与静态托管部署

- **`src/features/routing/`**：
  - URL 查询参数（`?bank=<id>`、`?bank=<id>&mode=learn|review`）为当前题库 + 记忆子模式的第二真相（第一真相为 `general.activeBank`）。
  - `Router.start(source)` 必须在 `App.svelte` 读取初始 `activeBank` 之前执行。
  - 侧边栏切题库走 `router.setActiveBank`（`pushState`）；`setMode` 使用 `replaceState`。
  - 不改写 `pathname`，同时只读兼容旧版 `/<id>(/mode)` 与 `#/<id>(/mode)` 书签并自动规整。
- **静态托管部署**：
  - 查询参数模式不依赖服务端 SPA 回退，无需 `vercel.json` 重写规则。
  - `vite.config.ts` 未设子路径 `base`，PWA manifest 的 `start_url` / `scope` 均为 `/`。
