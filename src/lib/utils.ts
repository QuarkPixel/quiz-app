import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export type WithElementRef<T, E = HTMLElement> = T & { ref?: E | null };

export type WithoutChild<T> = T extends { child?: unknown }
  ? Omit<T, "child">
  : T;

export type WithoutChildren<T> = T extends { children?: unknown }
  ? Omit<T, "children">
  : T;

export type WithoutChildrenOrChild<T> = WithoutChildren<WithoutChild<T>>;

/** 判断值是否为非数组的对象记录。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 将未知输入安全解析并钳位到 `[min, max]` 范围内的整数，非法时返回 `fallback`。 */
export function toBoundedInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const numberValue = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numberValue)) return fallback;

  const rounded = Math.round(numberValue);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

/** 将未知异常统一格式化为可读字符串。 */
export function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function matchMediaQuery(query: string): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(query).matches
  );
}

export const isCoarsePointer = matchMediaQuery("(pointer: coarse)");

/**
 * 用户是否开启了「减少动效」。过渡类动效（答案滑入、展开收起）应当跳过，
 * 只保留必要的信息变化。
 */
export const prefersReducedMotion = matchMediaQuery(
  "(prefers-reduced-motion: reduce)",
);
