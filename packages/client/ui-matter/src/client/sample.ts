/**
 * Built-in sample work items, shown only when no Remote gateway is available
 * (tests and a bare preview). The sample source is marked as such so the UI can
 * say the data is not from a Host.
 *
 * @module @matter/ui-matter/client/sample
 */

import { exportMarkdown, parseBlockArray, type Block, type InlineNode } from "@matter/blocks"
import { DOCUMENT_LINK_ROLES, ISSUE_STATUS_ACTIONS, ISSUE_STATUS_TRANSITIONS, issueStatusOf, type IssueAction, type IssueStatus } from "@matter/vocab"
import type { CreateDocumentRequest, CreateProjectRequest, DocumentDto, DocumentEditorDto, DocumentTreeNodeDto, GetIssueActivityRequest, IssueActivityItemDto, IssueActivityPageDto, IssueDetailDto, IssueDto, IssueEditorDto, IssueLinkDto, LinkDocumentRequest, MatterIssueSource, ProjectDto, SessionLinkDto, SessionReviewDto, SessionTimelineDto, SetAssigneesRequest, SetStatusRequest, UpdateIssueContentRequest, UpdateIssueRequest, UpdateProjectRequest } from "./contract/index.ts"

const WORKSPACE = "default"
const PROJECT = "PRJ-1"
const CREATED = 1_765_000_000_000

/** Derive the read-side workflow hint carried by host DTOs. */
function workflowFields(status: string): { readonly allowedTransitions: readonly IssueStatus[]; readonly actions: readonly IssueAction[] } {
  const canonical = issueStatusOf(status) ?? "backlog"
  return {
    allowedTransitions: [...ISSUE_STATUS_TRANSITIONS[canonical]],
    actions: [...ISSUE_STATUS_ACTIONS[canonical]],
  }
}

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
    ...workflowFields(status),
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
    status: "active",
    priority: "p1",
    leadId: "我",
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
    visibility: "inherit",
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
    parentId: "DOC-2", path: "/DOC-1/DOC-2/DOC-3", projectId: undefined,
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
  const nodes = new Map<string, { document: DocumentDto; children: DocumentTreeNodeDto[] }>()
  for (const entry of all) nodes.set(entry.id, { document: entry, children: [] })
  const roots: DocumentTreeNodeDto[] = []
  for (const entry of all) {
    const node = nodes.get(entry.id)!
    const parent = entry.parentId === undefined ? undefined : nodes.get(entry.parentId)
    if (parent === undefined) roots.push(node)
    else parent.children.push(node)
  }
  return roots
}

/** Markdown used for a sample document's block projection. */
function sampleDocumentBlocks(documentId: string, md: string): Block[] {
  return sampleBlocksFromMd(documentId.toLowerCase(), md)
}

export function createSampleIssueSource(): MatterIssueSource {
  const projects: ProjectDto[] = SAMPLE_PROJECTS.map((entry) => ({ ...entry }))
  const documents: DocumentDto[] = SAMPLE_DOCUMENTS.map((entry) => ({ ...entry }))
  const documentBlocks = new Map<string, readonly Block[]>(documents.filter(entry => entry.kind === "doc").map(entry => [entry.id, sampleDocumentBlocks(entry.id, entry.md ?? "")]))
  const projectRequests = new Map<string, ProjectDto>()
  const documentRequests = new Map<string, DocumentDto>()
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
  const issues: IssueDto[] = SAMPLE_ISSUES.map((entry) => ({ ...entry, assignees: ASSIGNEES[entry.id] ?? [] }))
  const details = new Map<string, IssueDetailDto>(issues.map((entry) => [
    entry.id,
    { issue: entry, assignees: ASSIGNEES[entry.id] ?? [], links: LINKS[entry.id] ?? [] },
  ]))
  const blocksById = new Map<string, readonly Block[]>(issues.map((entry) => [
    entry.id,
    sampleBlocksFromMd(entry.id, entry.md ?? ""),
  ]))
  let activitySeq = 0
  const activities = new Map<string, IssueActivityItemDto[]>()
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
      recordActivity(entry.id, "issue/status", { fields: { status: { from: "backlog", to: entry.status === "done" ? "in_review" : entry.status } } }, CREATED + 100 + activitySeq)
      if (entry.status === "done") recordActivity(entry.id, "issue/status", { fields: { status: { from: "in_review", to: "done" } } }, CREATED + 200 + activitySeq)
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
  const nextId = (): string => {
    const highest = issues.reduce((max, entry) => {
      const match = /^ISS-(\d+)$/.exec(entry.id)
      return match === null ? max : Math.max(max, Number(match[1]))
    }, 0)
    return `ISS-${String(highest + 1)}`
  }
  return {
    list: () => Promise.resolve(issues),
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
        status: "backlog",
        ...workflowFields("backlog"),
        issueType: request.issueType,
        ...(request.kind === undefined ? {} : { kind: request.kind }),
        priority: request.priority ?? "none",
        areas: request.areas ?? [],
        labels: request.labels ?? [],
        ...(request.milestone === undefined ? {} : { milestone: request.milestone }),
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
      const updated: IssueDto = {
        ...issue,
        rev: issue.rev + 1,
        updatedAt: Date.now(),
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.issueType === undefined ? {} : { issueType: patch.issueType }),
        ...(patch.kind === undefined ? {} : { kind: patch.kind ?? undefined }),
        ...(patch.priority === undefined ? {} : { priority: patch.priority ?? undefined }),
        ...(patch.areas === undefined ? {} : { areas: patch.areas }),
        ...(patch.labels === undefined ? {} : { labels: patch.labels }),
        ...(patch.milestone === undefined ? {} : { milestone: patch.milestone ?? undefined }),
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
      const current = issueStatusOf(detail.issue.status)
      const target = issueStatusOf(request.status)
      if (current === undefined || target === undefined) return Promise.reject(new Error("sample source: unknown status"))
      if (detail.issue.rev !== request.baseRev) return Promise.reject(new Error("issue/conflict: stale revision"))
      if (current === target) return Promise.resolve(detail.issue)
      const allowed = ISSUE_STATUS_TRANSITIONS[current]
      if (!allowed.includes(target)) {
        return Promise.reject(Object.assign(new Error(`sample source: transition ${current} -> ${target} is invalid`), {
          code: "issue/transition-invalid",
          details: { issueId: request.issueId, from: current, to: target, allowed: [...allowed] },
        }))
      }
      if (target === "done" && !(detail.links.some(link => link.role === "deliverable") || detail.issue.noDeliverableReason !== undefined || request.noDeliverableReason !== undefined)) {
        return Promise.reject(Object.assign(new Error("sample source: deliverable or reason is required"), {
          code: "issue/deliverable-required",
          details: { issueId: request.issueId },
        }))
      }
      const updated: IssueDto = {
        ...detail.issue,
        status: target,
        ...workflowFields(target),
        rev: detail.issue.rev + 1,
        updatedAt: Date.now(),
        ...(target === "in_progress" && detail.issue.startDate === undefined ? { startDate: new Date().toISOString().slice(0, 10) } : {}),
        ...(target === "done" && request.noDeliverableReason !== undefined ? { noDeliverableReason: request.noDeliverableReason } : {}),
      }
      replaceIssue(updated)
      recordActivity(updated.id, "issue/status", { fields: { status: { from: current, to: target } } })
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
    listProjects: () => Promise.resolve(projects.map((entry) => ({ ...entry }))),
    createProject: (request: CreateProjectRequest): Promise<ProjectDto> => {
      const title = request.title.trim()
      if (title === "") return Promise.reject(new Error("sample source: title is required"))
      const repeat = projectRequests.get(request.requestId)
      if (repeat !== undefined) return Promise.resolve({ ...repeat })
      const now = Date.now()
      const key = (request.key ?? `PRJ${String(projects.length + 1)}`).trim()
      if (key === "") return Promise.reject(new Error("sample source: key must not be blank"))
      if (projects.some((entry) => entry.key === key)) return Promise.reject(new Error(`project/conflict: key ${key} is taken`))
      if (request.priority !== undefined && !["p0", "p1", "p2", "p3", "none"].includes(request.priority)) {
        return Promise.reject(new Error(`sample source: unknown priority ${request.priority}`))
      }
      const created: ProjectDto = {
        id: nextProjectId(),
        workspaceId: WORKSPACE,
        key,
        title,
        status: "planned",
        ...(request.priority === undefined ? {} : { priority: request.priority }),
        ...(request.leadId === undefined ? {} : { leadId: request.leadId }),
        ...(request.dshWorkspaceId === undefined ? {} : { dshWorkspaceId: request.dshWorkspaceId }),
        rev: 1,
        createdAt: now,
        updatedAt: now,
      }
      projects.push(created)
      projectRequests.set(request.requestId, created)
      return Promise.resolve({ ...created })
    },
    updateProject: (request: UpdateProjectRequest): Promise<ProjectDto> => {
      const index = projects.findIndex((entry) => entry.id === request.projectId)
      if (index < 0) return Promise.reject(new Error(`sample source has no project ${request.projectId}`))
      const current = projects[index]!
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project/conflict: stale revision"))
      const patch = request.patch
      const title = patch.title === undefined ? current.title : patch.title.trim()
      if (title === "") return Promise.reject(new Error("sample source: title is required"))
      const updated: ProjectDto = {
        ...current,
        title,
        ...(patch.priority === undefined ? {} : patch.priority === null ? { priority: undefined } : { priority: patch.priority }),
        ...(patch.leadId === undefined ? {} : patch.leadId === null ? { leadId: undefined } : { leadId: patch.leadId }),
        ...(patch.dshWorkspaceId === undefined ? {} : patch.dshWorkspaceId === null ? { dshWorkspaceId: undefined } : { dshWorkspaceId: patch.dshWorkspaceId }),
        rev: current.rev + 1,
        updatedAt: Date.now(),
      }
      projects[index] = updated
      return Promise.resolve({ ...updated })
    },
    archiveProject: (request: { readonly projectId: string; readonly baseRev: number }): Promise<ProjectDto> => {
      const index = projects.findIndex((entry) => entry.id === request.projectId)
      if (index < 0) return Promise.reject(new Error(`sample source has no project ${request.projectId}`))
      const current = projects[index]!
      if (current.status === "archived") return Promise.reject(new Error("project/conflict: already archived"))
      if (current.rev !== request.baseRev) return Promise.reject(new Error("project/conflict: stale revision"))
      const updated: ProjectDto = { ...current, status: "archived", rev: current.rev + 1, updatedAt: Date.now() }
      projects[index] = updated
      return Promise.resolve({ ...updated })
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
      const parent = request.parentId === undefined ? undefined : documents.find((entry) => entry.id === request.parentId)
      if (request.parentId !== undefined && parent === undefined) return Promise.reject(new Error(`sample source has no document ${request.parentId}`))
      if (parent !== undefined && parent.kind !== "folder") return Promise.reject(new Error(`document ${parent.id} is not a folder`))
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
      const created: DocumentDto = {
        id,
        workspaceId: WORKSPACE,
        ...(request.projectId === undefined ? {} : { projectId: request.projectId }),
        ...(parent === undefined ? {} : { parentId: parent.id }),
        kind: request.kind,
        source: request.source,
        path: parent === undefined ? `/${id}` : `${parent.path}/${id}`,
        title,
        visibility: "inherit",
        ...(request.repoId === undefined ? {} : { repoId: request.repoId }),
        ...(request.repoPath === undefined ? {} : { repoPath: request.repoPath }),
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
    getIssueSessions: (issueId): Promise<readonly SessionLinkDto[]> => Promise.resolve(SESSIONS[issueId] ?? []),
    getSessionReviews: (sessionId): Promise<readonly SessionReviewDto[]> => Promise.resolve(REVIEWS[sessionId] ?? []),
    getSessionTimeline: (sessionId): Promise<SessionTimelineDto | undefined> => Promise.resolve(TIMELINES[sessionId]),
    openSessionResource: () => undefined,
  }
}
