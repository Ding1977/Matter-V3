/**
 * Appearance row copy. The Host locale service may replace these through
 * `ctx.locale.bind("settings.appearance")`.
 *
 * @module @matter/ui-appearance/client/locales
 */

/** Translation function shape used by the row. */
export type Translate = (key: string, vars?: Readonly<Record<string, string | number>>) => string

/** Simplified Chinese copy. */
export const zh: Readonly<Record<string, string>> = {
  title: "主题",
  description: "选择配色主题；DSH 默认配色保持不变",
  collectionDsh: "DSH",
  collectionOpencode: "OpenCode",
  search: "搜索主题",
  empty: "没有匹配的主题",
  unavailable: "该主题不可用",
  current: "当前主题",
  open: "选择主题",
}

/** English copy. */
export const en: Readonly<Record<string, string>> = {
  title: "Theme",
  description: "Choose a color theme; the DSH default palette stays unchanged",
  collectionDsh: "DSH",
  collectionOpencode: "OpenCode",
  search: "Search themes",
  empty: "No matching themes",
  unavailable: "Theme unavailable",
  current: "Current theme",
  open: "Choose a theme",
}

/** Fallback translator used when no locale service is mounted. */
export function createTranslator(dictionary: Readonly<Record<string, string>> = en): Translate {
  return (key, vars) => {
    const template = dictionary[key] ?? key
    if (vars === undefined) return template
    return template.replace(/\{(\w+)\}/gu, (_, name: string) => String(vars[name] ?? `{${name}}`))
  }
}
