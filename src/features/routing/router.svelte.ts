/**
 * 路由器：把「当前题库 + 子模式」这件事从 URL 查询参数一路接到视图上。
 *
 * 三方各管一段，方向都是单向的（见 `route.ts` 头部那张参数表）：
 *
 *   URL ──(打开页面 / 前进后退)──► router.route ──► BankStore.setActiveBank
 *   侧边栏点题库 ──────────────► router.setActiveBank ──► BankStore + URL
 *   会话进出学习 / 复习 ────────► router.setMode ──────► URL
 *
 * 刻意不引第三方路由库：这里只有 `bank` 与 `mode` 两个查询参数，`route.ts` 里
 * 那几个纯函数就够了；引一个库进来反而要跟它解释「题库不是组件」。
 */

import type { QuizSource } from "@/source/types";
import { uiStateStore } from "@/features/uiState/uiStateStore";
import {
  formatLocationUrl,
  parseLocationRoute,
  resolveInitialRoute,
  sameRoute,
  type Route,
  type RouteLocationLike,
  type RouteMode,
} from "./route";

/** 子模式（`home` 不带 `mode` 参数，见 `formatRouteSearch`）。 */
export type { Route, RouteMode };

/**
 * 写 URL 的方式。
 *
 * **题库之间的切换是 `push`**（历史里留一步，后退能回上一个题库——那是用户
 * 真的换了个地方）；**同一个题库里进出学习 / 复习是 `replace`**（不是两个地方，
 * 只是同一页换了个状态，否则后退键会在题库里绕圈）。
 */
export type NavigateKind = "push" | "replace";

/**
 * 壳。默认绑在真实的 `window` 上，测试可以塞一个假的进来。
 *
 * 注入项只有两类：去哪读（`source` / `mountPath` / `env`）和去哪写
 * （`env.history` / `env.location`），所以整套路由逻辑不需要 DOM 也能跑。
 */
export class Router {
  /** 当前题库 hash；`null` = 空题库状态 */
  activeBank: string | null = $state(null);
  /** 题库里的子模式 */
  mode: RouteMode = $state("home");

  private source: QuizSource | null = null;
  private mountPath = "/";
  private env: RouterEnv | null = null;
  private detach: (() => void) | null = null;
  /** 启动过程中 `source.setActiveBank()` 会回 emit，那一下不该走 `syncFromSource`。 */
  private ready = false;

  /** 当前路由（视图与 URL 都以它为准）。 */
  get route(): Route {
    return {
      bank: this.activeBank,
      mode: this.activeBank === null ? "home" : this.mode,
    };
  }

  /**
   * 启动：把 URL 和本地记录对上一次，然后开始听前进 / 后退。
   *
   * 幂等，可重复调用（`stop()` 之后也能再起）。
   */
  start(
    source: QuizSource,
    options: { mountPath?: string; env?: RouterEnv } = {},
  ): void {
    this.source = source;
    this.mountPath = options.mountPath ?? this.defaultMountPath();
    this.env = options.env ?? browserEnv();

    const banks = source.listBanks().map((bank) => bank.id);
    const current = this.currentRoute();
    const resolved = this.resolve(current);
    // URL 没有指名题库时，从本地 UI 状态恢复该题库上次停留的子模式
    const wanted: Route =
      current.bank === null && resolved.bank !== null
        ? {
            bank: resolved.bank,
            mode: this.persistedModeFor(resolved.bank),
          }
        : resolved;

    this.activeBank = wanted.bank;
    this.mode = wanted.mode;
    if (
      wanted.bank !== null &&
      current.bank !== null &&
      banks.includes(current.bank)
    ) {
      this.persistModeIfSupported(wanted.bank, wanted.mode);
    }
    // 启动对账始终走 `replace`（且地址本来就规范时不写）：浏览器已经为这次打开
    // 建过一条历史记录，再 `pushState` 只会塞进一条重复项让后退键原地打转。
    this.write(wanted, { kind: "replace" });
    this.applyActiveBank(wanted.bank);
    this.ready = true;

    this.detach?.();
    const onPopState = (): void => this.applyLocation();
    this.env.window.addEventListener("popstate", onPopState);
    this.detach = () =>
      this.env?.window.removeEventListener("popstate", onPopState);
  }

  /** 摘掉前进 / 后退的监听并清理环境引用（测试用 / 组件卸载清理）。 */
  stop(): void {
    this.detach?.();
    this.detach = null;
    this.ready = false;
    this.source = null;
    this.env = null;
  }

  /**
   * 外部把当前题库换掉了（侧边栏点了一下）。
   *
   * 与当前相同时**什么都不做**：`setActiveBank` 会让 `App.svelte`
   * 用 `{#key}` 重建会话，白重建一次就够把「答到一半」丢掉。
   */
  setActiveBank(bankId: string | null): void {
    if (bankId === this.activeBank) return;
    if (
      bankId !== null &&
      this.source !== null &&
      !this.source.listBanks().some((bank) => bank.id === bankId)
    ) {
      return;
    }
    this.activeBank = bankId;
    this.mode = this.persistedModeFor(bankId);
    this.applyActiveBank(bankId);
    this.write(this.route, { kind: "push" });
  }

  /** 进出记忆模式的子模式（同一题库内，走 `replace`）。 */
  setMode(mode: RouteMode): void {
    if (this.activeBank === null) return;
    const normalized = this.normalizeMode(this.activeBank, mode);
    if (normalized === this.mode) return;
    this.mode = normalized;
    this.persistModeIfSupported(this.activeBank, normalized);
    this.write(this.route, { kind: "replace" });
  }

  /**
   * 题库仓库自己变了（导入 / 删除 / 云端同步写盘之后）。
   *
   * 只管一件事：**现在显示的那个题库还在不在**。还在就什么都不做——这里要是
   * 顺手把 URL 重写一遍，`?bank=abc` 与 `?bank=abc&mode=learn` 之间的差异就会被自己抹平。
   */
  syncFromSource(): void {
    const source = this.source;
    if (source === null || !this.ready) return;
    const next = source.getActiveBank()?.id ?? null;
    if (next === this.activeBank) return;
    this.activeBank = next;
    this.mode = this.persistedModeFor(next);
    this.write(this.route, { kind: "replace" });
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  /** 只有记忆模式题库支持 `learn` / `review` 子模式；刷题模式恒为 `home`。 */
  private supportsSubModes(bankId: string | null): boolean {
    if (bankId === null || this.source === null) return false;
    const summary = this.source.listBanks().find((bank) => bank.id === bankId);
    return summary?.mode === "memory";
  }

  /** 按题库模式规整子路由：刷题模式或空题库恒收窄为 `home`。 */
  private normalizeMode(bankId: string | null, mode: RouteMode): RouteMode {
    return this.supportsSubModes(bankId) ? mode : "home";
  }

  /** 读取题库在本地 UI 状态中记录的子模式（仅记忆模式生效）。 */
  private persistedModeFor(bankId: string | null): RouteMode {
    if (bankId === null || !this.supportsSubModes(bankId)) return "home";
    return uiStateStore.getBankState(bankId).routeMode ?? "home";
  }

  /** 仅记忆模式题库才持久化子模式到 `uiStateStore`。 */
  private persistModeIfSupported(bankId: string | null, mode: RouteMode): void {
    if (bankId === null || !this.supportsSubModes(bankId)) return;
    uiStateStore.updateBankState(bankId, { routeMode: mode });
  }

  /** 用户按了后退 / 前进：URL 说了算，重新落一次。 */
  private applyLocation(): void {
    const wanted = this.resolve(this.currentRoute());
    const changed = !sameRoute(wanted, this.route);
    this.activeBank = wanted.bank;
    this.mode = wanted.mode;
    this.persistModeIfSupported(wanted.bank, wanted.mode);
    this.applyActiveBank(wanted.bank);
    // 地址栏里的内容（比如已删题库或非法 mode）跟规范结果对不上时才写回；
    // 对得上就一个字都不写——`replaceState` 会打断浏览器自己的前进后退栈。
    if (changed || this.currentUrl() !== this.targetUrl(wanted)) {
      this.write(wanted, { kind: "replace" });
    }
  }

  /** URL 里那个题库已经不在列表里时退回一个还能用的（见 `resolveInitialRoute`）。 */
  private resolve(route: Route): Route {
    const source = this.source;
    if (source === null) return route;
    const resolved = resolveInitialRoute({
      route,
      storedActive: source.getActiveBank()?.id ?? null,
      banks: source.listBanks().map((bank) => bank.id),
    });
    return {
      bank: resolved.bank,
      mode: this.normalizeMode(resolved.bank, resolved.mode),
    };
  }

  /**
   * 把当前题库落到仓库里。
   *
   * 仓库已经是这个题库时**不写**：`setActiveBank` 会让 `App.svelte` 用 `{#key}`
   * 重建整个会话（答到一半的题跟着没了），而且盘上那份 general 会被无谓地改写。
   * 启动那一次也走这条判断——仓库的初始值本来就是从盘上读的，URL 指名了另一个
   * 题库时它才会真的写。
   */
  private applyActiveBank(bankId: string | null): void {
    const source = this.source;
    if (source === null || bankId === null) return;
    if (source.getActiveBank()?.id === bankId) return;
    source.setActiveBank(bankId);
  }

  private currentLocation(): RouteLocationLike {
    return (this.env ?? browserEnv()).location;
  }

  private currentRoute(): Route {
    return parseLocationRoute(this.currentLocation(), this.mountPath);
  }

  private currentUrl(): string {
    const loc = this.currentLocation();
    return `${loc.pathname}${loc.search}${loc.hash}`;
  }

  private targetUrl(route: Route): string {
    return formatLocationUrl(this.currentLocation(), route, this.mountPath);
  }

  private write(route: Route, options: { kind?: NavigateKind } = {}): void {
    const env = this.env;
    if (env === null) return;
    const target = this.targetUrl(route);
    // 已经在这个地址上就什么都不做：写一次会平白多一条历史记录或打断前进栈
    if (this.currentUrl() === target) return;
    if (options.kind === "push") env.history.pushState(null, "", target);
    else env.history.replaceState(null, "", target);
  }

  private defaultMountPath(): string {
    const base = import.meta.env?.BASE_URL;
    return typeof base === "string" && base.length > 0 ? base : "/";
  }
}

/** 路由要用的那几个浏览器对象（测试里换成假的）。 */
export interface RouterEnv {
  history: Pick<History, "pushState" | "replaceState">;
  location: RouteLocationLike;
  window: Pick<Window, "addEventListener" | "removeEventListener">;
}

function browserEnv(): RouterEnv {
  return {
    history: window.history,
    location: window.location,
    window,
  };
}
