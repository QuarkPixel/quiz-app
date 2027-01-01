# 题库模式机制详解（刷题、记忆与考试）

> 本文档记录三种题库模式（`quiz` / `memory` / `exam`）的核心运行机制与状态约定。记忆模式的 FSRS-5 理论依据与数学公式另见 [`memory-fsrs.md`](./memory-fsrs.md)。

## 1. 刷题模式（`quiz`）

支持 `judgment`（判断）/ `single`（单选）/ `multiple`（多选）/ `blank`（填空）四种题型。

- **掌握门槛**：从未答错为 `correctStreakToMaster`（默认 3），曾答错为 `correctStreakAfterMistake`（默认 4）。
- **入池与选题（`src/algorithm.ts`）**：
  - `selectionMode`（`"random"` / `"sequential"`）**仅控制 `fillActivePool` 从 `pendingIds` 补新题进活动池的顺序**。
  - 进入活动池后，`selectNextFromPool` 始终使用加权随机（跳过当前题）：
    - 冷却期 `cooldown = poolSize * 0.6`
    - `capped = min(roundsSinceSelected, poolSize)`
    - 归一化 `t = clamp((capped - cooldown) / (poolSize - cooldown), 0, 1)`
    - 权重 `w = t * t`
- **题目阶段**：语义上分 `mastered` / `active` / `pending` / `absent`（`stageOf` 位于 `src/store.ts`）。
- **屏上会话（`StoredState.quizSession`）**：
  - 记录 `{ currentId, phase, correct?, selectedAnswers, blankAnswerInputs, optionOrder, lastAskedId?, rev }`，纯函数在 `src/quiz/session/quizSession.ts`。
  - `initialize()` 先补池再尝试恢复（题目仍在 `activePool` 且选项数量匹配才原样还原顺序）。
  - 判分前快照不落盘，故恢复后的判分页 `canTreatAsCorrect` 为 `false`。
  - 属于设备本地字段（`DEVICE_LOCAL_BANK_FIELDS`），不跨设备同步。

---

## 2. 记忆模式（`memory`）

使用第五种题型 `type: "memory"`（仅题干与答案），用户三档自评「知道 / 模糊 / 忘记」，分「学习新的题目」与「复习」两个入口。

### 卡片状态机

`未学习`（`progress[id]` 不存在且不在当前学习轮中）→ `学习中`（`state: "learning"` 或已进入当前学习轮且尚未学会，看轮内 `streak`；统一由 `src/features/memory/status.ts` 的 `memoryLearningStatusOf` / `activeRoundLearningIdsOf` 投影）→ `复习中`（`state: "reviewing"`，看 FSRS 的 `stability` / `difficulty` / `lastReview` 与 `nextDue`）→ `已掌握`（`state: "mastered"`，终态）。

- 复习降级不退回 `learning`。
- 老数据缺少 FSRS 字段时由 `level`（`2^(level-1)`）与 `lapses` 无损推导，原有 `nextDue` 不变。

### 两个分开的概念

- **轮内连对**：学习流用 `progress.streak`，复习流用 `sessions.review.streaks`（按天作废）。学习需连对 N 次；复习默认 1 次，答「忘记 / 模糊」后本轮目标 `targets[id]` 提到 N 次。
- **FSRS-5 复习计划（`src/features/memory/fsrs.ts` + `algorithm.ts`）**：
  - 学完新题首夜固定隔 1 天验货（$S_0 = 1$），之后按幂律遗忘曲线与 DSR 模型动态推算间隔（默认目标留存率 `targetRetention = 0.90`、掌握阈值 `graduateReviews = 4` 次，典型节奏 `1 → 4 → 14 → 43` 天，单次间隔仅设 100 年安全上界以支持终生学习）；支持逾期答对增益。
  - 答对本身不推进稳定性，**本轮复习达标且本轮未降级**才推进并在稳定期达到 `graduateDaysForSettings(graduateReviews, targetRetention)` 后毕业。

### 三档自评、降级矩阵与同轮防叠加

- **`知道`（1）**：连对 +1；复习达标按 FSRS Good（3）推进稳定性；绿光 + `check`。
- **`模糊`（2）**：轮内连对不变；复习按 FSRS Hard（2）调高难度并施加折减、目标提至 N 且记入 `failed`（补完连对后不再额外推进）；黄光 + `warning`。
- **`忘记`（0）**：连对清零、复习按 FSRS Again（1）调高难度并按原稳定性幂次保留部分底子（最低 1 天）、`lapses + 1`、目标提至 N 且记入 `failed`；红光 + `error`。
- **答案页自由改判（`changeAnswer`）**：答案页常显除当前档位外的另外两档按钮 + 下一题（共三个按钮），三档之间可双向自由切换；每次改判均基于判分前快照（`rewind` / `rewindReview`）重算，不叠加。
- **同轮复习降级不叠加**：`MemoryReviewRun.penalties` 记录每张卡入轮基准与最严重档位（`fuzzy < forget`）；同轮复习中同一张卡多次出现（如「模糊 → 忘记 → 忘记」）只按最严重的一次基于入轮基准结算一次长期进度（$D$ / $S$ / `nextDue` / `lapses`），后续同级或更轻降级仅影响轮内连对。

### 学习轮（`src/features/memory/round.ts`）

- `round = { goal, cardIds, masteredIds, answers }`，三条不变式：
  1. `masteredIds ⊆ cardIds`
  2. `1 ≤ goal ≤ cardIds.length`（目标随 `roundTarget` 与当前可学数动态对齐到 `min(roundTarget, 已掌握 + 题库当前可学数)`：读盘、覆盖/更新题库、修改 `roundTarget` 或总览重学时通过 `reconcileMemoryRound` 同步剪枝、更新 `goal` 并按需补卡，避免旧轮次长期卡在过期的小分母）
  3. 池子投影 = `cardIds - masteredIds`
- 默认每毕业 1 题补 1 题（`selectionMode` 仅决定补题顺序）；开启 `lockRoundPool` 时开轮定死该批不补新题，且池内保持纯 FIFO 循环队列。
- **未限定题数时的池内出题（`learningCooldown` + `pickNextLearningQueue`，位于 `src/features/memory/flow.ts`）**：`queue` 除队首当前题外按「由旧到新」排列，每次重排或毕业补题后跳过队尾的冷却区 `cooldown = min(poolSize - 1, max(3, floor(roundTarget * 0.3)))`，对其余卡复用 `src/algorithm.ts` 的 `selectWeightedId` 按二次方权重 `t²`（无 `streak` 偏置）随机挑出下一题并提到队首。
- **学完一轮**：记录 `learnedDay = dayKeyOf(now)` 并删除 `sessions.learning`；`finishLearningRound("bank" | "pool")` 仅作兜底且不播成功音。
- **返回 vs 结束本轮**：
  - `exitSession`（「返回」）保留未完成的 `sessions.learning` 供跨刷新/跨天/跨设备续学；若一道未答（`isMemoryRoundUntouched`：`answers === 0 && masteredIds.length === 0`）则直接丢弃该轮，若整份 `StoredState` 未动过（`isUntouchedStoredState`，忽略 `currentRound`）连 key 一并删除。
  - `endRound`（「结束本轮」）仅在学习轮提供，结束当前轮次（清空 `round` 与 `sessions.learning`，不写 `learnedDay`），但**保留**已经学会与学到一半（`state: "learning"` 及其连对进度）的卡片进度，下次开新一轮时继续继承。

### 复习与三条计数（`src/features/memory/session.ts`）

- `doneIds`（今天已过关，进度条分子兼墓碑）、`touchedIds`（今天答过含模糊/忘记，仅统计）、`queue`（仅为顺序提示与当前题位置，**不是**今天待复习集合）。
- 「今天要复习哪些卡」唯一判据是 `reviewQueueTodayOf`（到期 + 今日未补完连对）；首页 `reviewableCount`、开轮队列、进度条分母（`doneIds + reviewableCount`）共享同一口径。
- 复习进度条与刷题模式复用同一套加权公式（`src/features/quiz/learningProgress.ts` 的 `getLearningLevelWeight` / `computeSegmentedProgressRatio`）：`done` / `aria-valuenow` 保持已完成整数，未完成但已答对部分次数的卡按权重计入百分比。`reviewRoundProgressOf` 取 `max(1, settings.correctStreakToMaster, ...seenTargets)` 作为 `maxLevel`，并在单卡 `target !== maxLevel` 时经 `remainingLevelForTarget` 按 `streak / target` 比例归一化，确保中途调整 `correctStreakToMaster` 不导致权重虚高或归零。
- 队列走完后保留当天 `sessions.review`；跨天开轮重置计数、按 `reviewQueueTodayOf` 重建队列。首页标熟需同步剔除落盘复习会话（`dropFromSavedReview`）。

### 运行时投影、路由与调试时钟

- **记忆模式 `activePool`**：仅为运行时投影，`save()` 永远写空池；出题判据（`selectNext`）看会话事实（`review.reviewed` / `round.masteredIds` / `lookupQuestion`），不以 `activePool` 为真相。
- **记忆模式本轮题目（`src/features/memory/pool.ts` + `MemoryPoolPanel.svelte`）**：会话进行中（`learning` / `reviewing`）可见，剔除当前屏上题目；仅在点击「下一题」结算时发生变化，按「分割线上方（本轮已掌握，先掌握在上、后掌握在下）— 分割线 — 分割线下方（学习中 / 待复习，越新出现越靠上）」排列，仅两侧均有内容时显示分割线并在正常可滚动范围内尝试居中（宽屏侧栏与窄屏抽屉共用同一套居中逻辑，居中不了按默认排版）直至用户手动滚动；点击题号或题干文字不直接展示答案，而是打开总览并定位至该题，按本轮是否已掌握决定打开时展开或收起答案。
- **查询参数路由**：`?bank=<id>&mode=learn`、`?bank=<id>&mode=review` 通过 `replaceState` 同步；`MemoryView` 的两个路由 effect 互不依赖执行顺序——`会话 → URL` 仅在从非 `idle` 退回 `idle` 时写回首页，`URL → 会话` 在 `mode=learn` 仅当 `hasOngoingRound` 为真才续学（防止刷新凭空开新轮）。
- **调试时钟**：`src/features/memory/devClock.ts` 与时间修改控件仅在 `debugOn()` 开启时可见；重置进度、导入带进度题库或覆盖导入进度时自动清零偏移；`MemoryView` 每分钟推进 `clockTick` 使跨凌晨 5 点自动刷新。

---

## 3. 考试模式（`exam`）

支持 `judgment`（判断）/ `single`（单选）/ `multiple`（多选）/ `blank`（填空）/ `subjective`（主观题）五种题型，答案（`answer`）与单题分值（`score`）均可选。

### 核心数据结构与同步边界（`src/features/exam/state.ts`）

考试状态存储在 `StoredState.exam`（`ExamStoredState`）中，严格区分「进行中作答现场」与「已交卷归档记录」：

- **`ExamAttempt`（`exam.activeAttempt`，仅表示进行中作答）**：记录 `id`、`startedAt`、`config`、`answers`、`markedIds`、`highlights`、`currentId`、`timeUpPrompted`、`elapsedMs`。属于本机临时会话字段（`EPHEMERAL_DEVICE_LOCAL_BANK_FIELDS`），仅用于同设备刷新或暂离恢复，不跨设备同步；外部覆写进度时随旧现场一并丢弃。
- **`ExamRecord`（`exam.records`，倒序存放已交卷归档记录）**：交卷时通过 `submitExamAttempt` 对全卷结算初始 `grades` 后归档至 `records` 并清空 `activeAttempt`。读盘与剪枝强制维持不变量：已归档进 `records` 的同 ID 考试不可再作为 `activeAttempt` 复活。`exam.records`、`exam.defaultConfig` 与 `exam.autoNextOnSelection` 均登记在 `SYNCED_BANK_FIELDS` 参与云同步。

### 题型分值、分数折算与加权进度（`src/features/exam/scoring.ts`、`settings.ts`）

- **原始分值**：优先采用题目正有限 `score`；省略时按题型回落默认值（判断 `1`、单选 `2`、多选 `3`、填空 `4`、主观 `10`）。
- **目标满分折算**：`ExamConfig.targetMaxScore` 为 `null` 时按原始分 1:1 计分；设置正数时按 `raw * targetMaxScore / rawTotal` 折算（四舍五入保留 1 位小数）。汇总（`summarizeAttemptScores`）同时统计已得分与待批改分（如 `89 (+25)`）。
- **耗时加权进度**：`computeWeightedProgress` 按题型耗时权重（单选/多选/判断 `1`、填空 `2`、主观 `20`）折算作答进度，并与限时模式下的已用时间比例对比。

### 计时、作答交互与到时提醒（`ExamSession.svelte.ts`、`ExamTimeUpDialog.svelte`）

- **计时器**：`durationMinutes` 为 `null` 时不限时，正整数时倒计时；`elapsedMs` 作为独立响应式字段每秒递增，每 10 秒以及页面切后台（`visibilitychange`）或组件卸载时落盘。
- **暂回首页与续答**：答题中返回首页仅暂停计时并保留 `activeAttempt`，从首页可随时继续作答。
- **到时提醒**：倒计时归零且未提示过时弹出 `ExamTimeUpDialog`，用户可选择立即交卷或继续作答（记 `timeUpPrompted = true` 不再重复弹窗）。
- **单选/判断自动下一题**：开启 `autoNextOnSelection` 后，单选或判断题选完延迟 `180ms` 自动跳至下一题。

### 自动判分、人工批改与 AI 辅助批改导入

- **自动判分（`autoGradeQuestion`）**：交卷时对具备标准答案的客观题复用各题型 `evaluateAnswer` 判分并标 `source: "auto"`；主观题（`subjective`）与缺失标准答案（`answer === undefined`）的题目一律记为 `status: "pending"`（待人工批改）。
- **人工批改（`applyManualGrade`、`ExamGradingBar.svelte`）**：在历史答卷中可对任意题目设置 `0..maxScore` 分数（保留 1 位小数），自动推导 `correct` / `wrong` / `partial` 并标记 `source: "manual"`。
- **AI 辅助批改导入（`ExamAiImportDialog.svelte`、`exportData.ts`）**：支持一键复制包含题号、题干、作答、参考答案与固定批改指令的 Markdown 答卷发给外部 AI，粘贴返回的 `{ "grades": [{ "id", "score", "comment"? }] }` JSON 后由 `parseAiGradesJson` 校验并批量写回对应答卷记录。

### 标记与文本划重点（`src/features/exam/highlights.ts`、`state.ts`）

- 支持按题标记存疑（`markedIds`），并可在题干（`target: "stem"`）或选项（`target: "option:<index>"`）上划选文本片段生成 `ExamHighlight`（记录 UTF-16 字符起止偏移与原文）。
- **标记与划重点双向联动**：添加划重点时自动将该题加入 `markedIds`；移除该题最后一条划重点时同步取消标记；手动取消题目标记时同步清除该题全部划重点。

### 统一总览三态（`src/components/overview/ExamOverview.svelte`）

由判别联合 `ExamOverviewMode` 驱动三种形态，复用共享总览壳与热力图组件：

- **`paper`（试卷总览）**：主页打开，展示题量/总分、题型分布、试卷热力图与标准/参考答案，支持单题增删改、批量管理与新版本覆盖导入。
- **`attempt`（答卷总览）**：考试进行中打开，复用 `ExamOverviewCards` 与答题卡热力图，严禁展示参考答案，支持点击直接跳转至对应题目作答。
- **`record`（历史答卷）**：交卷归档后自动弹出或从首页历史记录进入，展示成绩汇总、成绩热力图（正确 / 错误 / 部分得分 / 待批改）以及逐题作答对照、划重点与实时批改栏。

### 导出与历史答卷管理（`exportData.ts`、`exportPrint.ts`、`ExamPrintView.svelte`）

- 支持将已归档历史答卷导出为 **JSON 数据**、**Markdown 报告**，或通过 `ExamPrintView` 挂载打印视图并由 `exportExamToPrint` 临时设置 `document.title` 调用浏览器打印导出 PDF（均按需懒加载）。
- 首页（`ExamHome.svelte`）按时间倒序列出历次已交卷记录，支持查看、导出与单条删除；考试设置面板（`ExamSettings.svelte`）支持修改默认时长/目标满分、自动下一题开关与清空全部已考记录。
