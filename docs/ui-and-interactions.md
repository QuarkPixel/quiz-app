# UI 共享层、交互、音效与首屏体积

> 本文档记录键盘快捷键、音效子系统、三模式共享 UI 壳与视觉组件机制，以及首屏体积与懒加载 chunk 拆分清单。

## 1. 键盘快捷键

- **注册表**：`src/config/shortcuts.ts` 定义所有应用级快捷键（`APP_SHORTCUTS`），菜单 Tooltip（`ToolbarIconButton`）、帮助表（`ShortcutHelp`）与分发器同源。
- **共用分发（`src/features/appShortcuts.ts`）**：刷题与记忆共用 `createAppKeyboardHandler(session, uiActions)`；输入框 / 对话框 / IME 组词期间不介入，`Space` / `Enter` 在按钮等交互目标上让给原生点击；模式独有能力声明为可选成员（如刷题模式的次级辅助动作 `secondaryAction`：首次判错后的 `⌘ + Enter` / `⌘ + Space`「视作正确」，以及填空重写流程中的 `⌘ + Enter`「跳过当前重写」）。三个面板快捷键（`⌘O` 总览、`⌘I` 当前题库设置、`⌘⇧I` 全局设置）经 `LazyDialog` 的 `shortcutId` 标记为 `data-dialog-shortcut`，在对应面板内可同键关闭或互相切换（确认框 / 嵌套抽屉等无此标记的对话框仍不穿透）。
- **独立挂载的全局快捷键**：`⌘⇧I`（全局设置，`Sidebar.svelte` + `globalSettingsShortcut.ts`）与 `⌘Y`（立即同步，`AppShell.svelte` + `sync/shortcut.ts`，云同步关闭时自动失效），在无题库空态也可用，须在共用分发器里放行避免落入题目选项。
- **记忆模式题型键位（`src/quiz/types/memory/logic.ts`）**：`Space` / `Enter` = 知道 / 下一题，`'` = 模糊，`；` / `;` = 忘记 / 记错了，`Esc` = 返回。
- **考试模式键位（`ExamView.svelte`）**：复用 `⌘O` / `⌘I` / `⌘P`（答题卡）/ `⌘C`（复制当前题）；作答态支持 `A–Z` / `1–9` 选择选项、`Enter` / `Space` / `→` 下一题、`⌘ + Enter` / `⌘ + Space` / `←` 上一题、`Esc` 返回首页（输入框与多行主观题文本域内不抢占按键）。

---

## 2. 音效系统（`src/sound/`）

> 音效设计原则、实现契约与 `uisfx` 合法语义 cue 目录详见 [`docs/design-system.md`](./design-system.md)。以下记录本应用音效引擎的工程实现要点：

- **唯一门面与懒加载**：唯一播放器单例 `appSound`，引擎在 `service.ts`（uisfx `minimal` 包），由 `app.ts` 经 `import("./service")` 按需懒加载（仅在开启音效时于页面 `load` 后空闲加载，默认静音状态不下载）；加载前或首手势前 `play()` 返回 `false` 不排队；关闭时先 `stopAll()` 再禁用。`index.ts` 禁止导出 `service.ts` 避免拉回主包。
- **音量口径**：音量滑块 0–100% 即实际输出 0–200%（`SOUND_VOLUME_GAIN = 2`，滑块显示与存储不变）；uisfx 主音量上限为 1，倍率在 `service.ts` 的单次播放声源音量上施加。
- **iOS 后台静音恢复**：`service.ts` 监听 `visibilitychange`（回到 `visible`）与 `pageshow`，作废 `unlocked` 并尝试恢复，失败则在下一次捕获阶段手势时重新 `unlock()`。
- **发声克制**：
  - 不配普通 hover / 点击 / 滚动音。
  - 选择题选项仅在「多选」或「单选/判断未开自动提交」时发 `option-select` / `option-deselect`（与总览筛选共用 `select` / `deselect`）。
  - 热力图 hover 固定 `hover`（55ms 冷却不变调）、点击 `swipe`。
  - 手动「下一题」发 `next-question`（不塞进 `advanceQuestionFlow` 防自动推进叠音）。
  - 侧边栏与活动池开合音盯状态变化而非分散挂点击回调。

---

## 3. UI 共享层与关键视觉组件

- **`ViewShell.svelte`**：三模式唯一版面壳——固定 `header` / `actions` / `progress` + 唯一滚动区 `children`（由 `<ScrollFade>` + `ScrollEdges` 包裹 `[data-main-scroll-viewport="true"]`，通过 CSS `mask-image` 擦淡上下 32px 边缘而非实色覆盖，确保背景光晕自然透出；`MutationObserver` 在 `SwapFade` 退场节点移除后补测 `scrollHeight` 防残留遮罩）+ 宽屏 `aside` 活动池/答题卡（`0 ↔ 280px` 网格过渡，刻意不 `overflow-hidden`，内容靠右钉住，渐变 mask 挂内层）+ 底部工具栏。窄屏活动池/答题卡由 `QuizView` / `MemoryView` / `ExamView` 共用懒加载 `src/components/shared/PoolDrawer.svelte` 替代。
- **答题背景光晕与透光表面（`FlashContainer.svelte`）**：垫在题目内容之下（`--z-flash: 0`），显式三态（`idle | entering | exiting`）单实例防抖；使用 `assets/glow/*.svg` 预模糊有机云团遮罩（`mask-image`，零实时 blur）与 `app.css` 注册的 `@property --flash-glow-base/mid` 实现连击平滑切色；`--muted` 采用低透明度纯黑 / 纯白叠加色（浅色 `oklch(0 0 0 / 4%)`、深色 `oklch(1 0 0 / 11.5%)`，按 sRGB 合成等价校准原亮度，与 `--border` / `--input` / `--sidebar-*` 同系），配合 `.surface-translucent`（`backdrop-filter: saturate(180%)`）让记忆答案卡与单选/多选/判断选项行在纯底上保持原明度阶梯、在光晕与彩色表面上通透不发灰；记忆答案卡「知道」态首帧着 `success` 绿色，随后沿 `--ease-out` 在 `FLASH_ANIMATION_DURATION` 内渐褪至中性底色，与背景光晕同步收尾。
- **懒加载弹窗常驻外壳（`LazyDialog.svelte`）**：随首屏主包下发的统一弹窗壳，支持 `panel`（设置类，含 `ScrollFade`）、`wide`（总览类，定高非滚动外框）、`compact`（同步提示类）与 `about`（关于/说明类，`max-w-2xl` 无内边距 `ScrollFade`，供顶部全宽横幅与正文一同滚动）四种形态；承载 `Settings`、`MemorySettings`、`ExamSettings`、`QuizOverview`、`MemoryOverview`、`ExamOverview`、`GlobalSettings`、`SyncPromptDialog`、`AboutDialog` 九个按需弹窗。点击入口或快捷键时立即弹出窗口并触发 `attachOverlaySound` 开合音，远程内容模块就绪前在框内展示「正在加载内容…」，失败时提供就地重试按钮，关闭后内容卸载自然归零局部瞬态。
- **关于窗口（`src/components/about/`）**：点击侧边栏左上角品牌图标弹出；顶部为全宽品牌横幅（Logo + GitHub 仓库链接），正文由 `about.md` 经 `src/lib/docMarkdown.ts`（基于 `marked.lexer()`，零 `{@html}`）解析渲染。面向用户的功能、题库格式、设置项或快捷键变更时需同步更新 `about.md`。
- **总览窗口（`src/components/overview/`）**：外层由 `LazyDialog`（`variant="wide"`）提供 `overflow-hidden` 弹窗壳与标题栏，内层 `OverviewLayout` 采用单一纵向 `<ScrollFade>` 滚动视口（顶部关闭 mask、底部保留渐变）：顶部横向 `OverviewRail`（无左右箭头，28px 常驻淡入淡出遮罩，滚轮映射按 300ms 手势窗口区分鼠标与触控板）固定占位并在 `0..OVERVIEW_RAIL_COLLAPSE_DISTANCE` 区间内通过 CSS 滚动驱动动画（附不支持时的合成层 JS 回退，`prefers-reduced-motion` 下改为静态自然滚出）原地缩小渐隐，收起后 `inert` + `visibility: hidden`；紧随其下的 `OverviewFilterBar` 顶部带 32px 渐变羽化带消除对看板的硬裁切，滚至顶边后 `sticky top-0` 停留并显现底边分隔线（记忆模式下方配 24px 柔边羽化与 `ScrollFade` 一致），同时右侧显现「展开/收起统计看板」按钮支持在列表任意位置原地钉住看板对照查看而不丢失滚动位置；主体虚拟列表 `OverviewList` 共享该滚动视口（记忆模式传 `withHeaders={false}`，刷题与考试模式吸顶题型分组头紧贴工具栏下沿；收起态卡片统一单行截断严格等高 `COLLAPSED_ITEM_HEIGHT`，仅对展开/过渡态卡片按需追踪实时高度，可见切片采用「上下占位块 + 正常文档流」并禁用 `overflow-anchor`，跳转走单段连续 `EASE_EMPHASIZED`（`--ease-emphasized`）缓动动画并在目标挂载后按吸顶工具栏下方的可视区几何校准落位，三模式共享 `OverviewFocusController` 管理展开/跳转防剧透/高亮，自定义行保留 `data-review-question-id`）。卡片标题 `sticky left-8` 依赖 `OverviewCard` 覆写 `overflow-visible`（水印裁切独立放 `decor` 层）。
- **热力图（`HeatmapCard.svelte`）**：一格一个最简 `div`（无 `button`，`role="img"`），占位与真格子复用同一批节点；格子 = 底色 `paint` × 标记 `mark`（`kind` × `ink`，点/勾用 Tabler 图标 + `currentColor`，`--heat-cutout` 与调色板 `--heat-1..N` 声明在网格上）；网格级坐标命中（`pointermove` / `click`），tooltip portal 到 `body` 钉在格子正上方；单块 hover 高亮 `animate-heat-pop`；列级 `::before` 衬底置于 `-z-1`（由网格外层 `isolate` 夹住），列本身刻意不设 `z-index` 或 `contain: layout|paint`，避免形成独立层叠上下文导致 `-inset-[3px]` 外扩衬底盖住邻列格子。常量全在 `src/components/overview/constants.ts`。
- **填空题（`BlankField.svelte`）**：无框底线输入，只读 diff / 预览与输入态共用同一壳与字号。

---

## 4. 首屏体积与懒加载 Chunk 清单

`vite.config.ts` 中 `vendor` 组显式列举首屏依赖并包含其传递依赖，确保 `vendor` 为纯叶子 chunk、不与业务 chunk 产生 ES 模块循环依赖。

| 懒加载块                                                                              | 使用者                                                              | 触发时机                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QuizView.svelte` / `MemoryView.svelte` / `ExamView.svelte`                           | `App.svelte`                                                        | 按当前激活题库的模式动态加载                                                                                                                                                                               |
| `SyncPromptDialog.svelte`（内容体，外壳由 `LazyDialog` 常驻）                         | `App.svelte`                                                        | 出现待裁决冲突或覆盖确认提示时                                                                                                                                                                             |
| `Settings.svelte` / `QuizOverview.svelte`（内容体，外壳由 `LazyDialog` 常驻）         | `QuizView`                                                          | 悬停/聚焦底部工具栏按钮或打开弹窗时                                                                                                                                                                        |
| `MemorySettings.svelte` / `MemoryOverview.svelte`（内容体，外壳由 `LazyDialog` 常驻） | `MemoryView`                                                        | 悬停/聚焦底部工具栏按钮、热力图跳转或打开弹窗时                                                                                                                                                            |
| `ExamSettings.svelte` / `ExamOverview.svelte`（内容体，外壳由 `LazyDialog` 常驻）     | `ExamView`                                                          | 悬停/聚焦底部工具栏按钮、交卷后自动查看答卷或打开弹窗时                                                                                                                                                    |
| `ExamAiImportDialog.svelte`                                                           | `ExamView`                                                          | 点击「外部批改 / 导入 AI 批改」时                                                                                                                                                                          |
| `ExamPrintView.svelte`                                                                | `ExamView`                                                          | 触发历史答卷打印或导出 PDF 时                                                                                                                                                                              |
| `src/features/exam/exportData.ts` / `exportPrint.ts`                                  | `ExamView` / `ExamAiImportDialog`                                   | 导出历史答卷 JSON / Markdown、AI 批改导入或打印 PDF 时                                                                                                                                                     |
| `GlobalSettings.svelte`（内容体，外壳由 `LazyDialog` 常驻）                           | `Sidebar` 全局设置弹窗                                              | 悬停/聚焦入口按钮、打开全局设置或 `⌘⇧I`                                                                                                                                                                    |
| `AboutDialog.svelte`（内容体 + `about.md`，外壳由 `LazyDialog` 常驻）                 | `Sidebar` 关于弹窗                                                  | 悬停/聚焦侧边栏左上角图标或点击打开关于窗口                                                                                                                                                                |
| `SyncGuideDrawer.svelte` + `vaul-svelte`                                              | `SyncSettings`                                                      | 点「云同步说明」                                                                                                                                                                                           |
| `PoolDrawer.svelte` + `vaul-svelte`                                                   | `QuizView` / `MemoryView` / `ExamView` 窄屏活动池/答题卡            | 窄屏进入刷题视图、记忆会话或考试答题页时                                                                                                                                                                   |
| `sidebar-mobile-drawer.svelte` + `vaul-svelte`                                        | `Sidebar` 窄屏抽屉                                                  | 窄屏视口进入或打开移动端侧边栏时                                                                                                                                                                           |
| `importExport.ts` + `migrations/progress/`（含 `bitset`）                             | `BankStore` / `progressActions`                                     | 导入/导出题库或进度备份时                                                                                                                                                                                  |
| `clipboard-polyfill` & `assets/prompts/*.md?raw`                                      | `Sidebar` / `bankFiles` / `ProgressSessionBase` / `progressActions` | 复制题目、复制 Prompt 或剪贴板导入导出时                                                                                                                                                                   |
| `@dicebear/core` + `slice`（`$lib/identicon.ts`）                                     | `Identicon` / `SyncSettings`                                        | 打开云同步 / 渲染头像                                                                                                                                                                                      |
| `@number-flow/svelte`（`$lib/numberFlow.ts`）                                         | `AnimatedNumber`                                                    | 渲染滚动数字时动态加载（加载前静态格式化兜底）                                                                                                                                                             |
| `src/sound/service.ts` + `uisfx`                                                      | `appSound`                                                          | 开启音效时页面 `load` 后空闲加载（默认静音不下载）                                                                                                                                                         |
| `src/tts/engines/workerEngine.ts` + `miliZh.worker.ts` / `vocaEn.worker.ts`           | `appTts`                                                            | 在全局设置中显式点击下载端侧语音模型，或已缓存模型首次触发朗读/试听时按需加载（外部源 + 镜像回退 + Cache API 持久缓存） |
