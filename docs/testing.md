# 测试体系与验证约定

> 本文档记录测试套件的领域分类、运行环境配置以及常见测试陷阱。

## 1. 测试套件分类索引

- **视图冒烟与路由护栏**：
  - `tests/viewSmoke.test.ts`（双模式挂载点击全主路径，捕捉模板运行期异常）
  - `tests/memoryRouting.test.ts`、`tests/route.test.ts`、`tests/router.test.ts`
- **共享外壳与配置护栏**：
  - `tests/config.test.ts`（快捷键完整、层级严格递增、禁止裸 `z-[数字]`）
  - `tests/viewShell.test.ts`、`tests/scrollFade.test.ts`、`tests/flashContainer.test.ts`、`tests/swapTransition.test.ts`
  - `tests/toolbarIconButton.test.ts`、`tests/shortcutHelp.test.ts`、`tests/settingsPrimitives.test.ts`、`tests/sharedList.test.ts`
  - `tests/progressBar.test.ts`、`tests/heatmapCard.test.ts`、`tests/overviewRail.test.ts`、`tests/overviewModels.test.ts`
- **音效与全局设置**：
  - `tests/sound.test.ts`、`tests/soundWiring.test.ts`、`tests/soundLazy.test.ts`、`tests/optionFeedback.test.ts`、`tests/overlaySound.test.ts`
  - `tests/globalSettings*.test.ts`
- **领域算法与云同步护栏**：
  - `tests/algorithm.test.ts`、`tests/answerMatcher.test.ts`、`tests/store.test.ts`
  - `tests/quizFlow.test.ts`、`tests/quizSession*.test.ts`、`tests/memory*.test.ts`
  - `tests/sync*.test.ts`、`tests/giteeClient.test.ts`（`syncSupport.ts` 装快照须走原始 `writeLocal`）

---

## 2. 测试环境与工具链须知

### `vite.config.ts`

- `testTimeout` 为 `20_000`（90 个文件并发时，挂载整页的同步组件测试可能超过默认 5s；单独运行约 2–3s）。
- 测试模式设 `resolve.conditions: ["browser"]` 并 inline `bits-ui` / `vaul-svelte` / `runed` / `svelte-toolbelt`（防动态 import 挂死）。
- 同步端到端测试会在 `127.0.0.1` 起本地 mock HTTP 服务，若在无回环网络权限的沙箱中运行会出现 `connect EPERM 127.0.0.1`，需在允许本地端口的环境下执行。

### `tests/_setup.ts` 与断言注意事项

- **动画与对话框关闭**：`tests/_setup.ts` 覆写 `Element.prototype.animate` 为微任务即时完成，并删除 `Element.prototype.getAnimations`；**bits-ui 2.22+ 关闭对话框会先排一帧 `requestAnimationFrame`**，断言弹窗关闭需等一帧 rAF + `tick()`。
- **happy-dom 限制**：
  - `<number-flow-svelte>` 在 happy-dom 下不升级，数值断言看 `aria-*`。
  - `color-mix()` 会被 happy-dom CSS 解析器丢弃。
- **换屏过渡断言**：断言 `SwapFade` 当前屏内容须先剔除 `[data-swap-leaving]`。
- **时间与夹具隔离**：
  - 记忆模式日期测试统一使用 `dayKeyOf()` / `studyDay()` 与固定时钟，不在测试里写死 `Date.now()`。
  - 将新字段纳入状态机判定后，所有复用单例的测试夹具（如 `tests/syncIndicator.test.ts` 的 `beforeEach`）必须同步重置该字段，防止跨用例污染。
