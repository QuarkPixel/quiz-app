export const isMac =
  typeof navigator !== "undefined" && /mac/i.test(navigator.platform);

export const modKeyLabel = isMac ? "⌘" : "Ctrl";

export const shiftKeyLabel = isMac ? "⇧" : "Shift";

/** 把同按的多个键拼成单个 `<Kbd>` 的展示文本，如 `⌘ + O`、`⌘ + ⇧ + I`、`Ctrl + Shift + I`、`⌘ + Enter`。 */
export function formatKeyCombo(...keys: string[]): string {
  return keys.join(" + ");
}

/** 拼出带当前平台主修饰键（⌘ / Ctrl）的组合键文本。 */
export function formatModCombo(...keys: string[]): string {
  return formatKeyCombo(modKeyLabel, ...keys);
}

/** 把 `APP_SHORTCUTS` 里的 `kbd`（如 `"O"`、`"⇧I"`）格式化为当前平台的组合键文本。 */
export function formatAppShortcut(kbd: string): string {
  const keys = kbd
    .split("")
    .map((key) => (key === "⇧" ? shiftKeyLabel : key));
  return formatModCombo(...keys);
}
