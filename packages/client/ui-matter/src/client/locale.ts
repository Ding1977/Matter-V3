/**
 * Copy for the Matter views. The host locale service may replace these through
 * `ctx.locale.bind("matter.panel")`; the fallback keeps the views readable when
 * no locale service is present.
 *
 * Interpolation uses `{name}` placeholders. Every visible string passes through
 * `t()`; the dictionaries are the only place with Chinese and English text.
 *
 * @module @matter/ui-matter/client/locale
 */

/** Translate one dictionary key, interpolating `{name}` placeholders. */
export type Translate = (key: string, vars?: Readonly<Record<string, unknown>>) => string

export const zh: Readonly<Record<string, string>> = {
  panel: "Matter",
  intro: "管理工作区里的项目、工单与文档",
  tabsLabel: "Matter 导航",
  tab_projects: "项目",
  tab_issues: "工单",
  tab_docs: "文档",
  tab_deliverables: "交付物",
  tab_members: "成员",
  refresh: "刷新",
  createIssue: "新建工单",
  createIssueSoon: "新建工单将在后续阶段接入",
  viewLabel: "工单视图",
  viewList: "列表",
  viewBoard: "看板",
  countIssues: "{count} 条工单",
  loading: "正在加载…",
  loadFailed: "加载失败",
  retry: "重试",
  emptyIssuesTitle: "还没有工单",
  emptyIssuesBody: "新建的工单会出现在这里",
  sampleHint: "示例数据 · Host 未连接",
  issueDetailTitle: "工单详情",
  backToList: "返回列表",
  missingIssueId: "缺少工单标识",
  guideListTitle: "Matter",
  guideListDescription: "查看工作区的 Matter 工单；点开一行进入详情。",

  status_backlog: "待排期",
  status_todo: "待办",
  status_in_progress: "进行中",
  status_in_review: "评审中",
  status_done: "已完成",
  status_canceled: "已取消",
  status_duplicate: "重复",

  priority_p0: "紧急",
  priority_p1: "高",
  priority_p2: "中",
  priority_p3: "低",
  priority_none: "无",

  type_feature: "功能",
  type_bug: "缺陷",
  type_task: "任务",

  role_proposal: "提案",
  role_decision: "决策",
  role_spec: "规格",
  role_plan: "计划",
  role_report: "报告",
  role_reference: "参考",
  role_deliverable: "交付物",
  role_review: "评审",
  role_postmortem: "复盘",
  role_upgrade_guide: "升级指南",

  field_status: "状态",
  field_priority: "优先级",
  field_type: "类型",
  field_assignees: "负责人",
  field_due: "截止",
  field_project: "项目",
  field_milestone: "里程碑",
  unassigned: "未指派",
  noValue: "—",

  descriptionTitle: "描述",
  descriptionEmpty: "暂无描述",
  linksTitle: "交付物与关联文档",
  linksEmpty: "还没有关联文档",

  empty_projects_body: "项目页面将在后续阶段接入",
  empty_docs_body: "文档页面将在后续阶段接入",
  empty_deliverables_body: "交付物页面将在后续阶段接入",
  empty_members_body: "成员页面将在后续阶段接入",
}

export const en: Readonly<Record<string, string>> = {
  panel: "Matter",
  intro: "Projects, work items, and documents in this workspace",
  tabsLabel: "Matter navigation",
  tab_projects: "Projects",
  tab_issues: "Work items",
  tab_docs: "Documents",
  tab_deliverables: "Deliverables",
  tab_members: "Members",
  refresh: "Refresh",
  createIssue: "New work item",
  createIssueSoon: "Creating work items arrives in a later stage",
  viewLabel: "Work-item view",
  viewList: "List",
  viewBoard: "Board",
  countIssues: "{count} work items",
  loading: "Loading…",
  loadFailed: "Couldn’t load",
  retry: "Retry",
  emptyIssuesTitle: "No work items yet",
  emptyIssuesBody: "New work items will show up here",
  sampleHint: "Sample data · host not connected",
  issueDetailTitle: "Work item",
  backToList: "Back to list",
  missingIssueId: "Missing work-item id",
  guideListTitle: "Matter",
  guideListDescription: "Browse Matter work items in this workspace; open one for details.",

  status_backlog: "Backlog",
  status_todo: "To do",
  status_in_progress: "In progress",
  status_in_review: "In review",
  status_done: "Done",
  status_canceled: "Canceled",
  status_duplicate: "Duplicate",

  priority_p0: "Urgent",
  priority_p1: "High",
  priority_p2: "Medium",
  priority_p3: "Low",
  priority_none: "None",

  type_feature: "Feature",
  type_bug: "Bug",
  type_task: "Task",

  role_proposal: "Proposal",
  role_decision: "Decision",
  role_spec: "Spec",
  role_plan: "Plan",
  role_report: "Report",
  role_reference: "Reference",
  role_deliverable: "Deliverable",
  role_review: "Review",
  role_postmortem: "Postmortem",
  role_upgrade_guide: "Upgrade guide",

  field_status: "Status",
  field_priority: "Priority",
  field_type: "Type",
  field_assignees: "Assignees",
  field_due: "Due",
  field_project: "Project",
  field_milestone: "Milestone",
  unassigned: "Unassigned",
  noValue: "—",

  descriptionTitle: "Description",
  descriptionEmpty: "No description",
  linksTitle: "Deliverables and linked documents",
  linksEmpty: "No linked documents yet",

  empty_projects_body: "Projects arrive in a later stage",
  empty_docs_body: "Documents arrive in a later stage",
  empty_deliverables_body: "Deliverables arrive in a later stage",
  empty_members_body: "Members arrive in a later stage",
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
