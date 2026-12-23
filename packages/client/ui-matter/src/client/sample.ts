/**
 * Built-in sample work items, shown only when no Remote gateway is available
 * (tests and a bare preview). The sample source is marked as such so the UI can
 * say the data is not from a Host.
 *
 * @module @matter/ui-matter/client/sample
 */

import { exportMarkdown, parseBlockArray, type Block, type InlineNode } from "@matter/blocks"
import { DOCUMENT_LINK_ROLES, ISSUE_PROPERTY_TYPES, LABEL_COLORS } from "@matter/vocab"
import type { AddDocumentRelationRequest, CreateDocumentRequest, CreateIssuePropertyRequest, CreateLabelRequest, CreateProjectRequest, DeleteDocumentRequest, DeleteIssuePropertyRequest, DeleteLabelRequest, DocumentLinkSummaryDto, DocumentRelationDto, DocumentRelationsDto, RemoveDocumentRelationRequest, ResourceGrantDto, LabelDto, UpdateLabelRequest, DocumentDto, DocumentEditorDto, DocumentTreeNodeDto, GetIssueActivityRequest, IssueActivityItemDto, IssueActivityPageDto, IssueCustomValue, IssueDetailDto, IssueDto, IssueEditorDto, IssueLinkDto, IssuePropertyDto, LinkDocumentRequest, MatterIssueSource, ProjectProgressDto, ProjectDto, ProjectMilestoneDto, ProjectMilestoneEditorDto, ProjectUpdateDto, ProjectUpdateEditorDto, CreateMilestoneRequest, UpdateMilestoneRequest, UpdateMilestoneContentRequest, DeleteMilestoneRequest, ReorderMilestonesRequest, CreateProjectUpdateRequest, UpdateProjectUpdateRequest, DeleteProjectUpdateRequest, SessionLinkDto, SessionReviewDto, SessionTimelineDto, SetAssigneesRequest, SetStatusRequest, UpdateDocumentContentRequest, UpdateDocumentRequest, UpdateIssueContentRequest, UpdateIssueRequest, UpdateIssuePropertyRequest, UpdateProjectRequest, ProjectActivityPageDto, ProjectActivityItemDto, GetProjectActivityRequest, ListSavedViewsRequest, SavedViewDto, CreateSavedViewRequest, UpdateSavedViewRequest, DeleteSavedViewRequest, ReorderSavedViewsRequest, ProjectTrashRequest, AddProjectLinkRequest, ProjectExternalLinkDto } from "./contract/index.ts"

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

/** Plain inline nodes for one text run. */
function inlineText(text: string): InlineNode[] {
  return text === "" ? [] : [{ type: "text", text }]
}

/** Coarse host blocks for a sample Markdown body (headings, bullet lists, paragraphs). */
function sampleBlocksFromMd(issueId: string, md: string): Block[] {
  const blocks: Block[] = []
  let paragraph: string[] = []
  let list: string[] = []
  let seq = 0
  const nextId = (): string => {
    seq += 1
    return `${issueId.toLowerCase()}-b${String(seq)}`
  }
  const clean = (text: string): string => text.replace(/`/g, "")
  const flushParagraph = (): void => {
    if (paragraph.length === 0) return
    blocks.push({ id: nextId(), rev: 1, type: "paragraph", inline: inlineText(clean(paragraph.join(" "))) })
    paragraph = []
  }
  const flushList = (): void => {
    if (list.length === 0) return
    blocks.push({ id: nextId(), rev: 1, type: "bulletList", items: list.map((item) => inlineText(clean(item))) })
    list = []
  }
  for (const rawLine of md.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trim()
    if (line === "") {
      flushParagraph()
      flushList()
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading !== null) {
      flushParagraph()
      flushList()
      blocks.push({ id: nextId(), rev: 1, type: "heading", level: heading[1]?.length ?? 2, inline: inlineText(clean(heading[2] ?? "")) })
      continue
    }
    const bullet = /^[-*]\s+(.*)$/.exec(line)
    if (bullet !== null) {
      flushParagraph()
      list.push(bullet[1] ?? "")
      continue
    }
    flushList()
    paragraph.push(line)
  }
  flushParagraph()
  flushList()
  return blocks
}

/** Demo session links, review entries and timeline snapshots for the sample source. */
const SESSIONS: Readonly<Record<string, readonly SessionLinkDto[]>> = {
  "ISS-21": [{ sessionId: "sess-21", role: "primary", title: "右栏工单列表接入" }],
  "ISS-18": [{ sessionId: "sess-18", role: "primary", title: "工单看板按状态分栏" }],
}

const REVIEWS: Readonly<Record<string, readonly SessionReviewDto[]>> = {
  "sess-21": [
    {
      address: "dsh-resource://changes-review/session/sess-21/42/3",
      title: "Turn 3 · 列表页与新建弹层",
      files: 6,
      additions: 268,
      deletions: 34,
    },
  ],
  "sess-18": [
    {
      address: "dsh-resource://changes-review/session/sess-18/18/2",
      title: "Turn 2 · 看板分组与窄栏布局",
      files: 4,
      additions: 146,
      deletions: 21,
    },
  ],
}

const TIMELINES: Readonly<Record<string, SessionTimelineDto>> = {
  "sess-21": {
    updatedAt: 1_765_000_000_000,
    tasks: [
      { id: "t1", title: "列表页样式与工具栏", status: "done" },
      { id: "t2", title: "新建弹层与创建链路", status: "done" },
      { id: "t3", title: "详情容器与显示控制器", status: "active", note: "标签 / 分组 / 分栏" },
    ],
  },
  "sess-18": {
    updatedAt: 1_765_000_000_000,
    tasks: [
      { id: "t1", title: "看板分组数据", status: "done" },
      { id: "t2", title: "卡片复用列表行插槽", status: "done" },
      {
        id: "t3",
        title: "窄栏自适应",
        status: "blocked",
        note: "等待容器宽度断点确认",
        children: [{ id: "t3a", title: "列宽与折行", status: "pending" }],
      },
    ],
  },
}

/** Details keyed by issue id; unknown ids reject like a missing Host record. */
/**
 * Create the sample source. Its results are static and safe to share.
 * @returns a source backed by the built-in sample items.
 */
const SAMPLE_PROJECTS: readonly ProjectDto[] = [
  {
    id: PROJECT,
    workspaceId: WORKSPACE,
    key: "MATTER",
    title: "Matter 客户端 v2",
    summary: "打通工单、项目与文档的桌面协作主链路",
    icon: "🚀",
    color: "blue",
    status: "active",
    priority: "p1",
    leadId: "我",
    labels: ["客户端"],
    memberIds: ["我"],
    overviewDocumentId: "DOC-3",
    startDate: "2026-12-01",
    startResolution: "day",
    targetDate: "2027-01-15",
    targetResolution: "day",
    rev: 1,
    createdAt: CREATED,
    updatedAt: CREATED,
  },
  {
    id: "PRJ-2",
    workspaceId: WORKSPACE,
    key: "DOCS",
    title: "文档与知识库接入",
    status: "planned",
    priority: "p2",
    rev: 1,
    createdAt: CREATED + 1000,
    updatedAt: CREATED + 1000,
  },
]

/** Build one sample document node. */
function document(
  id: string,
  title: string,
  kind: "folder" | "doc",
  source: "matter" | "repo",
  extra: Partial<DocumentDto> = {},
): DocumentDto {
  const base: DocumentDto = {
    id,
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    kind,
    source,
    path: "/" + id,
    title,
    status: "proposed",
    visibility: "workspace",
    createdBy: "USR-1",
    authorName: "林默",
    rev: 1,
    contentRev: 1,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...extra,
  }
  return kind === "folder" ? { ...base, md: undefined } : base
}

/** Nested sample documents; paths are materialized on creation. */
const SAMPLE_DOCUMENTS: readonly DocumentDto[] = [
  document("DOC-1", "产品设计", "folder", "matter", { projectId: undefined }),
  document("DOC-2", "客户端", "folder", "matter", { parentId: "DOC-1", path: "/DOC-1/DOC-2", projectId: undefined }),
  document("DOC-3", "Matter 右栏交互规格", "doc", "matter", {
    parentId: "DOC-2", path: "/DOC-1/DOC-2/DOC-3", projectId: PROJECT,
    md: "## 右栏\nMatter 作为右栏页面类型挂载，列表、详情与显示配置都在右栏内完成。\n\n- 列表支持搜索、筛选与保存视图\n- 详情支持属性胶囊、斜杠命令与块编辑器\n- 窄栏保持单列可读",
  }),
  document("DOC-4", "决策记录", "folder", "matter", { projectId: undefined }),
  document("DOC-5", "ADR：右栏优先于主面板", "doc", "matter", {
    parentId: "DOC-4", path: "/DOC-4/DOC-5", projectId: undefined,
    md: "## 背景\n宿主已经提供右栏，Matter 不再另起主面板。\n\n## 决定\n注册右栏页面类型 \"matter\"，通过引导页进入。",
  }),
  document("DOC-6", "架构笔记", "folder", "repo", { projectId: undefined, repoId: "matter", repoPath: ".agents/notes" }),
  document("DOC-7", "客户端 UI 总规划", "doc", "repo", {
    parentId: "DOC-6", path: "/DOC-6/DOC-7", projectId: undefined,
    repoId: "matter", repoPath: ".agents/notes/proposed/architecture/2026-12-14-client-ui-master-plan.md", lifecycle: "proposed",
    md: "## 分层\n视图只消费契约，不直接调用 Remote。\n\n## 数据源\n有网关时使用远程命名空间，没有网关时回退样例源。",
  }),
  document("DOC-8", "真机验证清单", "doc", "matter", {
    path: "/DOC-8",
    md: "## 检查项\n- 列表与看板\n- 详情属性与正文\n- 项目与文档创建\n- 关联文档添加与移除",
  }),
  document("DOC-9", "发布检查清单", "doc", "matter", {
    md: "## 发布前\n- 构建客户端 bundle\n- 跑完整单测与静态检查\n- 在真实宿主里检查控制台",
  }),
]

/** Rebuild the nested tree from the flat sample list, preserving input order. */
function sampleDocumentTree(all: readonly DocumentDto[]): readonly DocumentTreeNodeDto[] {
  return all.map(entry => ({ document: entry, children: [] }))
}

/** Normalize sample user labels: trim, reject blanks, dedupe, preserve order. */
function normalizeSampleLabels(raw: readonly string[] | undefined): readonly string[] {
  if (raw === undefined) return []
  const out: string[] = []
  for (const entry of raw) {
    const value = entry.trim()
    if (value === "") throw new Error("document/invalid: document label must not be blank")
    if (!out.includes(value)) out.push(value)
  }
  return out
}

/** Markdown used for a sample document's block projection. */
function sampleDocumentBlocks(documentId: string, md: string): Block[] {
  return sampleBlocksFromMd(documentId.toLowerCase(), md)
}

/** Copy one issue with a replaced custom-field map (an empty map removes the field). */
function withCustomFields(issue: IssueDto, customFields: Readonly<Record<string, IssueCustomValue>> | undefined): IssueDto {
  const { customFields: _previous, ...rest } = issue
  return { ...rest, ...(customFields === undefined || Object.keys(customFields).length === 0 ? {} : { customFields }) }
}

/** Validate one sample custom value against its property definition. */
function validateSampleCustomValue(property: IssuePropertyDto, raw: IssueCustomValue): IssueCustomValue {
  switch (property.type) {
    case "text":
      if (typeof raw !== "string") throw new Error(`property ${property.name} expects text`)
      return raw
    case "number":
      if (typeof raw !== "number" || !Number.isFinite(raw)) throw new Error(`property ${property.name} expects a number`)
      return raw
    case "date":
      if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(raw)) throw new Error(`property ${property.name} expects a YYYY-MM-DD date`)
      return raw
    case "select":
      if (typeof raw !== "string" || !property.options.includes(raw)) throw new Error(`property ${property.name} expects one of its options`)
      return raw
    case "multi": {
      if (!Array.isArray(raw) || raw.some(entry => typeof entry !== "string" || !property.options.includes(entry))) {
        throw new Error(`property ${property.name} expects option labels`)
      }
      return [...new Set(raw)]
    }
    case "checkbox":
      if (typeof raw !== "boolean") throw new Error(`property ${property.name} expects a boolean`)
      return raw
    case "url":
      if (typeof raw !== "string") throw new Error(`property ${property.name} expects a URL string`)
      return raw
    case "person":
      if (typeof raw !== "string") throw new Error(`property ${property.name} expects a person string`)
      return raw
    case "relation":
      if (typeof raw !== "string") throw new Error(`property ${property.name} expects a relation id`)
      return raw
    default:
      throw new Error(`unknown property type ${String(property.type)}`)
  }
}

export function createSampleIssueSource(): MatterIssueSource {
  const projects: ProjectDto[] = SAMPLE_PROJECTS.map((entry) => ({ ...entry }))
  const documents: DocumentDto[] = SAMPLE_DOCUMENTS.map((entry) => ({ ...entry }))
  const documentBlocks = new Map<string, readonly Block[]>(documents.filter(entry => entry.kind === "doc").map(entry => [entry.id, sampleDocumentBlocks(entry.id, entry.md ?? "")]))
  const projectRequests = new Map<string, ProjectDto>()
  const documentRequests = new Map<string, DocumentDto>()
  const documentRelations: DocumentRelationDto[] = []
  const resourceGrants: ResourceGrantDto[] = []
  let nextRelationId = 1
  const issueProperties: IssuePropertyDto[] = []
  let nextPropertyPosition = 0
  const customLabels: LabelDto[] = [
    { id: "LBL-1", name: "客户端", color: "blue", archived: false, createdAt: CREATED, updatedAt: CREATED },
    { id: "LBL-2", name: "模板", color: "purple", archived: false, createdAt: CREATED, updatedAt: CREATED },
    { id: "LBL-3", name: "P3.5", color: "gray", archived: false, createdAt: CREATED, updatedAt: CREATED },
  ]
  let nextLabelPosition = customLabels.length
  const nextProjectId = (): string => {
    const highest = projects.reduce((max, entry) => {
      const match = /^PRJ-(\d+)$/.exec(entry.id)
      return match === null ? max : Math.max(max, Number(match[1]))
    }, 0)
    return `PRJ-${String(highest + 1)}`
  }
  const nextDocumentId = (): string => {
    const highest = documents.reduce((max, entry) => {
      const match = /^DOC-(\d+)$/.exec(entry.id)
      return match === null ? max : Math.max(max, Number(match[1]))
    }, 0)
    return `DOC-${String(highest + 1)}`
  }
  const SAMPLE_ISSUE_MILESTONES: Readonly<Record<string, string>> = {
    "ISS-18": "MIL-1", "ISS-21": "MIL-1", "ISS-19": "MIL-1",
    "ISS-11": "MIL-2", "ISS-9": "MIL-2", "ISS-6": "MIL-2",
  }
  const issues: IssueDto[] = SAMPLE_ISSUES.map((entry) => ({
    ...entry,
    assignees: ASSIGNEES[entry.id] ?? [],
    ...(SAMPLE_ISSUE_MILESTONES[entry.id] === undefined ? {} : { milestoneId: SAMPLE_ISSUE_MILESTONES[entry.id] }),
  }))
  const details = new Map<string, IssueDetailDto>(issues.map((entry) => [
    entry.id,
    {
      issue: entry.id === "ISS-21"
        ? {
          ...entry,
          externalLinks: [{ provider: "github", kind: "pull_request", externalId: "128", url: "https://github.com/matter-project/matter/pull/128" }],
        }
        : entry,
      assignees: ASSIGNEES[entry.id] ?? [],
      links: LINKS[entry.id] ?? [],
    },
  ]))
  const blocksById = new Map<string, readonly Block[]>(issues.map((entry) => [
    entry.id,
    sampleBlocksFromMd(entry.id, entry.md ?? ""),
  ]))
  let activitySeq = 0
  const activities = new Map<string, IssueActivityItemDto[]>()
  const projectActivities = new Map<string, ProjectActivityItemDto[]>()
  const recordProjectActivity = (
    projectId: string,
    eventType: string,
    payload?: Readonly<Record<string, unknown>>,
    at: number = Date.now(),
    actorId = "owner",
  ): void => {
    activitySeq += 1
    const item: ProjectActivityItemDto = {
      id: `matter:activity:${String(activitySeq)}`,
      source: "matter",
      kind: "event",
      eventType,
      seq: activitySeq,
      actorId,
      at,
      ...(payload === undefined ? {} : { payloadJson: JSON.stringify(payload) }),
    }
    const list = projectActivities.get(projectId)
    if (list === undefined) projectActivities.set(projectId, [item])
    else list.push(item)
  }
  const savedViews: SavedViewDto[] = []
  const projectLinks = new Map<string, ProjectExternalLinkDto[]>()
  let savedViewSeq = 0
  let projectLinkSeq = 0
  const recordActivity = (
    issueId: string,
    eventType: string,
    payload?: Readonly<Record<string, unknown>>,
    at: number = Date.now(),
    actorId = "owner",
  ): void => {
    activitySeq += 1
    const item: IssueActivityItemDto = {
      id: `matter:activity:${String(activitySeq)}`,
      source: "matter",
      kind: "event",
      eventType,
      seq: activitySeq,
      actorId,
      at,
      ...(payload === undefined ? {} : { payloadJson: JSON.stringify(payload) }),
    }
    const list = activities.get(issueId)
    if (list === undefined) activities.set(issueId, [item])
    else list.push(item)
  }
  for (const entry of issues) {
    recordActivity(entry.id, "issue/created", { title: entry.title, status: "backlog", issueType: entry.issueType }, CREATED + activitySeq)
    if (entry.status !== "backlog") {
      recordActivity(entry.id, "issue/status", {
        fields: { status: { from: "backlog", to: entry.status === "done" ? "in_review" : entry.status } },
      }, CREATED + 100 + activitySeq)
      if (entry.status === "done") {
        recordActivity(entry.id, "issue/status", { fields: { status: { from: "in_review", to: "done" } } }, CREATED + 200 + activitySeq)
      }
    }
    if (entry.priority !== undefined && entry.priority !== "none") {
      recordActivity(entry.id, "issue/changed", { fields: { priority: entry.priority } }, CREATED + 50 + activitySeq)
    }
    for (const link of LINKS[entry.id] ?? []) {
      recordActivity(entry.id, "link/created", { documentId: link.documentId, role: link.role }, CREATED + 150 + activitySeq)
    }
  }
  const replaceIssue = (updated: IssueDto): void => {
    const index = issues.findIndex((entry) => entry.id === updated.id)
    if (index >= 0) issues[index] = updated
    const detail = details.get(updated.id)
    if (detail !== undefined) details.set(updated.id, { ...detail, issue: updated })
  }
  const progressFor = (projectId: string): ProjectProgressDto => {
    const progress: ProjectProgressDto = {
      total: 0, scope: 0, completed: 0, started: 0, unstarted: 0, excluded: 0, canceled: 0, duplicate: 0, progress: null,
    }
    let completed = 0
    let started = 0
    let unstarted = 0
    let canceled = 0
    let duplicate = 0
    let total = 0
    for (const issue of issues) {
      if (issue.projectId !== projectId) continue
      total += 1
      if (issue.status === "done") completed += 1
      else if (issue.status === "canceled") canceled += 1
      else if (issue.status === "duplicate") duplicate += 1
      else if (issue.status === "in_progress" || issue.status === "in_review") started += 1
      else unstarted += 1
    }
    const scope = completed + started + unstarted
    return {
      ...progress, total, scope, completed, started, unstarted, canceled, duplicate,
      excluded: canceled + duplicate, progress: scope > 0 ? completed / scope : null,
    }
  }
  const projectView = (entry: ProjectDto): ProjectDto => {
    const latest = updateRecords
      .filter(update => update.projectId === entry.id && update.deletedAt === undefined)
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))[0]
    return {
      ...entry,
      labels: entry.labels ?? [],
      memberIds: entry.memberIds ?? [],
      progress: progressFor(entry.id),
      ...(latest === undefined ? {} : { health: latest.health, healthUpdatedAt: latest.createdAt }),
    }
  }
  const milestoneBodies = new Map<string, readonly Block[]>([
    ["MIL-1", sampleBlocksFromMd("mil-1", "## 发布前检查\n- 核心流程通过验收\n- 文档与交付物已归档")],
    ["MIL-2", sampleBlocksFromMd("mil-2", "## 知识库接入\n- 仓库文档索引可用")],
  ])
  const milestoneRecords: ProjectMilestoneDto[] = [
    {
      id: "MIL-1", workspaceId: WORKSPACE, projectId: PROJECT, title: "Beta 发布",
      md: "## 发布前检查\n- 核心流程通过验收\n- 文档与交付物已归档",
      rev: 1, contentRev: 1, sortKey: "0000001000", targetDate: "2027-01-15",
      state: "open", progress: { total: 0, scope: 0, completed: 0, started: 0, unstarted: 0, excluded: 0, canceled: 0, duplicate: 0, progress: null },
      createdBy: "我", createdAt: CREATED, updatedAt: CREATED,
    },
    {
      id: "MIL-2", workspaceId: WORKSPACE, projectId: PROJECT, title: "知识库上线",
      md: "## 知识库接入\n- 仓库文档索引可用",
      rev: 1, contentRev: 1, sortKey: "0000002000", targetDate: "2026-12-01",
      state: "open", progress: { total: 0, scope: 0, completed: 0, started: 0, unstarted: 0, excluded: 0, canceled: 0, duplicate: 0, progress: null },
      createdBy: "我", createdAt: CREATED + 1000, updatedAt: CREATED + 1000,
    },
  ]
  const milestoneRequests = new Map<string, ProjectMilestoneDto>()
  const milestoneToday = (): string => new Date().toISOString().slice(0, 10)
  const milestoneProgressFor = (projectId: string, milestoneId: string): ProjectProgressDto => {
    let total = 0
    let completed = 0
    let started = 0
    let unstarted = 0
    let canceled = 0
    let duplicate = 0
    for (const issue of issues) {
      if (issue.projectId !== projectId || issue.milestoneId !== milestoneId) continue
      total += 1
      if (issue.status === "done") completed += 1
      else if (issue.status === "canceled") canceled += 1
      else if (issue.status === "duplicate") duplicate += 1
      else if (issue.status === "in_progress" || issue.status === "in_review") started += 1
      else unstarted += 1
    }
    const scope = completed + started + unstarted
    return {
      total, scope, completed, started, unstarted, excluded: canceled + duplicate, canceled, duplicate,
      progress: scope > 0 ? completed / scope : null,
    }
  }
  const milestoneView = (entry: ProjectMilestoneDto): ProjectMilestoneDto => {
    const progress = milestoneProgressFor(entry.projectId, entry.id)
    const state = progress.scope > 0 && progress.completed === progress.scope
      ? "done"
      : entry.targetDate !== undefined && entry.targetDate < milestoneToday()
        ? "overdue"
        : "open"
    return { ...entry, progress, state }
  }
  const nextMilestoneId = (): string => {
    const highest = milestoneRecords.reduce((max, entry) => {
      const match = /^MIL-(\d+)$/.exec(entry.id)
      return match === null ? max : Math.max(max, Number(match[1]))
    }, 0)
    return `MIL-${String(highest + 1)}`
  }
  const updateRecords: Array<ProjectUpdateDto & { readonly deletedAt?: number }> = []
  const updateBodies = new Map<string, readonly Block[]>()
  const updateRequests = new Map<string, ProjectUpdateDto>()
  const nextUpdateId = (): string => {
    const highest = updateRecords.reduce((max, entry) => {
      const match = /^PUP-(\d+)$/.exec(entry.id)
      return match === null ? max : Math.max(max, Number(match[1]))
    }, 0)
    return `PUP-${String(highest + 1)}`
  }
  const countsFrom = (progress: ProjectProgressDto): ProjectUpdateDto["snapshot"]["counts"] => ({
    total: progress.total, scope: progress.scope, completed: progress.completed, started: progress.started,
    unstarted: progress.unstarted, excluded: progress.excluded, canceled: progress.canceled, duplicate: progress.duplicate,
  })
  const updateSnapshot = (projectId: string, now: number): ProjectUpdateDto["snapshot"] => {
    const project = projects.find(entry => entry.id === projectId)
    const progress = progressFor(projectId)
    const milestones = milestoneRecords.filter(entry => entry.projectId === projectId).map((entry) => {
      const view = milestoneView(entry)
      return {
        id: entry.id, title: entry.title, state: view.state, progress: view.progress.progress,
        counts: countsFrom(view.progress),
        ...(entry.targetDate === undefined ? {} : { targetDate: entry.targetDate }),
      }
    })
    return {
      schema: 1,
      capturedAt: now,
      counts: countsFrom(progress),
      progress: progress.progress,
      milestones,
      plan: {
        status: project?.status ?? "planned",
        ...(project?.priority === undefined ? {} : { priority: project.priority }),
        ...(project?.targetDate === undefined ? {} : { targetDate: project.targetDate }),
        ...(project?.targetResolution === undefined ? {} : { targetResolution: project.targetResolution }),
        ...(project?.leadId === undefined ? {} : { leadId: project.leadId }),
      },
    }
  }
  const nextId = (): string => {
    const highest = issues.reduce((max, entry) => {
      const match = /^ISS-(\d+)$/.exec(entry.id)
      return match === null ? max : Math.max(max, Number(match[1]))
    }, 0)
    return `ISS-${String(highest + 1)}`
  }
  return {
    list: (options) => Promise.resolve(issues.filter(issue =>
      (options?.projectId === undefined || issue.projectId === options.projectId)
      && (options?.milestoneId === undefined || issue.milestoneId === options.milestoneId))),
    get: (issueId) => {
      const detail = details.get(issueId)
      return detail === undefined
        ? Promise.reject(new Error(`sample source has no issue ${issueId}`))
        : Promise.resolve(detail)
    },
    getIssueActivity: (request: GetIssueActivityRequest): Promise<IssueActivityPageDto> => {
      if (!details.has(request.issueId)) return Promise.reject(new Error(`sample source has no issue ${request.issueId}`))
      const all = activities.get(request.issueId) ?? []
      const filtered = request.beforeSeq === undefined ? all : all.filter(item => item.seq < request.beforeSeq!)
      const limit = Math.min(100, Math.max(1, Math.floor(request.limit ?? 20)))
      const page = filtered.slice(Math.max(0, filtered.length - limit))
      const oldest = page[0]
      return Promise.resolve({
        items: [...page].reverse(),
        ...(filtered.length > page.length && oldest !== undefined ? { nextBeforeSeq: oldest.seq } : {}),
      })
    },
    create: (request) => {
      if (request.title.trim() === "") return Promise.reject(new Error("sample source: title is required"))
      const now = Date.now()
      const created: IssueDto = {
        id: nextId(),
        workspaceId: WORKSPACE,
        ...(request.projectId === undefined ? {} : { projectId: request.projectId }),
        title: request.title,
        status: "todo",
        issueType: request.issueType,
        ...(request.kind === undefined ? {} : { kind: request.kind }),
        priority: request.priority ?? "none",
        areas: request.areas ?? [],
        labels: request.labels ?? [],
        ...(request.milestone === undefined ? {} : { milestone: request.milestone }),
        ...(request.milestoneId === undefined ? {} : { milestoneId: request.milestoneId }),
        ...(request.dueDate === undefined ? {} : { dueDate: request.dueDate }),
        ...(request.md === undefined ? {} : { md: request.md }),
        assignees: request.assignees ?? [],
        rev: 1,
        contentRev: 1,
        createdAt: now,
        updatedAt: now,
      }
      issues.push(created)
      details.set(created.id, { issue: created, assignees: request.assignees ?? [], links: [] })
      blocksById.set(created.id, sampleBlocksFromMd(created.id, created.md ?? ""))
      recordActivity(created.id, "issue/created", { title: created.title, status: created.status, issueType: created.issueType })
      return Promise.resolve(created)
    },
    getForEditor: (issueId): Promise<IssueEditorDto> => {
      const detail = details.get(issueId)
      if (detail === undefined) return Promise.reject(new Error(`sample source has no issue ${issueId}`))
      return Promise.resolve({
        id: issueId,
        md: detail.issue.md ?? "",
        blocksJson: JSON.stringify(blocksById.get(issueId) ?? []),
        contentRev: detail.issue.contentRev,
      })
    },
    updateContent: (request: UpdateIssueContentRequest): Promise<IssueDto> => {
      const detail = details.get(request.issueId)
      if (detail === undefined) return Promise.reject(new Error(`sample source has no issue ${request.issueId}`))
      if (detail.issue.contentRev !== request.baseContentRev) {
        return Promise.reject(new Error("issue/conflict: stale contentRevision"))
      }
      if ((request.md === undefined) === (request.blocksJson === undefined)) {
        return Promise.reject(new Error("one content channel is required"))
      }
      let blocks: readonly Block[]
      let md: string
      if (request.blocksJson !== undefined) {
        try {
          blocks = parseBlockArray(JSON.parse(request.blocksJson))
        } catch (error: unknown) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)))
        }
        md = exportMarkdown(blocks)
      } else {
        md = request.md ?? ""
        blocks = sampleBlocksFromMd(request.issueId, md)
      }
      blocksById.set(request.issueId, blocks)
      const updated: IssueDto = {
        ...detail.issue,
        md,
        contentRev: detail.issue.contentRev + 1,
        updatedAt: Date.now(),
      }
      replaceIssue(updated)
      recordActivity(updated.id, "issue/content", { contentRev: updated.contentRev })
      return Promise.resolve(updated)
    },
    updateIssue: (request: UpdateIssueRequest): Promise<IssueDto> => {
      const detail = details.get(request.issueId)
      if (detail === undefined) return Promise.reject(new Error(`sample source has no issue ${request.issueId}`))
      if (detail.issue.rev !== request.baseRev) return Promise.reject(new Error("issue/conflict: stale revision"))
      const issue = detail.issue
      const patch = request.patch
      const nextProjectId = patch.projectId === undefined ? issue.projectId : patch.projectId ?? undefined
      const nextMilestoneId = patch.milestoneId === undefined
        ? nextProjectId === issue.projectId ? issue.milestoneId : undefined
        : patch.milestoneId ?? undefined
      if (nextMilestoneId !== undefined) {
        const target = milestoneRecords.find(entry => entry.id === nextMilestoneId)
        if (target === undefined || target.projectId !== nextProjectId) return Promise.reject(new Error("milestone does not belong to the issue project"))
      }
      let nextCustomFields = issue.customFields === undefined ? undefined : { ...issue.customFields }
      if (patch.customFields !== undefined) {
        const merged: Record<string, IssueCustomValue> = { ...(nextCustomFields ?? {}) }
        for (const [propertyId, raw] of Object.entries(patch.customFields)) {
          const property = issueProperties.find(entry => entry.id === propertyId)
          if (property === undefined) return Promise.reject(new Error(`unknown issue property ${propertyId}`))
          if (raw === null) {
            delete merged[propertyId]
            continue
          }
          try {
            merged[propertyId] = validateSampleCustomValue(property, raw)
          } catch (error: unknown) {
            return Promise.reject(error instanceof Error ? error : new Error(String(error)))
          }
        }
        nextCustomFields = Object.keys(merged).length === 0 ? undefined : merged
      }
      const updated: IssueDto = {
        ...withCustomFields(issue, nextCustomFields),
        rev: issue.rev + 1,
        updatedAt: Date.now(),
        ...(nextMilestoneId === undefined ? { milestoneId: undefined } : { milestoneId: nextMilestoneId }),
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.issueType === undefined ? {} : { issueType: patch.issueType }),
        ...(patch.kind === undefined ? {} : { kind: patch.kind ?? undefined }),
        ...(patch.priority === undefined ? {} : { priority: patch.priority ?? undefined }),
        ...(patch.areas === undefined ? {} : { areas: patch.areas }),
        ...(patch.labels === undefined ? {} : { labels: patch.labels }),
        ...(patch.milestone === undefined ? {} : { milestone: patch.milestone ?? undefined }),
        ...(patch.milestoneId === undefined && nextProjectId === issue.projectId ? {} : {}),
        ...(patch.startDate === undefined ? {} : { startDate: patch.startDate ?? undefined }),
        ...(patch.dueDate === undefined ? {} : { dueDate: patch.dueDate ?? undefined }),
        ...(patch.projectId === undefined ? {} : { projectId: patch.projectId ?? undefined }),
        ...(patch.parentId === undefined ? {} : { parentId: patch.parentId ?? undefined }),
      }
      replaceIssue(updated)
      recordActivity(updated.id, "issue/changed", { fields: patch })
      return Promise.resolve(updated)
    },
    setStatus: (request: SetStatusRequest): Promise<IssueDto> => {
      const detail = details.get(request.issueId)
      if (detail === undefined) return Promise.reject(new Error(`sample source has no issue ${request.issueId}`))
      if (detail.issue.rev !== request.baseRev) return Promise.reject(new Error("issue/conflict: stale revision"))
      const updated: IssueDto = {
        ...detail.issue,
        status: request.status,
        rev: detail.issue.rev + 1,
        updatedAt: Date.now(),
        ...(request.noDeliverableReason === undefined ? {} : { noDeliverableReason: request.noDeliverableReason }),
      }
      replaceIssue(updated)
      recordActivity(updated.id, "issue/status", {
        fields: { status: { from: detail.issue.status, to: request.status } },
      })
      return Promise.resolve(updated)
    },
    setAssignees: (request: SetAssigneesRequest): Promise<readonly string[]> => {
      const detail = details.get(request.issueId)
      if (detail === undefined) return Promise.reject(new Error(`sample source has no issue ${request.issueId}`))
      const memberIds = [...new Set(request.memberIds)]
      const updated: IssueDto = { ...detail.issue, rev: detail.issue.rev + 1, updatedAt: Date.now(), assignees: memberIds }
      replaceIssue(updated)
      details.set(updated.id, { ...detail, issue: updated, assignees: memberIds })
      recordActivity(updated.id, "issue/assigned", { assignees: memberIds })
      return Promise.resolve(memberIds)
    },
    trashIssue: (issueId: string): Promise<IssueDto> => {
      const detail = details.get(issueId)
      if (detail === undefined) return Promise.reject(new Error(`sample source has no issue ${issueId}`))
      if (detail.issue.deletedAt !== undefined) return Promise.resolve(detail.issue)
      const now = Date.now()
      const updated: IssueDto = { ...detail.issue, deletedAt: now, rev: detail.issue.rev + 1, updatedAt: now }
      replaceIssue(updated)
      details.set(issueId, { ...detail, issue: updated })
      recordActivity(issueId, "issue/trashed", {})
      return Promise.resolve(updated)
    },
    restoreIssue: (issueId: string): Promise<IssueDto> => {
      const detail = details.get(issueId)
      if (detail === undefined) return Promise.reject(new Error(`sample source has no issue ${issueId}`))
      if (detail.issue.deletedAt === undefined) return Promise.reject(new Error(`issue ${issueId} is not in the trash`))
      const { deletedAt: _deletedAt, ...rest } = detail.issue
      const now = Date.now()
      const updated: IssueDto = { ...rest, rev: detail.issue.rev + 1, updatedAt: now }
      replaceIssue(updated)
      details.set(issueId, { ...detail, issue: updated })
      recordActivity(issueId, "issue/restored", {})
      return Promise.resolve(updated)
    },
    listProjects: (options) => Promise.resolve(projects
      .filter((entry) => (options?.includeDeleted === true || entry.deletedAt === undefined)
        && (options?.includeArchived === true || (entry.archivedAt === undefined && entry.status !== "archived")))
      .map((entry) => projectView({ ...entry }))),
    createProject: (request: CreateProjectRequest): Promise<ProjectDto> => {
      const title = request.title.trim()
      if (title === "") return Promise.reject(new Error("sample source: title is required"))
      const repeat = projectRequests.get(request.requestId)
      if (repeat !== undefined) return Promise.resolve(projectView({ ...repeat }))
      const now = Date.now()
      const key = (request.key ?? `PRJ${String(projects.length + 1)}`).trim()
      if (key === "") return Promise.reject(new Error("sample source: key must not be blank"))
      if (projects.some((entry) => entry.key === key)) return Promise.reject(new Error(`project/conflict: key ${key} is taken`))
      if (request.priority !== undefined && !["p0", "p1", "p2", "p3", "none"].includes(request.priority)) {
        return Promise.reject(new Error(`sample source: unknown priority ${request.priority}`))
      }
      const id = nextProjectId()
      const overviewId = nextDocumentId()
      const overview: DocumentDto = {
        id: overviewId, workspaceId: WORKSPACE, projectId: id, kind: "doc", source: "matter",
        path: `/${overviewId}`, title, status: "proposed", visibility: "workspace", createdBy: "USR-1", authorName: "林默", md: "", rev: 1, contentRev: 1,
        createdAt: now, updatedAt: now,
      }
      documents.push(overview)
      documentBlocks.set(overviewId, [])
      const status = request.status ?? "planned"
      const created: ProjectDto = {
        id,
        workspaceId: WORKSPACE,
        key,
        title,
        status,
        labels: request.labels ?? [],
        memberIds: request.members ?? [],
        overviewDocumentId: overviewId,
        progress: progressFor(id),
        ...(request.summary === undefined ? {} : { summary: request.summary }),
        ...(request.icon === undefined ? {} : { icon: request.icon }),
        ...(request.color === undefined ? {} : { color: request.color }),
        ...(request.updateCadence === undefined ? {} : { updateCadence: request.updateCadence }),
        ...(request.priority === undefined ? {} : { priority: request.priority }),
        ...(request.leadId === undefined ? {} : { leadId: request.leadId }),
        ...(request.dshWorkspaceId === undefined ? {} : { dshWorkspaceId: request.dshWorkspaceId }),
        ...(request.startDate === undefined ? {} : {
          startDate: request.startDate,
          startResolution: request.startResolution ?? "day",
        }),
        ...(request.targetDate === undefined ? {} : {
          targetDate: request.targetDate,
          targetResolution: request.targetResolution ?? "day",
        }),
        ...(status === "active" ? { startedAt: now } : {}),
        ...(status === "completed" ? { completedAt: now } : {}),
        ...(status === "canceled" ? { canceledAt: now } : {}),
        rev: 1,
        createdAt: now,
        updatedAt: now,
      }
      projects.push(created)
      projectRequests.set(request.requestId, created)
      return Promise.resolve(projectView({ ...created }))
    },
    updateProject: (request: UpdateProjectRequest): Promise<ProjectDto> => {
      const index = projects.findIndex((entry) => entry.id === request.projectId)
      if (index < 0) return Promise.reject(new Error(`sample source has no project ${request.projectId}`))
      const current = projects[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project/conflict: stale revision"))
      if (current.archivedAt !== undefined || current.status === "archived") return Promise.reject(new Error("sample source: project is archived"))
      const patch = request.patch
      const title = patch.title === undefined ? current.title : patch.title.trim()
      if (title === "") return Promise.reject(new Error("sample source: title is required"))
      const now = Date.now()
      const nextStatus = patch.status ?? current.status
      const updated: ProjectDto = {
        ...current,
        title,
        status: nextStatus,
        ...(patch.priority === undefined ? {} : patch.priority === null ? { priority: undefined } : { priority: patch.priority }),
        ...(patch.leadId === undefined ? {} : patch.leadId === null ? { leadId: undefined } : { leadId: patch.leadId }),
        ...(patch.dshWorkspaceId === undefined ? {} : patch.dshWorkspaceId === null ? { dshWorkspaceId: undefined } : { dshWorkspaceId: patch.dshWorkspaceId }),
        ...(patch.labels === undefined ? {} : { labels: [...new Set(patch.labels.map(value => value.trim()).filter(value => value !== ""))] }),
        ...(patch.summary === undefined ? {} : patch.summary === null ? { summary: undefined } : { summary: patch.summary }),
        ...(patch.icon === undefined ? {} : patch.icon === null ? { icon: undefined } : { icon: patch.icon }),
        ...(patch.color === undefined ? {} : patch.color === null ? { color: undefined } : { color: patch.color }),
        ...(patch.updateCadence === undefined ? {} : patch.updateCadence === null ? { updateCadence: undefined } : { updateCadence: patch.updateCadence }),
        ...(patch.startDate === undefined ? {} : patch.startDate === null ? { startDate: undefined, startResolution: undefined } : { startDate: patch.startDate, startResolution: patch.startResolution ?? "day" }),
        ...(nextStatus === "active" && current.startDate === undefined && patch.startDate === undefined
          ? { startDate: now.toString().slice(0, 10), startResolution: "day" }
          : {}),
        ...(patch.startDate === undefined && patch.startResolution !== undefined ? patch.startResolution === null ? { startResolution: "day" } : { startResolution: patch.startResolution } : {}),
        ...(patch.targetDate === undefined ? {} : patch.targetDate === null ? { targetDate: undefined, targetResolution: undefined } : { targetDate: patch.targetDate, targetResolution: patch.targetResolution ?? "day" }),
        ...(patch.targetDate === undefined && patch.targetResolution !== undefined ? patch.targetResolution === null ? { targetResolution: "day" } : { targetResolution: patch.targetResolution } : {}),
        ...(nextStatus === "active" && current.status !== "active" && current.startedAt === undefined ? { startedAt: now } : {}),
        ...(nextStatus === "completed" && current.status !== "completed" ? { completedAt: now, canceledAt: undefined } : {}),
        ...(nextStatus === "canceled" && current.status !== "canceled" ? { canceledAt: now, completedAt: undefined } : {}),
        ...(!["completed", "canceled"].includes(nextStatus) ? { completedAt: undefined, canceledAt: undefined } : {}),
        rev: current.rev + 1,
        updatedAt: now,
      }
      projects[index] = updated
      recordProjectActivity(updated.id, "project/changed", { fields: patch })
      return Promise.resolve(projectView({ ...updated }))
    },
    setProjectMembers: (request): Promise<ProjectDto> => {
      const index = projects.findIndex((entry) => entry.id === request.projectId)
      if (index < 0) return Promise.reject(new Error(`sample source has no project ${request.projectId}`))
      const current = projects[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project/conflict: stale revision"))
      if (current.leadId !== undefined && !request.memberIds.includes(current.leadId)) {
        return Promise.reject(new Error(`sample source: project lead ${current.leadId} must stay in the roster`))
      }
      const updated: ProjectDto = {
        ...current,
        memberIds: [...new Set(request.memberIds)],
        rev: current.rev + 1,
        updatedAt: Date.now(),
      }
      projects[index] = updated
      recordProjectActivity(updated.id, "project/changed", { fields: { members: request.memberIds } })
      return Promise.resolve(projectView({ ...updated }))
    },
    archiveProject: (request: { readonly projectId: string; readonly baseRev: number }): Promise<ProjectDto> => {
      const index = projects.findIndex((entry) => entry.id === request.projectId)
      if (index < 0) return Promise.reject(new Error(`sample source has no project ${request.projectId}`))
      const current = projects[index]!
      if (current.archivedAt !== undefined || current.status === "archived") return Promise.reject(new Error("project/conflict: already archived"))
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project/conflict: stale revision"))
      const now = Date.now()
      const updated: ProjectDto = { ...current, archivedAt: now, rev: current.rev + 1, updatedAt: now }
      projects[index] = updated
      recordProjectActivity(updated.id, "project/archived", { status: updated.status })
      return Promise.resolve(projectView({ ...updated }))
    },
    trashProject: (request: ProjectTrashRequest): Promise<ProjectDto> => {
      const index = projects.findIndex(entry => entry.id === request.projectId)
      if (index < 0) return Promise.reject(new Error(`sample source has no project ${request.projectId}`))
      const current = projects[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project/conflict: stale revision"))
      if (current.deletedAt !== undefined) return Promise.reject(new Error("sample source: project already trashed"))
      const now = Date.now()
      const updated: ProjectDto = { ...current, deletedAt: now, rev: current.rev + 1, updatedAt: now }
      projects[index] = updated
      recordProjectActivity(updated.id, "project/trashed", { deletedAt: now })
      return Promise.resolve(projectView({ ...updated }))
    },
    restoreProject: (request: ProjectTrashRequest): Promise<ProjectDto> => {
      const index = projects.findIndex(entry => entry.id === request.projectId)
      if (index < 0) return Promise.reject(new Error(`sample source has no project ${request.projectId}`))
      const current = projects[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project/conflict: stale revision"))
      if (current.deletedAt === undefined) return Promise.reject(new Error("sample source: project is not trashed"))
      const updated: ProjectDto = { ...current, deletedAt: undefined, rev: current.rev + 1, updatedAt: Date.now() }
      projects[index] = updated
      recordProjectActivity(updated.id, "project/restored", {})
      return Promise.resolve(projectView({ ...updated }))
    },
    purgeProject: (request: ProjectTrashRequest): Promise<ProjectDto> => {
      const index = projects.findIndex(entry => entry.id === request.projectId)
      if (index < 0) return Promise.reject(new Error(`sample source has no project ${request.projectId}`))
      const current = projects[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project/conflict: stale revision"))
      if (current.deletedAt === undefined) return Promise.reject(new Error("sample source: project must be trashed before purge"))
      if (issues.some(entry => entry.projectId === current.id)) {
        return Promise.reject(new Error(`project ${current.id} still has work items; move them before purging`))
      }
      const liveDocs = documents.filter(entry => entry.projectId === current.id && entry.id !== current.overviewDocumentId)
      if (liveDocs.length > 0) return Promise.reject(new Error(`project ${current.id} still has documents; move them before purging`))
      const overviewIndex = documents.findIndex(entry => entry.id === current.overviewDocumentId)
      if (overviewIndex >= 0) documents.splice(overviewIndex, 1)
      projects.splice(index, 1)
      milestoneRecords.splice(0, milestoneRecords.length, ...milestoneRecords.filter(entry => entry.projectId !== current.id))
      recordProjectActivity(current.id, "project/purged", { title: current.title })
      return Promise.resolve(projectView({ ...current }))
    },
    listProjectActivity: (request: GetProjectActivityRequest): Promise<ProjectActivityPageDto> => {
      const limit = Math.min(100, Math.max(1, Math.floor(request.limit ?? 20)))
      const rows = (projectActivities.get(request.projectId) ?? [])
        .filter(row => request.beforeSeq === undefined || row.seq < request.beforeSeq)
      const pageRows = rows.slice(Math.max(0, rows.length - limit))
      const oldest = pageRows[0]
      return Promise.resolve({
        items: [...pageRows].reverse(),
        ...(rows.length > pageRows.length && oldest !== undefined ? { nextBeforeSeq: oldest.seq } : {}),
      })
    },
    listProjectLinks: (projectId: string): Promise<readonly ProjectExternalLinkDto[]> => Promise.resolve([...(projectLinks.get(projectId) ?? [])]),
    addProjectLink: (request: AddProjectLinkRequest): Promise<ProjectExternalLinkDto> => {
      const url = request.url.trim()
      if (!/^https?:\/\/[^\s]+$/i.test(url)) return Promise.reject(new Error("sample source: project link URL must be an http(s) URL"))
      projectLinkSeq += 1
      const created: ProjectExternalLinkDto = {
        id: `LNK-${String(projectLinkSeq)}`,
        provider: "manual",
        kind: "link",
        externalId: url,
        url,
        ...(request.label === undefined || request.label.trim() === "" ? {} : { label: request.label.trim() }),
      }
      projectLinks.set(request.projectId, [...(projectLinks.get(request.projectId) ?? []), created])
      recordProjectActivity(request.projectId, "project/changed", { fields: { links: { added: url } } })
      return Promise.resolve(created)
    },
    listViews: (request: ListSavedViewsRequest): Promise<readonly SavedViewDto[]> => Promise.resolve(
      savedViews.filter(entry => entry.scopeKind === request.scopeKind && entry.scopeId === request.scopeId)
        .slice().sort((a, b) => a.sortKey.localeCompare(b.sortKey) || a.id.localeCompare(b.id)),
    ),
    createView: (request: CreateSavedViewRequest): Promise<SavedViewDto> => {
      if (request.name.trim() === "") return Promise.reject(new Error("sample source: view name is required"))
      if (savedViews.some(entry => entry.scopeKind === request.scopeKind && entry.scopeId === request.scopeId && entry.name === request.name.trim())) {
        return Promise.reject(new Error(`sample source: view name ${request.name} is used`))
      }
      savedViewSeq += 1
      const now = Date.now()
      const tail = savedViews.filter(entry => entry.scopeKind === request.scopeKind && entry.scopeId === request.scopeId).at(-1)
      const created: SavedViewDto = {
        id: `SV-${String(savedViewSeq)}`,
        workspaceId: WORKSPACE,
        scopeKind: request.scopeKind,
        scopeId: request.scopeId,
        name: request.name.trim(),
        config: request.config,
        sortKey: request.sortKey === undefined ? String((Number(tail?.sortKey ?? 0) + 1000)).padStart(10, "0") : request.sortKey.padStart(10, "0"),
        rev: 1,
        createdBy: "我",
        createdAt: now,
        updatedAt: now,
      }
      savedViews.push(created)
      return Promise.resolve({ ...created })
    },
    updateView: (request: UpdateSavedViewRequest): Promise<SavedViewDto> => {
      const index = savedViews.findIndex(entry => entry.id === request.viewId)
      if (index < 0) return Promise.reject(new Error(`sample source has no view ${request.viewId}`))
      const current = savedViews[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("view/conflict: stale revision"))
      const updated: SavedViewDto = {
        ...current,
        ...(request.patch.name === undefined ? {} : { name: request.patch.name.trim() }),
        ...(request.patch.config === undefined ? {} : { config: request.patch.config }),
        ...(request.patch.sortKey === undefined ? {} : { sortKey: request.patch.sortKey.padStart(10, "0") }),
        rev: current.rev + 1,
        updatedAt: Date.now(),
      }
      savedViews[index] = updated
      return Promise.resolve({ ...updated })
    },
    deleteView: (request: DeleteSavedViewRequest): Promise<SavedViewDto> => {
      const index = savedViews.findIndex(entry => entry.id === request.viewId)
      if (index < 0) return Promise.reject(new Error(`sample source has no view ${request.viewId}`))
      const current = savedViews[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("view/conflict: stale revision"))
      savedViews.splice(index, 1)
      return Promise.resolve({ ...current, rev: current.rev + 1, updatedAt: Date.now() })
    },
    reorderViews: (request: ReorderSavedViewsRequest): Promise<readonly SavedViewDto[]> => {
      const scope = savedViews.filter(entry => entry.scopeKind === request.scopeKind && entry.scopeId === request.scopeId)
      if (request.ids.length !== scope.length || request.ids.some(id => !scope.some(entry => entry.id === id))) {
        return Promise.reject(new Error("sample source: reorder must list every live view once"))
      }
      const now = Date.now()
      const ordered = request.ids.map((id, index) => {
        const current = scope.find(entry => entry.id === id)!
        const updated: SavedViewDto = { ...current, sortKey: String((index + 1) * 1000).padStart(10, "0"), rev: current.rev + 1, updatedAt: now }
        const at = savedViews.findIndex(entry => entry.id === id)
        if (at >= 0) savedViews[at] = updated
        return updated
      })
      return Promise.resolve(ordered)
    },
    unarchiveProject: (request): Promise<ProjectDto> => {
      const index = projects.findIndex((entry) => entry.id === request.projectId)
      if (index < 0) return Promise.reject(new Error(`sample source has no project ${request.projectId}`))
      const current = projects[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project/conflict: stale revision"))
      if (request.status !== undefined && !["planned", "active", "paused", "completed", "canceled"].includes(request.status)) {
        return Promise.reject(new Error(`sample source: unknown project status ${request.status}`))
      }
      if (current.status === "archived" && request.status === undefined) {
        return Promise.reject(new Error("sample source: legacy archived project needs a status"))
      }
      const updated: ProjectDto = {
        ...current,
        archivedAt: undefined,
        ...(request.status === undefined ? {} : { status: request.status }),
        rev: current.rev + 1,
        updatedAt: Date.now(),
      }
      projects[index] = updated
      return Promise.resolve(projectView({ ...updated }))
    },
    listMilestones: (projectId: string): Promise<readonly ProjectMilestoneDto[]> => Promise.resolve(
      milestoneRecords.filter(entry => entry.projectId === projectId).map(milestoneView),
    ),
    getMilestoneForEditor: (milestoneId: string): Promise<ProjectMilestoneEditorDto> => {
      const found = milestoneRecords.find(entry => entry.id === milestoneId)
      if (found === undefined) return Promise.reject(new Error(`sample source has no milestone ${milestoneId}`))
      return Promise.resolve({
        id: found.id,
        md: found.md ?? "",
        blocksJson: JSON.stringify(milestoneBodies.get(found.id) ?? []),
        contentRev: found.contentRev,
      })
    },
    createMilestone: (request: CreateMilestoneRequest): Promise<ProjectMilestoneDto> => {
      const title = request.title.trim()
      if (title === "") return Promise.reject(new Error("sample source: milestone title is required"))
      const repeat = milestoneRequests.get(request.requestId)
      if (repeat !== undefined) return Promise.resolve(milestoneView(repeat))
      if (milestoneRecords.some(entry => entry.projectId === request.projectId && entry.title === title)) {
        return Promise.reject(new Error(`sample source: milestone title ${title} is already used in this project`))
      }
      if (!projects.some(entry => entry.id === request.projectId)) return Promise.reject(new Error(`sample source has no project ${request.projectId}`))
      if (request.targetDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(request.targetDate)) {
        return Promise.reject(new Error("sample source: targetDate must use YYYY-MM-DD"))
      }
      if (request.md !== undefined && request.blocksJson !== undefined) return Promise.reject(new Error("sample source: either md or blocksJson"))
      const now = Date.now()
      const id = nextMilestoneId()
      let blocks: readonly Block[] = []
      let md = ""
      if (request.blocksJson !== undefined) {
        try {
          blocks = parseBlockArray(JSON.parse(request.blocksJson))
        } catch (error: unknown) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)))
        }
        md = exportMarkdown(blocks)
      } else {
        md = request.md ?? ""
        blocks = sampleBlocksFromMd(id.toLowerCase(), md)
      }
      const last = milestoneRecords.filter(entry => entry.projectId === request.projectId).at(-1)
      if (request.sortKey !== undefined && !/^\d{1,10}$/.test(request.sortKey.trim())) {
        throw new Error("milestone sortKey must be a non-negative decimal integer with at most 10 digits")
      }
      const sortKey = request.sortKey === undefined
        ? String((last === undefined ? 0 : Number(last.sortKey)) + 1000).padStart(10, "0")
        : String(Number(request.sortKey.trim())).padStart(10, "0")
      const created: ProjectMilestoneDto = {
        id, workspaceId: WORKSPACE, projectId: request.projectId, title, md, rev: 1, contentRev: 1, sortKey,
        state: "open", progress: progressFor(request.projectId),
        createdBy: "我", createdAt: now, updatedAt: now,
        ...(request.targetDate === undefined ? {} : { targetDate: request.targetDate }),
      }
      milestoneBodies.set(id, blocks)
      milestoneRecords.push(created)
      milestoneRequests.set(request.requestId, created)
      return Promise.resolve(milestoneView(created))
    },
    updateMilestone: (request: UpdateMilestoneRequest): Promise<ProjectMilestoneDto> => {
      const index = milestoneRecords.findIndex(entry => entry.id === request.milestoneId)
      if (index < 0) return Promise.reject(new Error(`sample source has no milestone ${request.milestoneId}`))
      const current = milestoneRecords[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project-milestone/conflict: stale revision"))
      const title = request.patch.title === undefined ? current.title : request.patch.title.trim()
      if (title === "") return Promise.reject(new Error("sample source: milestone title is required"))
      if (title !== current.title && milestoneRecords.some(entry => entry.id !== current.id && entry.projectId === current.projectId && entry.title === title)) {
        return Promise.reject(new Error(`sample source: milestone title ${title} is already used in this project`))
      }
      const targetDate = request.patch.targetDate === undefined ? current.targetDate : request.patch.targetDate ?? undefined
      const updated: ProjectMilestoneDto = {
        ...current, title, targetDate, rev: current.rev + 1, updatedAt: Date.now(),
        ...(request.patch.targetDate === null ? { targetDate: undefined } : {}),
      }
      milestoneRecords[index] = updated
      return Promise.resolve(milestoneView(updated))
    },
    updateMilestoneContent: (request: UpdateMilestoneContentRequest): Promise<ProjectMilestoneDto> => {
      const index = milestoneRecords.findIndex(entry => entry.id === request.milestoneId)
      if (index < 0) return Promise.reject(new Error(`sample source has no milestone ${request.milestoneId}`))
      const current = milestoneRecords[index]!
      if (current.contentRev !== request.baseContentRev) return Promise.reject(new Error("project-milestone/conflict: stale content revision"))
      if ((request.md === undefined) === (request.blocksJson === undefined)) return Promise.reject(new Error("sample source: exactly one content channel is required"))
      let blocks: readonly Block[]
      let md: string
      if (request.blocksJson !== undefined) {
        try {
          blocks = parseBlockArray(JSON.parse(request.blocksJson))
        } catch (error: unknown) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)))
        }
        md = exportMarkdown(blocks)
      } else {
        md = request.md ?? ""
        blocks = sampleBlocksFromMd(current.id.toLowerCase(), md)
      }
      milestoneBodies.set(current.id, blocks)
      const updated: ProjectMilestoneDto = { ...current, md, contentRev: current.contentRev + 1, updatedAt: Date.now() }
      milestoneRecords[index] = updated
      return Promise.resolve(milestoneView(updated))
    },
    deleteMilestone: (request: DeleteMilestoneRequest): Promise<ProjectMilestoneDto> => {
      const index = milestoneRecords.findIndex(entry => entry.id === request.milestoneId)
      if (index < 0) return Promise.reject(new Error(`sample source has no milestone ${request.milestoneId}`))
      const current = milestoneRecords[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project-milestone/conflict: stale revision"))
      milestoneRecords.splice(index, 1)
      milestoneBodies.delete(current.id)
      for (const issue of issues) {
        if (issue.milestoneId !== current.id) continue
        replaceIssue({ ...issue, milestoneId: undefined, rev: issue.rev + 1, updatedAt: Date.now() })
      }
      return Promise.resolve(milestoneView({ ...current, rev: current.rev + 1 }))
    },
    reorderMilestones: (request: ReorderMilestonesRequest): Promise<readonly ProjectMilestoneDto[]> => {
      const live = milestoneRecords.filter(entry => entry.projectId === request.projectId)
      if (request.ids.length !== live.length || new Set(request.ids).size !== request.ids.length || request.ids.some(id => !live.some(entry => entry.id === id))) {
        return Promise.reject(new Error("sample source: reorder must list every live milestone exactly once"))
      }
      const now = Date.now()
      const ordered = request.ids.map((id, position) => {
        const entry = live.find(candidate => candidate.id === id)!
        return {
          ...entry,
          sortKey: String((position + 1) * 1000).padStart(10, "0"),
          rev: entry.rev + 1,
          updatedAt: now,
        }
      })
      for (const updated of ordered) {
        const index = milestoneRecords.findIndex(entry => entry.id === updated.id)
        if (index >= 0) milestoneRecords[index] = updated
      }
      milestoneRecords.sort((a, b) => a.projectId === b.projectId ? a.sortKey.localeCompare(b.sortKey) : a.projectId.localeCompare(b.projectId))
      return Promise.resolve(ordered.map(milestoneView))
    },
    listUpdates: (projectId: string): Promise<readonly ProjectUpdateDto[]> => Promise.resolve(
      updateRecords
        .filter(entry => entry.projectId === projectId && entry.deletedAt === undefined)
        .slice()
        .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
        .map(entry => ({ ...entry })),
    ),
    getUpdateForEditor: (updateId: string): Promise<ProjectUpdateEditorDto> => {
      const found = updateRecords.find(entry => entry.id === updateId && entry.deletedAt === undefined)
      if (found === undefined) return Promise.reject(new Error(`sample source has no project update ${updateId}`))
      return Promise.resolve({
        id: found.id, md: found.md ?? "", blocksJson: JSON.stringify(updateBodies.get(found.id) ?? []), contentRev: found.contentRev,
      })
    },
    createUpdate: (request: CreateProjectUpdateRequest): Promise<ProjectUpdateDto> => {
      if (!["on-track", "at-risk", "off-track"].includes(request.health)) return Promise.reject(new Error(`sample source: unknown health ${request.health}`))
      const repeat = updateRequests.get(request.requestId)
      if (repeat !== undefined) return Promise.resolve({ ...repeat })
      const project = projects.find(entry => entry.id === request.projectId)
      if (project === undefined) return Promise.reject(new Error(`sample source has no project ${request.projectId}`))
      if (project.archivedAt !== undefined || project.status === "archived") return Promise.reject(new Error("sample source: project is archived"))
      if (request.md !== undefined && request.blocksJson !== undefined) return Promise.reject(new Error("sample source: either md or blocksJson"))
      const now = Date.now()
      const id = nextUpdateId()
      let blocks: readonly Block[] = []
      let md = ""
      if (request.blocksJson !== undefined) {
        try {
          blocks = parseBlockArray(JSON.parse(request.blocksJson))
        } catch (error: unknown) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)))
        }
        md = exportMarkdown(blocks)
      } else {
        md = request.md ?? ""
        blocks = sampleBlocksFromMd(id.toLowerCase(), md)
      }
      const created: ProjectUpdateDto = {
        id, workspaceId: WORKSPACE, projectId: request.projectId, authorId: "我", health: request.health,
        md, rev: 1, contentRev: 1, snapshot: updateSnapshot(request.projectId, now), createdAt: now, updatedAt: now,
      }
      updateBodies.set(id, blocks)
      updateRecords.push(created)
      updateRequests.set(request.requestId, created)
      return Promise.resolve({ ...created })
    },
    updateUpdate: (request: UpdateProjectUpdateRequest): Promise<ProjectUpdateDto> => {
      const index = updateRecords.findIndex(entry => entry.id === request.updateId && entry.deletedAt === undefined)
      if (index < 0) return Promise.reject(new Error(`sample source has no project update ${request.updateId}`))
      const current = updateRecords[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project-update/conflict: stale revision"))
      if (request.health !== undefined && !["on-track", "at-risk", "off-track"].includes(request.health)) {
        return Promise.reject(new Error(`sample source: unknown health ${request.health}`))
      }
      if (request.md !== undefined && request.blocksJson !== undefined) return Promise.reject(new Error("sample source: either md or blocksJson"))
      const hasContent = request.md !== undefined || request.blocksJson !== undefined
      if (request.health === undefined && !hasContent) return Promise.reject(new Error("sample source: update carries no change"))
      if (hasContent && request.baseContentRev === undefined) return Promise.reject(new Error("sample source: baseContentRev is required"))
      if (hasContent && current.contentRev !== request.baseContentRev) return Promise.reject(new Error("project-update/conflict: stale content revision"))
      let blocks = updateBodies.get(current.id) ?? []
      let md = current.md ?? ""
      if (hasContent) {
        if (request.blocksJson !== undefined) {
          try {
            blocks = parseBlockArray(JSON.parse(request.blocksJson))
          } catch (error: unknown) {
            return Promise.reject(error instanceof Error ? error : new Error(String(error)))
          }
          md = exportMarkdown(blocks)
        } else {
          md = request.md ?? ""
          blocks = sampleBlocksFromMd(current.id.toLowerCase(), md)
        }
        updateBodies.set(current.id, blocks)
      }
      const now = Date.now()
      const updated: ProjectUpdateDto & { readonly deletedAt?: number } = {
        ...current,
        ...(request.health === undefined ? {} : { health: request.health }),
        md,
        rev: request.health === undefined ? current.rev : current.rev + 1,
        contentRev: hasContent ? current.contentRev + 1 : current.contentRev,
        editedAt: now,
        updatedAt: now,
      }
      updateRecords[index] = updated
      return Promise.resolve({ ...updated })
    },
    deleteUpdate: (request: DeleteProjectUpdateRequest): Promise<ProjectUpdateDto> => {
      const index = updateRecords.findIndex(entry => entry.id === request.updateId && entry.deletedAt === undefined)
      if (index < 0) return Promise.reject(new Error(`sample source has no project update ${request.updateId}`))
      const current = updateRecords[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project-update/conflict: stale revision"))
      const now = Date.now()
      const deleted: ProjectUpdateDto & { readonly deletedAt?: number } = { ...current, deletedAt: now, rev: current.rev + 1, updatedAt: now }
      updateRecords[index] = deleted
      return Promise.resolve({ ...deleted })
    },
    listDocuments: () => Promise.resolve(documents.map((entry) => ({ ...entry }))),
    documentTree: () => Promise.resolve(sampleDocumentTree(documents.map((entry) => ({ ...entry })))),
    getDocument: (documentId): Promise<DocumentDto> => {
      const found = documents.find((entry) => entry.id === documentId)
      return found === undefined
        ? Promise.reject(new Error(`sample source has no document ${documentId}`))
        : Promise.resolve({ ...found })
    },
    getDocumentForEditor: (documentId): Promise<DocumentEditorDto> => {
      const found = documents.find((entry) => entry.id === documentId)
      if (found === undefined) return Promise.reject(new Error(`sample source has no document ${documentId}`))
      if (found.kind !== "doc") return Promise.reject(new Error(`document ${documentId} is a folder and carries no content`))
      return Promise.resolve({
        id: found.id,
        md: found.md ?? "",
        blocksJson: JSON.stringify(documentBlocks.get(found.id) ?? []),
        contentRev: found.contentRev,
      })
    },
    createDocument: (request: CreateDocumentRequest): Promise<DocumentDto> => {
      const repeat = documentRequests.get(request.requestId)
      if (repeat !== undefined) return Promise.resolve({ ...repeat })
      const title = request.title.trim()
      if (title === "") return Promise.reject(new Error("sample source: title is required"))
      if (request.kind !== "folder" && request.kind !== "doc") return Promise.reject(new Error(`document/invalid: unknown kind ${request.kind}`))
      if (request.source !== "matter" && request.source !== "repo") return Promise.reject(new Error(`document/invalid: unknown source ${request.source}`))
      if (request.kind === "folder" && (request.md !== undefined || request.blocksJson !== undefined)) {
        return Promise.reject(new Error("document/invalid: a folder carries no content"))
      }
      if (request.md !== undefined && request.blocksJson !== undefined) {
        return Promise.reject(new Error("document/invalid: one write carries either Markdown or blocks, not both"))
      }
      if (request.kind === "doc" && request.source === "repo") {
        if (request.repoId === undefined || request.repoPath === undefined) return Promise.reject(new Error("document/invalid: a repository document needs repoId and repoPath"))
        if (request.blocksJson !== undefined) return Promise.reject(new Error("document/invalid: a repository document carries no blocks"))
        if (request.md === undefined) return Promise.reject(new Error("document/invalid: a repository document needs its Markdown"))
      }
      if (request.kind === "doc" && request.source === "matter" && (request.repoId !== undefined || request.repoPath !== undefined)) {
        return Promise.reject(new Error("document/invalid: only a repository document carries repoId and repoPath"))
      }
      const id = nextDocumentId()
      const now = Date.now()
      let md: string | undefined
      if (request.kind === "doc") {
        if (request.blocksJson !== undefined) {
          try {
            md = exportMarkdown(parseBlockArray(JSON.parse(request.blocksJson)))
          } catch (error: unknown) {
            return Promise.reject(error instanceof Error ? error : new Error(String(error)))
          }
        } else {
          md = request.md ?? ""
        }
      }
      let labels: readonly string[]
      try {
        labels = normalizeSampleLabels(request.labels)
      } catch (error: unknown) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)))
      }
      const created: DocumentDto = {
        id,
        workspaceId: WORKSPACE,
        labels,
        ...(request.projectId === undefined ? {} : { projectId: request.projectId }),
        kind: request.kind,
        source: request.source,
        path: `/${id}`,
        title,
        status: request.status ?? "proposed",
        visibility: request.visibility ?? "workspace",
        createdBy: "USR-1",
        authorName: "林默",
        ...(request.repoId === undefined ? {} : { repoId: request.repoId }),
        ...(request.repoPath === undefined ? {} : { repoPath: request.repoPath }),
        ...(request.repoRef === undefined ? {} : { repoRef: request.repoRef }),
        ...(request.docTier === undefined ? {} : { docTier: request.docTier }),
        ...(request.lifecycle === undefined ? {} : { lifecycle: request.lifecycle }),
        ...(md === undefined ? {} : { md }),
        rev: 1,
        contentRev: 1,
        createdAt: now,
        updatedAt: now,
      }
      documents.push(created)
      if (md !== undefined) documentBlocks.set(id, sampleDocumentBlocks(id, md))
      documentRequests.set(request.requestId, created)
      return Promise.resolve({ ...created })
    },
    updateDocument: (request: UpdateDocumentRequest): Promise<DocumentDto> => {
      const index = documents.findIndex((entry) => entry.id === request.documentId)
      if (index < 0) return Promise.reject(new Error(`sample source has no document ${request.documentId}`))
      const current = documents[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("document/conflict: stale revision"))
      const title = request.patch.title === undefined ? current.title : request.patch.title.trim()
      if (title === "") return Promise.reject(new Error("sample source: title is required"))
      const updated: DocumentDto = {
        ...current,
        title,
        ...(request.patch.status === undefined ? {} : { status: request.patch.status }),
        ...(request.patch.visibility === undefined ? {} : { visibility: request.patch.visibility }),
        ...(request.patch.labels === undefined ? {} : { labels: normalizeSampleLabels(request.patch.labels) }),
        rev: current.rev + 1,
        updatedAt: Date.now(),
      }
      documents[index] = updated
      return Promise.resolve({ ...updated })
    },
    updateDocumentContent: (request: UpdateDocumentContentRequest): Promise<DocumentDto> => {
      const index = documents.findIndex((entry) => entry.id === request.documentId)
      if (index < 0) return Promise.reject(new Error(`sample source has no document ${request.documentId}`))
      const current = documents[index]!
      if (current.kind !== "doc") return Promise.reject(new Error(`document ${current.id} is a folder and carries no content`))
      if (current.source !== "matter") return Promise.reject(new Error("document/invalid: repository documents are read-only here"))
      if (current.contentRev !== request.baseContentRev) return Promise.reject(new Error("document/conflict: stale contentRevision"))
      if ((request.md === undefined) === (request.blocksJson === undefined)) {
        return Promise.reject(new Error("document/invalid: one content channel is required"))
      }
      let blocks: readonly Block[]
      let md: string
      if (request.blocksJson !== undefined) {
        try {
          blocks = parseBlockArray(JSON.parse(request.blocksJson))
        } catch (error: unknown) {
          return Promise.reject(error instanceof Error ? error : new Error(String(error)))
        }
        md = exportMarkdown(blocks)
      } else {
        md = request.md ?? ""
        blocks = sampleDocumentBlocks(current.id, md)
      }
      documentBlocks.set(current.id, blocks)
      const updated: DocumentDto = { ...current, md, contentRev: current.contentRev + 1, updatedAt: Date.now() }
      documents[index] = updated
      return Promise.resolve({ ...updated })
    },
    deleteDocument: (request: DeleteDocumentRequest): Promise<number> => {
      const index = documents.findIndex((entry) => entry.id === request.documentId)
      if (index < 0) return Promise.resolve(0)
      documents.splice(index, 1)
      for (let i = documentRelations.length - 1; i >= 0; i -= 1) {
        const relation = documentRelations[i]!
        if (relation.targetDocumentId === request.documentId) documentRelations.splice(i, 1)
      }
      return Promise.resolve(1)
    },
    listDocumentLinks: (documentId: string): Promise<readonly DocumentLinkSummaryDto[]> => {
      const items: DocumentLinkSummaryDto[] = []
      for (const detail of details.values()) {
        if (detail.issue.deletedAt !== undefined) continue
        for (const link of detail.links) {
          if (link.documentId !== documentId) continue
          items.push({
            documentId,
            issueId: detail.issue.id,
            role: link.role,
            title: detail.issue.title,
            status: detail.issue.status,
            createdAt: detail.issue.createdAt,
          })
        }
      }
      return Promise.resolve(items)
    },
    listDocumentRelations: (documentId: string): Promise<DocumentRelationsDto> => {
      const current = documents.find(entry => entry.id === documentId)
      if (current === undefined) return Promise.reject(new Error(`sample source has no document ${documentId}`))
      const links = (() => {
        const items: DocumentLinkSummaryDto[] = []
        for (const detail of details.values()) {
          if (detail.issue.deletedAt !== undefined) continue
          for (const link of detail.links) {
            if (link.documentId !== documentId) continue
            items.push({ documentId, issueId: detail.issue.id, role: link.role, title: detail.issue.title, status: detail.issue.status, createdAt: detail.issue.createdAt })
          }
        }
        return items
      })()
      const project = current.projectId === undefined ? undefined : (() => {
        const row = projects.find(entry => entry.id === current.projectId)
        return row === undefined ? { id: current.projectId } : { id: row.id, title: row.title }
      })()
      return Promise.resolve({
        documentId,
        documents: documentRelations.filter(relation => relation.documentId === documentId).map(relation => ({ ...relation })),
        workItems: links,
        ...(project === undefined ? {} : { project }),
        ...(current.source === "repo" && current.repoId !== undefined && current.repoPath !== undefined
          ? { source: { repoId: current.repoId, repoPath: current.repoPath } }
          : {}),
      })
    },
    addDocumentRelation: (request: AddDocumentRelationRequest): Promise<DocumentRelationDto> => {
      const sourceDoc = documents.find(entry => entry.id === request.documentId)
      const target = documents.find(entry => entry.id === request.targetDocumentId)
      if (sourceDoc === undefined || target === undefined) return Promise.reject(new Error("document not found"))
      if (sourceDoc.id === target.id) return Promise.reject(new Error("document cannot relate to itself"))
      const relationType = request.relationType?.trim() || "related"
      const existing = documentRelations.find(relation => relation.documentId === sourceDoc.id && relation.targetDocumentId === target.id && relation.relationType === relationType)
      if (existing !== undefined) return Promise.resolve({ ...existing })
      const relation: DocumentRelationDto = {
        id: `REL-${String(nextRelationId)}`,
        documentId: sourceDoc.id,
        targetDocumentId: target.id,
        targetTitle: target.title,
        ...(target.status === undefined ? {} : { targetStatus: target.status }),
        relationType,
        ...(request.description === undefined || request.description.trim() === "" ? {} : { description: request.description.trim() }),
        origin: "manual",
        createdBy: "USR-1",
        createdByName: "林默",
        createdAt: Date.now(),
      }
      nextRelationId += 1
      documentRelations.push(relation)
      return Promise.resolve({ ...relation })
    },
    removeDocumentRelation: (request: RemoveDocumentRelationRequest): Promise<boolean> => {
      const index = documentRelations.findIndex(relation => relation.id === request.relationId && (request.documentId === undefined || relation.documentId === request.documentId))
      if (index < 0) return Promise.resolve(false)
      documentRelations.splice(index, 1)
      return Promise.resolve(true)
    },
    listResourceGrants: (request: { readonly resourceKind: string; readonly resourceId: string }): Promise<readonly ResourceGrantDto[]> =>
      Promise.resolve(resourceGrants.filter(grant => grant.resourceKind === request.resourceKind && grant.resourceId === request.resourceId)),
    grantResource: (request: { readonly resourceKind: string; readonly resourceId: string; readonly userId: string; readonly action?: string }): Promise<ResourceGrantDto> => {
      const grant: ResourceGrantDto = {
        workspaceId: WORKSPACE,
        resourceKind: request.resourceKind,
        resourceId: request.resourceId,
        memberId: request.userId,
        action: request.action ?? "document.viewPrivate",
        grantedBy: "owner",
        createdAt: Date.now(),
      }
      const existing = resourceGrants.findIndex(entry => entry.resourceKind === grant.resourceKind && entry.resourceId === grant.resourceId && entry.memberId === grant.memberId && entry.action === grant.action)
      if (existing >= 0) resourceGrants[existing] = grant
      else resourceGrants.push(grant)
      return Promise.resolve({ ...grant })
    },
    revokeResource: (request: { readonly resourceKind: string; readonly resourceId: string; readonly userId: string; readonly action?: string }): Promise<boolean> => {
      const action = request.action ?? "document.viewPrivate"
      const index = resourceGrants.findIndex(entry => entry.resourceKind === request.resourceKind && entry.resourceId === request.resourceId && entry.memberId === request.userId && entry.action === action)
      if (index < 0) return Promise.resolve(false)
      resourceGrants.splice(index, 1)
      return Promise.resolve(true)
    },
    getDocumentActivity: () => Promise.resolve({ items: [] }),
    linkDocument: (request: LinkDocumentRequest): Promise<void> => {
      const detail = details.get(request.issueId)
      if (detail === undefined) return Promise.reject(new Error(`sample source has no issue ${request.issueId}`))
      if (!documents.some((entry) => entry.id === request.documentId)) {
        return Promise.reject(new Error(`sample source has no document ${request.documentId}`))
      }
      if (!(DOCUMENT_LINK_ROLES as readonly string[]).includes(request.role)) {
        return Promise.reject(new Error(`sample source: unknown link role ${request.role}`))
      }
      if (detail.links.some((link) => link.documentId === request.documentId && link.role === request.role)) return Promise.resolve()
      const updated: IssueDto = { ...detail.issue, rev: detail.issue.rev + 1, updatedAt: Date.now() }
      const nextDetail: IssueDetailDto = { ...detail, issue: updated, links: [...detail.links, { documentId: request.documentId, role: request.role }] }
      replaceIssue(updated)
      details.set(updated.id, nextDetail)
      recordActivity(updated.id, "link/created", { documentId: request.documentId, role: request.role })
      return Promise.resolve()
    },
    unlinkDocument: (request: LinkDocumentRequest): Promise<boolean> => {
      const detail = details.get(request.issueId)
      if (detail === undefined) return Promise.reject(new Error(`sample source has no issue ${request.issueId}`))
      const remaining = detail.links.filter((link) => !(link.documentId === request.documentId && link.role === request.role))
      if (remaining.length === detail.links.length) return Promise.resolve(false)
      const updated: IssueDto = { ...detail.issue, rev: detail.issue.rev + 1, updatedAt: Date.now() }
      replaceIssue(updated)
      details.set(updated.id, { ...detail, issue: updated, links: remaining })
      recordActivity(updated.id, "link/removed", { documentId: request.documentId, role: request.role })
      return Promise.resolve(true)
    },
    listIssueProperties: (): Promise<readonly IssuePropertyDto[]> => Promise.resolve(
      issueProperties.map(entry => ({ ...entry, options: [...entry.options] })),
    ),
    createIssueProperty: (request: CreateIssuePropertyRequest): Promise<IssuePropertyDto> => {
      const name = request.name.trim()
      if (name === "") return Promise.reject(new Error("property name must not be blank"))
      if (issueProperties.some(entry => entry.name.toLowerCase() === name.toLowerCase())) {
        return Promise.reject(new Error(`property name ${name} already exists`))
      }
      if (!(ISSUE_PROPERTY_TYPES as readonly string[]).includes(request.type)) {
        return Promise.reject(new Error(`unknown property type ${request.type}`))
      }
      let options: string[] = []
      if (request.type === "select" || request.type === "multi") {
        options = [...new Set((request.options ?? []).map(option => option.trim()).filter(option => option !== ""))]
        if (options.length === 0) return Promise.reject(new Error(`${request.type} properties need at least one option`))
      } else if ((request.options ?? []).length > 0) {
        return Promise.reject(new Error("only select and multi properties take options"))
      }
      nextPropertyPosition += 1
      const property: IssuePropertyDto = {
        id: `PRP-${String(nextPropertyPosition)}`,
        name,
        type: request.type,
        options,
        createdAt: Date.now(),
      }
      issueProperties.push(property)
      return Promise.resolve({ ...property, options: [...property.options] })
    },
    updateIssueProperty: (request: UpdateIssuePropertyRequest): Promise<IssuePropertyDto> => {
      const index = issueProperties.findIndex(entry => entry.id === request.propertyId)
      if (index < 0) return Promise.reject(new Error(`sample source has no property ${request.propertyId}`))
      if (!(ISSUE_PROPERTY_TYPES as readonly string[]).includes(request.type)) {
        return Promise.reject(new Error(`unknown property type ${request.type}`))
      }
      const property = issueProperties[index]!
      let options: string[] = []
      if (request.type === "select" || request.type === "multi") {
        options = [...new Set((request.options ?? []).map(option => option.trim()).filter(option => option !== ""))]
        if (options.length === 0) return Promise.reject(new Error(`${request.type} properties need at least one option`))
      } else if ((request.options ?? []).length > 0) {
        return Promise.reject(new Error("only select and multi properties take options"))
      }
      const sameOptions = options.length === property.options.length
        && options.every((entry, current) => entry === property.options[current])
      if (property.type === request.type && sameOptions) return Promise.resolve({ ...property, options: [...property.options] })
      const updated: IssuePropertyDto = { ...property, type: request.type, options }
      issueProperties[index] = updated
      for (const entry of [...issues]) {
        const existing = entry.customFields
        if (existing === undefined || !(request.propertyId in existing)) continue
        const next: Record<string, IssueCustomValue> = {}
        for (const [key, value] of Object.entries(existing)) {
          if (key !== request.propertyId) next[key] = value
        }
        replaceIssue(withCustomFields(entry, next))
      }
      return Promise.resolve({ ...updated, options: [...updated.options] })
    },
    deleteIssueProperty: (request: DeleteIssuePropertyRequest): Promise<void> => {
      const index = issueProperties.findIndex(entry => entry.id === request.propertyId)
      if (index < 0) return Promise.reject(new Error(`sample source has no property ${request.propertyId}`))
      issueProperties.splice(index, 1)
      for (const entry of [...issues]) {
        if (entry.customFields === undefined || !(request.propertyId in entry.customFields)) continue
        const next: Record<string, IssueCustomValue> = {}
        for (const [key, value] of Object.entries(entry.customFields)) {
          if (key !== request.propertyId) next[key] = value
        }
        replaceIssue(withCustomFields(entry, next))
      }
      return Promise.resolve()
    },
    listLabels: (): Promise<readonly LabelDto[]> => Promise.resolve(customLabels.map(label => ({ ...label }))),
    createLabel: (request: CreateLabelRequest): Promise<LabelDto> => {
      const name = request.name.trim()
      if (name === "") return Promise.reject(new Error("label name must not be blank"))
      if (name.length > 40) return Promise.reject(new Error("label name exceeds 40 characters"))
      if (!(LABEL_COLORS as readonly string[]).includes(request.color)) {
        return Promise.reject(new Error(`unknown label color ${request.color}`))
      }
      if (customLabels.some(label => !label.archived && label.name.toLowerCase() === name.toLowerCase())) {
        return Promise.reject(new Error(`label name ${name} already exists`))
      }
      nextLabelPosition += 1
      const now = Date.now()
      const label: LabelDto = {
        id: `LBL-${String(nextLabelPosition)}`,
        name,
        color: request.color,
        archived: false,
        createdAt: now,
        updatedAt: now,
      }
      customLabels.push(label)
      return Promise.resolve({ ...label })
    },
    updateLabel: (request: UpdateLabelRequest): Promise<LabelDto> => {
      const index = customLabels.findIndex(label => label.id === request.labelId && !label.archived)
      if (index < 0) return Promise.reject(new Error(`sample source has no active label ${request.labelId}`))
      if (!(LABEL_COLORS as readonly string[]).includes(request.color)) {
        return Promise.reject(new Error(`unknown label color ${request.color}`))
      }
      const updated: LabelDto = { ...customLabels[index]!, color: request.color, updatedAt: Date.now() }
      customLabels[index] = updated
      return Promise.resolve({ ...updated })
    },
    deleteLabel: (request: DeleteLabelRequest): Promise<LabelDto> => {
      const index = customLabels.findIndex(label => label.id === request.labelId)
      if (index < 0) return Promise.reject(new Error(`sample source has no label ${request.labelId}`))
      const current = customLabels[index]!
      if (current.archived) return Promise.resolve({ ...current })
      const archived: LabelDto = { ...current, archived: true, updatedAt: Date.now() }
      customLabels[index] = archived
      return Promise.resolve({ ...archived })
    },
    getIssueSessions: (issueId): Promise<readonly SessionLinkDto[]> => Promise.resolve(SESSIONS[issueId] ?? []),
    getSessionReviews: (sessionId): Promise<readonly SessionReviewDto[]> => Promise.resolve(REVIEWS[sessionId] ?? []),
    getSessionTimeline: (sessionId): Promise<SessionTimelineDto | undefined> => Promise.resolve(TIMELINES[sessionId]),
    openSessionResource: () => undefined,
  }
}
