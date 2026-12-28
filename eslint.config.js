import tsParser from "@typescript-eslint/parser";
import betterTailwindcss from "eslint-plugin-better-tailwindcss";
import { getDefaultAttributes } from "eslint-plugin-better-tailwindcss/defaults";
import svelteParser from "svelte-eslint-parser";

const tailwindRules = {
  "better-tailwindcss/enforce-canonical-classes": [
    "error",
    { rootFontSize: 16 },
  ],
  "better-tailwindcss/no-duplicate-classes": "error",
  "better-tailwindcss/no-unnecessary-whitespace": "error",
  "better-tailwindcss/no-conflicting-classes": "error",
};

const architectureRules = {
  "no-restricted-imports": [
    "error",
    {
      paths: [
        {
          name: "@tabler/icons-svelte",
          message:
            "请使用深路径导入（如 @tabler/icons-svelte/icons/check），避免 barrel import 拖慢构建与类型检查。",
        },
        {
          name: "uisfx",
          message:
            "业务代码禁止直接导入 uisfx，请通过 appSound.play(...) 统一发声（仅 src/sound/*.ts 例外）。",
        },
      ],
    },
  ],
};

/** @type {import("eslint").Linter.Config[]} */
export default [
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "test-results/**",
      "playwright-report/**",
    ],
  },
  // 覆盖仓内所有 TS/JS/Svelte 文件，避免编辑器 ESLint LSP 对 tests/e2e/scripts 报 "File ignored" 警告
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
    },
  },
  {
    files: ["**/*.{ts,mts,cts}"],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: "latest",
      sourceType: "module",
    },
  },
  {
    files: ["**/*.svelte"],
    languageOptions: {
      parser: svelteParser,
      parserOptions: {
        parser: tsParser,
        extraFileExtensions: [".svelte"],
      },
    },
  },
  {
    files: ["src/**/*.ts"],
    plugins: {
      "better-tailwindcss": betterTailwindcss,
    },
    settings: {
      "better-tailwindcss": {
        entryPoint: "src/app.css",
      },
    },
    rules: {
      ...tailwindRules,
      ...architectureRules,
    },
  },
  {
    files: ["src/**/*.svelte"],
    plugins: {
      "better-tailwindcss": betterTailwindcss,
    },
    settings: {
      "better-tailwindcss": {
        entryPoint: "src/app.css",
        attributes: [...getDefaultAttributes(), ".+Class$"],
      },
    },
    rules: {
      ...tailwindRules,
      ...architectureRules,
    },
  },
  {
    files: ["src/sound/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@tabler/icons-svelte",
              message:
                "请使用深路径导入（如 @tabler/icons-svelte/icons/check），避免 barrel import 拖慢构建与类型检查。",
            },
          ],
        },
      ],
    },
  },
];
