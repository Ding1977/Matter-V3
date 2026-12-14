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
  none: "这条工单不存在",
  backToList: "返回列表",
  properties: "属性",
  propStatus: "状态",
  propPriority: "优先级",
  propAssignee: "指派给",
  propArea: "区域",
  propLabels: "标签",
  propCreated: "创建于",
  propUpdated: "更新于",
  sampleHint: "模板样例：数据源尚未接入",
  searchPlaceholder: "搜索编号或标题",
  filterAll: "全部",
  status_todo: "待办",
  status_in_progress: "进行中",
  status_done: "已完成",
  matchedCount: "{count} 条",
  densityNormal: "标准",
  densityCompact: "紧凑",
  priority_low: "低",
  priority_medium: "中",
  priority_high: "高",
  time_now: "刚刚",
  time_minutes: " 分钟前",
  time_hours: " 小时前",
  time_days: " 天前",
  time_months: " 个月前",
  time_years: " 年前",
  untitled: "未命名",
  more: "更多操作",
  selectAll: "全选",
}

export const en: Readonly<Record<string, string>> = {
  title: "Work items",
  guideTitle: "Work items",
  guideDescription: "Work items grouped by status; open one for details.",
  loading: "Loading…",
  empty: "No work items yet",
  error: "Failed to load",
  retry: "Retry",
  none: "This work item does not exist",
  backToList: "Back to list",
  properties: "Properties",
  propStatus: "Status",
  propPriority: "Priority",
  propAssignee: "Assignee",
  propArea: "Area",
  propLabels: "Labels",
  propCreated: "Created",
  propUpdated: "Updated",
  sampleHint: "Template sample: data source not wired yet",
  searchPlaceholder: "Search id or title",
  filterAll: "All",
  status_todo: "To do",
  status_in_progress: "In progress",
  status_done: "Done",
  matchedCount: "{count} items",
  densityNormal: "Normal",
  densityCompact: "Compact",
  priority_low: "Low",
  priority_medium: "Medium",
  priority_high: "High",
  time_now: "just now",
  time_minutes: "m ago",
  time_hours: "h ago",
  time_days: "d ago",
  time_months: "mo ago",
  time_years: "y ago",
  untitled: "Untitled",
  more: "More actions",
  selectAll: "Select all",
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
