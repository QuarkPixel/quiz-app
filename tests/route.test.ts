/**
 * 路由的纯函数部分：查询参数怎么解析、怎么生成、旧路径怎么兼容、打开页面时该落在哪。
 *
 * 这一层没有 DOM，所以「题库不存在怎么办」「mode 认不出来怎么办」「无关查询参数
 * 要不要保留」这些判断可以逐条钉死；`router.svelte.ts` 那一层只负责把它接到
 * `window` 和仓库上。
 */

import { describe, expect, it } from "vitest";

import {
  HOME_ROUTE,
  formatLocationUrl,
  formatRouteSearch,
  parseLocationRoute,
  parseRouteSearch,
  resolveInitialRoute,
  sameRoute,
} from "@/features/routing/route";

const HASH_A = "aaaabbbbccccdddd";
const HASH_B = "eeeeffff00001111";

describe("解析查询参数", () => {
  it("空查询串 = 还没选题库", () => {
    expect(parseRouteSearch("")).toEqual(HOME_ROUTE);
    expect(parseRouteSearch("?")).toEqual(HOME_ROUTE);
    expect(parseRouteSearch("?foo=bar")).toEqual(HOME_ROUTE);
  });

  it("bank = 题库首页", () => {
    expect(parseRouteSearch(`?bank=${HASH_A}`)).toEqual({
      bank: HASH_A,
      mode: "home",
    });
    expect(parseRouteSearch(`bank=${HASH_A}`)).toEqual({
      bank: HASH_A,
      mode: "home",
    });
  });

  it("mode = 记忆模式的子模式", () => {
    expect(parseRouteSearch(`?bank=${HASH_A}&mode=learn`)).toEqual({
      bank: HASH_A,
      mode: "learn",
    });
    expect(parseRouteSearch(`?bank=${HASH_A}&mode=review`)).toEqual({
      bank: HASH_A,
      mode: "review",
    });
  });

  it("认不出来的参数值按首页或空路由处理，不报错", () => {
    expect(parseRouteSearch(`?bank=${HASH_A}&mode=typo`)).toEqual({
      bank: HASH_A,
      mode: "home",
    });
    expect(parseRouteSearch("?bank=not-a-hash&mode=learn")).toEqual(HOME_ROUTE);
    expect(parseRouteSearch("?mode=learn")).toEqual(HOME_ROUTE);
  });
});

describe("生成查询参数", () => {
  it("首页不带 mode，空路由不带 bank/mode", () => {
    expect(formatRouteSearch({ bank: HASH_A, mode: "home" })).toBe(
      `?bank=${HASH_A}`,
    );
    expect(formatRouteSearch({ bank: HASH_A, mode: "learn" })).toBe(
      `?bank=${HASH_A}&mode=learn`,
    );
    expect(formatRouteSearch({ bank: HASH_A, mode: "review" })).toBe(
      `?bank=${HASH_A}&mode=review`,
    );
    expect(formatRouteSearch(HOME_ROUTE)).toBe("");
  });

  it("保留与路由无关的其他查询参数", () => {
    expect(
      formatRouteSearch({ bank: HASH_A, mode: "learn" }, "?utm=test"),
    ).toBe(`?utm=test&bank=${HASH_A}&mode=learn`);
    expect(
      formatRouteSearch(
        { bank: HASH_A, mode: "home" },
        `?utm=test&bank=${HASH_B}&mode=review`,
      ),
    ).toBe(`?utm=test&bank=${HASH_A}`);
    expect(
      formatRouteSearch(HOME_ROUTE, `?utm=test&bank=${HASH_A}&mode=learn`),
    ).toBe("?utm=test");
  });

  it("生成再解析回到同一条路由", () => {
    for (const mode of ["home", "learn", "review"] as const) {
      expect(
        parseRouteSearch(formatRouteSearch({ bank: HASH_A, mode })),
      ).toEqual({
        bank: HASH_A,
        mode,
      });
    }
  });
});

describe("从浏览器地址里解析与规整", () => {
  it("查询参数优先（规范形状）", () => {
    expect(
      parseLocationRoute({
        pathname: "/",
        search: `?bank=${HASH_A}&mode=learn`,
        hash: "",
      }),
    ).toEqual({ bank: HASH_A, mode: "learn" });
  });

  it("兼容旧版路径式与 hash 式书签", () => {
    expect(
      parseLocationRoute({
        pathname: `/${HASH_A}/learn`,
        search: "",
        hash: "",
      }),
    ).toEqual({ bank: HASH_A, mode: "learn" });
    expect(
      parseLocationRoute({
        pathname: "/",
        search: "",
        hash: `#/${HASH_A}/review`,
      }),
    ).toEqual({ bank: HASH_A, mode: "review" });
    expect(
      parseLocationRoute(
        { pathname: `/quiz/${HASH_A}`, search: "", hash: "" },
        "/quiz/",
      ),
    ).toEqual({ bank: HASH_A, mode: "home" });
  });

  it("普通锚点与子路径前缀不当路由", () => {
    expect(
      parseLocationRoute({ pathname: "/", search: "", hash: "#top" }),
    ).toEqual(HOME_ROUTE);
    expect(
      parseLocationRoute({ pathname: "/quiz", search: "", hash: "" }, "/quiz/"),
    ).toEqual(HOME_ROUTE);
  });

  it("规整 URL 时正常 pathname 原样保留，旧版路径 / hash 才收回", () => {
    expect(
      formatLocationUrl(
        { pathname: "/quiz/index.html", search: "", hash: "#top" },
        { bank: HASH_A, mode: "learn" },
        "/quiz/",
      ),
    ).toBe(`/quiz/index.html?bank=${HASH_A}&mode=learn#top`);

    expect(
      formatLocationUrl(
        { pathname: `/${HASH_A}/learn`, search: "", hash: "" },
        { bank: HASH_A, mode: "learn" },
        "/",
      ),
    ).toBe(`/?bank=${HASH_A}&mode=learn`);

    expect(
      formatLocationUrl(
        { pathname: "/", search: "", hash: `#/${HASH_A}/review` },
        { bank: HASH_A, mode: "review" },
        "/",
      ),
    ).toBe(`/?bank=${HASH_A}&mode=review`);
  });
});

describe("打开页面时落在哪条路由", () => {
  const banks = [HASH_A, HASH_B];

  it("URL 里指名了题库：听 URL 的，子模式也照旧", () => {
    expect(
      resolveInitialRoute({
        route: { bank: HASH_B, mode: "review" },
        storedActive: HASH_A,
        banks,
      }),
    ).toEqual({ bank: HASH_B, mode: "review" });
  });

  it("没写参数（根路径）：退回本地记着的那个题库", () => {
    expect(
      resolveInitialRoute({ route: HOME_ROUTE, storedActive: HASH_B, banks }),
    ).toEqual({ bank: HASH_B, mode: "home" });
  });

  it("URL 里那个题库已经删了：退回本地记着的那个", () => {
    expect(
      resolveInitialRoute({
        route: { bank: "0123456789abcdef", mode: "learn" },
        storedActive: HASH_A,
        banks,
      }),
    ).toEqual({ bank: HASH_A, mode: "home" });
  });

  it("本地记着的那个也没了：退到列表第一个", () => {
    expect(
      resolveInitialRoute({
        route: HOME_ROUTE,
        storedActive: "0123456789abcdef",
        banks,
      }),
    ).toEqual({ bank: HASH_A, mode: "home" });
  });

  it("一个题库都没有：留在根路径（空题库首页）", () => {
    expect(
      resolveInitialRoute({ route: HOME_ROUTE, storedActive: null, banks: [] }),
    ).toEqual(HOME_ROUTE);
    expect(
      resolveInitialRoute({
        route: { bank: HASH_A, mode: "learn" },
        storedActive: HASH_A,
        banks: [],
      }),
    ).toEqual(HOME_ROUTE);
  });
});

describe("比较路由", () => {
  it("题库与子模式都要一样", () => {
    expect(
      sameRoute({ bank: HASH_A, mode: "home" }, { bank: HASH_A, mode: "home" }),
    ).toBe(true);
    expect(
      sameRoute(
        { bank: HASH_A, mode: "home" },
        { bank: HASH_A, mode: "learn" },
      ),
    ).toBe(false);
    expect(sameRoute(HOME_ROUTE, { bank: HASH_A, mode: "home" })).toBe(false);
  });
});
