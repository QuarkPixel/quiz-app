# 视觉风格、UI/UX、动效与音效设计规范

> 本文档定义本应用的视觉语言、UI/UX 交互原则、动效体系与 `uisfx` 音效设计契约，作为界面开发、设计审查与重构的单一真相源。
> 快捷键分发、共享 UI 壳的工程实现与懒加载分包清单见 [`docs/ui-and-interactions.md`](./ui-and-interactions.md)。

---

## 1. 视觉风格（Visual Language）

### 1.1 色彩极性与语义色

- **纸墨单色基底**：界面主干采用无彩度 `oklch` 黑白灰阶（浅色纯白 `--background: oklch(1 0 0)` / 深色近黑 `oklch(0.145 0 0)`），把视觉重心完全让给题干与内容。
- **三支克制的自然语义色**：仅在需要传达状态、学习进度或操作后果时使用，不作大面积装饰：
  - `--success`（浅 `#81912f` / 深 `#9bab3d`，橄榄绿）：正确、已掌握、正向推进；
  - `--warning`（浅 `#e59f41` / 深 `#f8c463`，琥珀橙）：模糊、待复习、待同步、需注意；
  - `--destructive`（`#e03f4f`，绯红）：错误、破坏性操作、同步异常。
- **颜色与透明度合一**：颜色一律通过主题 CSS 变量与 shadcn variant 表达；透明度写进颜色本身（`oklch(... / α%)` 或 `color-mix()`，如 `--heat-cutout`），禁止在同一元素上把颜色与 `opacity-*` 拆成两处维护。

### 1.2 表面、材质与反色极性

- **低透明度叠加系表面**：柔和底色与细线（`--muted`、`--border`、`--input`、`--sidebar-desktop`、`--sidebar-accent`、`--sidebar-border`）采用极低透明度的纯黑/纯白叠加（如浅色 `--muted: oklch(0 0 0 / 4%)`、深色 `oklch(1 0 0 / 11.5%)`），在纯底上保持干净明度阶梯，在彩色背景光晕上自然融色不发灰。
- **透光表面（`.surface-translucent`）**：浮在答题反馈背景光晕（`FlashContainer` 预模糊有机云团 SVG mask，零实时 blur）之上的交互表面（记忆答案卡、单选/多选/判断选项行）统一挂 `.surface-translucent`（`backdrop-filter: saturate(180%)`），让背后扩散的氛围光透出层次而非被实色底板生硬遮断。
- **反色表面（`.surface-inverted`）**：用于反色容器（如浅色主题下的深色 primary 按钮），自动反转内部 `--background`、`--foreground` 与 `--success/--warning/--destructive` 极性，并重申 `--learning-color-low/high`。
- **底纹可读性护栏（`.text-surface-halo`）**：点阵（`DotPattern`）或水印之上的文字统一使用 `.text-surface-halo`（`paint-order: stroke fill` 底色描边），不靠加重文字阴影换取对比度。

### 1.3 排版与中文细节（Typography）

- **三套字体分工**：
  - 正文无衬线：`QuizSans` + `Noto Sans SC`（默认）；
  - 正文衬线：`QuizSerif` + `Noto Serif SC`（`:root[data-font="serif"]` 可切换）；
  - 装饰宽体：`Syne`（`.font-display-accent`），仅用于数字/品牌等少量视觉锚点，字距由消费点按需用 `tracking-*` 控制。
- **中文排版规范**：全局开启 `text-autospace: normal`、`text-spacing-trim: trim-start`、`line-break: strict`、`hanging-punctuation: allow-end`、`font-synthesis-style: none`；所有数字计数、进度、百分比、倒计时一律加 `tabular-nums` 防止数字跳动。

### 1.4 圆角、边框、图标与浮层层级

- **形状与克制阴影**：基准圆角 `--radius: 0.625rem`（衍生 `sm / md / lg / xl`）；界面依赖 `1px` 半透边框与明度差建立层次，仅浮层（Popover / Menu / Dialog / Toast）使用克制阴影。
- **单一图标库**：全应用统一使用 `@tabler/icons-svelte` **深路径导入**（如 `@tabler/icons-svelte/icons/check`），常规线宽统一 `stroke={1.75}`，不混用第二套图标库。
- **浮层层级唯一定义**：所有 `z-index` 阶梯只在 `src/app.css` 的 `--z-*`（与 `src/config/layout.ts` 的 `Z_LAYER` 同步）定义一次，严禁组件内写裸 `z-[数字]`、`z-40`、`z-50`：

```text
--z-flash (0) < --z-local (10) < --z-content-chrome (20)
  < [bits-ui Select/Popover/Menu 默认 50]
  < --z-dialog (60) < --z-drawer (70) < --z-tooltip (80)
  < --z-toast (85) < --z-blocker (90)
```

---

## 2. UI / UX 交互风格（UI/UX Principles）

- **固定视口与单一主滚动**：根容器锁定 `100svh / 100dvh` 禁止整页滚动；双模式共用 `ViewShell` 单一主滚动区，滚动边界统一经 `ScrollFade` 的 `mask-image` 渐隐（而非实色遮罩），确保背景光晕不被裁断。
- **键盘优先、渐进暴露**：答题主路径与三大面板（`⌘O` 总览、`⌘I` 题库设置、`⌘⇧I` 全局设置）全键盘直达；快捷键提示收进 Tooltip 与帮助表，不挤占核心学习区。
- **桌面 / 移动双态自然退化**：以 `64rem`（`DESKTOP_BREAKPOINT`）为唯一主断点——宽屏常驻侧边栏与右侧活动池，窄屏无感降级为抽屉（`PoolDrawer` / `sidebar-mobile-drawer`）与移动端全屏弹窗（`mobileFullscreen`）。
- **克制的反馈与书面化文案**：
  - 面板只呈结构化事实，不写大段解释；报错交给全局 `AlertToast` 与页头红点 Tooltip，成段说明书收口到 `SyncGuideDrawer`。
  - 破坏性操作优先就地二次确认（`ConfirmActionButton`），避免无意义的模态框打断。
  - 文案简短、书面化陈述句，不使用口语。
- **多通道反馈**：视觉、文本、动效与 ARIA 始终完整保留；音效只增强语义确认，绝不作为唯一信号。

---

## 3. 动效风格（Motion Language）

### 3.1 核心气质

**利落、克制、功能导向、有空间连续性而不拖慢节奏**。动效只服务于交代空间切换与操作回执，绝不为炫技拉长交互等待。

### 3.2 四支标准缓动曲线（CSS ↔ JS 严格 1:1 同源）

定义在 `src/app.css`（`@theme inline`）与 `src/config/motion.ts`：

| CSS 变量 | JS 常量 | 曲线 | 适用场景 |
|---|---|---|---|
| `--ease-emphasized` | `EASE_EMPHASIZED` | `cubic-bezier(0.42, 0, 0, 1)` | 布局伸缩、折叠面板、弹窗开关、侧栏与空间滚动跳转（**进出同曲线**，先快后慢，禁用镜像急刹） |
| `--ease-out` | `EASE_OUT` | `cubic-bezier(0.215, 0.61, 0.355, 1)` (`cubicOut`) | 换屏/换题（`SwapFade`）、常规进场、光晕渐褪、同步回执 |
| `--ease-in` | `EASE_IN` | `cubic-bezier(0.55, 0.055, 0.675, 0.19)` (`cubicIn`) | 延迟淡出、退场 |
| `--ease-spring` | `EASE_SPRING` | `cubic-bezier(0.32, 1.3, 0.41, 1)` (`backOut`) | 轻量正反馈弹性强调（带轻微过冲） |

### 3.3 标准时长阶梯

| 档位 | 时长 | 典型场景 |
|---|---|---|
| 微反馈 / 退场 | `120–150ms` | 弹窗退场 `120ms`、热力图高亮 pop `150ms`、侧栏折叠文字淡出 `150ms` |
| 标准过渡 | `160–200ms` | 弹窗进场 `160ms`、换屏/换题 `SWAP_MS = 200ms`、网格折叠 / 多选槽 / 侧栏遮罩 `180–200ms` |
| 状态回执与氛围 | `650ms+` | 手动同步 `wink` `700ms` + 波纹环 `650ms`、呼吸灯 `1.4s ease-in-out infinite`、答题光晕渐褪 |

### 3.4 动效工程红线

1. **显式声明缓动**：Svelte `in:` / `out:` / `transition:` 默认是 `linear`，必须显式指定缓动（换屏 `EASE_OUT`、滑入/飞入 `circOut`、布局伸缩 `EASE_EMPHASIZED`）。
2. **只动合成层与注册属性**：优先动画 `opacity`、`scale`、`translate`、`@property` 注册变量（`--scroll-fade-*`、`--flash-glow-*`、`--sidebar-mask-alpha`）及 CSS Grid `0fr ↔ 1fr` 折叠；禁止用 `ResizeObserver` 测量结果反推布局尺寸。
3. **独立 `scale` 属性**：弹窗与换屏缩放使用独立 `scale` 属性，避免覆盖居中位移的 `transform: translate(-50%, -50%)`。
4. **换屏唯一实现（`SwapFade`）**：退场层通过 `swapOut` 写入内联定位（`position: absolute; inset: 0; pointer-events: none`）脱离文档流，进场前由 `clearOutroStyles` 清理以防 Svelte 复用节点残留；WAAPI `css` 字符串中严禁写不可动画属性。
5. **压缩与性能避坑**：
   - CSS `@keyframes` 首末帧**禁止写 `filter: brightness(1)`**（cssnano 会压缩为非法的 `brightness()` 导致声明被整条丢弃）。
   - 高密度集合（如热力图 300+ 格）采用单块高亮元素重挂载动画（`animate-heat-pop`），不给每个子节点挂常驻 `transition`。
6. **无障碍降级**：`prefers-reduced-motion: reduce` 一律将动画与过渡时长归零；滚动驱动动画降级为静态自然滚动。

---

## 4. 音效设计规范（Sound Design & `uisfx` 集成约定）

> 基于 `uisfx`（`minimal` 音效包）官方集成规范与本应用约束整理。引擎懒加载、音量增益（`SOUND_VOLUME_GAIN = 2`）与 iOS 后台恢复机制见 [`docs/ui-and-interactions.md`](./ui-and-interactions.md)。

### 4.1 核心原则与实现契约

1. **唯一出口与集中映射**：业务代码只能调用 `appSound.play("<semantic-event>")`，所有语义事件到 `uisfx` cue 的映射集中在 `src/sound/cues.ts`；绝不直接散落调用底层 `uisfx` API。
2. **按「发生了什么」选 cue，而非按控件外观**：优先为**已提交的结果**发声，不为猜测性的普通点击发声；不要给每次点击都配音。
3. **一次交互只响一声**：禁止在一次普通操作上叠加 `press` + `select` + `success`；结果音（如保存成功、删除完成、热力图跳转）触发时应抑制伴随的 `dialog-close` / `dialog-open` 叠音。
4. **异步结果与破坏性操作时机**：`success` 仅在操作成功后、`error` 仅在失败后、`delete` 仅在删除已提交后发声；开关与选择类 cue 按**变更后的结果态**选择（`toggle-on` / `toggle-off`、`select` / `deselect`）。
5. **Hover 极度克制**：仅允许在桌面端精细指针（fine pointer）的高价值目标上使用（如热力图格子的 55ms 冷却 `hover`），禁止在触屏或密集重复列表上触发 hover 音；不为滚动、被动布局变化、禁用控件、后台静默刷新发声。
6. **指针 / 触摸 / 键盘同源防重放**：同一操作无论由鼠标、触摸还是键盘触发，必须走同一条语义出口且只播一次。
7. **解锁与静音守卫**：绝不在页面加载时自动播放，首次播放/解锁必须来自真实用户手势；解锁前丢弃背景与异步音效而非排队重放；静音或关闭时先停止全部活跃音轨（`stopAll()`）再禁用。
8. **`prefers-reduced-motion` 不等于静音**：减弱动态效果偏好**不得**被解释为关闭音效；音效开关与音量由应用自身的全局设置独立持久化。
9. **循环音（Loops）生命周期**（如未来引入 `loading` / `processing` / `connecting` 等循环 cue）：保存返回句柄、保持启动幂等，并在成功、失败、取消、超时、路由切换、组件卸载、静音/禁用与 `finally` 中无条件 `stop()` 并清空句柄，随后按需补播结果音。

### 4.2 `uisfx` 语义 Cue 目录速查（`minimal` 包）

新增或调整 `src/sound/cues.ts` 映射时，仅从以下官方合法 cue 名中选用：

| 分类 | 可用 Cue（除 Loops 外均为 one-shot） |
|---|---|
| **Input** | `hover`、`press`、`release`、`double-click`、`focus`、`long-press` |
| **Selection** | `select`、`deselect`、`toggle-on`、`toggle-off`、`check`、`uncheck` |
| **Navigation** | `open`、`close`、`back`、`forward`、`expand`、`collapse` |
| **Editing** | `delete`、`cancel`、`undo`、`redo`、`copy`、`paste` |
| **Movement** | `drag-start`、`drop`、`snap`、`swipe`、`reorder`、`invalid-drop` |
| **Communication** | `send`、`receive`、`notification`、`mention`、`typing`、`reaction` |
| **Feedback** | `success`、`error`、`warning`、`info`、`blocked`、`retry` |
| **Progress** | `start`、`stop`、`progress-step`、`complete`、`queued`、`checkpoint` |
| **Loops** *(loop)* | `loading`、`processing`、`recording`、`connecting`、`scanning`、`streaming` |
| **Media** | `play`、`pause`、`seek`、`volume-change`、`skip-next`、`skip-previous` |
| **System** | `connect`、`disconnect`、`lock`、`unlock`、`wake`、`sleep` |
| **Reward** | `reward`、`level-up`、`achievement`、`streak`、`badge`、`bonus` |
| **Commerce** | `add-to-cart`、`remove-from-cart`、`checkout`、`purchase`、`coupon`、`refund` |
