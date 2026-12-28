/**
 * 「两个值一样吗」的**唯一**写法。
 *
 * 必须与键序无关：本地那份是内存对象、云端那份是解码出来的 JSON 文本，
 * 两者键序天然可能不同。以前有一处用 `JSON.stringify` 比，于是"其实一模一样"
 * 被判成"变了"——多写一次盘、多传一次分片，还会报成一次「合并进度」。
 */

import { canonicalJson } from "../hash";

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** 归一化为与 `canonicalJson` 等价的标量：undefined / null / NaN / ±Infinity 视为 null。 */
function isCanonicalNull(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "number" && !Number.isFinite(value))
  );
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (isCanonicalNull(a)) return isCanonicalNull(b);
  if (isCanonicalNull(b)) return false;

  const ta = typeof a;
  if (ta !== typeof b) return false;
  if (ta !== "object") return false;

  const objA = a as object;
  const objB = b as object;

  const aIsArray = Array.isArray(objA);
  if (aIsArray !== Array.isArray(objB)) return false;

  if (aIsArray) {
    const arrA = objA as unknown[];
    const arrB = objB as unknown[];
    if (arrA.length !== arrB.length) return false;
    for (let i = 0; i < arrA.length; i += 1) {
      if (!deepEqual(arrA[i], arrB[i])) return false;
    }
    return true;
  }

  if (!isPlainObject(objA) || !isPlainObject(objB)) {
    return canonicalJson(objA) === canonicalJson(objB);
  }

  const recA = objA as Record<string, unknown>;
  const recB = objB as Record<string, unknown>;
  // 与 canonicalJson / JSON.stringify 一致：对象上值为 undefined 的键视为不存在，
  // 且 `{ a: 1, b: undefined }` 与 `{ a: 1, b: null }` 不等价。
  const keysA = Object.keys(recA).filter((key) => recA[key] !== undefined);
  const keysB = Object.keys(recB).filter((key) => recB[key] !== undefined);
  if (keysA.length !== keysB.length) return false;

  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    if (
      !Object.prototype.hasOwnProperty.call(recB, key) ||
      recB[key] === undefined
    ) {
      return false;
    }
    if (!deepEqual(recA[key], recB[key])) return false;
  }
  return true;
}

export function same(a: unknown, b: unknown): boolean {
  return deepEqual(a, b);
}
