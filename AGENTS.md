# AGENTS.md

This file provides guidance to coding agents working in this repository.

## 整体工程规范

### 架构与设计原则

- **永远不要狗皮膏药式的修改代码，当前架构不满足需求时，应该考虑重构代码，规避技术债。**
- **规避隐式状态机，当代码明显有大量隐式状态机时，应当将其显化表示。** 用判别联合（discriminated union）+ 纯转移函数 + 穷尽 `switch`（不写 `default` 兜底）表达阶段与迁移；禁止用多个平行布尔值 / 可空字段拼装状态，禁止在多处维护平行优先级链（例如同步指示点的颜色与文案统一收敛到 `sync/indicator.ts`）。
- **单一真相来源（Single Source of Truth）**：派生数据走 `$derived` 或纯投影函数，不在多处缓存副本；常量默认就近写在消费它的模块/组件旁边（单测需要时从该模块 `export`），仅当满足「被 ≥ 2 个不互相依赖的模块共用且须保持一致」或「需与 `src/app.css` / `tests/config.test.ts` 成对校验」时才放进 `src/config/`。
- **同类能力「能抽象则抽象，不能抽象则平行对称」**：无论是业务子系统还是 UI / DOM 与样式，遇到相似机制时优先提炼共享抽象以消除漂移；当因业务边界、协议差异或视觉排版细节不宜强行合一，且该部分**具备独立复杂度或持续演进趋势**（如多版本格式迁移、各模式统计卡片）时，可将其提取为**结构平行的兄弟模块**——保持同一父目录、一致的目录层级与命名约定、对齐的类型护栏及代码形态（例如 `src/features/migrations/storage/` 与 `src/features/migrations/progress/`、`MemoryOverviewCards`、`QuizOverviewCards` 与 `ExamOverviewCards`），仅让具体业务或局部细节各自独立；**若只是少量一次性局部逻辑，则就近保留，避免为了形式对称而过度拆分**。
- **不往首屏主包塞非必要依赖**：加依赖前先确认首页 / 答题主路径是否真的用到；重依赖与低频功能走动态 `import()` 懒加载（分包清单见 [`docs/ui-and-interactions.md`](./docs/ui-and-interactions.md)）。
- **改动后复盘与审视（不深究、先汇报再动手）**：每次修改代码时，你不仅是当前需求的实现者，也是既有代码的审视者。改动完成后，秉持「不深究、只顺手检查」的原则，利用已有上下文廉价复盘本次触碰过的代码及其周边实现，对照本文件规范留意是否存在明显同类问题、重复逻辑、死代码或架构隐患（不额外展开大范围排查，避免增加成本或喧宾夺主）从而避免累计技术债；发现后整理记录并向用户询问是否需要一并处理，待用户确认后再执行修改。
- **修 Bug 时同步反思架构根因**：发现 Bug 时，除了修复当前症状，还须追问「为什么会写出这个 Bug」——是否因为当前架构不符合直觉、存在两套事实源并存或缺少统一抽象层？若确属结构性问题，应主动向用户汇报抽象 / 收口方案（避免只打补丁导致同类 Bug 反复出现）。
- **提交时机按需求明确度与返工概率判定，并按职责拆分提交**：决定是否直接 `git commit` 前先评估「完成后用户有没有可能会要求返工」：
  - **模糊 / 创造性需求**（来自用户描述的大致概念，或存在多种实现 / 交互取舍）：改完一轮后**不要直接提交**，先汇报改动与验证结果，待用户确认后再提交；
  - **明确需求**（例如用户直接贴出失败测试、报错堆栈，或来自其他 Agent 的明确修复清单，而非创造性需求）：验证通过且返工可能性低时，可**直接按职责提交**；若仍存在返工可能，偏向不提交、先汇报确认。
  - 提交时按独立的问题修复、重构、规范/文档更新等职责拆分，避免把互不相关的改动混进同一个 commit；大改动经用户确认可分阶段提交，让每一阶段的新改动都在干净的工作区内进行。
- **`AGENTS.md` 仅作总览与目录索引**：为防止单个文件承载过多内容，本文件只保留全局工程规范、常用约定、项目概览与核心目录总览；各子系统的详细设计、完整模块清单、算法说明与测试备忘统一放在 `docs/` 下，并在本文件「详细文档索引」中维护对应索引。
- **文档只描述当前状态，不带时间维度**：文档文件名与正文只需客观描述项目此刻的设计、不变量与约定（例如 `docs/sync.md` 而非 `docs/sync-redesign.md`），不需要包含「是否重设计过」「旧版如何演进而来」等时间维度叙事，历史演进交给 Git。改动代码若影响架构或约定，同步自查并更新 `AGENTS.md` 与对应 `docs/` 文档；若影响面向用户的功能、设置、题库格式或快捷键，同步更新「关于」窗口文档 [`src/components/about/about.md`](./src/components/about/about.md)。

### 多智能体（Subagent）协作规范

- **何时鼓励使用 Subagent**：涉及多子系统并行修复 / 审计、复杂状态机与并发竞态的深度对抗排查，或主上下文已较长、需要**干净上下文**打破思维定式时，鼓励并行派发多个 Subagent 分治处理。
- **Parent 与 Subagent 的优劣与边界**：
  - **Parent Agent（全局视角）**：优势在于掌握跨模块依赖、用户意图与全局约束；负责拆解问题、划定**严格互斥的文件归属**（避免并行写冲突）、明确验收标准与架构建议，以及最终的全局把关与提交。
  - **Subagent（干净上下文）**：优势在于上下文独立、聚焦单一子系统且无历史包袱；负责深入代码细节，优先从**架构与类型系统**层面根治问题（让更多错误在编译期暴露），并补齐对应回归测试。
- **派发原则（给目标与建议，不锁死方案）**：Parent 应说明问题根因、边界约束与参考方向，同时明确鼓励 Subagent 自主设计更好的架构方案，而非机械执行指定补丁。
- **交接点（Hand-off）**：
  - **Subagent 交付物**：仅修改归属文件并跑定向测试（不自行 `git commit`，不并行跑全量 `pnpm verify`），返回结构化报告：架构/类型设计决策、新增回归测试与结果、对照 `AGENTS.md` 的自查，以及顺手发现的跨边界隐患。
  - **Parent 验收收口**：汇总所有 Subagent 报告并审查实际 `git diff`，核对是否符合 `AGENTS.md`、补齐跨边界联动点，最后统一执行全量 `pnpm verify` 并向用户汇报，待用户确认后再按职责拆分提交。

### Svelte 5 与 TypeScript 规范

- **禁止 destructure session**：组件通过 `useQuizSession()` / `useMemorySession()` / `useExamSession()` 获取 session，链式访问 `session.appState.xxx` / `session.globalSettings.xxx`，解构会切断 `$state` proxy 响应性。
- **`$state` 初始化读取 `$derived` 一律包 `untrack(...)`**：避免触发 Svelte `state_referenced_locally` 警告，明确「只取初始快照」的意图。
- **模式与题型收窄**：`Bank = QuizBank | MemoryBank | ExamBank` 是判别联合，新增消费 `bank.questions` 的代码必须先按 `bank.mode` 收窄。新增题库模式按 `src/quiz/modes/types.ts` 的 `BankModeDef` 注释执行。
- **严格类型与编译期护栏**：
  - 新增可同步字段必须在 `src/features/sync/model/policy.ts` 登记（内含编译期穷尽护栏；护栏紧邻定义放在 `src/` 下，确保 `tsconfig.app.json` 单独检查 `src/**` 时即可暴露问题；`tests/` 与 `e2e/` 分别由 `tests/tsconfig.json` 和 `tsconfig.node.json` 检查，均已纳入 `pnpm check`）。
  - 新增 `StoredState` 字段时同步核查四处：`persistedState`（`src/store.ts`）、`toStoredStateLike`（`src/features/quiz/settings.ts`）、`rebuildRuntimeState` / `rebuildRuntimeStateForFilterChange`（`src/features/quiz/runtime.ts`）、以及同步字段策略表（`src/features/sync/model/policy.ts`）。
  - `src/features/migrations/progress/` 已冻结为只读历史兼容层（`v4–v10` 紧凑数组码解码器，最低支持 `MIN_SUPPORTED_PROGRESS_FORMAT_VERSION = 4`，由 `PROGRESS_FORMAT_VERSION_ORDER_OK` 编译期校验连续性）；新导出的单份进度统一经 `src/lib/compressedEnvelope.ts` 输出 `{ v, d }` 压缩信封。`src/features/migrations/storage/` 每次升级 `LATEST_STORAGE_VERSION` 须新增 `v<N>-<slug>.ts` 迁移并由 `STORAGE_MIGRATIONS_VERSION_ORDER_OK` 校验连续性。
- **图标规范**：全应用统一使用 `@tabler/icons-svelte` **深路径导入**（如 `@tabler/icons-svelte/icons/check`），不混用第二套图标库。
- **Svelte 模板注意**：不要在 `<script>` 注释里出现字面量 `<style>` / `</script>` 等标签文本，否则 Svelte 解析器会误判标签闭合。

### UI、样式、动效与版面规范

- **浮层层级唯一定义**：所有 `z-index` 阶梯只在 `src/app.css` 的 `--z-*` 变量定义一次（`@/config/layout` 的 `Z_LAYER` 同步列名），严禁在组件里写裸 `z-[数字]` 或裸 `z-40` / `z-50`（`tests/config.test.ts` 扫描守卫）。阶梯：背景光晕（`--z-flash`）< 内容 < Dialog（`--z-dialog`）< 抽屉（`--z-drawer`）< Tooltip（`--z-tooltip`）< Toast（`--z-toast`）< 遮罩（`--z-blocker`）。
- **颜色与透明度**：颜色一律走主题 CSS 变量与 shadcn variant；透明度写进颜色本身（`color-mix` / CSS 变量，如 `--heat-cutout`），不要在同一元素上把颜色与 `opacity-*` 拆成两处维护。
- **换屏过渡唯一实现**：同一块位置换内容统一用 `SwapFade` / `swapIn` / `swapOut`（`src/lib/transitions/swap.ts`），时长统一为 `SWAP_MS = 200`。
- **过渡与关键帧铁律**：
  - Svelte `in:` / `out:` / `transition:` 默认是 `linear`，必须显式指定缓动（`swap`、`slide`、`fly` 统一用 `EASE_OUT` / `cubicOut`，布局/尺寸过渡两方向统一用 `--ease-emphasized` / `EASE_EMPHASIZED` 先快后慢，禁用镜像急刹曲线）。
  - Svelte 5 过渡的 `css` 字符串经 WAAPI 执行，只能写可动画属性；退场层的定位（`position`/`inset`/`pointer-events`）必须写进内联样式，且进场前由 `clearOutroStyles` 清理（防节点复用残留）。
  - 缩放使用独立 `scale` 属性，避免覆盖 `transform` 里的居中位移。
  - CSS 关键帧首末帧**禁止写 `filter: brightness(1)`**（cssnano 会压成非法的 `brightness()` 导致声明被整条丢弃）。
  - `prefers-reduced-motion: reduce` 一律将动画 / 过渡时长归零。
- **布局防抖与层叠上下文**：
  - **禁止用 `ResizeObserver` 的测量结果反过来驱动布局尺寸**（会触发无限抖动回路），自适应预留用纯 CSS `clamp()` + `svh`。
  - 元素需要负 `z-index` 垫在父级底色之上、内容之下时（如水印图标），父级必须加 `isolate` 建立层叠上下文，否则负 `z-index` 会穿到祖先背景后。
- **统计卡片手写 DOM**：总览与首页的统计卡片按模式手写 DOM（`MemoryOverviewCards` / `QuizOverviewCards` / `ExamOverviewCards`），不强抽成「JSON 配置 + 共用模板」导致字号与间距走形。

### UI 文案规范

- **面板只放结构化事实，不写大段解释**：报错交给全局 Toast 与页头红点 Tooltip；成段说明书统一放进 `SyncGuideDrawer.svelte`。
- **克制、书面化**：一句能说清不写两句；`status.message` 保持简短；使用官方书面语陈述句（如「连接 Gitee 失败」「停止编辑 20 秒后自动上传」），不使用「一下 / 别 / 搞定 / 没了」等口语。

### 持久化、云同步、音效与时间规范

- **配置增量写入**：所有对 `general` 配置的修改统一走 `updateGeneralConfig(patch)`（读-改-写）；做题流持久化容错（warn 不抛），导入题库需识别配额错误并回滚。
- **外部落盘必须广播**：任何非当前会话发起的存储写入（如云同步 `applyPlanLocally`、覆盖导入）都应经 `src/lib/storageBus.ts` 广播键名，由挂载中的会话调用 `reloadFromStorage()` 同步内存快照。
- **同步覆盖不变量**：单边改动按整份快照覆盖另一端，双边改动一律进入 `conflict` 交用户二选一，绝不做进度逐字段合并；判定相等使用键序无关的 `canonicalJson`（`model/same.ts`）；每次远程覆盖本地前在当前会话 `sessionStorage` 中自动留存同步前快照（`quiz_app_sync_pre_backup`）（详见 [`docs/sync.md`](./docs/sync.md)）。
- **音效唯一出口**：业务代码只调用 `appSound.play("<semantic-event>")`，所有事件到 uisfx cue 的映射集中在 `src/sound/cues.ts`；一次交互原则上只响一声，破坏性操作仅在确认提交后发声（详见 [`docs/ui-and-interactions.md`](./docs/ui-and-interactions.md)）。
- **时间口径（凌晨 5 点换日）**：记忆模式使用两套明确分工的时间原语——`DayKey`（`YYYYMMDD` 整数，`dayKeyOf`）表示「哪一天」，`nextDue` / `lastReview` 写入时经 `dueAnchor` 锚定在 UTC 10:00（覆盖 UTC-10 至 UTC+13:59，跨时区同步不偏移且前后兼容），读取时统一用 `studyDay` / `startOfDay` / `diffDays` 按本地日历比较。不直接用 `startOfDay` 替代 `studyDay` 或硬减时间戳，也不在测试里写死 `Date.now()`。

### 测试与工具链规范

- **改动必须配套测试，并遵循测试工程准则**：新增功能、修改状态机或修复 Bug 时必须同步补充 / 更新对应测试；分层策略、覆盖清单、夹具规范、确定性约束与避坑指南详见 [`docs/testing.md`](./docs/testing.md)。
- **全量验证统一使用 `pnpm verify`**：需要全量验证代码是否通过时，请统一执行 `pnpm verify`（涵盖 `check`、`test`、`build` 与 `test:e2e`）。
- **pnpm 由 Homebrew 统一管理，严禁在 `package.json` 写入 `packageManager` 字段**：
  - pnpm 12 读到 `packageManager` 会触发自动切换/下载路径，在本机曾导致进程死锁并向 `pnpm-lock.yaml` 注入大量 `packageManagerDependencies`；`.npmrc` 的 `manage-package-manager-versions=false` 在 pnpm 12 上无效。唯一可靠做法是不写该字段。
  - `brew upgrade` 在 macOS agent 沙箱中因嵌套 `sandbox-exec` 会失败，升级 pnpm 请由用户本机终端执行。
- **保持仓库整洁**：及时清理一次性调试脚本与临时测试文件；不提交 `.DS_Store` 或未使用的遗留资源。

---

## 项目概览与常用命令

中文题库刷题应用，基于间隔重复算法。技术栈：Svelte 5 + Vite 8 + TypeScript 6 + Tailwind CSS v4 + bits-ui + Vitest 5。

应用为纯前端单一形态：在浏览器内导入 / 管理多份题库，题库与学习进度保存在 `localStorage`（可选通过 Gitee Gist 云同步），**没有**编译期打包题库的构建模式。

三种题库模式（`BankMode`）：

- `quiz`（刷题模式）：`judgment` / `single` / `multiple` / `blank` 四种题型，基于活动题目池与加权间隔重复算法。
- `memory`（记忆模式）：`type: "memory"`（仅题干与答案），三档自评「知道 / 模糊 / 忘记」，分「学习新的题目」（按轮掌握）与「复习」（基于 FSRS-5 幂律遗忘曲线与 DSR 模型）两个入口。
- `exam`（考试模式）：支持判断、单选、多选、填空与 `subjective`（主观题）五种题型（答案与分值均可选），提供计时作答、标记与划重点、客观题自动判分、人工/AI 辅助批改、分数折算、多格式导出与历史答卷管理。

```bash
pnpm dev                       # 开发服务器
pnpm build                     # → dist/index.html + assets
pnpm preview                   # 预览最近一次构建
pnpm check                     # 并行类型检查（src / tests / node）+ ESLint（Tailwind/架构护栏）+ Prettier 格式检查
pnpm test                      # vitest run
pnpm test:watch                # vitest watch
pnpm test:e2e                  # Playwright 真浏览器冒烟测试（e2e/）
pnpm verify                    # check + test + build + test:e2e
pnpm push                      # verify + git push
```

跑单个测试：`pnpm vitest run tests/answerMatcher.test.ts -t '<name>'`。

> `vite.config.ts` 中 `testTimeout` 为 `20_000`（全量并发时为重组件测试留余量）。纯逻辑单测通过文件头 `// @vitest-environment node` 跳过 DOM 环境以加速执行；云同步测试通过内存 `fetch` 拦截器运行，不绑定本地端口。

---

## 架构总览与核心目录

```text
用户导入题库 → BankStore.importBank → parseBankFileJson 解析校验 → 分配随机 id → 写 localStorage → 订阅刷新
```

| 路径                                                         | 职责总览                                                                                                                                                                                                                                    |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/types.ts`                                               | 核心领域类型（`BankMode`、题型、设置、`StoredState`、`MemoryProgress`、`ExamStoredState`、`RuntimeState` 等）                                                                                                                               |
| `src/config/`                                                | 跨模块全局调参集中地，统一从 `config/index.ts` 导出                                                                                                                                                                                         |
| `src/store.ts` / `src/*Settings.ts` / `src/generalConfig.ts` | 按题库 `id` 的状态读写、配置净化、`stageOf` 与外部写入广播转发                                                                                                                                                                              |
| `src/algorithm.ts`                                           | 刷题模式核心算法（补池、加权随机选题、答对/答错转移）                                                                                                                                                                                       |
| `src/source/`                                                | 题库仓库 `BankStore`（`QuizSource` 唯一实现）与 `Bank` 判别联合                                                                                                                                                                             |
| `src/lib/`                                                   | 通用基础设施（题库文件编解码、压缩、哈希、`rev`、`storageBus`、懒加载器、过渡动画、shadcn 原语）                                                                                                                                            |
| `src/quiz/`                                                  | 题库模式定义（`modes/`）、六种题型注册表（`types/`）与刷题会话状态机（`session/`）                                                                                                                                                          |
| `src/features/`                                              | 业务特性层：路由（`routing/`）、刷题（`quiz/`）、记忆（`memory/`）、考试（`exam/`）、总览（`overview/`）、云同步（`sync/`）、版本化迁移（`migrations/storage/` 与 `migrations/progress/`）、导入导出（`importExport.ts`）、快捷键与全局设置 |
| `src/sound/`                                                 | 音效懒加载门面（`appSound`）、事件→cue 映射（`cues.ts`）与 uisfx 引擎（`service.ts`）                                                                                                                                                       |
| `src/tts/`                                                   | 双语语音朗读懒加载门面（`appTts`）、端侧 Worker 引擎（`mili-tts` 中文 + `micro/tiny-voca-english` 英文）、系统语音兜底（`systemTts.ts`）、Cache API 持久缓存与镜像回退（`cache.ts`）及英文词典缩写展开（`textExpand.ts`）                   |
| `src/components/`                                            | UI 装配层：`App.svelte`、`layout/`、`quiz/`、`memory/`、`exam/`、`overview/`、`settings/`、`shared/`                                                                                                                                        |

完整模块文件清单与数据流详见 [`docs/architecture.md`](./docs/architecture.md)。

---

## 详细文档索引（`docs/`）

修改特定子系统前，按需阅读对应文档：

| 文档                                                           | 内容范围                                                                                                                                                                         | 何时阅读                                                  |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| [`docs/architecture.md`](./docs/architecture.md)               | 完整模块文件索引、存储键布局、题库 JSON 与进度备份格式（v4–v10）、`resetRev`、路由与静态部署                                                                                     | 查找具体文件位置、修改存储/导入导出/路由时                |
| [`docs/modes.md`](./docs/modes.md)                             | 刷题模式（入池/加权选题/屏上会话）、记忆模式（卡片状态机/三档自评/降级矩阵/学习轮/复习计数/调试时钟）与考试模式（计时作答/自动判分与人工 AI 批改/划重点/分数折算/三态总览/导出） | 修改刷题、记忆或考试业务逻辑与状态机时                    |
| [`docs/memory-fsrs.md`](./docs/memory-fsrs.md)                 | 记忆模式 FSRS-5 调度算法的认知心理学依据、数学模型、参数取舍与老数据迁移                                                                                                         | 调整记忆调度公式、留存率或毕业阈值时                      |
| [`docs/sync.md`](./docs/sync.md)                               | 云同步核心不变量、三方合并模型、字段策略表、Gitee Gist 分片传输、打断控制、指示点/草稿态与调试取证                                                                               | 修改云同步逻辑、新增可同步字段或排查同步问题时            |
| [`docs/design-system.md`](./docs/design-system.md)             | 视觉语言（色彩/材质/排版/层级）、UI/UX 原则、动效曲线与时长阶梯、动效工程红线与 `uisfx` 音效设计规范及 cue 目录                                                                  | 设计或重构 UI、调整样式/动效/音效或审查视觉与交互合规性时 |
| [`docs/ui-and-interactions.md`](./docs/ui-and-interactions.md) | 快捷键注册与分发、音效引擎实现（懒加载/音量/iOS 恢复）、共享 UI 壳（`ViewShell`/`FlashContainer`/`Overview`/`HeatmapCard`）与懒加载 chunk 清单                                   | 修改快捷键、音效底层实现、共享外壳机制或分析包体积时      |
| [`docs/testing.md`](./docs/testing.md)                         | 测试套件分类索引、`vite.config.ts` / `tests/_setup.ts` 测试环境配置与 happy-dom / bits-ui 断言注意事项                                                                           | 新增或调试测试、排查测试环境差异时                        |

---

## 常用速查

- **核心存储键**：`quiz_app_general`、`quiz_app_questions_<id>`、`quiz_app_state_<id>`；设备本地键（不上传）为 `quiz_app_ui_state`（本地 UI 状态）与 `quiz_app_storage_version`（本地存储迁移版本号），同步本地键（不上传）为 `quiz_app_sync_config`、`quiz_app_sync_meta`、`quiz_app_sync_mtime:<key>`，会话临时键（`sessionStorage`，不上传）为 `quiz_app_sync_pre_backup`。
- **题库 JSON 顶层结构**：必须为对象 `{ "mode"?: "quiz" | "memory" | "exam", "title"?: string, "state"?: string, "questions": [...] }`（拒绝裸数组）；题库身份为独立随机 16 位 `id`，内容哈希仅基于 canonical 化的 `questions` 数组。
- **测试高频避坑**：
  - bits-ui 2.22+ 关闭对话框会先排一帧 `requestAnimationFrame`，断言关闭需等一帧 rAF + `tick()`。
  - 断言 `SwapFade` 当前屏内容须先剔除 `[data-swap-leaving]`。
  - `<number-flow-svelte>` 在 happy-dom 下不升级（看 `aria-*`）；`color-mix()` 会被 happy-dom 解析器丢弃。
