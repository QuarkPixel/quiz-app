# 测试体系与工程规范

> 本文档定义本仓库的测试工程准则、目录与夹具约定、运行环境配置及常见断言陷阱。所有新增或修改的测试均须遵循本规范。

---

## 1. 核心工程准则

### 1.1 分层金字塔，绝不跨层重复测试

按运行成本与职责分为三层，每条逻辑只在其最合适的层级验证一次：

| 层级                                                          | 运行环境                                                      | 职责                                                                                                                                              | 边界                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **纯逻辑 / 状态机 / 存储单测**                                | `node`（通过文件头 `// @vitest-environment node` 或配置匹配） | 算法、纯状态转移、数据校验/净化、编解码、存储与回滚、同步合并代数不变量                                                                           | 覆盖全部分支、边界与异常路径，不碰 DOM                                   |
| **组件与模块集成测试**                                        | `happy-dom`                                                   | 用户可见行为、表单/弹窗交互、键盘快捷键、跨组件状态联动与落盘结果                                                                                 | 只测装配与交互契约，**不重复穷举底层纯函数的分支**                       |
| **视图冒烟测试**（`viewSmoke.test.ts`）                       | `happy-dom`                                                   | 三模式主路径挂载、切换与弹窗打开                                                                                                                  | 只守运行期模板与跨模块装配不崩，不堆细节断言                             |
| **真浏览器 E2E 冒烟**（`e2e/smoke.spec.ts`，`pnpm test:e2e`） | Playwright Chromium                                           | 覆盖 `happy-dom` 无法真实模拟的运行时行为：WAAPI 过渡（`SwapFade` 快速连切）、真实焦点与弹窗快捷键隔离、缩放态热力图命中、跨标签页 `StorageEvent` | 保持精简高频核心路径，远端 API 通过 `context.route` 拦截，不访问真实外网 |

### 1.2 测行为契约，不测实现细节

- 断言 DOM 优先使用**语义查询与状态**：可见文本、角色（`role`）、`aria-*`、`data-*` 属性、禁用态、持久化写入结果。
- **禁止断言 Tailwind 视觉样式类名**（如 `bg-accent`、`size-1.5`、`group-hover:scale-[1.333]`、`text-foreground/40`）。若确实需要断言状态对应的视觉表现（如展开态、高亮态、动效态），在组件上暴露语义 `data-*` 或 `aria-*` 属性。
- 不依赖私有字段名或内部调用次数，除非外部契约本身要求（如「关闭同步后不发任何 HTTP 请求」）。

### 1.3 确定性、零真实 IO、零墙上时钟

- **禁止真实网络与端口监听**：HTTP / Gitee API 测试统一使用内存 `fetch` 拦截器（`tests/helpers/syncSupport.ts` 中的 `FakeGitee`），不得启动 `node:http` 监听 `127.0.0.1`。
- **禁止墙上时钟与真实延时轮询**：
  - 不在测试中直接调用 `Date.now()`、`new Date()`（无固定参数）或 `startOfDay()` / 硬减 `86_400_000`。
  - 记忆模式日期测试统一使用固定时间戳 + `dayKeyOf()` / `studyDay()` / `addDays()`。
  - 禁止用 `new Promise((r) => setTimeout(r, ...))` 轮询等待；异步状态收敛优先使用 `flushSync()` / `tick()` / 假时钟，仅在确实需要等异步微任务或 rAF 时使用 `vi.waitFor` 或统一的 `flushDialogClose()`。
- **全局单例严格隔离**：凡涉及 `localStorage`、`syncEngine`、`syncConfigStore`、`activeWork`、`uiStateStore`、`toastStore`、`globalSettingsDialog` 等全局单例的测试，必须在 `beforeEach` / `afterEach` 调用统一的重置辅助函数（如 `resetSyncSingletons()`），新增状态机字段时同步补进重置函数，防止跨用例污染。

### 1.4 覆盖必查清单（防隐蔽 Bug）

新增模块、修改逻辑或修复 Bug 时，按以下四类查漏补缺：

1. **主路径**：典型输入与完整用户流程。
2. **边界值**：空集合、单元素、极值钳位、凌晨 0–5 点换日边界、跨设备时钟偏差。
3. **异常与回滚路径**：`QuotaExceededError` 写入失败后的原子回滚、损坏或畸形 `localStorage` JSON 降级、异步竞态与过期响应丢弃、网络/HTTP 错误恢复。
4. **历史兼容**：`importExport` 历史格式版本解码、`migrations` 版本化本地存储迁移、旧版记忆进度向 FSRS-5 迁移。

### 1.5 目录组织、单一夹具源与文件规模

- **公共夹具统一收口**：
  - `tests/helpers/`：共享数据工厂（造题 / 造库 / 造状态）、DOM 与键盘交互辅助、同步测试脚手架（`FakeGitee` / `SyncHarness` / `resetSyncSingletons`）。禁止在各个测试文件里复制粘贴 `makeQuestion` / `makeState` / `keydownOn` 等辅助函数。
  - `tests/harnesses/`：测试专用 `.svelte` 挂载壳。
- **统一导入路径**：测试代码统一使用 `@/` 路径别名引用 `src/` 模块，不混用 `../src/`。
- **单文件职责单一**：单个测试文件只对应一个明确主题（建议控制在 ~500 行内）；修 Bug 的回归用例应合入对应领域测试文件，不随手新建零散单用例文件。

---

## 2. 测试套件分类索引

- **视图冒烟与路由护栏**：`viewSmoke.test.ts`、`route.test.ts`、`router.test.ts`、`appRouting.test.ts`、`memoryRouting.test.ts`
- **共享外壳与配置护栏**：`config.test.ts`（快捷键完整、层级严格递增、禁止裸 `z-[数字]`）、`viewShell.test.ts`、`scrollFade.test.ts`、`scrollEdges.test.ts`、`flashContainer.test.ts`、`swapTransition.test.ts`、`toolbarIconButton.test.ts`、`shortcutHelp.test.ts`、`settingsPrimitives.test.ts`、`sharedList.test.ts`、`progressBar.test.ts`、`heatmapCard.test.ts`、`overviewRail.test.ts`、`overviewModels.test.ts`
- **音效与全局设置**：`sound.test.ts`、`soundWiring.test.ts`、`soundLazy.test.ts`、`optionFeedback.test.ts`、`overlaySound.test.ts`、`globalSettings*.test.ts`
- **刷题与题库管理**：`algorithm.test.ts`、`answerMatcher.test.ts`、`answer.test.ts`、`store.test.ts`、`generalConfig.test.ts`、`migrations.test.ts`、`bankStore.test.ts`、`bankFiles.test.ts`、`validateQuestions.test.ts`、`importExport.test.ts`、`quizFlow.test.ts`、`quizSession*.test.ts`、`quiz-types/*.test.ts`
- **记忆模式（FSRS-5 & 学习轮）**：`memoryFsrs.test.ts`、`memorySessionStore.test.ts`、`memoryRound.test.ts`、`memoryReview.test.ts`、`memorySession*.test.ts`、`memoryLoadBalance.test.ts`、`memoryForecast.test.ts`、`memoryOverview.test.ts`、`memoryImportExport.test.ts`
- **考试模式**：`examCore.test.ts`、`examExport.test.ts`、`examSession.test.ts`、`examOverview.test.ts`、`quiz-types/subjective.test.ts`
- **云同步**：`giteeClient.test.ts`、`sync.test.ts`、`syncEngine.test.ts`、`syncTwoDevice.test.ts`、`syncQuizProgress.test.ts`、`syncExam.test.ts`、`syncAutoSave.test.ts`、`syncPolicy.test.ts`、`syncDraft.test.ts`、`syncSettings.test.ts`、`syncIndicator.test.ts`、`syncResilience.test.ts`、`localBackup.test.ts`

---

## 3. 运行环境与常见断言陷阱

### `vite.config.ts`

- 默认使用 `pool: "vmThreads"` 与 `environment: "happy-dom"`；纯逻辑测试文件可通过顶部注释 `// @vitest-environment node` 跳过 DOM 环境初始化以提升运行速度。
- 多时区测试已内化到 `vite.config.ts` 的 `test.projects`：每次 `pnpm test` 都会使用 `pool: "forks"` + `env: { TZ }` 在 `tz:UTC`、`tz:Asia/Shanghai`、`tz:America/Los_Angeles`、`tz:Pacific/Auckland` 四个显式声明的时区下复用并执行时区敏感用例（`tests/timezone.test.ts`、`tests/syncAutoSave.test.ts`）。
- 测试模式设 `resolve.conditions: ["browser"]` 并 inline `bits-ui` / `vaul-svelte` / `runed` / `svelte-toolbelt`（防动态 `import()` 挂死）。

### `tests/_setup.ts` 与断言注意事项

- **动画与对话框关闭**：`tests/_setup.ts` 覆写 `Element.prototype.animate` 为微任务即时完成，并删除 `Element.prototype.getAnimations`；**bits-ui 2.22+ 关闭对话框会先排一帧 `requestAnimationFrame`**，断言弹窗关闭需等一帧 rAF + `tick()`（优先使用 `tests/helpers/dom.ts` 的 `flushDialogClose()`）。
- **happy-dom 限制**：
  - `<number-flow-svelte>` 在 happy-dom 下不升级，数值断言看 `aria-*`。
  - `color-mix()` 会被 happy-dom CSS 解析器丢弃。
- **换屏过渡断言**：断言 `SwapFade` 当前屏内容须先剔除 `[data-swap-leaving]`（优先使用 `tests/helpers/dom.ts` 的 `activeScreenText()`）。
- **同步快照装载**：`SyncHarness.use()` 装载设备快照必须走原始 `writeLocal`，避免刷新本地 `mtime` 破坏时间线。
