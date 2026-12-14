/**
 * Built-in sample work items, shown only when no Remote gateway is available
 * (tests and a bare preview). The sample source is marked as such so the UI can
 * say the data is not from a Host.
 *
 * @module @matter/ui-matter/client/sample
 */

import type { IssueDetailDto, IssueDto, IssueLinkDto, MatterIssueSource } from "./contract/index.ts"

const WORKSPACE = "default"
const PROJECT = "PRJ-1"
const CREATED = 1_765_000_000_000

/** Build one sample work item. */
function issue(
  id: string,
  title: string,
  status: string,
  priority: string,
  issueType: string,
  md: string,
  extra: Partial<IssueDto> = {},
): IssueDto {
  return {
    id,
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    title,
    status,
    issueType,
    priority,
    areas: [],
    labels: [],
    md,
    rev: 1,
    contentRev: 1,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...extra,
  }
}

const SAMPLE_ISSUES: readonly IssueDto[] = [
  issue("ISS-21", "P3.5 工单列表接入右栏", "todo", "p1", "feature",
    "把工单列表注册成右栏页面类型，从右栏引导页进入；列表按状态分组，点开一行进入详情。"),
  issue("ISS-22", "会话标签条接 session_link", "todo", "p2", "task",
    "详情页的会话标签条按 `session_link` 切分。数据来自 P6，当前不渲染。"),
  issue("ISS-23", "评论区复用官方消息几何", "todo", "p2", "task",
    "评论区沿用官方 `UserMessageBubble` 的圆角、内边距与字号，左对齐、作者在上。"),
  issue("ISS-18", "工单看板按状态分栏", "in_progress", "p1", "feature",
    "## 目标\n看板把工单按状态分栏展示：列头是状态名与计数，卡片复用列表行的 leading / title / trailing 插槽，不另造卡片几何。窄屏收成单列纵向堆叠。\n\n## 验收\n- 三列及以上可横向滚动\n- 卡片点开进入详情\n- 窄栏不挤压卡片文字",
    { dueDate: "2026-12-18" }),
  issue("ISS-19", "文档树移动与重命名", "in_progress", "p2", "feature",
    "文档节点支持移动与重命名，移动时同事务重算整棵子树的稳定路径。"),
  issue("ISS-11", "客户端数据层缓存与失效", "done", "p1", "feature",
    "查询缓存按 `(资源, 参数)` 为键，事件到达按实体键失效。"),
  issue("ISS-9", "列表与详情模板落地", "done", "p1", "feature",
    "列表模板与详情模板各自拥有几何；业务变体只填插槽，不复制样式。"),
  issue("ISS-6", "客户端 bundle 构建", "done", "p2", "task",
    "`tsc -b` 出声明，esbuild 出浏览器 bundle，形状对齐官方模块加载器。"),
  issue("ISS-4", "Host 入口与 profile 装配", "done", "p1", "task",
    "三个控制器与存储 provider 通过 `lib/host.js` 挂进隔离 profile。"),
]

const ASSIGNEES: Readonly<Record<string, readonly string[]>> = {
  "ISS-18": ["我", "小帮手"],
  "ISS-19": ["我"],
  "ISS-21": ["我"],
  "ISS-22": ["小帮手"],
  "ISS-23": ["我"],
}

const LINKS: Readonly<Record<string, readonly IssueLinkDto[]>> = {
  "ISS-18": [
    { documentId: "DOC-3", role: "deliverable" },
    { documentId: "DOC-5", role: "decision" },
  ],
  "ISS-9": [{ documentId: "DOC-7", role: "spec" }],
  "ISS-11": [{ documentId: "DOC-8", role: "plan" }],
}

/** Details keyed by issue id; unknown ids reject like a missing Host record. */
const SAMPLE_DETAILS = new Map<string, IssueDetailDto>(SAMPLE_ISSUES.map((entry) => [
  entry.id,
  { issue: entry, assignees: ASSIGNEES[entry.id] ?? [], links: LINKS[entry.id] ?? [] },
]))

const SAMPLE_PROJECTS = [{ id: PROJECT, title: "Matter V3" }] as const

const SAMPLE_DOCUMENTS = [
  { id: "DOC-3", title: "工单看板与列表" },
  { id: "DOC-5", title: "视图与筛选取舍" },
  { id: "DOC-7", title: "工单工作台设计" },
  { id: "DOC-8", title: "客户端数据计划" },
] as const

/**
 * Create the sample source. Its results are static and safe to share.
 * @returns a source backed by the built-in sample items.
 */
export function createSampleIssueSource(): MatterIssueSource {
  return {
    list: () => Promise.resolve(SAMPLE_ISSUES),
    get: (issueId) => {
      const detail = SAMPLE_DETAILS.get(issueId)
      return detail === undefined
        ? Promise.reject(new Error(`sample source has no issue ${issueId}`))
        : Promise.resolve(detail)
    },
    projects: () => Promise.resolve(SAMPLE_PROJECTS),
    documents: () => Promise.resolve(SAMPLE_DOCUMENTS),
  }
}
