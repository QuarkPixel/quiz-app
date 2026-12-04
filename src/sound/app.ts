/**
 * 应用级音效单例：一层**懒加载门面**。
 *
 * 为什么要有门面：uisfx（合成器 + 整份配方）有几十 KB，而音效是纯附属能力——
 * 没有它，刷题、记忆、同步全都照常。所以主包里只留这一层路由，引擎等页面
 * load 之后、浏览器空闲时再 `import()`；在那之前的 `play()` 直接丢弃并返回
 * `false`（不排队：补播过期反馈比没声音更糟）。
 *
 * **不要**在这个文件里静态 import `./service`（或 `uisfx`）：那会让整份合成
 * 配方回到主包，懒加载就白做了。业务侧同理，只从 `@/sound` 取 `appSound`。
 */

import { globalSettingsStore } from "@/features/globalSettings.svelte";
import type { SoundPlayer, SoundService } from "./types";

/** 没有 `requestIdleCallback` 时的兜底间隔（老 Safari）。 */
const FALLBACK_LOAD_DELAY_MS = 200;
/** 浏览器一直忙时，最迟多久也要把引擎拉起来。 */
const IDLE_TIMEOUT_MS = 2000;

type SoundLoaderState =
  | { kind: "idle"; scheduled: boolean }
  | { kind: "loading"; promise: Promise<void> }
  | { kind: "ready"; service: SoundService }
  | { kind: "failed" }
  | { kind: "disposed" };

let loader: SoundLoaderState = { kind: "idle", scheduled: false };

/**
 * 预热 / 加载音效引擎；重复调用共用同一个 Promise，不会拉第二次。
 *
 * 正常由 `scheduleLoad` 在页面 load 之后调用；测试直接用它，免得等真实定时器。
 */
function isDisposed(): boolean {
  return loader.kind === "disposed";
}

export function preloadSound(): Promise<void> {
  if (loader.kind === "loading") return loader.promise;
  if (loader.kind === "ready" || loader.kind === "failed" || loader.kind === "disposed") {
    return Promise.resolve();
  }

  const promise = (async () => {
    try {
      const { createSoundService } = await import("./service");
      if (isDisposed()) return;
      const service = createSoundService({
        getPreferences: () => globalSettingsStore.value,
      });
      // 手势监听随引擎一起装。加载之前用户点过多少次都没关系：对引擎来说，
      // 加载完成后的下一次点击就是「第一次手势」，那时候再解锁也来得及。
      service.attachUnlockGesture();
      loader = { kind: "ready", service };
    } catch {
      // chunk 没拉下来（离线 / 代理拦截）：就一直没有声音，别的功能照常。
      // 不重试——下一次手势再发一次请求，通常还是同一个结果。
      if (!isDisposed()) loader = { kind: "failed" };
    }
  })();

  loader = { kind: "loading", promise };
  return promise;
}

function scheduleLoad(): void {
  if (loader.kind !== "idle" || loader.scheduled) return;
  loader = { kind: "idle", scheduled: true };

  const start = (): void => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => void preloadSound(), {
        timeout: IDLE_TIMEOUT_MS,
      });
      return;
    }
    setTimeout(() => void preloadSound(), FALLBACK_LOAD_DELAY_MS);
  };

  // 已经加载完（HMR / 测试 / 入口 chunk 本身加载得慢）就不用等 load 事件了
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}

export const appSound: SoundPlayer = {
  play(event, options) {
    return loader.kind === "ready" ? loader.service.play(event, options) : false;
  },

  applyPreferences(next) {
    if (loader.kind === "ready") {
      loader.service.applyPreferences(next);
    } else if (next.soundEnabled && typeof window !== "undefined") {
      // 用户打开音效时再安排加载（默认静音下整份 uisfx 不会下载）。
      scheduleLoad();
    }
  },
};

if (typeof window !== "undefined") {
  // 只有用户开启了音效才在空闲时预加载合成器；静音状态下不浪费带宽与解析开销。
  if (globalSettingsStore.value.soundEnabled) {
    scheduleLoad();
  }
  // HMR 换模块时把 AudioContext 关掉：否则每次热更新都会留下一个悬挂的上下文。
  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      const service = loader.kind === "ready" ? loader.service : null;
      loader = { kind: "disposed" };
      if (service !== null) void service.dispose();
    });
  }
}
