#!/usr/bin/env node
/**
 * 扫描 `src/` 中可被 Tailwind v4 改写为规范写法的类名（对齐 Zed 的
 * tailwindcss-language-server `suggestCanonicalClasses` 提示）。
 *
 * 直接复用已安装的 `tailwindcss` 设计系统引擎 `canonicalizeCandidates`，
 * 不引入额外依赖。
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { __unstable__loadDesignSystem } from "tailwindcss";

/**
 * @param {string} id
 * @param {string} base
 */
async function loadStylesheet(id, base) {
  const resolved =
    id === "tailwindcss"
      ? resolve("node_modules/tailwindcss/index.css")
      : id === "tw-animate-css"
        ? resolve("node_modules/tw-animate-css/dist/tw-animate.css")
        : resolve(base, id);
  return {
    path: resolved,
    base: dirname(resolved),
    content: readFileSync(resolved, "utf8"),
  };
}

/**
 * @param {string} dir
 * @param {string[]} out
 */
function collectFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(fullPath, out);
    } else if (/\.(svelte|ts)$/.test(entry.name)) {
      out.push(fullPath);
    }
  }
  return out;
}

const css = readFileSync("src/app.css", "utf8");
const ds = await __unstable__loadDesignSystem(css, {
  base: resolve("src"),
  loadStylesheet,
});

const files = collectFiles("src");
const stringRe = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'/g;
const tokenRe = /^[!a-zA-Z0-9_:/[\]().\-=%@&>*+~,]+$/;
const seen = new Set();
/** @type {Array<{ file: string; line: number; from: string; to: string }>} */
const issues = [];

for (const file of files) {
  const content = readFileSync(file, "utf8");
  let match;
  stringRe.lastIndex = 0;
  while ((match = stringRe.exec(content)) !== null) {
    const str = match[1] ?? match[2];
    if (!str || str.includes("://") || /[\u4e00-\u9fa5]/.test(str)) continue;
    if (!str.includes("-") && !str.includes(":")) continue;
    if (
      /[;{}]/.test(str) ||
      str.startsWith("./") ||
      str.startsWith("../") ||
      str.startsWith("@/") ||
      str.startsWith("$lib/")
    ) {
      continue;
    }

    const line = content.slice(0, match.index).split("\n").length;
    for (const token of str.split(/\s+/)) {
      if (!token || token.length < 3 || !tokenRe.test(token)) continue;
      if (token.startsWith("data-[") && token.endsWith("]")) continue;
      if (/^[a-zA-Z0-9_-]+$/.test(token) && !token.includes("-")) continue;

      const [canonical] = ds.canonicalizeCandidates([token]);
      if (canonical && canonical !== token) {
        const key = `${file}:${line}:${token}:${canonical}`;
        if (!seen.has(key)) {
          seen.add(key);
          issues.push({ file, line, from: token, to: canonical });
        }
      }
    }
  }
}

if (issues.length > 0) {
  console.error(`Found ${issues.length} non-canonical Tailwind class(es):`);
  for (const issue of issues) {
    console.error(
      `  ${issue.file}:${issue.line}  ${issue.from} -> ${issue.to}`,
    );
  }
  process.exit(1);
}

console.log("Tailwind canonical class check passed.");
