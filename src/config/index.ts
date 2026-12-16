/**
 * 配置 barrel：统一导出应用级跨模块契约常量。
 * 新代码可以直接 import 子模块（如 `from "@/config/layout"`）。
 *
 * ── 什么该放进 `src/config/` ────────────────────────────────────────────────
 *
 * **默认规则**：常量一律就近写在消费它的模块 / 组件旁边（单测需要时从该模块 `export`）。
 *
 * **唯一例外（才放进 `src/config/`）**——满足以下任一条：
 *   1. **跨模块单一真相来源（SSOT）**：被 ≥ 2 个不互相依赖的模块消费，且必须保持一致
 *      （如存储键布局、快捷键注册表、全局音效范围与默认值、`SWAP_MS`、`COPY_STATUS_RESET_MS`）。
 *   2. **跨文件 / 跨语言对齐契约**：需要和 CSS（`src/app.css`）或全局守卫测试
 *      （`tests/config.test.ts`）成对校验（如断点、`Z_LAYER`、`EASE_*`）。
 *
 * 只服务单个模块 / 组件（及其单元测试）的参数不放这里，哪怕它看起来像「业务调参」。
 */
export * from "./storage";
export * from "./ui";
export * from "./layout";
export * from "./shortcuts";
export * from "./sound";
export * from "./motion";
