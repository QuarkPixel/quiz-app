/**
 * URL ↔ 应用状态的**纯函数**部分（不碰 `window`，见 `router.svelte.ts` 里的壳）。
 *
 * ── 查询参数长什么样 ────────────────────────────────────────────────────────
 *
 *   /                             还没选题库（空题库状态）
 *   /?bank=<题库 hash>            题库首页（记忆模式的首页 / 刷题模式的答题区）
 *   /?bank=<题库 hash>&mode=learn 记忆模式：学习新的题目
 *   /?bank=<题库 hash>&mode=review 记忆模式：复习
 *
 * 题库 hash 本身就是 `bank` 参数的值（16 位小写十六进制，见 `lib/hash.ts`），
 * 不改写 `location.pathname`，因此无论部署在根路径、子路径、本地预览还是无 SPA
 * 回退的静态托管上都不需要服务端重写规则；同时保留旧版 `/<hash>(/mode)` 与
 * `#/<hash>(/mode)` 的只读兼容，启动时自动规整到查询参数形式。
 */

/** 子模式：`home` = 题库首页（记忆模式的首页 / 刷题模式的答题区）。 */
export type RouteMode = "home" | "learn" | "review";

/** 一条路由：哪个题库、在它里面的哪一层。 */
export interface Route {
  /** 题库 hash；`null` = 还没选题库（空题库状态） */
  bank: string | null;
  /** 子模式；没有题库时恒为 `home` */
  mode: RouteMode;
}

export const HOME_ROUTE: Route = { bank: null, mode: "home" };

/** 路由查询参数名。 */
export const ROUTE_PARAM_BANK = "bank";
export const ROUTE_PARAM_MODE = "mode";

/**
 * `mode` 参数只认这两个词，别的都不认。
 *
 * 认不出来的值**忽略而不是报错**：落到题库首页比落到「找不到」好。
 */
const MODE_VALUES: Record<string, RouteMode> = {
  learn: "learn",
  review: "review",
};

/** 题库 ID 的形状：`generateBankId` / 旧版 `hashQuestionsJson` = 16 位小写十六进制。 */
const BANK_ID_PATTERN = /^[0-9a-f]{16}$/;

/** 浏览器 location 里路由关心的那三段。 */
export interface RouteLocationLike {
  pathname: string;
  search: string;
  hash: string;
}

/** 去掉结尾的 `/`，只留正规化的路径；空串表示根。 */
function normalizePath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function stripPrefix(path: string, prefix: string): string {
  if (prefix === "" || prefix === "/") return normalizePath(path);
  if (path === prefix) return "/";
  return path.startsWith(`${prefix}/`) ? path.slice(prefix.length) : path;
}

/** 解析旧版路径式 `/<bankId>(/learn|/review)`（仅作老书签只读兼容）。 */
function parseLegacyPath(path: string): Route {
  const segments = normalizePath(path)
    .split("/")
    .filter((segment) => segment.length > 0);

  const [bankId = "", mode = ""] = segments;
  if (!BANK_ID_PATTERN.test(bankId)) return HOME_ROUTE;
  return { bank: bankId, mode: MODE_VALUES[mode] ?? "home" };
}

/** 解析查询串（带或不带前导 `?` 均可）。 */
export function parseRouteSearch(search: string): Route {
  const params = new URLSearchParams(search);
  const bank = params.get(ROUTE_PARAM_BANK) ?? "";
  if (!BANK_ID_PATTERN.test(bank)) return HOME_ROUTE;
  const rawMode = params.get(ROUTE_PARAM_MODE) ?? "";
  return { bank, mode: MODE_VALUES[rawMode] ?? "home" };
}

/**
 * 把路由写成查询串（含前导 `?`；没有参数时返回空串）。
 *
 * `home` 模式不带 `mode` 参数（`?bank=abc` 比 `?bank=abc&mode=home` 干净）；
 * 若传入 `existingSearch`，会保留与路由无关的其他查询参数。
 */
export function formatRouteSearch(route: Route, existingSearch = ""): string {
  const params = new URLSearchParams(existingSearch);
  if (route.bank === null) {
    params.delete(ROUTE_PARAM_BANK);
    params.delete(ROUTE_PARAM_MODE);
  } else {
    params.set(ROUTE_PARAM_BANK, route.bank);
    if (route.mode === "home") {
      params.delete(ROUTE_PARAM_MODE);
    } else {
      params.set(ROUTE_PARAM_MODE, route.mode);
    }
  }
  const serialized = params.toString();
  return serialized.length > 0 ? `?${serialized}` : "";
}

/**
 * 从浏览器地址里解析路由。
 *
 * 优先级：
 *   1. 查询参数 `?bank=<hash>(&mode=learn|review)`（唯一会写出去的规范形状）
 *   2. 旧版路径 `/<hash>(/learn|/review)`（老书签兼容）
 *   3. 旧版 hash `#/<hash>(/learn|/review)`（老书签兼容）
 */
export function parseLocationRoute(
  location: RouteLocationLike,
  base = "/",
): Route {
  const fromSearch = parseRouteSearch(location.search);
  if (fromSearch.bank !== null) return fromSearch;

  const prefix = base.endsWith("/") ? base.slice(0, -1) : base;
  const fromPath = parseLegacyPath(stripPrefix(location.pathname, prefix));
  if (fromPath.bank !== null) return fromPath;

  const fragment = location.hash.startsWith("#")
    ? location.hash.slice(1)
    : location.hash;
  if (!fragment.startsWith("/")) return HOME_ROUTE;
  return parseLegacyPath(stripPrefix(fragment, prefix));
}

/**
 * 按当前 `location` 生成规范的目标相对 URL（`pathname + search + hash`）。
 *
 * - 正常情况下 `pathname` 原样保留（部署在 `/`、`/quiz/` 或 `/quiz/index.html` 都不动）；
 * - 只有当 `pathname` 本身是旧版 `/<hash>(/mode)` 路径时，才顺手把它收回到 `base`；
 * - 只有当 `hash` 本身是旧版 `#/<hash>(/mode)` 时，才把它清掉（普通锚点原样保留）。
 */
export function formatLocationUrl(
  location: RouteLocationLike,
  route: Route,
  base = "/",
): string {
  const prefix = base.endsWith("/") ? base.slice(0, -1) : base;
  const normalizedBase = base.length > 0 ? base : "/";

  const hasLegacyPath =
    parseLegacyPath(stripPrefix(location.pathname, prefix)).bank !== null;
  const pathname = hasLegacyPath ? normalizedBase : location.pathname || "/";

  const fragment = location.hash.startsWith("#")
    ? location.hash.slice(1)
    : location.hash;
  const hasLegacyHash =
    fragment.startsWith("/") &&
    parseLegacyPath(stripPrefix(fragment, prefix)).bank !== null;
  const hash = hasLegacyHash ? "" : location.hash;

  const search = formatRouteSearch(route, location.search);
  return `${pathname}${search}${hash}`;
}

/** 一条路由是不是「这一条」（`bank` + `mode` 都要一样）。 */
export function sameRoute(a: Route, b: Route): boolean {
  return a.bank === b.bank && a.mode === b.mode;
}

/**
 * 打开页面时该落在哪条路由上。
 *
 *   URL 里的题库还在          → 听 URL 的，子模式也照旧
 *   URL 里的题库不在了 / 没写 → 退回本地记着的 `activeBank`
 *   本地记着的也不在了        → 退到题库列表第一个
 *   一个题库都没有            → 无参数首页（空题库状态）
 *
 * 子模式跟着题库一起退：题库都换了一个，`mode=learn` 没有意义。
 */
export function resolveInitialRoute(params: {
  /** URL 上写着的路由 */
  route: Route;
  /** 磁盘上记着的当前题库（`general.activeBank`） */
  storedActive: string | null;
  /** 现在有哪些题库 */
  banks: readonly string[];
}): Route {
  const { route, storedActive, banks } = params;
  if (route.bank !== null && banks.includes(route.bank)) return route;

  const fallback =
    storedActive !== null && banks.includes(storedActive)
      ? storedActive
      : (banks[0] ?? null);
  return { bank: fallback, mode: "home" };
}
