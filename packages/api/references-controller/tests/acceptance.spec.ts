import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Context } from "@deepseek-ai/cordis"
import type { RemoteInvocation } from "@deepseek-ai/dsh-typert-protocol"
import { readMarkdown, type Block, type InlineNode } from "@matter/blocks"
import { createDocument, deleteDocument, getDocument, updateDocumentContent, updateDocumentMeta } from "@matter/document"
import { createIdentityService, type IdentityService, type MatterMemberPrincipal } from "@matter/identity"
import { createIssue, getIssue, linkDocument, restoreIssue, setIssueStatus, trashIssue, updateIssue, updateIssueContent } from "@matter/issue"
import { openMatterDb } from "@matter/storage-sqlite"
import { refreshDocumentMarkdownEdges } from "@matter/references"
import type { ActorContext, DocumentRecord, EntityEdgeRecord, IssueRecord, MatterDb } from "@matter/storage"
import { afterEach, describe, expect, it } from "vitest"
import { apply } from "../src/host.ts"
import {
  createRepoReader,
  projectMarkdownBodyWithLocators,
  ReferencesRemoteService,
  ReferencesService,
  type CallerIdentity,
  type DocumentReferencesAvailableDto,
  type DocumentReferencesDto,
  type IncomingReferenceDto,
  type IssueReferencesAvailableDto,
  type IssueReferencesDto,
  type OutgoingReferenceDto,
} from "../src/index.ts"

// ---------------------------------------------------------------------------
// Harness: real SQLite database, real domain writes, real identity, real host mount
// ---------------------------------------------------------------------------

const dirs: string[] = []
const opened: MatterDb[] = []
const OWNER: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "WS-1" }
const OWNER_CALLER: CallerIdentity = { actor: OWNER, role: "owner" }
const WORKSPACE = "WS-1"

afterEach(() => {
  for (const db of opened.splice(0)) {
    try {
      db.close()
    } catch {
      // Some scenarios close the database themselves to exercise an unreachable store.
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

let seq = 0
const req = (): string => `req-${++seq}`

interface World {
  readonly db: MatterDb
  readonly identity: IdentityService
  readonly ctx: Context
  readonly service: ReferencesService
  readonly checkoutRoot: string
  readonly ownerId: string
  readonly advanceClock: (ms: number) => void
}

function world(): World {
  const dir = mkdtempSync(join(tmpdir(), "matter-references-acceptance-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: WORKSPACE })
  opened.push(db)
  let now = 1_700_000_000_000
  const identity = createIdentityService(db, { now: () => now })
  const owner = identity.createOwner({
    requestId: req(),
    email: "owner@example.com",
    name: "验收负责人",
    workspaceSlug: "matter-acceptance",
    workspaceName: "Matter 引用验收",
  })
  const checkoutRoot = join(dir, "checkout")
  writeCheckoutFile(checkoutRoot, GATE_PATH, GATE.md)
  writeCheckoutFile(checkoutRoot, TIER_PATH, TIER.md)
  writeCheckoutFile(checkoutRoot, PLAN_PATH, PLAN.md)
  const repoRoots = { "matter-v3": checkoutRoot }
  const ctx = new Context()
  ctx.provide("matterDb", db)
  apply(ctx, { workspaceId: WORKSPACE, repoRoots })
  return {
    db,
    identity,
    ctx,
    checkoutRoot,
    service: new ReferencesService(db, createRepoReader(repoRoots)),
    ownerId: owner.id,
    advanceClock: (ms: number) => {
      now += ms
    },
  }
}

/** The only cast in this file: the peer context placeholder required by a Remote invocation fixture. */
function invocationWith(principal: unknown): RemoteInvocation {
  const controller = new AbortController()
  return {
    request: { namespace: "matterReferences", method: "documentReferences", args: {} },
    service: "matterReferences",
    peer: { id: "peer-1", principal, ctx: undefined as never, signal: controller.signal },
    signal: controller.signal,
  } as unknown as RemoteInvocation
}

function scoped(ctx: Context, invocation: RemoteInvocation): ReferencesRemoteService {
  return ctx.extend({ invocation }).get("matterReferences") as ReferencesRemoteService
}

/** Verify a personal token and resolve the workspace membership, as the auth host does per request. */
function authenticate(identity: IdentityService, workspaceId: string, token: string): MatterMemberPrincipal | undefined {
  const verified = identity.verifyPersonalToken({ token })
  if (verified === undefined) return undefined
  const resolved = identity.resolvePrincipal({ workspaceId, userId: verified.userId })
  if (resolved === undefined) return undefined
  return {
    kind: "matter-member", memberId: verified.userId, workspaceId, role: resolved.role,
    tokenId: verified.tokenId,
    ...(verified.scopes.length === 0 ? {} : { scopes: verified.scopes }),
  }
}

function issueToken(w: World, userId: string, options: { readonly ttlMs?: number } = {}) {
  return w.identity.createPersonalToken({
    requestId: req(), userId, name: "验收读取令牌", scopes: ["resource.view", "document.viewPrivate"], ...options,
  })
}

function remoteFor(w: World, token: string, workspaceId = WORKSPACE): ReferencesRemoteService {
  const principal = authenticate(w.identity, workspaceId, token)
  if (principal === undefined) throw new Error("the issued personal token did not authenticate")
  return scoped(w.ctx, invocationWith(principal))
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex")
}

interface RepoFile {
  readonly abs: string
  readonly md: string
  readonly hash: string
}

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url))
const GATE_PATH = "docs/dsh-gate-parity.md"
const TIER_PATH = "docs/dsh-14-tier-doc-architecture.md"
const PLAN_PATH = ".agents/notes/proposed/architecture/2026-12-15-references-delivery-plan.md"

function readRepo(relativePath: string): RepoFile {
  const abs = join(REPO_ROOT, relativePath)
  const bytes = readFileSync(abs)
  return { abs, md: bytes.toString("utf8"), hash: sha256(bytes) }
}

const GATE = readRepo(GATE_PATH)
const TIER = readRepo(TIER_PATH)
const PLAN = readRepo(PLAN_PATH)

/** Write one checkout-relative file, creating parent directories. */
function writeCheckoutFile(root: string, relativePath: string, text: string): void {
  const full = join(root, relativePath)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, text, "utf8")
}

const GATE_TITLE = "DSH 门禁 ID 与本地门禁映射"
const TIER_TITLE = "DSH 14 层文档架构（tier taxonomy）"
const PLAN_TITLE = "Agent Note: 内容引用、概念引用与知识地图：任务拆解计划"
const TARGET_TITLE = "托管目标：引用落点"
const PROPOSAL_TITLE = "关联提案：引用列表交付计划"
const ISSUE_TITLE = "落地引用列表（验收工单）"
const DOC_GATE = "DOC-1"
const DOC_TIER = "DOC-2"
const DOC_PLAN = "DOC-3"
const DOC_TARGET = "DOC-4"
const DOC_PROPOSAL = "DOC-5"
const ISS_ITEM = "ISS-1"

// ---------------------------------------------------------------------------
// Typed block builders and citation expectations
// ---------------------------------------------------------------------------

const txt = (value: string): InlineNode => ({ type: "text", text: value })
const link = (href: string, label: string): InlineNode => ({ type: "link", href, children: [{ type: "text", text: label }] })
const paragraph = (id: string, text: string): Block => ({ id, rev: 1, type: "paragraph", inline: [{ type: "text", text }] })
const rich = (id: string, inline: readonly InlineNode[]): Block => ({ id, rev: 1, type: "paragraph", inline: [...inline] })
const heading = (id: string, level: number, text: string): Block => ({ id, rev: 1, type: "heading", level, inline: [{ type: "text", text }] })
const docRef = (id: string, ref: string): Block => ({ id, rev: 1, type: "docRef", ref })
const issueRef = (id: string, ref: string): Block => ({ id, rev: 1, type: "issueRef", ref })
const mermaid = (id: string, code: string): Block => ({ id, rev: 1, type: "mermaid", code })

function targetBlocks(): readonly Block[] {
  return [
    heading("blk-target-heading", 2, "托管目标标题"),
    rich("blk-target-body", [txt("托管目标正文，只读投影。")]),
    docRef("blk-target-docref", DOC_GATE),
    issueRef("blk-target-issueref", ISS_ITEM),
    mermaid("blk-target-mermaid", "graph TD\n  A-->B"),
  ]
}

function proposalBlocks(): readonly Block[] {
  return [
    heading("blk-proposal-h", 2, "关联提案：引用列表交付计划"),
    rich("blk-proposal-links", [
      txt("提案先对齐 "),
      link(`matter://doc/${DOC_GATE}#汇总`, "DSH 门禁汇总"),
      txt(" 与 "),
      link(`matter://doc/${DOC_TIER}#2-14-层分工表逐字原文`, "14 层架构对照"),
      txt("，再落到 "),
      link(`matter://doc/${DOC_TARGET}#blk-target-heading`, "托管目标的标题块"),
      txt(" 和 "),
      link(`matter://issue/${ISS_ITEM}`, "验收工单"),
      txt("，并保留 "),
      link("https://example.com/spec", "外部规范"),
      txt("。"),
    ]),
    rich("blk-proposal-todo", [
      txt("待对齐 "),
      link(`matter://doc/${DOC_GATE}#不存在的标题`, "尚未写好的小节"),
      txt(" 与 "),
      link(`matter://doc/${DOC_TARGET}#blk-target-missing`, "已删除的托管块"),
      txt("，以及 "),
      link("matter://doc/DOC-9999", "不存在的文档"),
      txt("。"),
    ]),
    paragraph("blk-proposal-tail", "提案结尾：只读引用不复制正文。"),
  ]
}

function issueBlocks(): readonly Block[] {
  return [
    heading("blk-issue-heading", 2, "验收工单：引用与落地"),
    rich("blk-issue-intro", [
      txt("工单依据 "),
      link(`matter://doc/${DOC_GATE}#汇总`, "门禁汇总"),
      txt("、"),
      link(`matter://doc/${DOC_GATE}#不存在的标题`, "缺失的门禁小节"),
      txt(" 与 "),
      link(`matter://doc/${DOC_TIER}#2-14-层分工表逐字原文`, "14 层对照表"),
      txt(" 推进。"),
    ]),
    rich("blk-issue-targets", [
      txt("交付落在 "),
      link(`matter://doc/${DOC_TARGET}#blk-target-heading`, "托管目标的标题块"),
      txt(" 与 "),
      link(`matter://doc/${DOC_PROPOSAL}#blk-proposal-links`, "提案的引用段落"),
      txt("。"),
    ]),
    rich("blk-issue-others", [
      link("https://example.com/spec", "外部规格"),
      txt(" 和 "),
      link("matter://doc/DOC-9999", "未建的文档"),
      txt(" 不在范围内；"),
      link(`matter://issue/${ISS_ITEM}`, "回指本工单"),
      txt("、"),
      link("#验收", "页内锚点"),
      txt(" 与 "),
      link("./notes/local.md", "相对路径"),
      txt(" 也不产生关系。"),
    ]),
  ]
}

const ISSUE_INTRO_SNIPPET = "工单依据 门禁汇总、缺失的门禁小节 与 14 层对照表 推进。"
const ISSUE_TARGETS_SNIPPET = "交付落在 托管目标的标题块 与 提案的引用段落。"
const ISSUE_OTHERS_SNIPPET = "外部规格 和 未建的文档 不在范围内；回指本工单、页内锚点 与 相对路径 也不产生关系。"
const PROPOSAL_LINKS_SNIPPET = "提案先对齐 DSH 门禁汇总 与 14 层架构对照，再落到 托管目标的标题块 和 验收工单，并保留 外部规范。"
const PROPOSAL_TODO_SNIPPET = "待对齐 尚未写好的小节 与 已删除的托管块，以及 不存在的文档。"
const PROPOSAL_EDGE_SNIPPET = "交付落在 托管目标的标题块 与 提案的引用段落。"
const URL_EDGE_SNIPPET = "外部规格 和 未建的文档 不在范围内；回指本工单、页内锚点 与 相对路径 也不产生关系。"

const ISSUE_OUTGOING: readonly OutgoingReferenceDto[] = [
  { targetKind: "document", targetId: DOC_GATE, anchor: "汇总", origin: "link", locator: "blk-issue-intro", line: 0, ordinal: 0, authorText: "门禁汇总", snippet: ISSUE_INTRO_SNIPPET, status: "ok", targetTitle: GATE_TITLE },
  { targetKind: "document", targetId: DOC_GATE, anchor: "不存在的标题", origin: "link", locator: "blk-issue-intro", line: 0, ordinal: 1, authorText: "缺失的门禁小节", snippet: ISSUE_INTRO_SNIPPET, status: "anchor-invalid", targetTitle: GATE_TITLE },
  { targetKind: "document", targetId: DOC_TIER, anchor: "2-14-层分工表逐字原文", origin: "link", locator: "blk-issue-intro", line: 0, ordinal: 2, authorText: "14 层对照表", snippet: ISSUE_INTRO_SNIPPET, status: "ok", targetTitle: TIER_TITLE },
  // Stored and returned in stable source-position order: line, locator, ordinal.
  { targetKind: "url", targetId: "https://example.com/spec", anchor: "", origin: "link", locator: "blk-issue-others", line: 0, ordinal: 0, authorText: "外部规格", snippet: ISSUE_OTHERS_SNIPPET, status: "ok" },
  { targetKind: "document", targetId: "DOC-9999", anchor: "", origin: "link", locator: "blk-issue-others", line: 0, ordinal: 1, authorText: "未建的文档", snippet: ISSUE_OTHERS_SNIPPET, status: "unavailable" },
  { targetKind: "document", targetId: DOC_TARGET, anchor: "blk-target-heading", origin: "link", locator: "blk-issue-targets", line: 0, ordinal: 0, authorText: "托管目标的标题块", snippet: ISSUE_TARGETS_SNIPPET, status: "ok", targetTitle: TARGET_TITLE },
  { targetKind: "document", targetId: DOC_PROPOSAL, anchor: "blk-proposal-links", origin: "link", locator: "blk-issue-targets", line: 0, ordinal: 1, authorText: "提案的引用段落", snippet: ISSUE_TARGETS_SNIPPET, status: "ok", targetTitle: PROPOSAL_TITLE },
]

const PROPOSAL_OUTGOING: readonly OutgoingReferenceDto[] = [
  { targetKind: "document", targetId: DOC_GATE, anchor: "汇总", origin: "link", locator: "blk-proposal-links", line: 0, ordinal: 0, authorText: "DSH 门禁汇总", snippet: PROPOSAL_LINKS_SNIPPET, status: "ok", targetTitle: GATE_TITLE },
  { targetKind: "document", targetId: DOC_TIER, anchor: "2-14-层分工表逐字原文", origin: "link", locator: "blk-proposal-links", line: 0, ordinal: 1, authorText: "14 层架构对照", snippet: PROPOSAL_LINKS_SNIPPET, status: "ok", targetTitle: TIER_TITLE },
  { targetKind: "document", targetId: DOC_TARGET, anchor: "blk-target-heading", origin: "link", locator: "blk-proposal-links", line: 0, ordinal: 2, authorText: "托管目标的标题块", snippet: PROPOSAL_LINKS_SNIPPET, status: "ok", targetTitle: TARGET_TITLE },
  { targetKind: "issue", targetId: ISS_ITEM, anchor: "", origin: "link", locator: "blk-proposal-links", line: 0, ordinal: 3, authorText: "验收工单", snippet: PROPOSAL_LINKS_SNIPPET, status: "ok", targetTitle: ISSUE_TITLE },
  { targetKind: "url", targetId: "https://example.com/spec", anchor: "", origin: "link", locator: "blk-proposal-links", line: 0, ordinal: 4, authorText: "外部规范", snippet: PROPOSAL_LINKS_SNIPPET, status: "ok" },
  { targetKind: "document", targetId: DOC_GATE, anchor: "不存在的标题", origin: "link", locator: "blk-proposal-todo", line: 0, ordinal: 0, authorText: "尚未写好的小节", snippet: PROPOSAL_TODO_SNIPPET, status: "anchor-invalid", targetTitle: GATE_TITLE },
  { targetKind: "document", targetId: DOC_TARGET, anchor: "blk-target-missing", origin: "link", locator: "blk-proposal-todo", line: 0, ordinal: 1, authorText: "已删除的托管块", snippet: PROPOSAL_TODO_SNIPPET, status: "anchor-invalid", targetTitle: TARGET_TITLE },
  { targetKind: "document", targetId: "DOC-9999", anchor: "", origin: "link", locator: "blk-proposal-todo", line: 0, ordinal: 2, authorText: "不存在的文档", snippet: PROPOSAL_TODO_SNIPPET, status: "unavailable" },
]

function okDoc(view: DocumentReferencesDto): DocumentReferencesAvailableDto {
  if (view.status !== "ok") throw new Error("expected an available document view")
  return view
}

function okIssue(view: IssueReferencesDto): IssueReferencesAvailableDto {
  if (view.status !== "ok") throw new Error("expected an available work-item view")
  return view
}

function edgeAt(view: { readonly outgoing: readonly OutgoingReferenceDto[] }, locator: string, ordinal: number): OutgoingReferenceDto {
  const matches = view.outgoing.filter(edge => edge.locator === locator && edge.ordinal === ordinal)
  const [only] = matches
  if (matches.length !== 1 || only === undefined) throw new Error(`expected one edge at ${locator}#${ordinal}, found ${matches.length}`)
  return only
}

function incomingAt(view: { readonly incoming: readonly IncomingReferenceDto[] }, locator: string, ordinal: number): IncomingReferenceDto | undefined {
  return view.incoming.find(entry => entry.locator === locator && entry.ordinal === ordinal)
}

/** The citation fields an edge keeps regardless of how its target currently resolves. */
function citationOf(edge: OutgoingReferenceDto) {
  return {
    targetKind: edge.targetKind,
    targetId: edge.targetId,
    anchor: edge.anchor,
    origin: edge.origin,
    locator: edge.locator,
    line: edge.line,
    ordinal: edge.ordinal,
    authorText: edge.authorText,
    snippet: edge.snippet,
  }
}

/** The citation fields an incoming entry carries; sourceTitle follows the live source title. */
function signedBy(entry: IncomingReferenceDto) {
  return {
    sourceKind: entry.sourceKind,
    sourceId: entry.sourceId,
    origin: entry.origin,
    anchor: entry.anchor,
    locator: entry.locator,
    line: entry.line,
    ordinal: entry.ordinal,
    authorText: entry.authorText,
    snippet: entry.snippet,
  }
}

/** Compare stored derived rows with the citations the host returns for the same source. */
function expectEdgesMatchOutgoing(stored: readonly EntityEdgeRecord[], outgoing: readonly OutgoingReferenceDto[]): void {
  expect(stored).toHaveLength(outgoing.length)
  stored.forEach((edge, index) => {
    expect(citationOf(outgoing[index] as OutgoingReferenceDto)).toEqual({
      targetKind: edge.targetKind,
      targetId: edge.targetId,
      anchor: edge.anchor,
      origin: edge.origin,
      locator: edge.locator,
      line: edge.line,
      ordinal: edge.ordinal,
      authorText: edge.authorText,
      snippet: edge.snippet,
    })
  })
}

// ---------------------------------------------------------------------------
// Fixtures for real repository files and the managed work item/proposal pair
// ---------------------------------------------------------------------------

interface Repos {
  readonly gate: DocumentRecord
  readonly tier: DocumentRecord
  readonly plan: DocumentRecord
}

function seedRepoRow(w: World, title: string, repoPath: string, md: string, repoId = "matter-v3"): DocumentRecord {
  const row = createDocument(w.db, OWNER, { requestId: req(), kind: "doc", source: "repo", title, repoId, repoPath })
  w.db.transaction(tx => { refreshDocumentMarkdownEdges(tx, WORKSPACE, row.id, md) })
  return row
}

function seedRepos(w: World): Repos {
  const gate = seedRepoRow(w, GATE_TITLE, GATE_PATH, GATE.md)
  const tier = seedRepoRow(w, TIER_TITLE, TIER_PATH, TIER.md)
  const plan = seedRepoRow(w, PLAN_TITLE, PLAN_PATH, PLAN.md)
  expect(gate.id).toBe(DOC_GATE)
  expect(tier.id).toBe(DOC_TIER)
  expect(plan.id).toBe(DOC_PLAN)
  return { gate, tier, plan }
}

interface Seeded extends Repos {
  readonly target: DocumentRecord
  readonly proposal: DocumentRecord
  readonly item: IssueRecord
}

function seed(w: World): Seeded {
  const { gate, tier, plan } = seedRepos(w)
  const target = createDocument(w.db, OWNER, { requestId: req(), kind: "doc", source: "matter", title: TARGET_TITLE, blocks: targetBlocks() })
  expect(target.id).toBe(DOC_TARGET)
  const proposal = createDocument(w.db, OWNER, { requestId: req(), kind: "doc", source: "matter", title: PROPOSAL_TITLE, blocks: proposalBlocks() })
  expect(proposal.id).toBe(DOC_PROPOSAL)
  const item = createIssue(w.db, OWNER, { requestId: req(), title: ISSUE_TITLE, issueType: "task", blocks: issueBlocks() })
  expect(item.id).toBe(ISS_ITEM)
  linkDocument(w.db, OWNER, { issueId: item.id, documentId: proposal.id, role: "proposal" })
  linkDocument(w.db, OWNER, { issueId: item.id, documentId: target.id, role: "spec" })
  linkDocument(w.db, OWNER, { issueId: item.id, documentId: gate.id, role: "reference" })
  linkDocument(w.db, OWNER, { issueId: item.id, documentId: tier.id, role: "reference" })
  linkDocument(w.db, OWNER, { issueId: item.id, documentId: plan.id, role: "reference" })
  return { gate, tier, plan, target, proposal, item }
}

function docRecord(w: World, id: string): DocumentRecord {
  const record = getDocument(w.db, WORKSPACE, id)
  if (record === undefined) throw new Error(`expected document ${id} to exist`)
  return record
}

function issueRecord(w: World, id: string): IssueRecord {
  const record = getIssue(w.db, WORKSPACE, id)
  if (record === undefined) throw new Error(`expected work item ${id} to exist`)
  return record.issue
}

// ---------------------------------------------------------------------------
// A. Repository documents: verbatim truth, tolerant read-only projection, derived edges
// ---------------------------------------------------------------------------

const FORMAT_SAMPLE = [
  "Intro\r\n\r\n## 小节\r\n\r\n<details><summary>折叠说明</summary>\r\n\r\n- 内含 [外链](https://example.com/a)\r\n\r\n</details>\r\n\r\n~~~txt\r\n[围栏内](https://example.com/fenced)\r\n~~~\r\n\r\n尾段 [正文链接](https://example.com/body) 无尾换行",
].join("")

describe("R1.8 引用验收：真实仓库文档", () => {
  it("逐字保留真实规范与提案原文，按只读投影和 Markdown 引用生成出边，仓库文件不被改动", async () => {
    const w = world()
    const { gate, tier, plan } = seedRepos(w)

    for (const [record, file] of [[gate, GATE], [tier, TIER], [plan, PLAN]] as const) {
      expect(record.source).toBe("repo")
      expect(record.md).toBeUndefined()
      expect(record.blocks).toBeUndefined()
      expect(sha256(readFileSync(file.abs))).toBe(file.hash)
    }

    const gateView = okDoc(w.service.documentReferences(OWNER_CALLER, gate.id))
    expect(gateView).toMatchObject({ status: "ok", id: DOC_GATE, kind: "doc", source: "repo", title: GATE_TITLE, visibility: "workspace", repoId: "matter-v3", repoPath: GATE_PATH })
    expect(gateView.contentStatus).toBe("ok")
    expect(gateView.nodes).toHaveLength(18)
    expect(gateView.nodeLocators ?? []).toHaveLength(18)
    expect(gateView.nodes.map((node, index) => `${(gateView.nodeLocators ?? [])[index]?.line}:${node.kind}`)).toEqual([
      "1:heading", "3:quote", "7:heading", "9:table", "17:heading", "19:table", "123:heading", "125:paragraph", "127:list",
      "130:heading", "132:paragraph", "134:list", "155:heading", "157:list", "174:heading", "176:paragraph", "178:heading", "180:list",
    ])
    expect(gateView.nodes[0]).toEqual({ kind: "heading", level: 1, inline: [{ kind: "text", text: GATE_TITLE }] })
    expect((gateView.nodeLocators ?? [])[3]).toEqual({ locator: "9", line: 9 })
    expect(gateView.nodes[3]?.kind).toBe("table")
    const gateSummary = gateView.nodes[3]
    if (gateSummary?.kind !== "table" || gateSummary.rows === undefined) throw new Error("expected the repository summary to project as a table")
    expect(gateSummary.rows.length).toBeGreaterThanOrEqual(2)
    expect(gateSummary.rows[0]).toEqual({ cells: ["指标", "数量"] })
    expect(gateSummary.rows[1]).toEqual({ cells: ["DSH 门禁 ID", "101"] })
    const gateQuote = gateView.nodes[1]
    expect(gateQuote).toMatchObject({ kind: "quote" })
    expect(gateQuote?.inline).toContainEqual({ kind: "link", text: "deepseek-ai/deepseek-harness", marks: ["code"], href: "https://github.com/deepseek-ai/deepseek-harness/tree/da0d9842" })
    expect(gateView.outgoing).toEqual([
      {
        targetKind: "url",
        targetId: "https://github.com/deepseek-ai/deepseek-harness/tree/da0d9842",
        anchor: "",
        origin: "link",
        locator: "3",
        line: 3,
        ordinal: 0,
        authorText: "deepseek-ai/deepseek-harness",
        snippet: "> **来源**：[`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness/tree/da0d9842)，`dsh 0.2.3-alpha.4`。",
        status: "ok",
      },
    ])
    expect(gateView.incoming).toEqual([])
    expect(gateView.deliverables).toEqual([])

    const tierView = okDoc(w.service.documentReferences(OWNER_CALLER, tier.id))
    expect(tierView).toMatchObject({ status: "ok", source: "repo", title: TIER_TITLE, contentStatus: "ok" })
    expect(tierView.nodes).toHaveLength(50)
    expect(tierView.nodeLocators ?? []).toHaveLength(50)
    expect(tierView.nodes[0]).toEqual({ kind: "heading", level: 1, inline: [{ kind: "text", text: TIER_TITLE }] })
    const tierHeadingAt = (line: number) => (tierView.nodeLocators ?? []).findIndex(locator => locator.line === line)
    expect(tierView.nodes[tierHeadingAt(1)]).toMatchObject({ kind: "heading", level: 1 })
    expect(tierView.nodes[tierHeadingAt(30)]).toMatchObject({ kind: "heading", level: 2 })
    expect(tierView.nodes[tierHeadingAt(52)]).toMatchObject({ kind: "heading", level: 3 })
    const tierMapped = readMarkdown(TIER.md).references.flatMap(reference => {
      const { target } = reference
      return target.kind === "url" || target.kind === "doc" || target.kind === "issue"
        ? [{ reference, targetKind: target.kind, targetId: target.ref }]
        : []
    })
    expect(tierMapped.length).toBeGreaterThan(0)
    expect(tierView.outgoing).toHaveLength(tierMapped.length)
    const ordinalsByLine = new Map<number, number>()
    tierMapped.forEach(({ reference, targetKind, targetId }, index) => {
      const ordinal = ordinalsByLine.get(reference.line) ?? 0
      ordinalsByLine.set(reference.line, ordinal + 1)
      expect(tierView.outgoing[index]).toEqual({
        targetKind,
        targetId,
        anchor: "",
        origin: "link",
        locator: String(reference.line),
        line: reference.line,
        ordinal,
        authorText: reference.authorText,
        snippet: reference.snippet,
        status: "ok",
      })
    })

    const planView = okDoc(w.service.documentReferences(OWNER_CALLER, plan.id))
    expect(planView).toMatchObject({ status: "ok", source: "repo", title: PLAN_TITLE, contentStatus: "ok" })
    expect(planView.nodes).toHaveLength(38)
    expect(planView.nodeLocators ?? []).toHaveLength(38)
    expect(planView.nodes[0]).toMatchObject({ kind: "heading", level: 1, inline: [{ kind: "text", text: PLAN_TITLE }] })
    const planCodeIndex = (planView.nodeLocators ?? []).findIndex(locator => locator.line === 24)
    expect(planView.nodes[planCodeIndex]).toMatchObject({ kind: "code", language: "mermaid" })
    expect(planView.nodes[planCodeIndex]?.code).toContain("flowchart TB")
    expect(planView.outgoing).toEqual([])
    expect(planView.incoming).toEqual([])
    // Evidence for the documented boundary: repository-relative links stay in the repository.
    const planRefs = readMarkdown(PLAN.md).references
    expect(planRefs).toHaveLength(3)
    expect(planRefs.every(reference => reference.target.kind === "repo")).toBe(true)

    const stored = w.db.read(tx => tx.edges.list(WORKSPACE))
    expectEdgesMatchOutgoing(stored.filter(edge => edge.sourceId === gate.id), gateView.outgoing)
    expectEdgesMatchOutgoing(stored.filter(edge => edge.sourceId === tier.id), tierView.outgoing)
    expect(stored.filter(edge => edge.sourceId === plan.id)).toEqual([])

    const remote = remoteFor(w, issueToken(w, w.ownerId).token)
    await expect(remote.documentReferences(gate.id)).resolves.toEqual(gateView)
    await expect(remote.documentReferences(plan.id)).resolves.toEqual(planView)

    expect(sha256(readFileSync(GATE.abs))).toBe(GATE.hash)
    expect(sha256(readFileSync(TIER.abs))).toBe(TIER.hash)
    expect(sha256(readFileSync(PLAN.abs))).toBe(PLAN.hash)
    expect(docRecord(w, gate.id).md).toBeUndefined()
    expect(docRecord(w, tier.id).md).toBeUndefined()
    expect(docRecord(w, plan.id).md).toBeUndefined()
  })

  it("仓库格式容错样例：CRLF、details、围栏与无尾换行从仓库原样读出，只读投影不拒收且按正文抽边", () => {
    const w = world()
    writeCheckoutFile(w.checkoutRoot, "docs/format-fixture.md", FORMAT_SAMPLE)
    const fmt = createDocument(w.db, OWNER, { requestId: req(), kind: "doc", source: "repo", title: "仓库格式容错样例（验收）", repoId: "matter-v3", repoPath: "docs/format-fixture.md" })
    const record = docRecord(w, fmt.id)
    w.db.transaction(tx => { refreshDocumentMarkdownEdges(tx, WORKSPACE, fmt.id, FORMAT_SAMPLE) })
    expect(record.md).toBeUndefined()
    expect(record.blocks).toBeUndefined()
    const disk = readFileSync(join(w.checkoutRoot, "docs/format-fixture.md"), "utf8")
    expect(disk).toBe(FORMAT_SAMPLE)
    expect(disk.includes("\r\n")).toBe(true)
    expect(disk.endsWith("无尾换行")).toBe(true)

    const view = okDoc(w.service.documentReferences(OWNER_CALLER, fmt.id))
    expect(view.contentStatus).toBe("ok")
    expect(view.nodeLocators).toEqual([
      { locator: "1", line: 1 }, { locator: "3", line: 3 }, { locator: "5", line: 5 }, { locator: "7", line: 7 },
      { locator: "9", line: 9 }, { locator: "11", line: 11 }, { locator: "15", line: 15 },
    ])
    expect(view.nodes).toEqual([
      { kind: "paragraph", inline: [{ kind: "text", text: "Intro" }] },
      { kind: "heading", level: 2, inline: [{ kind: "text", text: "小节" }] },
      { kind: "paragraph", inline: [{ kind: "text", text: "<details><summary>折叠说明</summary>" }] },
      { kind: "list", ordered: false, items: [{ inline: [{ kind: "text", text: "内含 " }, { kind: "link", href: "https://example.com/a", text: "外链" }] }] },
      { kind: "paragraph", inline: [{ kind: "text", text: "</details>" }] },
      { kind: "code", code: "[围栏内](https://example.com/fenced)", language: "txt" },
      { kind: "paragraph", inline: [{ kind: "text", text: "尾段 " }, { kind: "link", href: "https://example.com/body", text: "正文链接" }, { kind: "text", text: " 无尾换行" }] },
    ])
    expect(view.outgoing).toEqual([
      { targetKind: "url", targetId: "https://example.com/a", anchor: "", origin: "link", locator: "7", line: 7, ordinal: 0, authorText: "外链", snippet: "- 内含 [外链](https://example.com/a)", status: "ok" },
      { targetKind: "url", targetId: "https://example.com/body", anchor: "", origin: "link", locator: "15", line: 15, ordinal: 0, authorText: "正文链接", snippet: "尾段 [正文链接](https://example.com/body) 无尾换行", status: "ok" },
    ])
    const refs = readMarkdown(FORMAT_SAMPLE).references
    expect(refs.map(reference => [reference.target.kind, reference.target.kind === "repo" || reference.target.kind === "anchor" ? "" : reference.target.ref, reference.line, reference.authorText])).toEqual([
      ["url", "https://example.com/a", 7, "外链"],
      ["url", "https://example.com/body", 15, "正文链接"],
    ])
    const stored = w.db.read(tx => tx.edges.listBySource(WORKSPACE, "document", fmt.id))
    expect(stored.map(edge => [edge.targetId, edge.line, edge.locator, edge.origin])).toEqual([
      ["https://example.com/a", 7, "7", "link"],
      ["https://example.com/body", 15, "15", "link"],
    ])
    expectEdgesMatchOutgoing(stored, view.outgoing)
    expect(docRecord(w, fmt.id).md).toBeUndefined()
    expect(readFileSync(join(w.checkoutRoot, "docs/format-fixture.md"), "utf8")).toBe(FORMAT_SAMPLE)
  })
})

// ---------------------------------------------------------------------------
// B. Real work item + linked proposal + repository specs through service and Remote
// ---------------------------------------------------------------------------

describe("R1.8 引用验收：工单、关联提案与仓库规范连成一条链路", () => {
  it("出边逐条给出解析状态，入边与关联工单实时过滤，读取不落库且 Remote 与宿主一致", async () => {
    const w = world()
    const { gate, tier, plan, target, proposal, item } = seed(w)

    const issueView = okIssue(w.service.issueReferences(OWNER_CALLER, item.id))
    expect(issueView).toMatchObject({ status: "ok", id: ISS_ITEM, title: ISSUE_TITLE, issueType: "task", issueStatus: "todo", contentStatus: "ok" })
    expect(issueView.nodeLocators).toEqual([
      { locator: "blk-issue-heading", line: 0 },
      { locator: "blk-issue-intro", line: 0 },
      { locator: "blk-issue-targets", line: 0 },
      { locator: "blk-issue-others", line: 0 },
    ])
    expect(issueView.nodes).toEqual([
      { kind: "heading", level: 2, inline: [{ kind: "text", text: "验收工单：引用与落地" }] },
      {
        kind: "paragraph",
        inline: [
          { kind: "text", text: "工单依据 " },
          { kind: "link", href: `matter://doc/${DOC_GATE}#汇总`, text: "门禁汇总" },
          { kind: "text", text: "、" },
          { kind: "link", href: `matter://doc/${DOC_GATE}#不存在的标题`, text: "缺失的门禁小节" },
          { kind: "text", text: " 与 " },
          { kind: "link", href: `matter://doc/${DOC_TIER}#2-14-层分工表逐字原文`, text: "14 层对照表" },
          { kind: "text", text: " 推进。" },
        ],
      },
      {
        kind: "paragraph",
        inline: [
          { kind: "text", text: "交付落在 " },
          { kind: "link", href: `matter://doc/${DOC_TARGET}#blk-target-heading`, text: "托管目标的标题块" },
          { kind: "text", text: " 与 " },
          { kind: "link", href: `matter://doc/${DOC_PROPOSAL}#blk-proposal-links`, text: "提案的引用段落" },
          { kind: "text", text: "。" },
        ],
      },
      {
        kind: "paragraph",
        inline: [
          { kind: "link", href: "https://example.com/spec", text: "外部规格" },
          { kind: "text", text: " 和 " },
          { kind: "link", href: "matter://doc/DOC-9999", text: "未建的文档" },
          { kind: "text", text: " 不在范围内；" },
          { kind: "link", href: `matter://issue/${ISS_ITEM}`, text: "回指本工单" },
          { kind: "text", text: "、" },
          { kind: "link", href: "#验收", text: "页内锚点" },
          { kind: "text", text: " 与 " },
          { kind: "link", href: "./notes/local.md", text: "相对路径" },
          { kind: "text", text: " 也不产生关系。" },
        ],
      },
    ])
    expect(issueView.outgoing).toEqual(ISSUE_OUTGOING)
    expect(issueView.incoming).toHaveLength(2)
    expect(issueView.incoming).toEqual(expect.arrayContaining([
      { sourceKind: "document", sourceId: DOC_PROPOSAL, sourceTitle: PROPOSAL_TITLE, origin: "link", anchor: "", locator: "blk-proposal-links", line: 0, ordinal: 3, authorText: "验收工单", snippet: PROPOSAL_LINKS_SNIPPET },
      { sourceKind: "document", sourceId: DOC_TARGET, sourceTitle: TARGET_TITLE, origin: "issueRef", anchor: "", locator: "blk-target-issueref", line: 0, ordinal: 0, authorText: ISS_ITEM, snippet: ISS_ITEM },
    ]))
    expect(issueView.linkedDocuments).toHaveLength(5)
    expect(issueView.linkedDocuments).toEqual(expect.arrayContaining([
      { documentId: DOC_PROPOSAL, role: "proposal", title: PROPOSAL_TITLE, kind: "doc", source: "matter" },
      { documentId: DOC_TARGET, role: "spec", title: TARGET_TITLE, kind: "doc", source: "matter" },
      { documentId: DOC_GATE, role: "reference", title: GATE_TITLE, kind: "doc", source: "repo" },
      { documentId: DOC_TIER, role: "reference", title: TIER_TITLE, kind: "doc", source: "repo" },
      { documentId: DOC_PLAN, role: "reference", title: PLAN_TITLE, kind: "doc", source: "repo" },
    ]))

    const proposalView = okDoc(w.service.documentReferences(OWNER_CALLER, proposal.id))
    expect(proposalView).toMatchObject({ status: "ok", id: DOC_PROPOSAL, kind: "doc", source: "matter", title: PROPOSAL_TITLE, visibility: "workspace", contentStatus: "ok" })
    expect(proposalView.nodeLocators).toEqual([
      { locator: "blk-proposal-h", line: 0 }, { locator: "blk-proposal-links", line: 0 }, { locator: "blk-proposal-todo", line: 0 }, { locator: "blk-proposal-tail", line: 0 },
    ])
    expect(proposalView.nodes[0]).toEqual({ kind: "heading", level: 2, inline: [{ kind: "text", text: "关联提案：引用列表交付计划" }] })
    expect(proposalView.nodes[3]).toEqual({ kind: "paragraph", inline: [{ kind: "text", text: "提案结尾：只读引用不复制正文。" }] })
    expect(proposalView.outgoing).toEqual(PROPOSAL_OUTGOING)
    expect(proposalView.incoming).toEqual([
      { sourceKind: "issue", sourceId: ISS_ITEM, sourceTitle: ISSUE_TITLE, origin: "link", anchor: "blk-proposal-links", locator: "blk-issue-targets", line: 0, ordinal: 1, authorText: "提案的引用段落", snippet: ISSUE_TARGETS_SNIPPET },
    ])
    const deliverable = { issueId: ISS_ITEM, role: "proposal", title: ISSUE_TITLE, issueType: "task", issueStatus: "todo" }
    expect(proposalView.deliverables).toEqual([deliverable])

    const gateView = okDoc(w.service.documentReferences(OWNER_CALLER, gate.id))
    expect(gateView.deliverables).toEqual([{ ...deliverable, role: "reference" }])
    expect(gateView.incoming).toHaveLength(5)
    expect(gateView.incoming).toEqual(expect.arrayContaining([
      { sourceKind: "issue", sourceId: ISS_ITEM, sourceTitle: ISSUE_TITLE, origin: "link", anchor: "汇总", locator: "blk-issue-intro", line: 0, ordinal: 0, authorText: "门禁汇总", snippet: ISSUE_INTRO_SNIPPET },
      { sourceKind: "issue", sourceId: ISS_ITEM, sourceTitle: ISSUE_TITLE, origin: "link", anchor: "不存在的标题", locator: "blk-issue-intro", line: 0, ordinal: 1, authorText: "缺失的门禁小节", snippet: ISSUE_INTRO_SNIPPET },
      { sourceKind: "document", sourceId: DOC_TARGET, sourceTitle: TARGET_TITLE, origin: "docRef", anchor: "", locator: "blk-target-docref", line: 0, ordinal: 0, authorText: DOC_GATE, snippet: DOC_GATE },
      { sourceKind: "document", sourceId: DOC_PROPOSAL, sourceTitle: PROPOSAL_TITLE, origin: "link", anchor: "汇总", locator: "blk-proposal-links", line: 0, ordinal: 0, authorText: "DSH 门禁汇总", snippet: PROPOSAL_LINKS_SNIPPET },
      { sourceKind: "document", sourceId: DOC_PROPOSAL, sourceTitle: PROPOSAL_TITLE, origin: "link", anchor: "不存在的标题", locator: "blk-proposal-todo", line: 0, ordinal: 0, authorText: "尚未写好的小节", snippet: PROPOSAL_TODO_SNIPPET },
    ]))

    const tierView = okDoc(w.service.documentReferences(OWNER_CALLER, tier.id))
    expect(tierView.incoming).toHaveLength(2)
    expect(tierView.incoming).toEqual(expect.arrayContaining([
      { sourceKind: "issue", sourceId: ISS_ITEM, sourceTitle: ISSUE_TITLE, origin: "link", anchor: "2-14-层分工表逐字原文", locator: "blk-issue-intro", line: 0, ordinal: 2, authorText: "14 层对照表", snippet: ISSUE_INTRO_SNIPPET },
      { sourceKind: "document", sourceId: DOC_PROPOSAL, sourceTitle: PROPOSAL_TITLE, origin: "link", anchor: "2-14-层分工表逐字原文", locator: "blk-proposal-links", line: 0, ordinal: 1, authorText: "14 层架构对照", snippet: PROPOSAL_LINKS_SNIPPET },
    ]))

    const planView = okDoc(w.service.documentReferences(OWNER_CALLER, plan.id))
    expect(planView.outgoing).toEqual([])
    expect(planView.incoming).toEqual([])
    expect(planView.deliverables).toEqual([{ ...deliverable, role: "reference" }])

    const targetView = okDoc(w.service.documentReferences(OWNER_CALLER, target.id))
    expect(targetView.source).toBe("matter")
    expect(targetView.nodes).toEqual([
      { kind: "heading", level: 2, inline: [{ kind: "text", text: "托管目标标题" }] },
      { kind: "paragraph", inline: [{ kind: "text", text: "托管目标正文，只读投影。" }] },
      { kind: "unsupported", blockType: "docRef", text: DOC_GATE },
      { kind: "unsupported", blockType: "issueRef", text: ISS_ITEM },
      { kind: "unsupported", blockType: "mermaid" },
    ])
    expect(targetView.nodeLocators).toEqual([
      { locator: "blk-target-heading", line: 0 }, { locator: "blk-target-body", line: 0 }, { locator: "blk-target-docref", line: 0 }, { locator: "blk-target-issueref", line: 0 }, { locator: "blk-target-mermaid", line: 0 },
    ])
    expect(targetView.outgoing).toEqual([
      { targetKind: "document", targetId: DOC_GATE, anchor: "", origin: "docRef", locator: "blk-target-docref", line: 0, ordinal: 0, authorText: DOC_GATE, snippet: DOC_GATE, status: "ok", targetTitle: GATE_TITLE },
      { targetKind: "issue", targetId: ISS_ITEM, anchor: "", origin: "issueRef", locator: "blk-target-issueref", line: 0, ordinal: 0, authorText: ISS_ITEM, snippet: ISS_ITEM, status: "ok", targetTitle: ISSUE_TITLE },
    ])
    expect(targetView.incoming).toHaveLength(3)
    expect(targetView.incoming).toEqual(expect.arrayContaining([
      { sourceKind: "issue", sourceId: ISS_ITEM, sourceTitle: ISSUE_TITLE, origin: "link", anchor: "blk-target-heading", locator: "blk-issue-targets", line: 0, ordinal: 0, authorText: "托管目标的标题块", snippet: ISSUE_TARGETS_SNIPPET },
      { sourceKind: "document", sourceId: DOC_PROPOSAL, sourceTitle: PROPOSAL_TITLE, origin: "link", anchor: "blk-target-heading", locator: "blk-proposal-links", line: 0, ordinal: 2, authorText: "托管目标的标题块", snippet: PROPOSAL_LINKS_SNIPPET },
      { sourceKind: "document", sourceId: DOC_PROPOSAL, sourceTitle: PROPOSAL_TITLE, origin: "link", anchor: "blk-target-missing", locator: "blk-proposal-todo", line: 0, ordinal: 1, authorText: "已删除的托管块", snippet: PROPOSAL_TODO_SNIPPET },
    ]))
    expect(targetView.deliverables).toEqual([{ ...deliverable, role: "spec" }])

    // Read-only: the whole durable state is byte-for-byte identical after every read above.
    const snapshot = (): string => w.db.read(tx => JSON.stringify({
      documents: tx.documents.list(WORKSPACE, { includeDeleted: true }),
      issues: tx.issues.list(WORKSPACE, { includeDeleted: true }),
      edges: tx.edges.list(WORKSPACE),
      linksByIssue: tx.links.list(ISS_ITEM),
      linksByProposal: tx.links.listByDocument(DOC_PROPOSAL),
    }))
    const before = snapshot()
    const again = okDoc(w.service.documentReferences(OWNER_CALLER, gate.id))
    expect(again).toEqual(gateView)
    expect(again).not.toBe(gateView)
    expect(again.outgoing).not.toBe(gateView.outgoing)

    const token = issueToken(w, w.ownerId)
    const remote = remoteFor(w, token.token)
    await expect(remote.documentReferences(gate.id)).resolves.toEqual(gateView)
    await expect(remote.documentReferences(proposal.id)).resolves.toEqual(proposalView)
    await expect(remote.issueReferences(item.id)).resolves.toEqual(issueView)
    expect(snapshot()).toBe(before)

    // No raw storage fields or editable copies leave the host.
    for (const view of [issueView, proposalView, gateView, targetView]) {
      const serialized = JSON.stringify(view)
      for (const field of ["\"blocks\"", "\"blocksJson\"", "\"md\"", "\"contentRev\"", "\"deletedAt\"", "\"workspaceId\""]) {
        expect(serialized).not.toContain(field)
      }
    }
    expect(JSON.stringify(issueView)).not.toContain("<p>")

    // Derived edge provenance: every stored row belongs to a live managed source and matches its returned citation.
    const allEdges = w.db.read(tx => tx.edges.list(WORKSPACE))
    const views = new Map<string, readonly OutgoingReferenceDto[]>([
      [`document:${gate.id}`, gateView.outgoing],
      [`document:${tier.id}`, tierView.outgoing],
      [`document:${target.id}`, targetView.outgoing],
      [`document:${proposal.id}`, proposalView.outgoing],
      [`issue:${item.id}`, issueView.outgoing],
    ])
    const expectedCount = gateView.outgoing.length + tierView.outgoing.length + targetView.outgoing.length + proposalView.outgoing.length + issueView.outgoing.length
    expect(allEdges).toHaveLength(expectedCount)
    expect(expectedCount).toBe(1 + tierMappedCount() + 2 + 8 + 7)
    for (const edge of allEdges) {
      expect(["document", "issue"]).toContain(edge.sourceKind)
      expect(["document", "issue", "url"]).toContain(edge.targetKind)
      expect(["link", "docRef", "issueRef"]).toContain(edge.origin)
      expect(edge.workspaceId).toBe(WORKSPACE)
      if (edge.sourceKind === "document") {
        const source = docRecord(w, edge.sourceId)
        expect(source.deletedAt).toBeUndefined()
        expect(source.workspaceId).toBe(WORKSPACE)
      } else {
        const source = issueRecord(w, edge.sourceId)
        expect(source.deletedAt).toBeUndefined()
        expect(source.workspaceId).toBe(WORKSPACE)
      }
      const outgoing = views.get(`${edge.sourceKind}:${edge.sourceId}`)
      expect(outgoing).toBeDefined()
      const match = outgoing?.find(candidate => candidate.locator === edge.locator && candidate.ordinal === edge.ordinal)
      expect(match).toBeDefined()
      expect(citationOf(match as OutgoingReferenceDto)).toEqual({
        targetKind: edge.targetKind,
        targetId: edge.targetId,
        anchor: edge.anchor,
        origin: edge.origin,
        locator: edge.locator,
        line: edge.line,
        ordinal: edge.ordinal,
        authorText: edge.authorText,
        snippet: edge.snippet,
      })
    }
    expectEdgesMatchOutgoing(allEdges.filter(edge => edge.sourceKind === "document" && edge.sourceId === gate.id), gateView.outgoing)
    expectEdgesMatchOutgoing(allEdges.filter(edge => edge.sourceKind === "document" && edge.sourceId === tier.id), tierView.outgoing)
    expectEdgesMatchOutgoing(allEdges.filter(edge => edge.sourceKind === "document" && edge.sourceId === target.id), targetView.outgoing)
    expectEdgesMatchOutgoing(allEdges.filter(edge => edge.sourceKind === "document" && edge.sourceId === proposal.id), proposalView.outgoing)
    expectEdgesMatchOutgoing(allEdges.filter(edge => edge.sourceKind === "issue" && edge.sourceId === item.id), issueView.outgoing)

    expect(sha256(readFileSync(GATE.abs))).toBe(GATE.hash)
    expect(sha256(readFileSync(TIER.abs))).toBe(TIER.hash)
    expect(sha256(readFileSync(PLAN.abs))).toBe(PLAN.hash)
  })
})

function tierMappedCount(): number {
  return readMarkdown(TIER.md).references.filter(ref => ref.target.kind === "url" || ref.target.kind === "doc" || ref.target.kind === "issue").length
}

// ---------------------------------------------------------------------------
// C. Source edits follow through, with read-time titles and statuses
// ---------------------------------------------------------------------------

describe("R1.8 引用验收：改源跟随", () => {
  it("改工单、提案与仓库规范后，投影、出边、反查和实时标题全部跟随，真实仓库文件不变", async () => {
    const w = world()
    const { gate, proposal, target, item } = seed(w)

    // 1. Edit the work item source: its old citations disappear with the old text.
    const newIssueBlocks: readonly Block[] = [
      heading("blk-issue-heading", 2, "验收工单：引用与落地"),
      rich("blk-issue-revised", [
        txt("改源后只保留 "),
        link(`matter://doc/${DOC_GATE}#汇总`, "仍指向门禁汇总"),
        txt(" 和 "),
        link("https://example.com/revised", "新的外部规格"),
        txt("。"),
      ]),
    ]
    updateIssueContent(w.db, OWNER, { issueId: item.id, baseContentRev: item.contentRev, channel: { blocks: newIssueBlocks } })
    const editedIssue = okIssue(w.service.issueReferences(OWNER_CALLER, item.id))
    expect(editedIssue.nodes).toEqual([
      { kind: "heading", level: 2, inline: [{ kind: "text", text: "验收工单：引用与落地" }] },
      { kind: "paragraph", inline: [{ kind: "text", text: "改源后只保留 " }, { kind: "link", href: `matter://doc/${DOC_GATE}#汇总`, text: "仍指向门禁汇总" }, { kind: "text", text: " 和 " }, { kind: "link", href: "https://example.com/revised", text: "新的外部规格" }, { kind: "text", text: "。" }] },
    ])
    expect(editedIssue.outgoing).toEqual([
      { targetKind: "document", targetId: DOC_GATE, anchor: "汇总", origin: "link", locator: "blk-issue-revised", line: 0, ordinal: 0, authorText: "仍指向门禁汇总", snippet: "改源后只保留 仍指向门禁汇总 和 新的外部规格。", status: "ok", targetTitle: GATE_TITLE },
      { targetKind: "url", targetId: "https://example.com/revised", anchor: "", origin: "link", locator: "blk-issue-revised", line: 0, ordinal: 1, authorText: "新的外部规格", snippet: "改源后只保留 仍指向门禁汇总 和 新的外部规格。", status: "ok" },
    ])
    expect(JSON.stringify(editedIssue)).not.toContain("缺失的门禁小节")
    expect(JSON.stringify(editedIssue)).not.toContain("blk-issue-intro")
    const gateAfterIssueEdit = okDoc(w.service.documentReferences(OWNER_CALLER, gate.id))
    expect(incomingAt(gateAfterIssueEdit, "blk-issue-intro", 0)).toBeUndefined()
    expect(incomingAt(gateAfterIssueEdit, "blk-issue-intro", 1)).toBeUndefined()
    expect(incomingAt(gateAfterIssueEdit, "blk-issue-revised", 0)).toEqual({
      sourceKind: "issue", sourceId: ISS_ITEM, sourceTitle: ISSUE_TITLE, origin: "link", anchor: "汇总", locator: "blk-issue-revised", line: 0, ordinal: 0, authorText: "仍指向门禁汇总", snippet: "改源后只保留 仍指向门禁汇总 和 新的外部规格。",
    })
    const proposalAfterIssueEdit = okDoc(w.service.documentReferences(OWNER_CALLER, proposal.id))
    expect(incomingAt(proposalAfterIssueEdit, "blk-issue-targets", 1)).toBeUndefined()
    expect(proposalAfterIssueEdit.incoming).toEqual([])
    expect(okDoc(w.service.documentReferences(OWNER_CALLER, target.id)).incoming.map(entry => entry.sourceId)).not.toContain(ISS_ITEM)
    const edgesAfterIssueEdit = w.db.read(tx => tx.edges.listBySource(WORKSPACE, "issue", ISS_ITEM))
    expectEdgesMatchOutgoing(edgesAfterIssueEdit, editedIssue.outgoing)

    // 2. Edit the proposal source: old prose and old edges no longer show; new block/link/status follow.
    const latestProposal = docRecord(w, proposal.id)
    const revisedProposalBlocks: readonly Block[] = [
      heading("blk-proposal-h", 2, "关联提案：引用列表交付计划"),
      rich("blk-proposal-revised", [
        txt("修订后的提案只谈 "),
        link(`matter://doc/${DOC_TARGET}#blk-target-body`, "新的托管目标块"),
        txt(" 与 "),
        link(`matter://doc/${DOC_GATE}#汇总`, "门禁汇总"),
        txt("，以及 "),
        link("https://example.com/proposal-revised", "修订外链"),
        txt("。"),
      ]),
    ]
    updateDocumentContent(w.db, OWNER, { documentId: proposal.id, baseContentRev: latestProposal.contentRev, channel: { blocks: revisedProposalBlocks } })
    const revisedProposal = okDoc(w.service.documentReferences(OWNER_CALLER, proposal.id))
    expect(revisedProposal.nodes).toEqual([
      { kind: "heading", level: 2, inline: [{ kind: "text", text: "关联提案：引用列表交付计划" }] },
      { kind: "paragraph", inline: [{ kind: "text", text: "修订后的提案只谈 " }, { kind: "link", href: `matter://doc/${DOC_TARGET}#blk-target-body`, text: "新的托管目标块" }, { kind: "text", text: " 与 " }, { kind: "link", href: `matter://doc/${DOC_GATE}#汇总`, text: "门禁汇总" }, { kind: "text", text: "，以及 " }, { kind: "link", href: "https://example.com/proposal-revised", text: "修订外链" }, { kind: "text", text: "。" }] },
    ])
    expect(revisedProposal.outgoing).toEqual([
      { targetKind: "document", targetId: DOC_TARGET, anchor: "blk-target-body", origin: "link", locator: "blk-proposal-revised", line: 0, ordinal: 0, authorText: "新的托管目标块", snippet: "修订后的提案只谈 新的托管目标块 与 门禁汇总，以及 修订外链。", status: "ok", targetTitle: TARGET_TITLE },
      { targetKind: "document", targetId: DOC_GATE, anchor: "汇总", origin: "link", locator: "blk-proposal-revised", line: 0, ordinal: 1, authorText: "门禁汇总", snippet: "修订后的提案只谈 新的托管目标块 与 门禁汇总，以及 修订外链。", status: "ok", targetTitle: GATE_TITLE },
      { targetKind: "url", targetId: "https://example.com/proposal-revised", anchor: "", origin: "link", locator: "blk-proposal-revised", line: 0, ordinal: 2, authorText: "修订外链", snippet: "修订后的提案只谈 新的托管目标块 与 门禁汇总，以及 修订外链。", status: "ok" },
    ])
    expect(revisedProposal.nodes).not.toContainEqual(expect.objectContaining({ kind: "paragraph", inline: [{ kind: "text", text: "提案结尾：只读引用不复制正文。" }] }))
    const revisedProposalJson = JSON.stringify(revisedProposal)
    expect(revisedProposalJson).not.toContain("提案结尾")
    expect(revisedProposalJson).not.toContain("DSH 门禁汇总")
    expect(revisedProposalJson).not.toContain("blk-proposal-links")
    expect(revisedProposalJson).not.toContain("blk-proposal-todo")
    const targetAfterProposalEdit = okDoc(w.service.documentReferences(OWNER_CALLER, target.id))
    expect(incomingAt(targetAfterProposalEdit, "blk-proposal-links", 2)).toBeUndefined()
    expect(incomingAt(targetAfterProposalEdit, "blk-proposal-todo", 1)).toBeUndefined()
    expect(incomingAt(targetAfterProposalEdit, "blk-proposal-revised", 0)).toEqual({
      sourceKind: "document", sourceId: DOC_PROPOSAL, sourceTitle: PROPOSAL_TITLE, origin: "link", anchor: "blk-target-body", locator: "blk-proposal-revised", line: 0, ordinal: 0, authorText: "新的托管目标块", snippet: "修订后的提案只谈 新的托管目标块 与 门禁汇总，以及 修订外链。",
    })
    expectEdgesMatchOutgoing(w.db.read(tx => tx.edges.listBySource(WORKSPACE, "document", proposal.id)), revisedProposal.outgoing)

    // 3. Rewrite the checkout copy of the gate spec: anchors resolve against the current Markdown read from disk.
    const renamedGateMd = GATE.md.replace("## 汇总", "## 汇总（改）")
    expect(renamedGateMd).not.toBe(GATE.md)
    expect(readMarkdown(renamedGateMd).headings.some(entry => entry.slug === "汇总")).toBe(false)
    writeCheckoutFile(w.checkoutRoot, GATE_PATH, renamedGateMd)
    const renamedGate = docRecord(w, gate.id)
    expect(renamedGate.md).toBeUndefined()
    expect(renamedGate.blocks).toBeUndefined()
    const gateView = okDoc(w.service.documentReferences(OWNER_CALLER, gate.id))
    expect(gateView.nodes[2]).toEqual({ kind: "heading", level: 2, inline: [{ kind: "text", text: "汇总（改）" }] })
    expect(gateView.outgoing).toHaveLength(1)
    expect(gateView.outgoing[0]?.status).toBe("ok")
    expect(gateView.outgoing[0]?.line).toBe(3)
    const revisedIssueView = okIssue(w.service.issueReferences(OWNER_CALLER, item.id))
    expect(edgeAt(revisedIssueView, "blk-issue-revised", 0)).toMatchObject({ status: "anchor-invalid", targetTitle: GATE_TITLE, anchor: "汇总" })
    const revisedProposalView = okDoc(w.service.documentReferences(OWNER_CALLER, proposal.id))
    expect(edgeAt(revisedProposalView, "blk-proposal-revised", 1)).toMatchObject({ status: "anchor-invalid", targetTitle: GATE_TITLE, anchor: "汇总" })
    expect(edgeAt(revisedProposalView, "blk-proposal-revised", 0)).toMatchObject({ status: "ok", targetTitle: TARGET_TITLE })
    expect(edgeAt(revisedProposalView, "blk-proposal-revised", 2)).toMatchObject({ status: "ok", targetId: "https://example.com/proposal-revised" })
    const storedGate = docRecord(w, gate.id)
    expect(storedGate.md).toBeUndefined()
    expect(storedGate.blocks).toBeUndefined()
    // The real repository file is untouched by editing the checkout copy.
    expect(sha256(readFileSync(GATE.abs))).toBe(GATE.hash)
    expect(readFileSync(GATE.abs, "utf8")).toBe(GATE.md)

    // 4. Titles follow metadata edits without touching content or edges.
    const beforeMetaIssue = issueRecord(w, item.id)
    const beforeMetaEdges = w.db.read(tx => tx.edges.list(WORKSPACE))
    const renamedProposal = updateDocumentMeta(w.db, OWNER, { documentId: proposal.id, baseRev: docRecord(w, proposal.id).rev, patch: { title: "新提案标题（实时）" } })
    expect(renamedProposal.title).toBe("新提案标题（实时）")
    expect(renamedProposal.contentRev).toBe(revisedProposal ? docRecord(w, proposal.id).contentRev : 0)
    const issueAfterProposalRename = okIssue(w.service.issueReferences(OWNER_CALLER, item.id))
    expect(issueAfterProposalRename.linkedDocuments.find(document => document.documentId === proposal.id)).toEqual({ documentId: DOC_PROPOSAL, role: "proposal", title: "新提案标题（实时）", kind: "doc", source: "matter" })
    expect(JSON.stringify(issueAfterProposalRename)).not.toContain(PROPOSAL_TITLE)
    expect(issueAfterProposalRename.linkedDocuments.some(document => document.documentId === DOC_TARGET && document.title === TARGET_TITLE)).toBe(true)
    const targetRenamedView = okDoc(w.service.documentReferences(OWNER_CALLER, target.id))
    const incomingFromRenamedProposal = incomingAt(targetRenamedView, "blk-proposal-revised", 0)
    expect(incomingFromRenamedProposal?.sourceTitle).toBe("新提案标题（实时）")
    expect(JSON.stringify(targetRenamedView)).not.toContain(`"sourceTitle":"${PROPOSAL_TITLE}"`)

    const renamedIssue = updateIssue(w.db, OWNER, { issueId: item.id, baseRev: beforeMetaIssue.rev, patch: { title: "新工单标题（实时）" } })
    expect(renamedIssue.title).toBe("新工单标题（实时）")
    expect(renamedIssue.contentRev).toBe(beforeMetaIssue.contentRev)
    const openedAfterIssueRename = setIssueStatus(w.db, OWNER, { issueId: item.id, baseRev: renamedIssue.rev, status: "in_progress" })
    expect(openedAfterIssueRename.status).toBe("in_progress")
    expect(openedAfterIssueRename.rev).toBe(renamedIssue.rev + 1)
    const deliverablesAfterRename = okDoc(w.service.documentReferences(OWNER_CALLER, proposal.id)).deliverables
    expect(deliverablesAfterRename).toEqual([{ issueId: ISS_ITEM, role: "proposal", title: "新工单标题（实时）", issueType: "task", issueStatus: "in_progress" }])
    const gateAfterRename = okDoc(w.service.documentReferences(OWNER_CALLER, gate.id))
    expect(incomingAt(gateAfterRename, "blk-issue-revised", 0)?.sourceTitle).toBe("新工单标题（实时）")
    expect(incomingAt(gateAfterRename, "blk-proposal-revised", 1)?.sourceTitle).toBe("新提案标题（实时）")
    expect(JSON.stringify(gateAfterRename)).not.toContain(`"sourceTitle":"${ISSUE_TITLE}"`)
    const targetIssuerAfterRename = okDoc(w.service.documentReferences(OWNER_CALLER, target.id))
    expect(incomingAt(targetIssuerAfterRename, "blk-target-issueref", 0)).toBeUndefined()
    // The target's issueRef is still checked through the target's own outgoing view after the link-like edits above.
    expect(w.db.read(tx => tx.edges.list(WORKSPACE))).toEqual(beforeMetaEdges)
    expect(w.db.read(tx => tx.edges.listBySource(WORKSPACE, "document", target.id)).find(edge => edge.origin === "issueRef")).toBeDefined()

    // 5. Metadata edits leave content and edges alone; only the editable source holds the prose.
    const finalProposal = docRecord(w, proposal.id)
    const finalIssue = issueRecord(w, item.id)
    expect(finalProposal.md).toContain("修订后的提案只谈")
    expect(Array.isArray(finalProposal.blocks)).toBe(true)
    expect(JSON.stringify(finalProposal.blocks)).toContain("修订后的提案只谈")
    expect(finalIssue.md).toContain("改源后只保留")
    expect(Array.isArray(finalIssue.blocks)).toBe(true)
    expect(JSON.stringify(finalIssue.blocks)).toContain("改源后只保留")
    expect(revisedProposal.contentStatus).toBe("ok")
    expect(sha256(readFileSync(GATE.abs))).toBe(GATE.hash)
    expect(sha256(readFileSync(TIER.abs))).toBe(TIER.hash)
    expect(sha256(readFileSync(PLAN.abs))).toBe(PLAN.hash)
  })
})

// ---------------------------------------------------------------------------
// D. Deleted targets, trashed items and lost anchors stay visible as degraded references
// ---------------------------------------------------------------------------

describe("R1.8 引用验收：目标删除、恢复与失锚", () => {
  it("删除提案或废弃工单后原引用条目仍在并降级，恢复工单后出边、入边与关联工单重新出现", () => {
    const w = world()
    const { gate, proposal, target, item } = seed(w)
    const originalIssue = okIssue(w.service.issueReferences(OWNER_CALLER, item.id))
    const originalProposalEdge = edgeAt(originalIssue, "blk-issue-targets", 1)
    expect(originalProposalEdge).toMatchObject({ targetKind: "document", targetId: DOC_PROPOSAL, status: "ok", targetTitle: PROPOSAL_TITLE })
    const originalTargetView = okDoc(w.service.documentReferences(OWNER_CALLER, target.id))
    const originalIssueRef = edgeAt(originalTargetView, "blk-target-issueref", 0)
    expect(originalIssueRef).toMatchObject({ targetKind: "issue", targetId: ISS_ITEM, status: "ok", targetTitle: ISSUE_TITLE })

    // Delete the linked proposal: its own derived rows are cleared, inbound citations survive as degraded rows.
    expect(deleteDocument(w.db, OWNER, { documentId: proposal.id, mode: "cascade" })).toBeGreaterThanOrEqual(0)
    const afterDelete = okIssue(w.service.issueReferences(OWNER_CALLER, item.id))
    const dangling = edgeAt(afterDelete, "blk-issue-targets", 1)
    expect(dangling).toEqual({ ...citationOf(originalProposalEdge), status: "target-deleted" })
    expect(dangling).not.toHaveProperty("targetTitle")
    expect(dangling.authorText).toBe("提案的引用段落")
    expect(dangling.anchor).toBe("blk-proposal-links")
    expect(dangling.snippet).toBe(ISSUE_TARGETS_SNIPPET)
    expect(afterDelete.outgoing).toHaveLength(originalIssue.outgoing.length)
    expect(afterDelete.outgoing.filter(edge => edge.targetId === DOC_PROPOSAL)).toEqual([dangling])
    expect(afterDelete.linkedDocuments).toHaveLength(originalIssue.linkedDocuments.length - 1)
    expect(afterDelete.linkedDocuments.map(document => document.documentId)).not.toContain(DOC_PROPOSAL)
    expect(JSON.stringify(afterDelete)).not.toContain(PROPOSAL_TITLE)
    expect(w.service.documentReferences(OWNER_CALLER, proposal.id)).toEqual({ status: "unavailable" })
    expect(w.db.read(tx => tx.edges.listBySource(WORKSPACE, "document", proposal.id))).toEqual([])
    expect(w.db.read(tx => tx.edges.listByTarget(WORKSPACE, "document", proposal.id)).length).toBeGreaterThan(0)
    const gateAfterProposalDelete = okDoc(w.service.documentReferences(OWNER_CALLER, gate.id))
    expect(gateAfterProposalDelete.incoming.some(entry => entry.sourceId === DOC_PROPOSAL)).toBe(false)
    expect(gateAfterProposalDelete.incoming.some(entry => entry.sourceId === ISS_ITEM)).toBe(true)
    expect(gateAfterProposalDelete.deliverables.some(deliverable => deliverable.issueId === ISS_ITEM)).toBe(true)
    const targetAfterProposalDelete = okDoc(w.service.documentReferences(OWNER_CALLER, target.id))
    expect(targetAfterProposalDelete.incoming.some(entry => entry.sourceId === DOC_PROPOSAL)).toBe(false)
    expect(targetAfterProposalDelete.incoming.some(entry => entry.sourceId === ISS_ITEM)).toBe(true)
    // The work item points at a block of the deleted proposal: still target-deleted, never anchor-invalid or missing.
    expect(edgeAt(afterDelete, "blk-issue-targets", 1).status).toBe("target-deleted")
    expect(afterDelete.incoming).toEqual([
      { sourceKind: "document", sourceId: DOC_TARGET, sourceTitle: TARGET_TITLE, origin: "issueRef", anchor: "", locator: "blk-target-issueref", line: 0, ordinal: 0, authorText: ISS_ITEM, snippet: ISS_ITEM },
    ])

    // Trash the work item: readers see unavailable whole page; inbound citations keep source text and report target-deleted.
    trashIssue(w.db, OWNER, { issueId: item.id })
    expect(w.service.issueReferences(OWNER_CALLER, item.id)).toEqual({ status: "unavailable" })
    const targetAfterTrash = okDoc(w.service.documentReferences(OWNER_CALLER, target.id))
    const orphanedIssueRef = edgeAt(targetAfterTrash, "blk-target-issueref", 0)
    expect(orphanedIssueRef).toEqual({ ...citationOf(originalIssueRef), status: "target-deleted" })
    expect(orphanedIssueRef).not.toHaveProperty("targetTitle")
    expect(orphanedIssueRef.authorText).toBe(ISS_ITEM)
    expect(orphanedIssueRef.locator).toBe("blk-target-issueref")
    expect(targetAfterTrash.outgoing).toHaveLength(2)
    expect(targetAfterTrash.incoming).toEqual([])
    expect(targetAfterTrash.deliverables).toEqual([])
    const gateAfterTrash = okDoc(w.service.documentReferences(OWNER_CALLER, gate.id))
    expect(gateAfterTrash.incoming.some(entry => entry.sourceId === ISS_ITEM)).toBe(false)
    expect(gateAfterTrash.deliverables).toEqual([])
    expect(w.db.read(tx => tx.edges.listBySource(WORKSPACE, "issue", item.id))).toEqual([])
    expect(w.db.read(tx => tx.edges.listByTarget(WORKSPACE, "issue", item.id)).length).toBeGreaterThan(0)
    expect(w.db.read(tx => tx.links.listByDocument(target.id))).toHaveLength(1)

    // Restoring the item rebuilds its own edges and makes the surviving links and citations visible again.
    restoreIssue(w.db, OWNER, { issueId: item.id })
    const restoredIssue = okIssue(w.service.issueReferences(OWNER_CALLER, item.id))
    expect(restoredIssue.outgoing).toEqual(originalIssue.outgoing.map(edge => edge.targetId === DOC_PROPOSAL ? { ...citationOf(edge), status: "target-deleted" } : edge))
    expect(restoredIssue.outgoing).toHaveLength(originalIssue.outgoing.length)
    expect(restoredIssue.linkedDocuments.map(document => document.documentId)).not.toContain(DOC_PROPOSAL)
    expect(restoredIssue.linkedDocuments).toHaveLength(originalIssue.linkedDocuments.length - 1)
    expect(restoredIssue.incoming).toEqual([
      { sourceKind: "document", sourceId: DOC_TARGET, sourceTitle: TARGET_TITLE, origin: "issueRef", anchor: "", locator: "blk-target-issueref", line: 0, ordinal: 0, authorText: ISS_ITEM, snippet: ISS_ITEM },
    ])
    const targetAfterRestore = okDoc(w.service.documentReferences(OWNER_CALLER, target.id))
    expect(edgeAt(targetAfterRestore, "blk-target-issueref", 0)).toEqual(originalIssueRef)
    expect(targetAfterRestore.deliverables).toEqual([{ issueId: ISS_ITEM, role: "spec", title: ISSUE_TITLE, issueType: "task", issueStatus: "todo" }])
    // Incoming citations to the restored item come back from its live sources (the deleted proposal remains hidden).
    expect(targetAfterRestore.incoming).toHaveLength(1)
    expect(targetAfterRestore.incoming[0]).toMatchObject({ sourceKind: "issue", sourceId: ISS_ITEM })
    const gateAfterRestore = okDoc(w.service.documentReferences(OWNER_CALLER, gate.id))
    expect(incomingAt(gateAfterRestore, "blk-issue-intro", 0)?.sourceTitle).toBe(ISSUE_TITLE)
    expect(incomingAt(gateAfterRestore, "blk-issue-intro", 1)?.authorText).toBe("缺失的门禁小节")
    expect(gateAfterRestore.deliverables).toEqual([{ issueId: ISS_ITEM, role: "reference", title: ISSUE_TITLE, issueType: "task", issueStatus: "todo" }])
    const edgesAfterRestore = w.db.read(tx => tx.edges.listBySource(WORKSPACE, "issue", item.id))
    expectEdgesMatchOutgoing(edgesAfterRestore, restoredIssue.outgoing)
    expect(w.db.read(tx => tx.edges.list(WORKSPACE)).every(edge => !edge.sourceId.startsWith("ISS-") || edge.sourceId === ISS_ITEM)).toBe(true)
  })

  it("移除托管目标块后，指向该块的出边保留锚点与状态并标为 anchor-invalid，目标实时标题仍在", () => {
    const w = world()
    const { gate, target, proposal, item } = seed(w)
    const originalIssue = okIssue(w.service.issueReferences(OWNER_CALLER, item.id))
    const originalTargetEdge = edgeAt(originalIssue, "blk-issue-targets", 0)
    expect(originalTargetEdge).toMatchObject({ targetKind: "document", targetId: DOC_TARGET, anchor: "blk-target-heading", status: "ok", targetTitle: TARGET_TITLE })
    const originalProposal = okDoc(w.service.documentReferences(OWNER_CALLER, proposal.id))
    const originalProposalTargetEdge = edgeAt(originalProposal, "blk-proposal-links", 2)
    expect(originalProposalTargetEdge).toMatchObject({ status: "ok", targetTitle: TARGET_TITLE })

    const latestTarget = docRecord(w, target.id)
    updateDocumentContent(w.db, OWNER, {
      documentId: target.id,
      baseContentRev: latestTarget.contentRev,
      channel: { blocks: [paragraph("blk-target-body", "目标正文已改写，原标题块被移除。"), heading("blk-target-replacement", 2, "替换后的标题")] },
    })

    const revisedTarget = okDoc(w.service.documentReferences(OWNER_CALLER, target.id))
    expect(revisedTarget.title).toBe(TARGET_TITLE)
    expect(revisedTarget.nodes).toEqual([
      { kind: "paragraph", inline: [{ kind: "text", text: "目标正文已改写，原标题块被移除。" }] },
      { kind: "heading", level: 2, inline: [{ kind: "text", text: "替换后的标题" }] },
    ])
    expect(revisedTarget.outgoing).toEqual([])
    // Incoming entries list live source text that names this target; whether the anchor still exists is reported on the source's outgoing view.
    expect(revisedTarget.incoming).toHaveLength(3)
    expect(incomingAt(revisedTarget, "blk-issue-targets", 0)).toMatchObject({ sourceId: ISS_ITEM, anchor: "blk-target-heading", authorText: "托管目标的标题块" })
    expect(incomingAt(revisedTarget, "blk-proposal-links", 2)).toMatchObject({ sourceId: DOC_PROPOSAL, anchor: "blk-target-heading" })
    expect(incomingAt(revisedTarget, "blk-proposal-todo", 1)).toMatchObject({ sourceId: DOC_PROPOSAL, anchor: "blk-target-missing" })

    const issueView = okIssue(w.service.issueReferences(OWNER_CALLER, item.id))
    const lostAnchor = edgeAt(issueView, "blk-issue-targets", 0)
    expect(lostAnchor).toEqual({ ...citationOf(originalTargetEdge), status: "anchor-invalid", targetTitle: TARGET_TITLE })
    expect(lostAnchor.authorText).toBe("托管目标的标题块")
    expect(lostAnchor.snippet).toBe(ISSUE_TARGETS_SNIPPET)
    // The other citation in the same block still resolves.
    expect(edgeAt(issueView, "blk-issue-targets", 1)).toMatchObject({ targetId: DOC_PROPOSAL, status: "ok", targetTitle: PROPOSAL_TITLE })
    expect(issueView.outgoing).toHaveLength(originalIssue.outgoing.length)

    const proposalView = okDoc(w.service.documentReferences(OWNER_CALLER, proposal.id))
    expect(edgeAt(proposalView, "blk-proposal-links", 2)).toEqual({ ...citationOf(originalProposalTargetEdge), status: "anchor-invalid", targetTitle: TARGET_TITLE })
    expect(edgeAt(proposalView, "blk-proposal-todo", 1)).toEqual({
      targetKind: "document", targetId: DOC_TARGET, anchor: "blk-target-missing", origin: "link", locator: "blk-proposal-todo", line: 0, ordinal: 1, authorText: "已删除的托管块", snippet: PROPOSAL_TODO_SNIPPET, status: "anchor-invalid", targetTitle: TARGET_TITLE,
    })
    expect(edgeAt(proposalView, "blk-proposal-links", 0)).toMatchObject({ targetId: DOC_GATE, status: "ok", targetTitle: GATE_TITLE })

    // Incoming entries still report the target block the source text cited; they are not filtered by anchor validity.
    expect(incomingAt(revisedTarget, "blk-issue-targets", 0)?.anchor).toBe("blk-target-heading")
    const gateView = okDoc(w.service.documentReferences(OWNER_CALLER, gate.id))
    expect(incomingAt(gateView, "blk-proposal-links", 0)?.sourceTitle).toBe(PROPOSAL_TITLE)
    expect(incomingAt(gateView, "blk-proposal-todo", 0)).toMatchObject({ authorText: "尚未写好的小节", anchor: "不存在的标题", sourceId: DOC_PROPOSAL })
  })
})

// ---------------------------------------------------------------------------
// E. Authorization: real members, real personal tokens, filtering of every reference surface
// ---------------------------------------------------------------------------

const SECRET_TITLE = "私有方案（机密标题）"
const SECRET_BODY = "机密正文只属于所有者与管理员。"
const PUBLIC_TITLE = "公开规范（验收）"
const PUBLIC_ISSUE_TITLE = "公开工单：引用私有目标"

describe("R1.8 引用验收：权限与真实身份", () => {
  it("按真实令牌解析成员角色：私有目标仅所有者与管理员可读，成员看到降级出边且反查、关联文档、工单列表均不泄漏", async () => {
    const w = world()
    const secret = createDocument(w.db, OWNER, { requestId: req(), kind: "doc", source: "matter", title: SECRET_TITLE, md: "机密正文只属于所有者与管理员。", visibility: "private" })
    const publicDoc = createDocument(w.db, OWNER, {
      requestId: req(),
      kind: "doc",
      source: "matter",
      title: PUBLIC_TITLE,
      blocks: [
        rich("pub-blk", [
          txt("公开说明，引用 "),
          link(`matter://doc/${secret.id}`, "私有目标"),
          txt("、"),
          link(`matter://doc/${secret.id}#不存在`, "私有坏锚点"),
          txt("、"),
          link("matter://doc/DOC-9999", "不存在目标"),
          txt(" 与 "),
          link("https://example.com/pub", "公开外链"),
          txt("。"),
        ]),
      ],
    })
    expect(publicDoc.id).not.toBe(secret.id)
    const item = createIssue(w.db, OWNER, {
      requestId: req(),
      title: PUBLIC_ISSUE_TITLE,
      issueType: "task",
      blocks: [
        rich("iss-pub-blk", [txt("工单引用 "), link(`matter://doc/${secret.id}`, "私有方案"), txt(" 与 "), link(`matter://doc/${publicDoc.id}`, "公开规范"), txt("。")]),
      ],
    })
    linkDocument(w.db, OWNER, { issueId: item.id, documentId: secret.id, role: "spec" })
    linkDocument(w.db, OWNER, { issueId: item.id, documentId: publicDoc.id, role: "reference" })

    const admin = w.identity.addMember({ requestId: req(), workspaceId: WORKSPACE, email: "admin@example.com", name: "管理员", role: "admin" })
    const member = w.identity.addMember({ requestId: req(), workspaceId: WORKSPACE, email: "member@example.com", name: "成员", role: "member" })
    const viewer = w.identity.addMember({ requestId: req(), workspaceId: WORKSPACE, email: "viewer@example.com", name: "访客", role: "viewer" })
    expect(admin.userId).not.toBe(w.ownerId)
    expect(member.userId).not.toBe(admin.userId)
    expect(viewer.userId).not.toBe(member.userId)

    const ownerToken = issueToken(w, w.ownerId)
    const adminToken = issueToken(w, admin.userId)
    const memberToken = issueToken(w, member.userId)
    const viewerToken = issueToken(w, viewer.userId)

    const secretJsonMarker = [SECRET_TITLE, SECRET_BODY, secret.id, "私有目标", "私有坏锚点", "私有方案"].filter(marker => marker !== secret.id || true)

    // Owner and admin read the private document through the real host with real tokens.
    for (const token of [ownerToken.token, adminToken.token]) {
      const remote = remoteFor(w, token)
      const view = await remote.documentReferences(secret.id)
      const available = okDoc(view)
      expect(available.title).toBe(SECRET_TITLE)
      expect(available.visibility).toBe("private")
      expect(available.nodes).toEqual([{ kind: "paragraph", inline: [{ kind: "text", text: SECRET_BODY }] }])
      expect(available.outgoing).toEqual([])
      await expect(remote.issueReferences(item.id)).resolves.toMatchObject({
        status: "ok",
        linkedDocuments: expect.arrayContaining([expect.objectContaining({ documentId: secret.id, title: SECRET_TITLE, role: "spec" })]),
      })
    }

    const publicAvailable = okDoc(w.service.documentReferences(OWNER_CALLER, publicDoc.id))
    expect(publicAvailable.outgoing).toEqual([
      { targetKind: "document", targetId: secret.id, anchor: "", origin: "link", locator: "pub-blk", line: 0, ordinal: 0, authorText: "私有目标", snippet: "公开说明，引用 私有目标、私有坏锚点、不存在目标 与 公开外链。", status: "ok", targetTitle: SECRET_TITLE },
      { targetKind: "document", targetId: secret.id, anchor: "不存在", origin: "link", locator: "pub-blk", line: 0, ordinal: 1, authorText: "私有坏锚点", snippet: "公开说明，引用 私有目标、私有坏锚点、不存在目标 与 公开外链。", status: "anchor-invalid", targetTitle: SECRET_TITLE },
      { targetKind: "document", targetId: "DOC-9999", anchor: "", origin: "link", locator: "pub-blk", line: 0, ordinal: 2, authorText: "不存在目标", snippet: "公开说明，引用 私有目标、私有坏锚点、不存在目标 与 公开外链。", status: "unavailable" },
      { targetKind: "url", targetId: "https://example.com/pub", anchor: "", origin: "link", locator: "pub-blk", line: 0, ordinal: 3, authorText: "公开外链", snippet: "公开说明，引用 私有目标、私有坏锚点、不存在目标 与 公开外链。", status: "ok" },
    ])
    expect(publicAvailable.incoming).toEqual([
      { sourceKind: "issue", sourceId: item.id, sourceTitle: PUBLIC_ISSUE_TITLE, origin: "link", anchor: "", locator: "iss-pub-blk", line: 0, ordinal: 1, authorText: "公开规范", snippet: "工单引用 私有方案 与 公开规范。" },
    ])
    const secretIncoming = okDoc(w.service.documentReferences(OWNER_CALLER, secret.id)).incoming
    expect(secretIncoming).toHaveLength(3)
    expect(secretIncoming).toEqual(expect.arrayContaining([
      { sourceKind: "issue", sourceId: item.id, sourceTitle: PUBLIC_ISSUE_TITLE, origin: "link", anchor: "", locator: "iss-pub-blk", line: 0, ordinal: 0, authorText: "私有方案", snippet: "工单引用 私有方案 与 公开规范。" },
      { sourceKind: "document", sourceId: publicDoc.id, sourceTitle: PUBLIC_TITLE, origin: "link", anchor: "", locator: "pub-blk", line: 0, ordinal: 0, authorText: "私有目标", snippet: "公开说明，引用 私有目标、私有坏锚点、不存在目标 与 公开外链。" },
      { sourceKind: "document", sourceId: publicDoc.id, sourceTitle: PUBLIC_TITLE, origin: "link", anchor: "不存在", locator: "pub-blk", line: 0, ordinal: 1, authorText: "私有坏锚点", snippet: "公开说明，引用 私有目标、私有坏锚点、不存在目标 与 公开外链。" },
    ]))

    // Member and viewer: the private document is indistinguishable from a missing one.
    for (const token of [memberToken.token, viewerToken.token]) {
      const remote = remoteFor(w, token)
      const secretView = await remote.documentReferences(secret.id)
      expect(secretView).toEqual({ status: "unavailable" })
      expect(Object.keys(secretView)).toEqual(["status"])
      const serialized = JSON.stringify([secretView, await remote.issueReferences(secret.id)])
      for (const marker of secretJsonMarker) expect(serialized).not.toContain(marker)
      for (const field of ["nodes", "nodeLocators", "outgoing", "incoming", "deliverables", "linkedDocuments", "title", "contentStatus"]) expect(serialized).not.toContain(field)

      const publicView = okDoc(await remote.documentReferences(publicDoc.id))
      expect(publicView.title).toBe(PUBLIC_TITLE)
      expect(publicView.nodes).toHaveLength(1)
      expect(publicView.outgoing).toEqual([
        { targetKind: "document", targetId: secret.id, anchor: "", origin: "link", locator: "pub-blk", line: 0, ordinal: 0, authorText: "私有目标", snippet: "公开说明，引用 私有目标、私有坏锚点、不存在目标 与 公开外链。", status: "unavailable" },
        { targetKind: "document", targetId: secret.id, anchor: "不存在", origin: "link", locator: "pub-blk", line: 0, ordinal: 1, authorText: "私有坏锚点", snippet: "公开说明，引用 私有目标、私有坏锚点、不存在目标 与 公开外链。", status: "unavailable" },
        { targetKind: "document", targetId: "DOC-9999", anchor: "", origin: "link", locator: "pub-blk", line: 0, ordinal: 2, authorText: "不存在目标", snippet: "公开说明，引用 私有目标、私有坏锚点、不存在目标 与 公开外链。", status: "unavailable" },
        { targetKind: "url", targetId: "https://example.com/pub", anchor: "", origin: "link", locator: "pub-blk", line: 0, ordinal: 3, authorText: "公开外链", snippet: "公开说明，引用 私有目标、私有坏锚点、不存在目标 与 公开外链。", status: "ok" },
      ])
      for (const edge of publicView.outgoing) {
        expect(typeof edge.status).toBe("string")
        if (edge.targetKind === "document") expect("targetTitle" in edge).toBe(false)
      }
      // A forbidden target and a missing target have the same shape; only the citation the reader already sees survives.
      expect(Object.keys(publicView.outgoing[0] ?? {}).sort()).toEqual(Object.keys(publicView.outgoing[2] ?? {}).sort())
      expect(publicView.incoming).toEqual([
        { sourceKind: "issue", sourceId: item.id, sourceTitle: PUBLIC_ISSUE_TITLE, origin: "link", anchor: "", locator: "iss-pub-blk", line: 0, ordinal: 1, authorText: "公开规范", snippet: "工单引用 私有方案 与 公开规范。" },
      ])
      expect(publicView.deliverables).toEqual([{ issueId: item.id, role: "reference", title: PUBLIC_ISSUE_TITLE, issueType: "task", issueStatus: "todo" }])
      expect(JSON.stringify(publicView)).not.toContain(SECRET_TITLE)
      expect(JSON.stringify(publicView)).not.toContain(SECRET_BODY)

      const issueView = okIssue(await remote.issueReferences(item.id))
      expect(issueView.title).toBe(PUBLIC_ISSUE_TITLE)
      expect(issueView.outgoing).toEqual([
        { targetKind: "document", targetId: secret.id, anchor: "", origin: "link", locator: "iss-pub-blk", line: 0, ordinal: 0, authorText: "私有方案", snippet: "工单引用 私有方案 与 公开规范。", status: "unavailable" },
        { targetKind: "document", targetId: publicDoc.id, anchor: "", origin: "link", locator: "iss-pub-blk", line: 0, ordinal: 1, authorText: "公开规范", snippet: "工单引用 私有方案 与 公开规范。", status: "ok", targetTitle: PUBLIC_TITLE },
      ])
      expect("targetTitle" in (issueView.outgoing[0] ?? {})).toBe(false)
      expect(issueView.linkedDocuments).toEqual([{ documentId: publicDoc.id, role: "reference", title: PUBLIC_TITLE, kind: "doc", source: "matter" }])
      expect(issueView.incoming).toEqual([])
      const serializedIssue = JSON.stringify(issueView)
      expect(serializedIssue).not.toContain(SECRET_TITLE)
      expect(serializedIssue).not.toContain(SECRET_BODY)
    }

    // Live recheck: promote the member to admin on the same token, then demote to viewer.
    w.identity.setRole({ workspaceId: WORKSPACE, userId: member.userId, role: "admin" })
    const promoted = okDoc(await remoteFor(w, memberToken.token).documentReferences(secret.id))
    expect(promoted.title).toBe(SECRET_TITLE)
    expect(promoted.nodes).toEqual([{ kind: "paragraph", inline: [{ kind: "text", text: SECRET_BODY }] }])
    expect(okIssue(await remoteFor(w, memberToken.token).issueReferences(item.id)).linkedDocuments.map(document => document.documentId)).toContain(secret.id)
    expect(okDoc(await remoteFor(w, memberToken.token).documentReferences(publicDoc.id)).outgoing[0]).toMatchObject({ status: "ok", targetTitle: SECRET_TITLE })
    w.identity.setRole({ workspaceId: WORKSPACE, userId: member.userId, role: "viewer" })
    const demoted = await remoteFor(w, memberToken.token).documentReferences(secret.id)
    expect(demoted).toEqual({ status: "unavailable" })
    expect(JSON.stringify(demoted)).not.toContain(SECRET_TITLE)
    expect(okDoc(await remoteFor(w, memberToken.token).documentReferences(publicDoc.id)).outgoing[0]).toMatchObject({ status: "unavailable" })
    expect(JSON.stringify(okIssue(await remoteFor(w, memberToken.token).issueReferences(item.id)))).not.toContain(SECRET_TITLE)

    // Removing a member revokes their tokens immediately; membership alone is not the only gate.
    expect(w.identity.removeMember({ workspaceId: WORKSPACE, userId: member.userId })).toBe(true)
    expect(authenticate(w.identity, WORKSPACE, memberToken.token)).toBeUndefined()
    expect(w.identity.verifyPersonalToken({ token: memberToken.token })).toBeUndefined()
    expect(w.identity.revokePersonalToken({ userId: viewer.userId, tokenId: viewerToken.tokenId })).toBe(true)
    expect(authenticate(w.identity, WORKSPACE, viewerToken.token)).toBeUndefined()
    expect(w.identity.verifyPersonalToken({ token: viewerToken.token })).toBeUndefined()
    // Another user cannot revoke a token it does not own.
    expect(w.identity.revokePersonalToken({ userId: admin.userId, tokenId: ownerToken.tokenId })).toBe(false)
    expect(authenticate(w.identity, WORKSPACE, ownerToken.token)).toBeDefined()
    // Admin keeps access throughout; the private record and derived rows were never modified by reads.
    expect(okDoc(await remoteFor(w, adminToken.token).documentReferences(secret.id)).title).toBe(SECRET_TITLE)
    expect(docRecord(w, secret.id).visibility).toBe("private")
    expect(w.db.read(tx => tx.edges.listBySource(WORKSPACE, "document", secret.id))).toEqual([])

    // A short-lived token stops authenticating after its TTL.
    const shortLived = issueToken(w, admin.userId, { ttlMs: 1_000 })
    expect(authenticate(w.identity, WORKSPACE, shortLived.token)?.role).toBe("admin")
    w.advanceClock(2_000)
    expect(authenticate(w.identity, WORKSPACE, shortLived.token)).toBeUndefined()
    expect(w.identity.verifyPersonalToken({ token: shortLived.token })).toBeUndefined()
    // The non-expiring tokens issued earlier still work.
    expect(okDoc(await remoteFor(w, adminToken.token).documentReferences(secret.id)).title).toBe(SECRET_TITLE)
  })

  it("未知身份、失效令牌、跨工作区、缺失记录与关闭数据库都返回 unavailable，不回落为部署所有者", async () => {
    const w = world()
    const { gate, item } = seedReposForUnknown(w)

    expect(authenticate(w.identity, WORKSPACE, "invalid-token")).toBeUndefined()
    expect(w.service.documentReferences(undefined, gate.id)).toEqual({ status: "unavailable" })
    expect(w.service.issueReferences(undefined, item.id)).toEqual({ status: "unavailable" })
    expect(w.service.documentReferences(OWNER_CALLER, "DOC-9999")).toEqual({ status: "unavailable" })
    expect(w.service.issueReferences(OWNER_CALLER, "ISS-9999")).toEqual({ status: "unavailable" })
    expect(w.service.documentReferences(OWNER_CALLER, item.id)).toEqual({ status: "unavailable" })
    expect(w.service.issueReferences(OWNER_CALLER, gate.id)).toEqual({ status: "unavailable" })
    expect(okDoc(w.service.documentReferences(OWNER_CALLER, gate.id)).title).toBe(GATE_TITLE)

    // A recognized-service identity that is not a workspace principal is refused, not treated as the owner.
    const serviceScope = scoped(w.ctx, invocationWith({ kind: "service" }))
    await expect(serviceScope.documentReferences(gate.id)).resolves.toEqual({ status: "unavailable" })
    await expect(serviceScope.issueReferences(item.id)).resolves.toEqual({ status: "unavailable" })
    // Without any invocation the host exposes its documented deployment-owner fallback.
    const bare = w.ctx.reflect.get("matterReferences") as ReferencesRemoteService
    await expect(bare.documentReferences(gate.id)).resolves.toEqual(okDoc(w.service.documentReferences(OWNER_CALLER, gate.id)))

    // A token whose owner belongs only to the first workspace cannot read another workspace's records.
    const secondWorkspaceId = w.identity.createWorkspace({ requestId: req(), name: "第二工作区", slug: "matter-acceptance-two", ownerUserId: w.ownerId })
    expect(secondWorkspaceId).not.toBe(WORKSPACE)
    expect(authenticate(w.identity, secondWorkspaceId, issueToken(w, w.ownerId).token)).toBeDefined()
    const crossPrincipal = authenticate(w.identity, secondWorkspaceId, issueToken(w, w.ownerId).token)
    if (crossPrincipal === undefined) throw new Error("expected a second-workspace principal")
    const crossRemote = scoped(w.ctx, invocationWith(crossPrincipal))
    await expect(crossRemote.documentReferences(gate.id)).resolves.toEqual({ status: "unavailable" })
    await expect(crossRemote.issueReferences(item.id)).resolves.toEqual({ status: "unavailable" })
    const crossCaller: CallerIdentity = { actor: { kind: "member", actorId: crossPrincipal.memberId, workspaceId: secondWorkspaceId }, role: crossPrincipal.role }
    expect(w.service.documentReferences(crossCaller, gate.id)).toEqual({ status: "unavailable" })
    expect(w.service.issueReferences(crossCaller, item.id)).toEqual({ status: "unavailable" })
    // A member of the first workspace cannot resolve into the second workspace either.
    const outsider = w.identity.addMember({ requestId: req(), workspaceId: WORKSPACE, email: "outsider@example.com", name: "第一工作区成员", role: "viewer" })
    const outsiderToken = issueToken(w, outsider.userId)
    expect(authenticate(w.identity, secondWorkspaceId, outsiderToken.token)).toBeUndefined()
    expect(authenticate(w.identity, WORKSPACE, outsiderToken.token)?.role).toBe("viewer")

    // Closed store: both the service and the mounted Remote degrade to unavailable without rejecting.
    const ownerRemote = remoteFor(w, issueToken(w, w.ownerId).token)
    w.db.close()
    expect(w.service.documentReferences(OWNER_CALLER, gate.id)).toEqual({ status: "unavailable" })
    expect(w.service.issueReferences(OWNER_CALLER, item.id)).toEqual({ status: "unavailable" })
    await expect(ownerRemote.documentReferences(gate.id)).resolves.toEqual({ status: "unavailable" })
    await expect(ownerRemote.issueReferences(item.id)).resolves.toEqual({ status: "unavailable" })
  })
})

/** A world with repository rules and one live work item for identity/availability checks. */
function seedReposForUnknown(w: World): { readonly gate: DocumentRecord; readonly item: IssueRecord } {
  const { gate } = seedRepos(w)
  const item = createIssue(w.db, OWNER, { requestId: req(), title: "未知身份验收工单", issueType: "task", blocks: [paragraph("unknown-iss-blk", "工单正文")] })
  return { gate, item }
}

// ---------------------------------------------------------------------------
// F. Unreadable source bodies keep their relationships and report degraded status
// ---------------------------------------------------------------------------

describe("R1.8 引用验收：坏正文与取不到", () => {
  it("托管源正文损坏时页面保留关系并给出 source-unavailable，指向它的出边逐条降级且仍带实时标题", async () => {
    const w = world()
    const healthyDoc = createDocument(w.db, OWNER, { requestId: req(), kind: "doc", source: "matter", title: "健康目标文档", blocks: [paragraph("healthy-blk", "健康正文。")] })
    const brokenDoc = createDocument(w.db, OWNER, {
      requestId: req(),
      kind: "doc",
      source: "matter",
      title: "损坏正文的托管文档",
      blocks: [rich("broken-blk", [txt("旧正文 "), link(`matter://doc/${healthyDoc.id}`, "健康目标"), txt(" 与 "), link("matter://doc/DOC-9999", "旧的不存在目标")])],
    })
    const brokenIssue = createIssue(w.db, OWNER, {
      requestId: req(),
      title: "损坏正文的工单",
      issueType: "task",
      blocks: [rich("broken-iss-blk", [txt("旧工单 "), link(`matter://doc/${healthyDoc.id}`, "健康目标")])],
    })
    const probeDoc = createDocument(w.db, OWNER, {
      requestId: req(),
      kind: "doc",
      source: "matter",
      title: "探针文档",
      blocks: [rich("probe-blk", [txt("查看 "), link(`matter://doc/${brokenDoc.id}`, "坏文档"), txt(" 与 "), link(`matter://issue/${brokenIssue.id}`, "坏工单"), txt(" 和 "), link(`matter://doc/${healthyDoc.id}`, "健康目标"), txt("。")])],
    })
    linkDocument(w.db, OWNER, { issueId: brokenIssue.id, documentId: brokenDoc.id, role: "reference" })

    // Before damage everything resolves and both directions are visible.
    const beforeProbe = okDoc(w.service.documentReferences(OWNER_CALLER, probeDoc.id))
    expect(beforeProbe.outgoing).toEqual([
      { targetKind: "document", targetId: brokenDoc.id, anchor: "", origin: "link", locator: "probe-blk", line: 0, ordinal: 0, authorText: "坏文档", snippet: "查看 坏文档 与 坏工单 和 健康目标。", status: "ok", targetTitle: "损坏正文的托管文档" },
      { targetKind: "issue", targetId: brokenIssue.id, anchor: "", origin: "link", locator: "probe-blk", line: 0, ordinal: 1, authorText: "坏工单", snippet: "查看 坏文档 与 坏工单 和 健康目标。", status: "ok", targetTitle: "损坏正文的工单" },
      { targetKind: "document", targetId: healthyDoc.id, anchor: "", origin: "link", locator: "probe-blk", line: 0, ordinal: 2, authorText: "健康目标", snippet: "查看 坏文档 与 坏工单 和 健康目标。", status: "ok", targetTitle: "健康目标文档" },
    ])
    const beforeBrokenIssue = okIssue(w.service.issueReferences(OWNER_CALLER, brokenIssue.id))
    expect(beforeBrokenIssue.outgoing).toHaveLength(1)
    expect(beforeBrokenIssue.linkedDocuments).toEqual([{ documentId: brokenDoc.id, role: "reference", title: "损坏正文的托管文档", kind: "doc", source: "matter" }])
    const beforeBrokenDoc = okDoc(w.service.documentReferences(OWNER_CALLER, brokenDoc.id))
    expect(beforeBrokenDoc.contentStatus).toBe("ok")
    expect(okDoc(w.service.documentReferences(OWNER_CALLER, brokenDoc.id)).deliverables).toHaveLength(1)

    // Simulate a store whose body no longer parses: write the raw row without the domain projection refresh, so old derived edges remain.
    const storedDoc = docRecord(w, brokenDoc.id)
    const storedIssue = issueRecord(w, brokenIssue.id)
    w.db.transaction(tx => {
      tx.documents.updateContent(brokenDoc.id, storedDoc.contentRev, { md: "坏掉的托管正文", blocks: "not-a-block-array" }, Date.now())
      tx.issues.updateContent(brokenIssue.id, storedIssue.contentRev, { md: "坏掉的工单正文", blocks: "not-a-block-array" }, Date.now())
    })
    expect(w.db.read(tx => tx.edges.listBySource(WORKSPACE, "document", brokenDoc.id))).toHaveLength(2)

    // The damaged document page: still available, body unavailable, relationships kept.
    const brokenDocView = okDoc(w.service.documentReferences(OWNER_CALLER, brokenDoc.id))
    expect(brokenDocView.contentStatus).toBe("source-unavailable")
    expect(brokenDocView.nodes).toEqual([])
    expect(brokenDocView.nodeLocators).toEqual([])
    expect(brokenDocView.title).toBe("损坏正文的托管文档")
    expect(brokenDocView.outgoing).toEqual([
      { targetKind: "document", targetId: healthyDoc.id, anchor: "", origin: "link", locator: "broken-blk", line: 0, ordinal: 0, authorText: "健康目标", snippet: "旧正文 健康目标 与 旧的不存在目标", status: "ok", targetTitle: "健康目标文档" },
      { targetKind: "document", targetId: "DOC-9999", anchor: "", origin: "link", locator: "broken-blk", line: 0, ordinal: 1, authorText: "旧的不存在目标", snippet: "旧正文 健康目标 与 旧的不存在目标", status: "unavailable" },
    ])
    expect(brokenDocView.deliverables).toEqual([{ issueId: brokenIssue.id, role: "reference", title: "损坏正文的工单", issueType: "task", issueStatus: "todo" }])
    expect(brokenDocView.incoming).toEqual([expect.objectContaining({ sourceKind: "document", sourceId: probeDoc.id, authorText: "坏文档", snippet: "查看 坏文档 与 坏工单 和 健康目标。" })])
    await expect(remoteFor(w, issueToken(w, w.ownerId).token).documentReferences(brokenDoc.id)).resolves.toEqual(brokenDocView)

    // The damaged issue page: same guarantees on the issue surface.
    const brokenIssueView = okIssue(w.service.issueReferences(OWNER_CALLER, brokenIssue.id))
    expect(brokenIssueView.contentStatus).toBe("source-unavailable")
    expect(brokenIssueView.nodes).toEqual([])
    expect(brokenIssueView.nodeLocators).toEqual([])
    expect(brokenIssueView.title).toBe("损坏正文的工单")
    expect(brokenIssueView.issueStatus).toBe("todo")
    expect(brokenIssueView.outgoing).toEqual([{ targetKind: "document", targetId: healthyDoc.id, anchor: "", origin: "link", locator: "broken-iss-blk", line: 0, ordinal: 0, authorText: "健康目标", snippet: "旧工单 健康目标", status: "ok", targetTitle: "健康目标文档" }])
    expect(brokenIssueView.linkedDocuments).toEqual([{ documentId: brokenDoc.id, role: "reference", title: "损坏正文的托管文档", kind: "doc", source: "matter" }])
    expect(brokenIssueView.incoming).toEqual([
      { sourceKind: "document", sourceId: probeDoc.id, sourceTitle: "探针文档", origin: "link", anchor: "", locator: "probe-blk", line: 0, ordinal: 1, authorText: "坏工单", snippet: "查看 坏文档 与 坏工单 和 健康目标。" },
    ])
    await expect(remoteFor(w, issueToken(w, w.ownerId).token).issueReferences(brokenIssue.id)).resolves.toEqual(brokenIssueView)

    // Citations pointing at the damaged records keep their row, author text and snippet, and report source-unavailable.
    const probeView = okDoc(w.service.documentReferences(OWNER_CALLER, probeDoc.id))
    expect(probeView.contentStatus).toBe("ok")
    expect(probeView.outgoing).toEqual([
      { targetKind: "document", targetId: brokenDoc.id, anchor: "", origin: "link", locator: "probe-blk", line: 0, ordinal: 0, authorText: "坏文档", snippet: "查看 坏文档 与 坏工单 和 健康目标。", status: "source-unavailable", targetTitle: "损坏正文的托管文档" },
      { targetKind: "issue", targetId: brokenIssue.id, anchor: "", origin: "link", locator: "probe-blk", line: 0, ordinal: 1, authorText: "坏工单", snippet: "查看 坏文档 与 坏工单 和 健康目标。", status: "source-unavailable", targetTitle: "损坏正文的工单" },
      { targetKind: "document", targetId: healthyDoc.id, anchor: "", origin: "link", locator: "probe-blk", line: 0, ordinal: 2, authorText: "健康目标", snippet: "查看 坏文档 与 坏工单 和 健康目标。", status: "ok", targetTitle: "健康目标文档" },
    ])
    // A healthy sibling target still resolves in the same list.
    expect(probeView.outgoing[2]?.status).toBe("ok")

    // Incoming lookups from the healthy target still list the damaged sources by their live titles.
    const healthyView = okDoc(w.service.documentReferences(OWNER_CALLER, healthyDoc.id))
    expect(healthyView.contentStatus).toBe("ok")
    expect(healthyView.incoming).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceKind: "issue", sourceId: brokenIssue.id, sourceTitle: "损坏正文的工单" }),
      expect.objectContaining({ sourceKind: "document", sourceId: brokenDoc.id, sourceTitle: "损坏正文的托管文档" }),
      expect.objectContaining({ sourceKind: "document", sourceId: probeDoc.id, sourceTitle: "探针文档" }),
    ]))
    expect(healthyView.deliverables).toEqual([])
    // The stored damaged bodies never enter any returned projection.
    for (const view of [brokenDocView, brokenIssueView, probeView, healthyView]) {
      expect(JSON.stringify(view)).not.toContain("not-a-block-array")
      expect(JSON.stringify(view)).not.toContain("坏掉的托管正文")
      expect(JSON.stringify(view)).not.toContain("坏掉的工单正文")
    }
    // Reads did not repair or delete the stored derived rows.
    expect(w.db.read(tx => tx.edges.listBySource(WORKSPACE, "document", brokenDoc.id))).toHaveLength(2)
    expect(w.db.read(tx => tx.edges.listBySource(WORKSPACE, "issue", brokenIssue.id))).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// G. Repository-owned text is immutable from this surface; stale writes are rejected
// ---------------------------------------------------------------------------

describe("R1.8 引用验收：仓库原文只读与写入冲突", () => {
  it("仓库文档不存正文、拒绝内容写入，读取只读磁盘，元数据与托管文档写入契约保持", () => {
    const w = world()
    seedRepos(w)
    const diskHashes = { gate: sha256(readFileSync(GATE.abs)), tier: sha256(readFileSync(TIER.abs)), plan: sha256(readFileSync(PLAN.abs)) }
    expect(diskHashes).toEqual({ gate: GATE.hash, tier: TIER.hash, plan: PLAN.hash })
    for (const [record, source] of [[docRecord(w, DOC_GATE), GATE], [docRecord(w, DOC_TIER), TIER], [docRecord(w, DOC_PLAN), PLAN]] as const) {
      expect(record.source).toBe("repo")
      expect(record.md).toBeUndefined()
      expect(record.blocks).toBeUndefined()
      expect(sha256(readFileSync(source.abs))).toBe(source.hash)
    }
    // Reading through the service never writes the cache or the repository files.
    for (const id of [DOC_GATE, DOC_TIER, DOC_PLAN]) {
      const view = okDoc(w.service.documentReferences(OWNER_CALLER, id))
      expect(view.contentStatus).toBe("ok")
      expect(view.nodes.length).toBeGreaterThan(0)
    }
    expect(docRecord(w, DOC_GATE).md).toBeUndefined()
    expect(docRecord(w, DOC_TIER).md).toBeUndefined()
    expect(docRecord(w, DOC_PLAN).md).toBeUndefined()
    expect({ gate: sha256(readFileSync(GATE.abs)), tier: sha256(readFileSync(TIER.abs)), plan: sha256(readFileSync(PLAN.abs)) }).toEqual(diskHashes)

    const gateBefore = docRecord(w, DOC_GATE)
    // Repository rows never accept content writes, whether blocks, Markdown or both.
    expect(() => updateDocumentContent(w.db, OWNER, { documentId: DOC_GATE, baseContentRev: gateBefore.contentRev, channel: { blocks: [paragraph("illegal-blk", "试图把仓库规范改成托管块")] } })).toThrow(/repository-owned/)
    expect(() => updateDocumentContent(w.db, OWNER, { documentId: DOC_GATE, baseContentRev: gateBefore.contentRev, channel: { md: "# 改写" } })).toThrow(/repository-owned/)
    expect(() => updateDocumentContent(w.db, OWNER, { documentId: DOC_GATE, baseContentRev: gateBefore.contentRev, channel: { md: "# 改写", blocks: [paragraph("both-blk", "两种表示")] } as never })).toThrow(/repository-owned/)
    expect(docRecord(w, DOC_GATE)).toEqual(gateBefore)
    expect(docRecord(w, DOC_GATE).md).toBeUndefined()
    expect(sha256(readFileSync(GATE.abs))).toBe(GATE.hash)
    expect(readFileSync(GATE.abs, "utf8")).toBe(GATE.md)

    // Metadata edits require the current record revision and a non-empty patch; accepted metadata never touches disk.
    expect(() => updateDocumentMeta(w.db, OWNER, { documentId: DOC_GATE, baseRev: gateBefore.rev - 1, patch: { title: "不该生效的标题" } })).toThrow(/at rev|storage\/conflict/)
    expect(() => updateDocumentMeta(w.db, OWNER, { documentId: DOC_GATE, baseRev: gateBefore.rev, patch: {} })).toThrow(/document update carries no fields/)
    expect(docRecord(w, DOC_GATE)).toEqual(gateBefore)
    const renamed = updateDocumentMeta(w.db, OWNER, { documentId: DOC_GATE, baseRev: gateBefore.rev, patch: { title: "门禁映射（实时标题）" } })
    expect(renamed.source).toBe("repo")
    expect(renamed.title).toBe("门禁映射（实时标题）")
    expect(renamed.md).toBeUndefined()
    expect(renamed.blocks).toBeUndefined()
    expect(docRecord(w, DOC_GATE).rev).toBe(gateBefore.rev + 1)
    expect(sha256(readFileSync(GATE.abs))).toBe(GATE.hash)
    expect(sha256(readFileSync(TIER.abs))).toBe(TIER.hash)
    expect(sha256(readFileSync(PLAN.abs))).toBe(PLAN.hash)

    // A repository row without a configured checkout degrades to source-unavailable instead of failing.
    const unknownRepo = createDocument(w.db, OWNER, { requestId: req(), kind: "doc", source: "repo", title: "未知仓库", repoId: "missing-repo", repoPath: "docs/a.md" })
    expect(okDoc(w.service.documentReferences(OWNER_CALLER, unknownRepo.id))).toMatchObject({
      status: "ok", contentStatus: "source-unavailable", nodes: [], nodeLocators: [],
    })

    // Managed documents reject writes based on stale revisions too, keeping the source of truth consistent.
    const target = createDocument(w.db, OWNER, { requestId: req(), kind: "doc", source: "matter", title: "写入冲突验收目标", blocks: [paragraph("conflict-blk", "第一版正文")] })
    expect(() => updateDocumentContent(w.db, OWNER, { documentId: target.id, baseContentRev: target.contentRev - 1, channel: { md: "第二版正文" } })).toThrow(/contentRev|storage\/conflict/)
    expect(docRecord(w, target.id).md).toBe(target.md)
    expect(docRecord(w, target.id).contentRev).toBe(target.contentRev)
    const next = updateDocumentContent(w.db, OWNER, { documentId: target.id, baseContentRev: target.contentRev, channel: { md: "第二版正文" } })
    expect(next.md).toBe("第二版正文")
    const view = okDoc(w.service.documentReferences(OWNER_CALLER, target.id))
    expect(view.nodes).toEqual([{ kind: "paragraph", inline: [{ kind: "text", text: "第二版正文" }] }])
    expect(JSON.stringify(view)).not.toContain("第一版正文")
  })
})

// ---------------------------------------------------------------------------
// H. Derived relationships are rebuildable and come only from source text
// ---------------------------------------------------------------------------

describe("R1.8 引用验收：派生关系可重建与来源核对", () => {
  it("清空派生关系后仅从真实源重建即得到相同结果，来源文字变化会改变出边，工单与文档各自只保留算出的边", () => {
    const w = world()
    const { gate, proposal, target, item } = seed(w)
    const snapshot = () => w.db.read(tx => tx.edges.list(WORKSPACE))
    const strip = (edge: EntityEdgeRecord) => ({ ...edge })
    const initial = snapshot().map(strip)
    expect(initial.length).toBeGreaterThan(20)
    // Every stored edge must be derivable from exactly one source's current text, with origin limited to the two extractors.
    const allowedOrigins = new Set(["link", "docRef", "issueRef"])
    for (const edge of initial) {
      expect(allowedOrigins.has(edge.origin)).toBe(true)
      expect(edge.anchor.startsWith("#")).toBe(false)
      if (edge.origin === "docRef") expect(edge.targetKind).toBe("document")
      if (edge.origin === "issueRef") expect(edge.targetKind).toBe("issue")
      const records = w.db.read(tx => ({
        doc: edge.sourceKind === "document" ? tx.documents.get(edge.sourceId) : undefined,
        issue: edge.sourceKind === "issue" ? tx.issues.get(edge.sourceId) : undefined,
      }))
      // Repository sources read from the checkout; managed sources are block trees exported to Markdown, so their snippet is checked against the plain inline text instead.
      const repoRow = records.doc?.source === "repo"
      if (repoRow) {
        expect(records.doc?.md).toBeUndefined()
        expect(readFileSync(join(w.checkoutRoot, records.doc?.repoPath ?? ""), "utf8")).toContain(edge.snippet)
      } else {
        const managedMd = records.doc?.md ?? records.issue?.md ?? ""
        expect(managedMd.length).toBeGreaterThan(0)
        expect(records.doc?.blocks !== undefined || records.issue?.blocks !== undefined).toBe(true)
        const managedBlocks = (records.doc?.blocks ?? records.issue?.blocks ?? []) as unknown as readonly Block[]
        if (edge.origin === "link") expect(inlinePlain(managedBlocks)).toContain(edge.snippet)
        else expect(JSON.stringify(managedBlocks)).toContain(`"ref":"${edge.snippet}"`)
      }
      if (edge.targetKind === "document" || edge.targetKind === "issue") expect(edge.targetId).not.toBe(edge.sourceId)
      if (edge.sourceKind === "document" && edge.sourceId === DOC_GATE) expect(edge.line).toBeGreaterThan(0)
    }
    // The only edge kinds present are links inside blocks, explicit doc/issue refs, and Markdown links.
    expect(new Set(initial.map(edge => edge.origin))).toEqual(new Set(["link", "docRef", "issueRef"]))
    expect(new Set(initial.map(edge => edge.targetKind))).toEqual(new Set(["document", "issue", "url"]))
    const gateRows = initial.filter(edge => edge.sourceKind === "document" && edge.sourceId === DOC_GATE)
    const tierRows = initial.filter(edge => edge.sourceKind === "document" && edge.sourceId === DOC_TIER)
    // Repository rows carry 1-based Markdown line numbers as locators; the real gate file cites one external URL on line 3 and the tier table cites 21.
    expect(gateRows.map(edge => edge.locator)).toEqual(["3"])
    expect(tierRows).toHaveLength(21)
    expect(tierRows.every(edge => /^\d+$/.test(edge.locator) && Number(edge.locator) > 0 && edge.targetKind === "url")).toBe(true)
    // Managed sources record line 0 and a real block locator; repository sources record Markdown line numbers.
    for (const edge of initial) {
      if (edge.sourceKind === "document" && edge.sourceId.startsWith("DOC-") && Number(edge.sourceId.slice(4)) <= 3) {
        expect(edge.locator).toMatch(/^\d+$/)
        expect(edge.line).toBeGreaterThan(0)
      } else {
        expect(edge.line).toBe(0)
        expect(edge.origin === "docRef" || edge.origin === "issueRef" || edge.locator.startsWith("blk-")).toBe(true)
      }
    }

    // Clear every derived edge and replay only the domain projection refresh on unmodified sources.
    const derivedBefore = snapshot()
    w.db.transaction(tx => { tx.edges.clearAll(WORKSPACE) })
    expect(snapshot()).toEqual([])
    // Reads do not rebuild and never invent edges when the derived table is empty.
    for (const id of [DOC_GATE, DOC_TIER, DOC_PLAN, DOC_TARGET, DOC_PROPOSAL]) {
      const view = okDoc(w.service.documentReferences(OWNER_CALLER, id))
      expect(view.outgoing).toEqual([])
      expect(view.incoming).toEqual([])
      expect(view.nodes.length).toBeGreaterThan(0)
    }
    const emptyIssue = okIssue(w.service.issueReferences(OWNER_CALLER, item.id))
    expect(emptyIssue.outgoing).toEqual([])
    expect(emptyIssue.incoming).toEqual([])
    expect(emptyIssue.nodes.length).toBeGreaterThan(0)
    expect(emptyIssue.linkedDocuments).toHaveLength(5)
    expect(snapshot()).toEqual([])

    // Rebuild through the owning APIs: repo sync refreshes repository rows from candidate Markdown, and managed rewrites refresh their own edges.
    w.db.transaction(tx => {
      refreshDocumentMarkdownEdges(tx, WORKSPACE, DOC_GATE, readFileSync(join(w.checkoutRoot, GATE_PATH), "utf8"))
      refreshDocumentMarkdownEdges(tx, WORKSPACE, DOC_TIER, readFileSync(join(w.checkoutRoot, TIER_PATH), "utf8"))
      refreshDocumentMarkdownEdges(tx, WORKSPACE, DOC_PLAN, readFileSync(join(w.checkoutRoot, PLAN_PATH), "utf8"))
    })
    updateDocumentContent(w.db, OWNER, { documentId: DOC_TARGET, baseContentRev: docRecord(w, DOC_TARGET).contentRev, channel: { blocks: targetBlocks() } })
    updateDocumentContent(w.db, OWNER, { documentId: DOC_PROPOSAL, baseContentRev: docRecord(w, DOC_PROPOSAL).contentRev, channel: { blocks: proposalBlocks() } })
    updateIssueContent(w.db, OWNER, { issueId: item.id, baseContentRev: issueRecord(w, item.id).contentRev, channel: { blocks: issueBlocks() } })
    const key = (edge: EntityEdgeRecord) => [edge.sourceKind, edge.sourceId, edge.line, edge.locator, edge.ordinal, edge.targetKind, edge.targetId, edge.anchor].join("\u0000")
    const sortByKey = (rows: readonly EntityEdgeRecord[]) => [...rows].sort((a, b) => key(a).localeCompare(key(b)))
    const rebuilt = sortByKey(snapshot())
    expect(rebuilt.map(strip)).toEqual(sortByKey(derivedBefore).map(strip))
    expect(rebuilt).toHaveLength(derivedBefore.length)

    // Editing a source's text is the only way its outgoing set changes; derived rows follow the new text exactly.
    const before = snapshot().filter(edge => edge.sourceId === DOC_PROPOSAL)
    const editedBlocks: readonly Block[] = [rich("blk-proposal-edited", [txt("改写后只引用 "), link(`matter://doc/${DOC_GATE}#汇总`, "门禁"), txt("。")])]
    updateDocumentContent(w.db, OWNER, { documentId: DOC_PROPOSAL, baseContentRev: docRecord(w, DOC_PROPOSAL).contentRev, channel: { blocks: editedBlocks } })
    const after = snapshot().filter(edge => edge.sourceId === DOC_PROPOSAL)
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ sourceKind: "document", sourceId: DOC_PROPOSAL, targetKind: "document", targetId: DOC_GATE, anchor: "汇总", origin: "link", locator: "blk-proposal-edited", ordinal: 0, authorText: "门禁" })
    expect(before.length).toBe(8)
    expect(before.some(edge => edge.targetId === DOC_TIER)).toBe(true)
    expect(after.some(edge => edge.targetId === DOC_TIER)).toBe(false)
    // The hand-edited target list was never touched: other sources' rows are identical before and after.
    expect(sortByKey(snapshot().filter(edge => edge.sourceId !== DOC_PROPOSAL)).map(strip)).toEqual(sortByKey(rebuilt.filter(edge => edge.sourceId !== DOC_PROPOSAL)).map(strip))
    // Only the proposal edit removed its own citation to the tier document; the work item's citation is untouched.
    const tierTargetRows = w.db.read(tx => tx.edges.listByTarget(WORKSPACE, "document", DOC_TIER))
    expect(tierTargetRows.map(edge => edge.sourceId)).toEqual([ISS_ITEM])
    // The real tier architecture note contains 21 external URLs across its tables and citations; all belong to that repository source.
    expect(rebuilt.filter(edge => edge.sourceId === DOC_TIER)).toHaveLength(21)
    expect(rebuilt.filter(edge => edge.sourceId === DOC_TIER).every(edge => edge.targetKind === "url")).toBe(true)
    // No edge exists without a matching link in the source record, and every source with a visible relation is listed.
    for (const edge of snapshot()) {
      if (edge.targetKind === "url" || edge.targetKind === "issue" || edge.targetId === "DOC-9999") continue
      const targetView = okDoc(w.service.documentReferences(OWNER_CALLER, edge.targetId))
      expect(targetView.incoming.some(entry => entry.sourceId === edge.sourceId && entry.locator === edge.locator && entry.ordinal === edge.ordinal && entry.origin === edge.origin)).toBe(true)
    }
  })
})

/** Flattens inline text of managed blocks for provenance checks (links contribute their label). */
function inlinePlain(blocks: readonly Block[]): string {
  const parts: string[] = []
  const walk = (nodes: readonly InlineNode[] | undefined): void => {
    for (const node of nodes ?? []) {
      if (node.type === "text" || node.type === "code") parts.push(node.text)
      else if (node.type === "link") walk(node.children)
    }
  }
  for (const block of blocks) {
    const candidate = block as { readonly inline?: readonly InlineNode[]; readonly items?: readonly { readonly inline?: readonly InlineNode[] }[] }
    walk(candidate.inline)
    for (const item of candidate.items ?? []) walk(item.inline)
  }
  return parts.join("")
}
