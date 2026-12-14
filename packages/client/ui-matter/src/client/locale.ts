/**
 * Copy for the Matter panel. The host locale service may replace these through
 * `ctx.locale.bind("matter.panel")`; the fallback keeps the panel readable when
 * no locale service is present.
 *
 * @module @matter/ui-matter/client/locale
 */

/** Translate one dictionary key, interpolating `{name}` placeholders. */
export type Translate = (key: string, vars?: Readonly<Record<string, unknown>>) => string

export const zh: Readonly<Record<string, string>> = {
  title: "工单",
  guideTitle: "工单",
  guideDescription: "按状态分组的工单列表，点开进入详情。",
  loading: "正在加载…",
  empty: "还没有工单",
  error: "加载失败",
  retry: "重试",
  sampleHint: "模板样例：数据源尚未接入",
}

export const en: Readonly<Record<string, string>> = {
  title: "Work items",
  guideTitle: "Work items",
  guideDescription: "Work items grouped by status; open one for details.",
  loading: "Loading…",
  empty: "No work items yet",
  error: "Failed to load",
  retry: "Retry",
  sampleHint: "Template sample: data source not wired yet",
}

/**
 * Replace `{name}` placeholders.
 * @param template - dictionary value.
 * @param vars - interpolation values.
 * @returns the rendered string.
 */
function interpolate(template: string, vars?: Readonly<Record<string, unknown>>): string {
  if (vars === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in vars ? String(vars[key]) : match)
}

/**
 * Build a translator over the Chinese fallback plus optional overrides.
 * @param overrides - locale dictionary from the active language.
 * @returns the translator.
 */
export function createTranslator(overrides?: Readonly<Record<string, string>>): Translate {
  const dictionary = { ...zh, ...overrides }
  return (key, vars) => interpolate(dictionary[key] ?? key, vars)
}
