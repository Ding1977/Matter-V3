import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createDocument, deleteDocument, updateDocumentContent, updateDocumentMeta } from "@matter/document"
import { createIssue, linkDocument, restoreIssue, trashIssue, updateIssueContent } from "@matter/issue"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { refreshDocumentMarkdownEdges } from "@matter/references"
import type { Block, InlineNode } from "@matter/blocks"
import type { MemberRole } from "@matter/vocab"
import { ReferencesService, type CallerIdentity, type DocumentContentReader } from "../src/index.ts"

const dirs: string[] = []
const OWNER: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "WS-1" }

const OWNER_CALLER: CallerIdentity = { actor: OWNER, role: "owner" }
const roleCaller = (role: MemberRole, workspaceId = "WS-1", memberId = "USR-2"): CallerIdentity => ({
  actor: { kind: "member", actorId: memberId, workspaceId },
  role,
})

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

type RepoBodies = Map<string, string>

function repoKey(repoId: string | undefined, repoPath: string | undefined): string {
  return `${repoId ?? ""}\u0000${repoPath ?? ""}`
}

function open(): { db: MatterDb; service: ReferencesService; repoBodies: RepoBodies } {
  const dir = mkdtempSync(join(tmpdir(), "matter-references-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const repoBodies: RepoBodies = new Map()
  const reader: DocumentContentReader = record => repoBodies.get(repoKey(record.repoId, record.repoPath))
  return { db, service: new ReferencesService(db, reader), repoBodies }
}

let seq = 0
const req = (): string => `req-${++seq}`

const paragraph = (id: string, text: string): Block => ({ id, rev: 1, type: "paragraph", inline: [{ type: "text", text }] })
const rich = (id: string, inline: readonly InlineNode[]): Block => ({ id, rev: 1, type: "paragraph", inline: [...inline] })
const link = (href: string, text: string): InlineNode => ({ type: "link", href, children: [{ type: "text", text }] })

function doc(db: MatterDb, title: string, extra: Record<string, unknown> = {}) {
  return createDocument(db, OWNER, { requestId: req(), kind: "doc", source: "matter", title, ...extra } as never)
}

function repo(db: MatterDb, repoBodies: RepoBodies, title: string, md: string, extra: Record<string, unknown> = {}) {
  const record = createDocument(db, OWNER, {
    requestId: req(), kind: "doc", source: "repo", title,
    repoId: "matter-v3", repoPath: `.agents/notes/${req()}.md`, ...extra,
  } as never)
  repoBodies.set(repoKey(record.repoId, record.repoPath), md)
  db.transaction(tx => { refreshDocumentMarkdownEdges(tx, "WS-1", record.id, md) })
  return record
}

function issue(db: MatterDb, title: string, extra: Record<string, unknown> = {}) {
  return createIssue(db, OWNER, { requestId: req(), title, issueType: "task", ...extra } as never)
}

function outgoingOf(view: { status: string }): readonly Record<string, unknown>[] {
  return ((view as unknown as { outgoing?: readonly Record<string, unknown>[] }).outgoing ?? [])
}

describe("visibility", () => {
  it("lets every role read a workspace document and its body", () => {
    const { db, service } = open()
    const d = doc(db, "公开规范", { md: "# 标题\n\n公开正文" })
    for (const role of ["owner", "admin", "member", "viewer"] as const) {
      const view = service.documentReferences(roleCaller(role), d.id)
      expect(view.status).toBe("ok")
      if (view.status !== "ok") continue
      expect(view.title).toBe("公开规范")
      expect(view.contentStatus).toBe("ok")
      expect(view.nodes[0]).toMatchObject({ kind: "heading", level: 1 })
    }
    const inherited = doc(db, "继承", { md: "继承正文" })
    expect(service.documentReferences(roleCaller("viewer"), inherited.id).status).toBe("ok")
    db.close()
  })

  it("hides a private document from every role except the owner in this host", () => {
    const { db, service } = open()
    const d = doc(db, "机密规划", { md: "机密正文 [外链](https://example.com/secret)", visibility: "private" })
    expect(service.documentReferences(OWNER_CALLER, d.id).status).toBe("ok")
    // The role matrix admits an admin to a private node; member and viewer need a per-resource grant.
    expect(service.documentReferences(roleCaller("admin"), d.id).status).toBe("ok")
    for (const role of ["member", "viewer"] as const) {
      const view = service.documentReferences(roleCaller(role), d.id)
      expect(view).toEqual({ status: "unavailable" })
    }
    db.close()
  })

  it("answers the same unavailable shape for missing, foreign-workspace and unauthenticated reads, without leaking content", () => {
    const { db, service } = open()
    const d = doc(db, "机密规划", { md: "机密正文 [外链](https://example.com/secret)", visibility: "private" })
    const foreignWorkspace = service.documentReferences(roleCaller("member", "WS-2"), d.id)
    const missing = service.documentReferences(OWNER_CALLER, "DOC-999")
    const unknown = service.documentReferences(undefined, d.id)
    const privateLeaf = service.documentReferences(roleCaller("member"), d.id)
    for (const view of [foreignWorkspace, missing, unknown, privateLeaf]) {
      expect(view).toEqual({ status: "unavailable" })
      for (const secret of ["机密规划", "机密正文", "example.com/secret", "incoming", "nodes", "outgoing"]) {
        expect(JSON.stringify(view)).not.toContain(secret)
      }
    }
    const foreignIssue = service.issueReferences(roleCaller("member", "WS-2"), issue(db, "工单").id)
    expect(foreignIssue).toEqual({ status: "unavailable" })
    // Each unavailable response is a fresh object: a caller cannot poison the constant.
    ;(unknown as { status: string }).status = "ok"
    expect(service.documentReferences(undefined, d.id)).toEqual({ status: "unavailable" })
    db.close()
  })

  it("lets every role read a work item and keeps foreign workspaces out", () => {
    const { db, service } = open()
    const i = issue(db, "实现引用", { md: "工单正文" })
    for (const role of ["owner", "admin", "member", "viewer"] as const) {
      const view = service.issueReferences(roleCaller(role), i.id)
      expect(view.status).toBe("ok")
      if (view.status !== "ok") continue
      expect(view).toMatchObject({ id: i.id, title: "实现引用", issueType: "task", issueStatus: "todo", contentStatus: "ok" })
    }
    expect(service.issueReferences(undefined, i.id)).toEqual({ status: "unavailable" })
    expect(service.issueReferences(roleCaller("member", "WS-2"), i.id)).toEqual({ status: "unavailable" })
    db.close()
  })

  it("re-reads visibility and role on every call with the same service instance", () => {
    const { db, service } = open()
    const d = doc(db, "可调整", { md: "正文" })
    expect(service.documentReferences(roleCaller("viewer"), d.id).status).toBe("ok")
    updateDocumentMeta(db, OWNER, { documentId: d.id, baseRev: d.rev, patch: { visibility: "private" } })
    expect(service.documentReferences(roleCaller("viewer"), d.id)).toEqual({ status: "unavailable" })
    expect(service.documentReferences(roleCaller("member"), d.id)).toEqual({ status: "unavailable" })
    expect(service.documentReferences(roleCaller("admin"), d.id).status).toBe("ok")
    expect(service.documentReferences(OWNER_CALLER, d.id).status).toBe("ok")
    const fresh = db.read(tx => tx.documents.get(d.id)!)
    updateDocumentMeta(db, OWNER, { documentId: d.id, baseRev: fresh.rev, patch: { visibility: "workspace" } })
    expect(service.documentReferences(roleCaller("viewer"), d.id).status).toBe("ok")
    expect(service.documentReferences({ actor: { kind: "member", actorId: "USR-9", workspaceId: "WS-1" }, role: "viewer" }, d.id).status).toBe("ok")
    db.close()
  })
})

describe("read-only guarantee", () => {
  it("leaves document, issue and edge rows byte-for-byte unchanged", () => {
    const { db, service } = open()
    const target = doc(db, "目标", { md: "# 标题\n\n目标正文" })
    const source = doc(db, "来源", { md: `见 [目标](matter://doc/${target.id}#标题)。` })
    const i = issue(db, "工单", { md: `查看 [来源](matter://doc/${source.id})。` })
    linkDocument(db, OWNER, { issueId: i.id, documentId: target.id, role: "spec" })
    const snapshot = () => db.read(tx => ({
      documents: [target.id, source.id].map(id => JSON.stringify(tx.documents.get(id))),
      issues: [i.id].map(id => JSON.stringify(tx.issues.get(id))),
      edges: [...tx.edges.listBySource("WS-1", "document", source.id), ...tx.edges.listBySource("WS-1", "issue", i.id)]
        .map(edge => JSON.stringify(edge)).sort(),
      links: [...tx.links.list(i.id), ...tx.links.listByDocument(target.id)].map(l => JSON.stringify(l)).sort(),
    }))
    const before = snapshot()
    service.documentReferences(OWNER_CALLER, source.id)
    service.documentReferences(roleCaller("viewer"), target.id)
    service.issueReferences(roleCaller("member"), i.id)
    expect(snapshot()).toEqual(before)
    db.close()
  })

  it("never writes blocks for a repository document", () => {
    const { db, service, repoBodies } = open()
    const r = repo(db, repoBodies, "规范", "# 标题\n\n[外链](https://example.com)")
    const before = db.read(tx => JSON.stringify(tx.documents.get(r.id)))
    const view = service.documentReferences(OWNER_CALLER, r.id)
    expect(view.status).toBe("ok")
    if (view.status === "ok") {
      expect(view.source).toBe("repo")
      expect(view.repoId).toBe("matter-v3")
      expect(view.repoPath).toMatch(/^\.agents\/notes\//)
      expect(view.contentStatus).toBe("ok")
    }
    expect(db.read(tx => JSON.stringify(tx.documents.get(r.id)))).toBe(before)
    expect(db.read(tx => tx.documents.get(r.id)?.blocks)).toBeUndefined()
    expect(db.read(tx => tx.documents.get(r.id)?.md)).toBeUndefined()
    db.close()
  })

  it("degrades a repository body to source-unavailable without a reader or when the reader throws", () => {
    const { db } = open()
    const r = createDocument(db, OWNER, {
      requestId: req(), kind: "doc", source: "repo", title: "无读盘", repoId: "matter-v3", repoPath: "docs/missing.md",
    } as never)
    const noReader = new ReferencesService(db)
    expect(noReader.documentReferences(OWNER_CALLER, r.id)).toMatchObject({
      status: "ok", source: "repo", contentStatus: "source-unavailable", nodes: [], nodeLocators: [], outgoing: [], incoming: [],
    })
    const throwing = new ReferencesService(db, () => { throw new Error("disk down") })
    expect(throwing.documentReferences(OWNER_CALLER, r.id)).toMatchObject({
      status: "ok", contentStatus: "source-unavailable", nodes: [], nodeLocators: [],
    })
    db.close()
  })

  it("resolves repository anchors and citations through the reader", () => {
    const { db, repoBodies } = open()
    const target = createDocument(db, OWNER, {
      requestId: req(), kind: "doc", source: "repo", title: "目标库", repoId: "matter-v3", repoPath: "docs/target.md",
    } as never)
    repoBodies.set(repoKey(target.repoId, target.repoPath), "# 唯一标题\n\n## 重复\n\n## 重复\n")
    const source = createDocument(db, OWNER, {
      requestId: req(), kind: "doc", source: "matter", title: "源",
      blocks: [
        rich("b-ok", [link(`matter://doc/${target.id}#唯一标题`, "好")]),
        rich("b-bad", [link(`matter://doc/${target.id}#不存在`, "坏")]),
      ],
    } as never)
    const view = new ReferencesService(db, record => repoBodies.get(repoKey(record.repoId, record.repoPath))).documentReferences(OWNER_CALLER, source.id)
    expect(view.status).toBe("ok")
    if (view.status !== "ok") return
    expect(Object.fromEntries(view.outgoing.map(edge => [edge.authorText, [edge.status, edge.targetTitle]]))).toEqual({
      "好": ["ok", "目标库"],
      "坏": ["anchor-invalid", "目标库"],
    })
    repoBodies.delete(repoKey(target.repoId, target.repoPath))
    const unavailable = new ReferencesService(db, record => repoBodies.get(repoKey(record.repoId, record.repoPath))).documentReferences(OWNER_CALLER, source.id)
    if (unavailable.status !== "ok") throw new Error("expected ok")
    expect(Object.fromEntries(unavailable.outgoing.map(edge => [edge.authorText, [edge.status, edge.targetTitle]]))).toEqual({
      "好": ["source-unavailable", "目标库"],
      "坏": ["source-unavailable", "目标库"],
    })
    db.close()
  })
})

describe("outgoing citations", () => {
  it("resolves document, issue and url targets with author fields preserved", () => {
    const { db, service } = open()
    const targetDoc = doc(db, "目标规范", { md: "# 架构\n\n正文" })
    const headingId = db.read(tx => (tx.documents.get(targetDoc.id)!.blocks as readonly Block[])[0]!.id)
    const targetIssue = issue(db, "目标工单", { md: "工单正文" })
    const privateDoc = doc(db, "私有规范", { md: "隐藏正文", visibility: "private" })
    const source = doc(db, "引用方", {
      blocks: [
        paragraph("b-ref-doc", "引用块"),
        { id: "b-docref", rev: 1, type: "docRef", ref: targetDoc.id } as Block,
        { id: "b-docref2", rev: 1, type: "docRef", ref: privateDoc.id } as Block,
        { id: "b-issueRef", rev: 1, type: "issueRef", ref: targetIssue.id } as Block,
        rich("b-link", [link(`matter://doc/${targetDoc.id}#${headingId}`, "看架构"), { type: "text", text: " 和 " }, link("HTTPS://EXAMPLE.com:443/a/#Sec%20A", "外链")]),
      ],
    })
    const view = service.documentReferences(roleCaller("member"), source.id)
    expect(view.status).toBe("ok")
    if (view.status !== "ok") return
    const byOrigin = (origin: string, targetId?: string) => view.outgoing.find(edge => edge.origin === origin && (targetId === undefined || edge.targetId === targetId))!
    expect(byOrigin("docRef", targetDoc.id)).toMatchObject({
      targetKind: "document", anchor: "", status: "ok", targetTitle: "目标规范", locator: "b-docref", line: 0, ordinal: 0, authorText: targetDoc.id,
    })
    expect(byOrigin("docRef", privateDoc.id)).toMatchObject({ status: "unavailable", authorText: privateDoc.id })
    expect(byOrigin("docRef", privateDoc.id)).not.toHaveProperty("targetTitle")
    expect(byOrigin("issueRef", targetIssue.id)).toMatchObject({ targetKind: "issue", status: "ok", targetTitle: "目标工单", anchor: "" })
    const decoded = view.outgoing.find(edge => edge.origin === "link" && edge.targetKind === "document")!
    expect(decoded).toMatchObject({ targetId: targetDoc.id, anchor: headingId, status: "ok", targetTitle: "目标规范", authorText: "看架构", locator: "b-link" })
    const external = view.outgoing.find(edge => edge.targetKind === "url")!
    expect(external).toMatchObject({ targetId: "https://example.com/a", anchor: "Sec A", status: "ok", origin: "link", authorText: "外链" })
    expect(external).not.toHaveProperty("targetTitle")
    expect(external.snippet).toContain("看架构")
    expect(view.outgoing).toHaveLength(5)
    // The private target is visible to its owner through the same view.
    const ownerView = service.documentReferences(OWNER_CALLER, source.id)
    expect(ownerView.status).toBe("ok")
    if (ownerView.status === "ok") {
      expect(ownerView.outgoing.find(edge => edge.targetId === privateDoc.id)).toMatchObject({ status: "ok", targetTitle: "私有规范" })
    }
    db.close()
  })

  it("reads targets and sources stored with schema drift through the compat reader", () => {
    const { db, service } = open()
    const target = doc(db, "漂移目标", { md: "# 标题\n\n正文" })
    db.transaction(tx => {
      tx.documents.updateContent(target.id, 1, {
        md: "x",
        blocks: {
          blocksVersion: 1,
          blocks: [
            { id: "h-drift", rev: 1, type: "heading", level: 1, inline: [{ type: "text", text: "标题" }], schemaVersion: 2 },
            { id: "u-1", rev: 1, type: "futureWidget", payload: 1 },
            { id: "p-keep", rev: 1, type: "paragraph", inline: [{ type: "text", text: "保留段落" }] },
          ],
        },
      } as never, Date.now())
    })
    const source = doc(db, "引用方", { blocks: [rich("b-1", [link(`matter://doc/${target.id}#h-drift`, "看标题")])] })
    const view = service.documentReferences(roleCaller("member"), source.id)
    expect(view.status).toBe("ok")
    if (view.status !== "ok") return
    expect(view.contentStatus).toBe("ok")
    expect(view.nodes.map(node => node.kind)).toEqual(["paragraph"])
    expect(view.outgoing.find(edge => edge.targetId === target.id)).toMatchObject({ status: "ok", anchor: "h-drift", targetTitle: "漂移目标" })
    db.close()
  })

  it("keeps every citation when the target is deleted, its anchor invalid, or its body unreadable", () => {
    const { db, service, repoBodies } = open()
    const deleted = doc(db, "将删除", { md: "正文" })
    const anchorDoc = doc(db, "有标题", { md: "# 唯一标题\n\n段落" })
    const anchorBlockId = db.read(tx => (tx.documents.get(anchorDoc.id)!.blocks as readonly Block[])[0]!.id)
    const containerDoc = doc(db, "带容器", { blocks: [
      { id: "toggle-1", rev: 1, type: "toggle", title: "展开", children: [paragraph("child-block", "容器内的块")] } as Block,
    ] })
    const brokenDoc = doc(db, "坏块", { blocks: [paragraph("ok", "好的")] })
    db.transaction(tx => { tx.documents.updateContent(brokenDoc.id, 1, { md: "x", blocks: "broken" } as never, Date.now()) })
    const repoDoc = repo(db, repoBodies, "仓库规范", "# 指南\n\n## 指南\n\n正文")
    const brokenRepo = repo(db, repoBodies, "空仓库", "")
    repoBodies.delete(repoKey(brokenRepo.repoId, brokenRepo.repoPath))
    const brokenIssue = issue(db, "坏工单", { blocks: [paragraph("ok", "好的")] })
    db.transaction(tx => { tx.issues.updateContent(brokenIssue.id, 1, { md: "x", blocks: "broken" } as never, Date.now()) })
    deleteDocument(db, OWNER, { documentId: deleted.id, mode: "cascade" })

    const source = doc(db, "引用方", {
      blocks: [
        rich("b-1", [link(`matter://doc/${deleted.id}`, "已删除")]),
        rich("b-2", [link(`matter://doc/${anchorDoc.id}#不存在`, "坏锚点")]),
        rich("b-3", [link(`matter://doc/${anchorDoc.id}#${anchorBlockId}`, "好锚点")]),
        rich("b-4", [link(`matter://doc/${anchorDoc.id}#`, "空锚点")]),
        rich("b-5", [link(`matter://doc/${containerDoc.id}#child-block`, "容器内的块")]),
        rich("b-6", [link(`matter://doc/${containerDoc.id}#toggle-1`, "容器自身")]),
        rich("b-7", [link(`matter://doc/${containerDoc.id}#missing`, "容器不存在")]),
        rich("b-8", [link(`matter://doc/${brokenDoc.id}#x`, "坏目标")]),
        rich("b-9", [link(`matter://doc/${repoDoc.id}#指南-1`, "重复标题")]),
        rich("b-10", [link(`matter://doc/${repoDoc.id}#指南`, "首个标题")]),
        rich("b-11", [link(`matter://doc/${brokenRepo.id}#x`, "空仓库")]),
        rich("b-12", [link(`matter://doc/${brokenRepo.id}`, "空仓库首页")]),
        rich("b-13", [link(`matter://issue/${brokenIssue.id}#x`, "坏工单")]),
        rich("b-14", [link("matter://doc/DOC-999#x", "不存在")]),
        rich("b-15", [link(`matter://doc/${brokenDoc.id}`, "坏文档首页")]),
      ],
    })
    const view = service.documentReferences(roleCaller("member"), source.id)
    expect(view.status).toBe("ok")
    if (view.status !== "ok") return
    const status = new Map(view.outgoing.map(edge => [edge.authorText, edge.status]))
    expect(Object.fromEntries(status)).toEqual({
      "已删除": "target-deleted",
      "坏锚点": "anchor-invalid",
      "好锚点": "ok",
      "空锚点": "ok",
      "容器内的块": "ok",
      "容器自身": "ok",
      "容器不存在": "anchor-invalid",
      "坏目标": "source-unavailable",
      "重复标题": "ok",
      "首个标题": "ok",
      "空仓库": "source-unavailable",
      "空仓库首页": "source-unavailable",
      "坏工单": "source-unavailable",
      "不存在": "unavailable",
      "坏文档首页": "source-unavailable",
    })
    const edge = (text: string) => view.outgoing.find(edge => edge.authorText === text)!
    // Deleted, unavailable and source-unavailable targets never reveal a title.
    expect(edge("已删除")).not.toHaveProperty("targetTitle")
    expect(edge("不存在")).not.toHaveProperty("targetTitle")
    for (const text of ["坏锚点", "坏目标", "坏工单", "空仓库", "容器不存在"]) {
      expect(edge(text)).toHaveProperty("targetTitle")
    }
    expect(edge("坏锚点").targetTitle).toBe("有标题")
    expect(edge("空锚点")).toMatchObject({ anchor: "", targetTitle: "有标题" })
    // Author text and snippet survive every failure.
    for (const out of view.outgoing) {
      expect(out.authorText.length).toBeGreaterThan(0)
      expect(typeof out.snippet).toBe("string")
    }
    db.close()
  })

  it("reports source-unavailable for an unreadable body while keeping its outgoing edges", () => {
    const { db, service } = open()
    const target = doc(db, "目标", { md: "正文" })
    const broken = issue(db, "坏正文", { blocks: [rich("b-1", [link(`matter://doc/${target.id}`, "仍可引")])] })
    db.transaction(tx => { tx.issues.updateContent(broken.id, 1, { md: "x", blocks: "broken" } as never, Date.now()) })
    const view = service.issueReferences(OWNER_CALLER, broken.id)
    expect(view).toMatchObject({ status: "ok", contentStatus: "source-unavailable", nodes: [] })
    if (view.status !== "ok") return
    expect(view.outgoing).toHaveLength(1)
    expect(view.outgoing[0]).toMatchObject({ authorText: "仍可引", targetTitle: "目标", status: "ok" })
    db.close()
  })

  it("treats an empty document as a readable empty body without edges", () => {
    const { db, service, repoBodies } = open()
    const withEmptyBlocks = doc(db, "空块", { blocks: [] })
    const withoutBody = doc(db, "无正文")
    const emptyMd = repo(db, repoBodies, "空仓库", "")
    const emptyBlocks = service.documentReferences(OWNER_CALLER, withEmptyBlocks.id)
    expect(emptyBlocks).toMatchObject({ status: "ok", contentStatus: "ok", nodes: [], outgoing: [], incoming: [] })
    const missing = service.documentReferences(OWNER_CALLER, withoutBody.id)
    expect(missing).toMatchObject({ status: "ok", contentStatus: "source-unavailable", nodes: [], outgoing: [], incoming: [] })
    expect(service.documentReferences(OWNER_CALLER, emptyMd.id)).toMatchObject({ status: "ok", contentStatus: "ok", nodes: [] })
    const emptyIssue = issue(db, "空工单", { blocks: [] })
    expect(service.issueReferences(OWNER_CALLER, emptyIssue.id)).toMatchObject({ status: "ok", contentStatus: "ok", nodes: [] })
    const bodilessIssue = issue(db, "无正文工单")
    expect(service.issueReferences(OWNER_CALLER, bodilessIssue.id)).toMatchObject({ status: "ok", contentStatus: "source-unavailable", nodes: [] })
    db.close()
  })

  it("records repository Markdown citations with one-based lines and ordinals", () => {
    const { db, service, repoBodies } = open()
    const target = doc(db, "目标", { md: "# 节\n\n正文" })
    const sectionId = db.read(tx => (tx.documents.get(target.id)!.blocks as readonly Block[])[0]!.id)
    const r = repo(db, repoBodies, "仓库规范", [
      "# 指引",
      "",
      `第一处 [甲](matter://doc/${target.id}#${sectionId}) 与 [乙](https://example.com/x) 还有 [甲二](matter://doc/${target.id}#${sectionId})。`,
      "",
      "重复 [乙](https://example.com/x) 和 [丙](https://example.com/y#top)。",
    ].join("\n"))
    const view = service.documentReferences(OWNER_CALLER, r.id)
    expect(view.status).toBe("ok")
    if (view.status !== "ok") return
    expect(view.outgoing.map(edge => ({ line: edge.line, locator: edge.locator, ordinal: edge.ordinal, origin: edge.origin, authorText: edge.authorText, targetKind: edge.targetKind, targetId: edge.targetId, anchor: edge.anchor }))).toEqual([
      { line: 3, locator: "3", ordinal: 0, origin: "link", authorText: "甲", targetKind: "document", targetId: target.id, anchor: sectionId },
      { line: 3, locator: "3", ordinal: 1, origin: "link", authorText: "乙", targetKind: "url", targetId: "https://example.com/x", anchor: "" },
      { line: 3, locator: "3", ordinal: 2, origin: "link", authorText: "甲二", targetKind: "document", targetId: target.id, anchor: sectionId },
      { line: 5, locator: "5", ordinal: 0, origin: "link", authorText: "乙", targetKind: "url", targetId: "https://example.com/x", anchor: "" },
      { line: 5, locator: "5", ordinal: 1, origin: "link", authorText: "丙", targetKind: "url", targetId: "https://example.com/y", anchor: "top" },
    ])
    expect(view.outgoing.every(edge => edge.status === "ok")).toBe(true)
    expect(view.outgoing[0]).toMatchObject({ targetTitle: "目标", snippet: expect.stringContaining("第一处") })
    db.close()
  })

  it("shows references written in a work item body", () => {
    const { db, service } = open()
    const target = doc(db, "设计", { md: "正文" })
    const other = issue(db, "另一工单", { md: "正文" })
    const i = issue(db, "本工单", {
      blocks: [
        { id: "r-doc", rev: 1, type: "docRef", ref: target.id } as Block,
        { id: "r-issue", rev: 1, type: "issueRef", ref: other.id } as Block,
        rich("r-link", [link(`matter://doc/${target.id}`, "正文引用")]),
      ],
    })
    const view = service.issueReferences(OWNER_CALLER, i.id)
    expect(view.status).toBe("ok")
    if (view.status !== "ok") return
    expect(view.outgoing.map(edge => [edge.origin, edge.targetKind, edge.targetId, edge.status, edge.targetTitle])).toEqual([
      ["docRef", "document", target.id, "ok", "设计"],
      ["issueRef", "issue", other.id, "ok", "另一工单"],
      ["link", "document", target.id, "ok", "设计"],
    ])
    db.close()
  })
})

describe("incoming citations", () => {
  it("lists only visible, live sources and never leaks private or deleted ones", () => {
    const { db, service, repoBodies } = open()
    const target = doc(db, "被引用规范", { md: "正文" })
    const publicDoc = doc(db, "公开来源", { md: `见 [规范](matter://doc/${target.id} "标题")。` })
    const privateDoc = doc(db, "私有来源", { visibility: "private", blocks: [
      rich("p-1", [link(`matter://doc/${target.id}`, "私有来源引用")]),
    ] })
    const deletedDoc = doc(db, "已删来源", { md: `见 [规范](matter://doc/${target.id})。` })
    deleteDocument(db, OWNER, { documentId: deletedDoc.id, mode: "cascade" })
    const liveIssue = issue(db, "工单来源", { md: `见 [规范](matter://doc/${target.id})。` })
    const trashedIssue = issue(db, "已废工单", { md: `见 [规范](matter://doc/${target.id})。` })
    trashIssue(db, OWNER, { issueId: trashedIssue.id })
    const repoSource = repo(db, repoBodies, "仓库来源", `# 标题\n\n见 [规范](matter://doc/${target.id})。\n`)
    void privateDoc

    const memberIncoming = service.documentReferences(roleCaller("member"), target.id)
    expect(memberIncoming.status).toBe("ok")
    if (memberIncoming.status === "ok") {
      expect(memberIncoming.incoming.map(row => row.sourceId).sort()).toEqual([publicDoc.id, liveIssue.id, repoSource.id].sort())
      expect(memberIncoming.incoming.find(row => row.sourceId === publicDoc.id)).toMatchObject({
        sourceKind: "document", sourceTitle: "公开来源", origin: "link", anchor: "", authorText: "规范", locator: expect.any(String), line: 0, ordinal: 0,
      })
      expect(memberIncoming.incoming.find(row => row.sourceId === liveIssue.id)).toMatchObject({ sourceKind: "issue", sourceTitle: "工单来源" })
      expect(memberIncoming.incoming.find(row => row.sourceId === repoSource.id)).toMatchObject({ line: 3, locator: "3", snippet: "见 [规范](matter://doc/DOC-1)。" })
    }
    const ownerIncoming = service.documentReferences(OWNER_CALLER, target.id)
    expect(ownerIncoming.status).toBe("ok")
    if (ownerIncoming.status === "ok") {
      expect(ownerIncoming.incoming.map(row => row.sourceId).sort()).toEqual([publicDoc.id, privateDoc.id, liveIssue.id, repoSource.id].sort())
    }
    expect(memberIncoming.status === "ok" && JSON.stringify(memberIncoming.incoming)).not.toContain("私有来源")

    // Restoring the work item brings its citation back.
    restoreIssue(db, OWNER, { issueId: trashedIssue.id })
    const afterRestore = service.documentReferences(roleCaller("member"), target.id)
    if (afterRestore.status === "ok") {
      expect(afterRestore.incoming.some(row => row.sourceId === trashedIssue.id)).toBe(true)
    }
    db.close()
  })

  it("keeps incoming rows when the target's own anchor or body is broken", () => {
    const { db, service } = open()
    const target = doc(db, "坏正文", { blocks: [paragraph("ok", "好的")] })
    const source = doc(db, "来源", { blocks: [rich("b-1", [link(`matter://doc/${target.id}#missing`, "残缺链接")])] })
    db.transaction(tx => { tx.documents.updateContent(target.id, 1, { md: "x", blocks: "broken" } as never, Date.now()) })
    const view = service.documentReferences(OWNER_CALLER, target.id)
    expect(view).toMatchObject({ status: "ok", contentStatus: "source-unavailable", nodes: [] })
    if (view.status !== "ok") return
    expect(view.incoming).toHaveLength(1)
    expect(view.incoming[0]).toMatchObject({ sourceId: source.id, authorText: "残缺链接", anchor: "missing" })
    const sourceView = service.documentReferences(OWNER_CALLER, source.id)
    if (sourceView.status === "ok") {
      expect(sourceView.outgoing[0]).toMatchObject({ status: "source-unavailable", targetTitle: "坏正文", authorText: "残缺链接" })
    }
    db.close()
  })

  it("lists citations aimed at a work item", () => {
    const { db, service } = open()
    const target = issue(db, "被引工单", { md: "正文" })
    const source = doc(db, "规格文档", { md: `依赖 [工单](matter://issue/${target.id})。` })
    const view = service.issueReferences(OWNER_CALLER, target.id)
    expect(view.status).toBe("ok")
    if (view.status !== "ok") return
    expect(view.incoming).toHaveLength(1)
    expect(view.incoming[0]).toMatchObject({ sourceKind: "document", sourceId: source.id, sourceTitle: "规格文档", origin: "link" })
    db.close()
  })
})

describe("document_link relations stay separate from body citations", () => {
  it("lists linked deliverables on a document and linked documents on a work item", () => {
    const { db, service } = open()
    const spec = doc(db, "提案规范", { md: "正文" })
    const privateDoc = doc(db, "私有附件", { md: "隐藏", visibility: "private" })
    const i = issue(db, "交付任务", { issueType: "feature", md: "正文" })
    const other = issue(db, "已废任务", { md: "正文" })
    linkDocument(db, OWNER, { issueId: i.id, documentId: spec.id, role: "spec" })
    linkDocument(db, OWNER, { issueId: i.id, documentId: privateDoc.id, role: "deliverable" })
    linkDocument(db, OWNER, { issueId: other.id, documentId: spec.id, role: "proposal" })
    trashIssue(db, OWNER, { issueId: other.id })

    const memberDoc = service.documentReferences(roleCaller("viewer"), spec.id)
    expect(memberDoc.status).toBe("ok")
    if (memberDoc.status === "ok") {
      expect(memberDoc.deliverables).toEqual([{ issueId: i.id, role: "spec", title: "交付任务", issueType: "feature", issueStatus: "todo" }])
      // A document_link is not a body citation and contributes no outgoing/incoming edge.
      expect(memberDoc.outgoing).toEqual([])
      expect(memberDoc.incoming).toEqual([])
    }
    const memberIssue = service.issueReferences(roleCaller("viewer"), i.id)
    expect(memberIssue.status).toBe("ok")
    if (memberIssue.status === "ok") {
      expect(memberIssue.linkedDocuments).toEqual([{ documentId: spec.id, role: "spec", title: "提案规范", kind: "doc", source: "matter" }])
      expect(memberIssue.outgoing).toEqual([])
      expect(memberIssue.incoming).toEqual([])
    }
    const ownerIssue = service.issueReferences(OWNER_CALLER, i.id)
    if (ownerIssue.status === "ok") {
      expect(ownerIssue.linkedDocuments.map(row => row.documentId).sort()).toEqual([spec.id, privateDoc.id].sort())
    }
    db.close()
  })

  it("reflects updated titles and status on the next read", () => {
    const { db, service } = open()
    const d = doc(db, "原名", { md: "正文" })
    const i = issue(db, "原工单", { md: "正文" })
    linkDocument(db, OWNER, { issueId: i.id, documentId: d.id, role: "spec" })
    updateDocumentContent(db, OWNER, { documentId: d.id, baseContentRev: 1, channel: { md: "新正文" } })
    const currentDoc = db.read(tx => tx.documents.get(d.id)!)
    updateDocumentMeta(db, OWNER, { documentId: d.id, baseRev: currentDoc.rev, patch: { title: "新标题" } })
    const after = service.issueReferences(OWNER_CALLER, i.id)
    if (after.status === "ok") {
      expect(after.linkedDocuments).toMatchObject([{ documentId: d.id, title: "新标题" }])
      // The issue's own body is untouched; the linked document is re-projected on its own read.
      expect(after.nodes).toMatchObject([{ kind: "paragraph", inline: [{ kind: "text", text: "正文" }] }])
    }
    const afterDoc = service.documentReferences(OWNER_CALLER, d.id)
    if (afterDoc.status === "ok") {
      expect(afterDoc.title).toBe("新标题")
      expect(afterDoc.nodes).toMatchObject([{ kind: "paragraph", inline: [{ kind: "text", text: "新正文" }] }])
    }
    db.close()
  })
})

describe("node locators for opening the cited body", () => {
  it("locates hosted document and work-item nodes at their block ids", () => {
    const { db, service } = open()
    const d = doc(db, "托管文档", {})
    const targetIssue = issue(db, "被引用工单")
    updateDocumentContent(db, OWNER, {
      documentId: d.id, baseContentRev: 1, channel: { blocks: [
        { id: "blk-h", rev: 1, type: "heading", level: 2, inline: [{ type: "text", text: "标题" }] },
        { id: "blk-p", rev: 1, type: "paragraph", inline: [{ type: "text", text: "正文" }, link(`matter://issue/${targetIssue.id}`, "工单")] },
        { id: "blk-c", rev: 1, type: "columns", children: [
          { id: "blk-q", rev: 1, type: "quote", inline: [{ type: "text", text: "引用" }] },
        ] },
      ] },
    })
    const view = service.documentReferences(OWNER_CALLER, d.id)
    if (view.status !== "ok") throw new Error("expected ok")
    expect(view.nodes.map(node => node.kind)).toEqual(["heading", "paragraph", "quote"])
    expect(view.nodeLocators).toEqual([
      { locator: "blk-h", line: 0 },
      { locator: "blk-p", line: 0 },
      { locator: "blk-q", line: 0 },
    ])
    // An outgoing edge from the paragraph names the node that holds the citation.
    const edge = view.outgoing.find(item => item.targetKind === "issue")!
    const citedIndex = view.nodeLocators!.findIndex(entry => entry.locator === edge.locator)
    expect(citedIndex).toBe(1)
    expect(view.nodes[citedIndex]).toMatchObject({ kind: "paragraph" })

    const i = issue(db, "工单正文定位")
    updateIssueContent(db, OWNER, {
      issueId: i.id, baseContentRev: 1, channel: { blocks: [
        { id: "issue-p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "第一段" }] },
        rich("issue-p2", [{ type: "text", text: "引用了 " }, link(`matter://doc/${d.id}`, "托管文档")]),
      ] },
    })
    const issueView = service.issueReferences(OWNER_CALLER, i.id)
    if (issueView.status !== "ok") throw new Error("expected ok")
    expect(issueView.nodeLocators).toEqual([
      { locator: "issue-p1", line: 0 },
      { locator: "issue-p2", line: 0 },
    ])
    expect(issueView.nodeLocators).toHaveLength(issueView.nodes.length)
    db.close()
  })

  it("locates repository Markdown nodes at one-based source lines that match extracted edges", () => {
    const { db, service, repoBodies } = open()
    const proposal = doc(db, "关联提案", { md: "提案正文" })
    const md = [
      "# 规范", // 1
      "", // 2
      "第一段写明规则，", // 3
      `并引用 [提案](matter://doc/${proposal.id})。`, // 4
      "", // 5
      "| 字段 | 含义 |", // 6
      "| --- | --- |",
      "| 视图 | 引用链接 |",
    ].join("\n")
    const d = repo(db, repoBodies, "仓库规范", md)
    const view = service.documentReferences(OWNER_CALLER, d.id)
    if (view.status !== "ok") throw new Error("expected ok")
    expect(view.nodes.map(node => node.kind)).toEqual(["heading", "paragraph", "table"])
    expect(view.nodeLocators).toEqual([
      { locator: "1", line: 1 },
      { locator: "3", line: 3 },
      { locator: "6", line: 6 },
    ])
    // The citation sits on line 4, inside the paragraph node starting on line 3.
    const edge = view.outgoing.find(item => item.targetKind === "document")!
    expect(edge.line).toBe(4)
    const located = view.nodeLocators!.findIndex(entry => entry.locator === String(edge.line))
    expect(located).toBe(-1)
    const containing = view.nodeLocators![1]!
    expect(containing.line <= edge.line && containing.line + 1 >= edge.line).toBe(true)
    db.close()
  })

  it("degrades an unreadable body with empty locators and never attaches them to unavailable", () => {
    const { db, service } = open()
    const i = issue(db, "坏正文", { blocks: [paragraph("good", "好的")] })
    db.transaction(tx => { tx.issues.updateContent(i.id, 1, { md: "x", blocks: "broken" } as never, Date.now()) })
    const view = service.issueReferences(OWNER_CALLER, i.id)
    if (view.status !== "ok") throw new Error("expected ok")
    expect(view.contentStatus).toBe("source-unavailable")
    expect(view.nodes).toEqual([])
    expect(view.nodeLocators).toEqual([])
    const empty = doc(db, "空文档", { blocks: [] })
    const emptyView = service.documentReferences(OWNER_CALLER, empty.id)
    if (emptyView.status !== "ok") throw new Error("expected ok")
    expect(emptyView.nodes).toEqual([])
    expect(emptyView.nodeLocators).toEqual([])
    const hidden = service.documentReferences(roleCaller("viewer"), doc(db, "私有", { md: "机密", visibility: "private" }).id)
    expect(hidden).toEqual({ status: "unavailable" })
    expect("nodeLocators" in hidden).toBe(false)
    db.close()
  })

  it("re-locates nodes after the checkout content changes", () => {
    const { db, service, repoBodies } = open()
    const d = repo(db, repoBodies, "会改的规范", "# 旧标题\n\n旧正文")
    const before = service.documentReferences(OWNER_CALLER, d.id)
    if (before.status !== "ok") throw new Error("expected ok")
    expect(before.nodeLocators).toEqual([{ locator: "1", line: 1 }, { locator: "3", line: 3 }])
    repoBodies.set(repoKey(d.repoId, d.repoPath), "# 新标题\n\n补充一行\n\n新正文")
    const after = service.documentReferences(OWNER_CALLER, d.id)
    if (after.status !== "ok") throw new Error("expected ok")
    expect(after.nodes[1]).toMatchObject({ kind: "paragraph", inline: [{ kind: "text", text: "补充一行" }] })
    expect(after.nodeLocators).toEqual([
      { locator: "1", line: 1 },
      { locator: "3", line: 3 },
      { locator: "5", line: 5 },
    ])
    db.close()
  })
})
