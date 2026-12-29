import "@/lib/vercel";
import { mount } from "svelte";
import App from "./App.svelte";
import { installDebugConsoleCommands } from "@/lib/debug";
import { runStorageMigrations } from "@/features/migrations/storage";
import { installStorageHook } from "./features/sync/storage";
import { syncEngine } from "./features/sync/engine.svelte";

installDebugConsoleCommands();

// 先装 localStorage 钩子再执行迁移与挂载：迁移过程里对可同步键的写入
// （例如旧版配置迁移）也要被计进「本地改动」，否则它们得等到下一次写入才会被同步；
// 非可同步键（如迁移版本号与旧版 sync_pre_backup 清理）不会触发同步。
// 若浏览器拦截存储访问，钩子与迁移内部均会安全降级，避免阻断 Svelte 挂载。
installStorageHook();
runStorageMigrations();

const app = mount(App, {
  target: document.getElementById("app")!,
});

// 云同步：没配置时是空转（只会在设置面板里显示「未配置」）
syncEngine.init();

export default app;
