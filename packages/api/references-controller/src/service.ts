/**
 * Read-only reference service: per-reader projection of a document or work item.
 *
 * Every call opens one read transaction, decides visibility from the caller's
 * role and workspace, and assembles the view from stored records, derived
 * citation edges, and `document_link` rows. Nothing is cached between calls and
 * nothing is written, so a role change, a visibility change, or a soft delete
 * lands on the next call.
 *
 * @module @matter/references-controller/service
 */

import type { AsyncBackend } from "@matter/matter-http-client"
import { decideRequest } from "@matter/authorize"
import { findBlock, parseStoredBlocks, readMarkdown, type Block } from "@matter/blocks"
import { hasResourceGrant } from "@matter/identity"
import { teamScopeVisible } from "@matter/team"
import type {
  DocumentRecord,
  EntityEdgeRecord,
  IssueRecord,
  MatterDb,
  MatterTransaction,
} from "@matter/storage"
import type { ReferenceState } from "@matter/vocab"
import type { CallerIdentity } from "./caller.ts"
import type {
  DocumentDeliverableDto,
  DocumentReferencesDto,
  IncomingReferenceDto,
  IssueLinkedDocumentDto,
  IssueReferencesDto,
  OutgoingReferenceDto,
  UnavailableReferencesDto,
} from "./dto.ts"
import { projectBlockBodyWithLocators, projectMarkdownBodyWithLocators } from "./projection.ts"
import type { DocumentContentReader } from "./reader.ts"

const UNAVAILABLE: UnavailableReferencesDto = { status: "unavailable" }

/** One visible, live managed target resolved for a citation. */
interface ResolvedTarget {
  readonly status: ReferenceState
  readonly title?: string
}

/** Read-only reference orchestration over one database handle. */
/** Backend port the Remote surface depends on; implemented by the local service and the HTTP adapter. */
export type ReferencesBackend = AsyncBackend<Pick<ReferencesService, keyof ReferencesService>>

export class ReferencesService {
  /**
   * @param db - database handle.
   * @param reader - optional checkout reader for repository documents; absent
   *   or failing reads degrade their body to `source-unavailable`.
   */
  constructor(private readonly db: MatterDb, private readonly reader?: DocumentContentReader) {}

  /**
   * Document body and references as one reader sees them.
   * @param caller - caller identity, or `undefined` when the principal is unknown.
   * @param documentId - document id.
   * @returns the view, or `unavailable`.
   */
  documentReferences(caller: CallerIdentity | undefined, documentId: string): DocumentReferencesDto {
    if (caller === undefined) return { ...UNAVAILABLE }
    try {
      return this.db.read(tx => this.documentView(tx, caller, documentId))
    } catch {
      return { ...UNAVAILABLE }
    }
  }

  /**
   * Work-item body and references as one reader sees them.
   * @param caller - caller identity, or `undefined` when the principal is unknown.
   * @param issueId - work-item id.
   * @returns the view, or `unavailable`.
   */
  issueReferences(caller: CallerIdentity | undefined, issueId: string): IssueReferencesDto {
    if (caller === undefined) return { ...UNAVAILABLE }
    try {
      return this.db.read(tx => this.issueView(tx, caller, issueId))
    } catch {
      return { ...UNAVAILABLE }
    }
  }

  private documentView(tx: MatterTransaction, caller: CallerIdentity, documentId: string): DocumentReferencesDto {
    const record = tx.documents.get(documentId)
    if (record === undefined || !this.documentVisible(caller, record)) return { ...UNAVAILABLE }
    if (record.deletedAt !== undefined) return { ...UNAVAILABLE }

    const projection = record.source === "repo"
      ? projectMarkdownBodyWithLocators(this.repoMarkdown(record))
      : projectBlockBodyWithLocators(record.blocks)

    const outgoing = this.outgoingOf(tx, caller, "document", record.id)
    const incoming = this.incomingOf(tx, caller, "document", record.id)
    const deliverables = this.deliverablesOf(tx, caller, record.id)

    return {
      status: "ok",
      id: record.id,
      kind: record.kind,
      source: record.source,
      title: record.title,
      visibility: record.visibility,
      ...(record.projectId === undefined ? {} : { projectId: record.projectId }),
      ...(record.repoId === undefined ? {} : { repoId: record.repoId }),
      ...(record.repoPath === undefined ? {} : { repoPath: record.repoPath }),
      contentStatus: projection.contentStatus,
      nodes: projection.nodes,
      nodeLocators: projection.nodeLocators,
      outgoing,
      incoming,
      deliverables,
    }
  }

  private issueView(tx: MatterTransaction, caller: CallerIdentity, issueId: string): IssueReferencesDto {
    const record = tx.issues.get(issueId)
    if (record === undefined || !this.issueVisible(caller, record)) return { ...UNAVAILABLE }
    if (record.deletedAt !== undefined) return { ...UNAVAILABLE }

    const projection = projectBlockBodyWithLocators(record.blocks)
    const outgoing = this.outgoingOf(tx, caller, "issue", record.id)
    const incoming = this.incomingOf(tx, caller, "issue", record.id)
    const linkedDocuments = this.linkedDocumentsOf(tx, caller, record.id)

    return {
      status: "ok",
      id: record.id,
      title: record.title,
      issueType: record.issueType,
      issueStatus: record.status,
      contentStatus: projection.contentStatus,
      nodes: projection.nodes,
      nodeLocators: projection.nodeLocators,
      outgoing,
      incoming,
      linkedDocuments,
    }
  }

  // -------------------------------------------------------------------------
  // Visibility
  // -------------------------------------------------------------------------

  private documentVisible(caller: CallerIdentity, record: DocumentRecord): boolean {
    if (record.workspaceId !== caller.actor.workspaceId) return false
    const action = record.visibility === "private" ? "document.viewPrivate" : "resource.view"
    const granted = record.visibility === "private" && caller.actor.kind === "member"
      && hasResourceGrant(this.db, {
        workspaceId: record.workspaceId,
        resourceKind: "document",
        resourceId: record.id,
        memberId: caller.actor.actorId,
        action: "document.viewPrivate",
      })
    return decideRequest({
      role: caller.role,
      action,
      ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
      ...(granted ? { granted: true } : {}),
    }).allowed && teamScopeVisible(this.db, {
      workspaceId: record.workspaceId,
      userId: caller.actor.actorId,
      role: caller.role,
    }, record.teamId)
  }

  private issueVisible(caller: CallerIdentity, record: IssueRecord): boolean {
    if (record.workspaceId !== caller.actor.workspaceId) return false
    return decideRequest({
      role: caller.role,
      action: "resource.view",
      ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }),
    }).allowed && teamScopeVisible(this.db, {
      workspaceId: record.workspaceId,
      userId: caller.actor.actorId,
      role: caller.role,
    }, record.teamId)
  }

  private canSeeLiveDocument(caller: CallerIdentity, record: DocumentRecord | undefined): record is DocumentRecord {
    return record !== undefined && record.deletedAt === undefined && this.documentVisible(caller, record)
  }

  private canSeeLiveIssue(caller: CallerIdentity, record: IssueRecord | undefined): record is IssueRecord {
    return record !== undefined && record.deletedAt === undefined && this.issueVisible(caller, record)
  }

  // -------------------------------------------------------------------------
  // Outgoing citations
  // -------------------------------------------------------------------------

  private outgoingOf(
    tx: MatterTransaction,
    caller: CallerIdentity,
    sourceKind: "document" | "issue",
    sourceId: string,
  ): OutgoingReferenceDto[] {
    const workspaceId = caller.actor.workspaceId
    const out: OutgoingReferenceDto[] = []
    for (const edge of tx.edges.listBySource(workspaceId, sourceKind, sourceId)) {
      const base: OutgoingReferenceDto = {
        targetKind: edge.targetKind,
        targetId: edge.targetId,
        anchor: edge.anchor,
        origin: edge.origin,
        locator: edge.locator,
        line: edge.line,
        ordinal: edge.ordinal,
        authorText: edge.authorText,
        snippet: edge.snippet,
        status: "unavailable",
      }
      if (edge.targetKind === "url") {
        out.push({ ...base, status: "ok" })
        continue
      }
      const resolved = this.resolveTarget(tx, caller, edge)
      out.push({
        ...base,
        status: resolved.status,
        ...(resolved.title === undefined ? {} : { targetTitle: resolved.title }),
      })
    }
    return out
  }

  private resolveTarget(tx: MatterTransaction, caller: CallerIdentity, edge: EntityEdgeRecord): ResolvedTarget {
    if (edge.targetKind === "document") {
      const target = tx.documents.get(edge.targetId)
      if (target === undefined || target.workspaceId !== caller.actor.workspaceId) return { status: "unavailable" }
      if (!this.documentVisible(caller, target)) return { status: "unavailable" }
      if (target.deletedAt !== undefined) return { status: "target-deleted" }
      return { ...this.resolveDocumentTarget(target, edge.anchor), title: target.title }
    }
    if (edge.targetKind === "issue") {
      const target = tx.issues.get(edge.targetId)
      if (target === undefined || target.workspaceId !== caller.actor.workspaceId) return { status: "unavailable" }
      if (!this.issueVisible(caller, target)) return { status: "unavailable" }
      if (target.deletedAt !== undefined) return { status: "target-deleted" }
      let blocks: readonly Block[]
      try {
        blocks = parseStoredBlocks(target.blocks)
      } catch {
        return { status: "source-unavailable", title: target.title }
      }
      if (edge.anchor === "") return { status: "ok", title: target.title }
      return { status: findBlock(blocks, edge.anchor) === undefined ? "anchor-invalid" : "ok", title: target.title }
    }
    return { status: "unavailable" }
  }

  private repoMarkdown(record: DocumentRecord): string | undefined {
    if (typeof record.md === "string") return record.md
    if (this.reader === undefined) return undefined
    try {
      return this.reader(record)
    } catch {
      return undefined
    }
  }

  private resolveDocumentTarget(target: DocumentRecord, anchor: string): ResolvedTarget {
    if (target.source === "repo") {
      const md = this.repoMarkdown(target)
      if (typeof md !== "string") return { status: "source-unavailable" }
      if (anchor === "") return { status: "ok" }
      const { headings } = readMarkdown(md)
      return { status: headings.some(heading => heading.slug === anchor) ? "ok" : "anchor-invalid" }
    }
    let blocks: readonly Block[]
    try {
      blocks = parseStoredBlocks(target.blocks)
    } catch {
      return { status: "source-unavailable" }
    }
    if (anchor === "") return { status: "ok" }
    return { status: findBlock(blocks, anchor) === undefined ? "anchor-invalid" : "ok" }
  }

  // -------------------------------------------------------------------------
  // Incoming citations
  // -------------------------------------------------------------------------

  private incomingOf(tx: MatterTransaction, caller: CallerIdentity, targetKind: "document" | "issue", targetId: string): IncomingReferenceDto[] {
    const workspaceId = caller.actor.workspaceId
    const out: IncomingReferenceDto[] = []
    for (const edge of tx.edges.listByTarget(workspaceId, targetKind, targetId)) {
      const visible = this.visibleSource(tx, caller, edge.sourceKind, edge.sourceId)
      if (visible === undefined) continue
      out.push({
        sourceKind: edge.sourceKind,
        sourceId: edge.sourceId,
        sourceTitle: visible.title,
        origin: edge.origin,
        anchor: edge.anchor,
        locator: edge.locator,
        line: edge.line,
        ordinal: edge.ordinal,
        authorText: edge.authorText,
        snippet: edge.snippet,
      })
    }
    return out
  }

  private visibleSource(tx: MatterTransaction, caller: CallerIdentity, kind: string, id: string): { readonly title: string } | undefined {
    if (kind === "document") {
      const record = tx.documents.get(id)
      return this.canSeeLiveDocument(caller, record) ? { title: record.title } : undefined
    }
    if (kind === "issue") {
      const record = tx.issues.get(id)
      return this.canSeeLiveIssue(caller, record) ? { title: record.title } : undefined
    }
    return undefined
  }

  // -------------------------------------------------------------------------
  // document_link relations
  // -------------------------------------------------------------------------

  private deliverablesOf(tx: MatterTransaction, caller: CallerIdentity, documentId: string): DocumentDeliverableDto[] {
    const out: DocumentDeliverableDto[] = []
    for (const link of tx.links.listByDocument(documentId)) {
      const issue = tx.issues.get(link.issueId)
      if (issue === undefined || !this.canSeeLiveIssue(caller, issue)) continue
      out.push({
        issueId: issue.id,
        role: link.role,
        title: issue.title,
        issueType: issue.issueType,
        issueStatus: issue.status,
      })
    }
    return out
  }

  private linkedDocumentsOf(tx: MatterTransaction, caller: CallerIdentity, issueId: string): IssueLinkedDocumentDto[] {
    const out: IssueLinkedDocumentDto[] = []
    for (const link of tx.links.list(issueId)) {
      const document = tx.documents.get(link.documentId)
      if (document === undefined || !this.canSeeLiveDocument(caller, document)) continue
      out.push({
        documentId: document.id,
        role: link.role,
        title: document.title,
        kind: document.kind,
        source: document.source,
      })
    }
    return out
  }
}
