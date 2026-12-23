/**
 * Document orchestration used by the Remote surface.
 *
 * @module @matter/document-controller/service
 */

import { parseBlockArray } from "@matter/blocks"
import {
  createDocument,
  deleteDocument,
  documentTree,
  getDocument,
  listDocuments,
  addDocumentRelation,
  listDocumentRelations,
  moveDocument,
  rebuildDocumentMd,
  removeDocumentRelation,
  updateDocumentContent,
  updateDocumentMeta,
  type CreateDocumentInput,
} from "@matter/document"
import type { EntityRelationRecord } from "@matter/storage"
import type { ActivityRow } from "@matter/storage"
import type { AsyncBackend } from "@matter/matter-http-client"
import { StorageError, type ActorContext, type DocumentRecord, type MatterDb } from "@matter/storage"
import {
  toDocumentActivityDto,
  toDocumentDto,
  type AddDocumentRelationRequest,
  type CreateDocumentRequest,
  type DocumentActivityPageDto,
  type DocumentLinkSummaryDto,
  type DocumentRelationDto,
  type DocumentRelationsDto,
  type GetDocumentActivityRequest,
  type DeleteDocumentRequest,
  type DocumentDto,
  type DocumentEditorDto,
  type DocumentTreeNodeDto,
  type MoveDocumentRequest,
  type RemoveDocumentRelationRequest,
  type UpdateDocumentContentRequest,
  type UpdateDocumentRequest,
} from "./dto.ts"

/** The acting principal for one call. */
export interface DocumentCaller {
  /** Actor context; never taken from client input. */
  readonly actor: ActorContext
}

/**
 * Per-call visibility: may this actor read this document?
 *
 * Supplied by the host, which owns the role policy; the service only applies it.
 * `undefined` means "no filter", which keeps in-process callers and tests working
 * exactly as before.
 */
export type DocumentVisibility = (actor: ActorContext, document: DocumentRecord) => boolean

/** Document orchestration over one database handle. */
/** Backend port the Remote surface depends on; implemented by the local service and the HTTP adapter. */
export type DocumentBackend = AsyncBackend<Pick<DocumentService, keyof DocumentService>>

export class DocumentService {
  /**
   * @param db - database handle.
   * @param now - clock override.
   */
  constructor(
    private readonly db: MatterDb,
    private readonly now?: () => number,
    private readonly visibility?: DocumentVisibility,
  ) {}

  /**
   * Build the list predicate for one caller.
   * @param caller - acting principal.
   * @returns the predicate, or `undefined` when the host supplied none.
   */
  private viewOf(caller: DocumentCaller): ((document: DocumentRecord) => boolean) | undefined {
    const visibility = this.visibility
    if (visibility === undefined) return undefined
    return (document) => visibility(caller.actor, document)
  }

  /**
   * Render the caller's workspace tree.
   * @param caller - acting principal.
   * @returns root nodes with children.
   */
  tree(caller: DocumentCaller): readonly DocumentTreeNodeDto[] {
    const canView = this.viewOf(caller)
    const nodes = documentTree(this.db, caller.actor.workspaceId, canView === undefined ? {} : { canView })
    const names = this.resolveNames(caller.actor.workspaceId, nodes.map(node => node.document.createdBy))
    return nodes.map(node => toTreeNode(node, names))
  }

  /**
   * List the caller's workspace nodes in path order.
   * @param caller - acting principal.
   * @returns nodes.
   */
  list(caller: DocumentCaller): readonly DocumentDto[] {
    const canView = this.viewOf(caller)
    const records = listDocuments(this.db, caller.actor.workspaceId, canView === undefined ? {} : { canView })
    const names = this.resolveNames(caller.actor.workspaceId, records.map(record => record.createdBy))
    return records.map(record => toDocumentDto(record, names.get(record.createdBy)))
  }

  /**
   * Read one node.
   * @param caller - acting principal.
   * @param documentId - document id.
   * @returns the node.
   */
  get(caller: DocumentCaller, documentId: string): DocumentDto {
    const record = getDocument(this.db, caller.actor.workspaceId, documentId)
    this.assertVisible(caller, record)
    return toDocumentDto(record, this.resolveName(caller.actor.workspaceId, record.createdBy))
  }

  /**
   * Read one node's local activity newest first.
   * @param caller - acting principal.
   * @param request - document, page size and exclusive sequence cursor.
   * @returns newest-first page plus the next older cursor.
   */
  getActivity(caller: DocumentCaller, request: GetDocumentActivityRequest): DocumentActivityPageDto {
    const record = getDocument(this.db, caller.actor.workspaceId, request.documentId)
    this.assertVisible(caller, record)
    const limit = Math.min(100, Math.max(1, Math.floor(request.limit ?? 20)))
    const rows = this.db.read(tx => tx.activity.listNewest("document", request.documentId, {
      limit: limit + 1,
      ...(request.beforeSeq === undefined ? {} : { beforeSeq: request.beforeSeq }),
    }))
    const hasOlder = rows.length > limit
    const pageRows = rows.slice(0, limit)
    const oldest = pageRows[pageRows.length - 1]
    const names = this.resolveNames(caller.actor.workspaceId, pageRows.map((row: ActivityRow) => row.actorId))
    return {
      items: pageRows.map((row: ActivityRow) => toDocumentActivityDto(row, names.get(row.actorId))),
      ...(hasOlder && oldest !== undefined ? { nextBeforeSeq: oldest.seq } : {}),
    }
  }

  /**
   * List the work items linked to one document, with readable summaries only.
   * @param caller - acting principal.
   * @param documentId - document id.
   * @returns links in creation order.
   */
  listLinks(caller: DocumentCaller, documentId: string): readonly DocumentLinkSummaryDto[] {
    const record = getDocument(this.db, caller.actor.workspaceId, documentId)
    this.assertVisible(caller, record)
    return this.db.read(tx => tx.links.listByDocument(documentId).flatMap((link) => {
      const issue = tx.issues.get(link.issueId)
      const readable = issue !== undefined
        && issue.workspaceId === caller.actor.workspaceId
        && issue.deletedAt === undefined
      return [{
        documentId: link.documentId,
        issueId: link.issueId,
        role: link.role,
        createdAt: link.createdAt,
        ...(readable ? { title: issue.title, status: issue.status } : {}),
      }]
    }))
  }

  private canView(caller: DocumentCaller, record: DocumentRecord): boolean {
    const canView = this.viewOf(caller)
    return canView === undefined || canView(record)
  }

  private assertVisible(caller: DocumentCaller, record: DocumentRecord): void {
    if (!this.canView(caller, record)) {
      throw new StorageError("storage/not-found", `no document ${record.id}`)
    }
  }

  /**
   * Resolve one actor id to a display name.
   * @param workspaceId - owning workspace.
   * @param actorId - principal id.
   * @returns display name when the account exists.
   */
  private resolveName(workspaceId: string, actorId: string): string | undefined {
    if (actorId === "owner" || actorId === "sync" || actorId === "system" || actorId.startsWith("dsh:")) return undefined
    return this.resolveNames(workspaceId, [actorId]).get(actorId)
  }

  /**
   * Resolve actor ids to account display names in one read transaction.
   * @param workspaceId - owning workspace.
   * @param actorIds - principal ids.
   * @returns id to name map for known accounts.
   */
  private resolveNames(workspaceId: string, actorIds: readonly string[]): Map<string, string> {
    const out = new Map<string, string>()
    const unique = [...new Set(actorIds)].filter(id => id !== "" && id !== "owner" && id !== "sync" && id !== "system" && !id.startsWith("dsh:"))
    if (unique.length === 0) return out
    this.db.read((tx) => {
      for (const id of unique) {
        const user = tx.users.get(id)
        if (user !== undefined && user.name.trim() !== "") out.set(id, user.name)
      }
      void workspaceId
    })
    return out
  }

  /**
   * Project one relation row onto the wire DTO.
   * @param caller - acting principal.
   * @param documentId - current document id.
   * @param relation - stored relation.
   * @returns wire relation.
   */
  private relationDto(caller: DocumentCaller, documentId: string, relation: EntityRelationRecord): DocumentRelationDto {
    const otherId = relation.sourceId === documentId ? relation.targetId : relation.sourceId
    const other = this.db.read(tx => tx.documents.get(otherId))
    return {
      id: relation.id,
      documentId,
      targetDocumentId: otherId,
      ...(other === undefined || other.deletedAt !== undefined ? {} : { targetTitle: other.title }),
      ...(other === undefined || other.status === undefined ? {} : { targetStatus: other.status }),
      relationType: relation.relationType,
      ...(relation.description === undefined ? {} : { description: relation.description }),
      origin: relation.origin,
      createdBy: relation.createdBy,
      ...(this.resolveName(caller.actor.workspaceId, relation.createdBy) === undefined
        ? {}
        : { createdByName: this.resolveName(caller.actor.workspaceId, relation.createdBy) }),
      createdAt: relation.createdAt,
    }
  }

  /**
   * Read one node for the rich editor.
   * @param caller - acting principal.
   * @param documentId - document id.
   * @returns Markdown, serialized blocks, and the content revision.
   */
  getForEditor(caller: DocumentCaller, documentId: string): DocumentEditorDto {
    const record = getDocument(this.db, caller.actor.workspaceId, documentId)
    this.assertVisible(caller, record)
    return editorOf(record)
  }

  /**
   * Create a node.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns the created node.
   */
  create(caller: DocumentCaller, request: CreateDocumentRequest): DocumentDto {
    if (request.parentId !== undefined) {
      this.assertVisible(caller, getDocument(this.db, caller.actor.workspaceId, request.parentId))
    }
    const input: CreateDocumentInput = {
      requestId: request.requestId,
      kind: request.kind as CreateDocumentInput["kind"],
      source: request.source as CreateDocumentInput["source"],
      title: request.title,
      ...(request.parentId === undefined ? {} : { parentId: request.parentId }),
      ...(request.projectId === undefined ? {} : { projectId: request.projectId }),
      ...(request.teamId === undefined ? {} : { teamId: request.teamId }),
      ...(request.md === undefined ? {} : { md: request.md }),
      ...(request.blocksJson === undefined ? {} : { blocks: parseBlockArray(JSON.parse(request.blocksJson)) }),
      ...(request.repoId === undefined ? {} : { repoId: request.repoId }),
      ...(request.repoPath === undefined ? {} : { repoPath: request.repoPath }),
      ...(request.repoRef === undefined ? {} : { repoRef: request.repoRef }),
      ...(request.docTier === undefined ? {} : { docTier: request.docTier }),
      ...(request.labels === undefined ? {} : { labels: request.labels }),
      ...(request.lifecycle === undefined ? {} : { lifecycle: request.lifecycle }),
      ...(request.status === undefined ? {} : { status: request.status }),
      ...(request.visibility === undefined ? {} : { visibility: request.visibility }),
      ...(request.contentHash === undefined ? {} : { contentHash: request.contentHash }),
    }
    const created = createDocument(this.db, caller.actor, input, this.options())
    return toDocumentDto(created, this.resolveName(caller.actor.workspaceId, created.createdBy))
  }

  /**
   * Update metadata.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns the updated node.
   */
  update(caller: DocumentCaller, request: UpdateDocumentRequest): DocumentDto {
    this.assertVisible(caller, getDocument(this.db, caller.actor.workspaceId, request.documentId))
    const updated = updateDocumentMeta(this.db, caller.actor, {
      documentId: request.documentId,
      baseRev: request.baseRev,
      patch: {
        ...(request.patch.title === undefined ? {} : { title: request.patch.title }),
        ...(request.patch.status === undefined ? {} : { status: request.patch.status }),
        ...(request.patch.visibility === undefined ? {} : { visibility: request.patch.visibility }),
        ...(request.patch.labels === undefined ? {} : { labels: request.patch.labels }),
        ...(request.patch.teamId === undefined ? {} : { teamId: request.patch.teamId }),
      },
    }, this.options())
    return toDocumentDto(updated, this.resolveName(caller.actor.workspaceId, updated.createdBy))
  }

  /**
   * Write the body through exactly one channel.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns the updated node.
   */
  updateContent(caller: DocumentCaller, request: UpdateDocumentContentRequest): DocumentDto {
    this.assertVisible(caller, getDocument(this.db, caller.actor.workspaceId, request.documentId))
    requireOneChannel(request.md, request.blocksJson)
    const channel = request.blocksJson === undefined
      ? { md: requireMd(request.md) }
      : { blocks: parseBlockArray(JSON.parse(request.blocksJson)) }
    const updated = updateDocumentContent(this.db, caller.actor, {
      documentId: request.documentId,
      baseContentRev: request.baseContentRev,
      channel,
    }, this.options())
    return toDocumentDto(updated, this.resolveName(caller.actor.workspaceId, updated.createdBy))
  }

  /**
   * Move a node.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns the moved node.
   */
  move(caller: DocumentCaller, request: MoveDocumentRequest): DocumentDto {
    this.assertVisible(caller, getDocument(this.db, caller.actor.workspaceId, request.documentId))
    const moved = moveDocument(this.db, caller.actor, {
      documentId: request.documentId,
      baseRev: request.baseRev,
      parentId: request.parentId,
      ...(request.sortKey === undefined ? {} : { sortKey: request.sortKey }),
    }, this.options())
    return toDocumentDto(moved, this.resolveName(caller.actor.workspaceId, moved.createdBy))
  }

  /**
   * Read the unified relation view of one document.
   * @param caller - acting principal.
   * @param documentId - document id.
   * @returns document relations, work-item links, project and source summaries.
   */
  listRelations(caller: DocumentCaller, documentId: string): DocumentRelationsDto {
    const record = getDocument(this.db, caller.actor.workspaceId, documentId)
    this.assertVisible(caller, record)
    const canView = this.viewOf(caller)
    const views = listDocumentRelations(
      this.db,
      caller.actor.workspaceId,
      documentId,
      canView === undefined ? {} : { canView },
    )
    const names = this.resolveNames(caller.actor.workspaceId, views.map(view => view.relation.createdBy))
    const documents = views.map(view => ({
      id: view.relation.id,
      documentId,
      targetDocumentId: view.other.id,
      targetTitle: view.other.title,
      ...(view.other.status === undefined ? {} : { targetStatus: view.other.status }),
      relationType: view.relation.relationType,
      ...(view.relation.description === undefined ? {} : { description: view.relation.description }),
      origin: view.relation.origin,
      createdBy: view.relation.createdBy,
      ...(names.get(view.relation.createdBy) === undefined ? {} : { createdByName: names.get(view.relation.createdBy) }),
      createdAt: view.relation.createdAt,
    }))
    const workItems = this.listLinks(caller, documentId)
    const project = record.projectId === undefined
      ? undefined
      : this.db.read((tx) => {
        const row = tx.projects.get(record.projectId as string)
        return row === undefined || row.deletedAt !== undefined
          ? undefined
          : { id: row.id, ...(row.title === undefined ? {} : { title: row.title }) }
      })
    const source = record.source === "repo" && record.repoId !== undefined && record.repoPath !== undefined
      ? { repoId: record.repoId, repoPath: record.repoPath }
      : undefined
    return {
      documentId,
      documents,
      workItems,
      ...(project === undefined ? {} : { project }),
      ...(source === undefined ? {} : { source }),
    }
  }

  /**
   * Add an explicit document-to-document relation.
   * @param caller - acting principal.
   * @param request - source, target, relation type and description.
   * @returns the created relation.
   */
  addRelation(caller: DocumentCaller, request: AddDocumentRelationRequest): DocumentRelationDto {
    const source = getDocument(this.db, caller.actor.workspaceId, request.documentId)
    this.assertVisible(caller, source)
    const target = getDocument(this.db, caller.actor.workspaceId, request.targetDocumentId)
    this.assertVisible(caller, target)
    const relation = addDocumentRelation(this.db, caller.actor, {
      documentId: request.documentId,
      targetDocumentId: request.targetDocumentId,
      ...(request.relationType === undefined ? {} : { relationType: request.relationType }),
      ...(request.description === undefined ? {} : { description: request.description }),
    }, {
      ...this.options(),
      canViewTarget: (doc) => this.canView(caller, doc),
    })
    return this.relationDto(caller, request.documentId, relation)
  }

  /**
   * Remove one explicit relation.
   * @param caller - acting principal.
   * @param request - relation id and optional document context.
   * @returns whether a live relation was removed.
   */
  removeRelation(caller: DocumentCaller, request: RemoveDocumentRelationRequest): boolean {
    if (request.documentId !== undefined) {
      this.assertVisible(caller, getDocument(this.db, caller.actor.workspaceId, request.documentId))
    } else {
      const relation = this.db.read(tx => tx.entityRelations.get(request.relationId))
      if (relation === undefined || relation.workspaceId !== caller.actor.workspaceId || relation.deletedAt !== undefined) return false
      const documentIds = [
        relation.sourceKind === "document" ? relation.sourceId : undefined,
        relation.targetKind === "document" ? relation.targetId : undefined,
      ].filter((id): id is string => id !== undefined)
      const anyVisible = documentIds.some((id) => {
        const doc = this.db.read(tx => tx.documents.get(id))
        return doc !== undefined && doc.workspaceId === caller.actor.workspaceId && doc.deletedAt === undefined && this.canView(caller, doc)
      })
      if (!anyVisible) throw new StorageError("storage/not-found", `no relation ${request.relationId}`)
    }
    return removeDocumentRelation(this.db, caller.actor, {
      relationId: request.relationId,
      ...(request.documentId === undefined ? {} : { documentId: request.documentId }),
    }, this.options())
  }

  /**
   * Delete a node.
   * @param caller - acting principal.
   * @param request - wire request.
   * @returns how many nodes were soft-deleted.
   */
  delete(caller: DocumentCaller, request: DeleteDocumentRequest): number {
    this.assertVisible(caller, getDocument(this.db, caller.actor.workspaceId, request.documentId))
    return deleteDocument(this.db, caller.actor, {
      documentId: request.documentId,
      mode: request.mode,
    }, this.options())
  }

  /**
   * Recompute Markdown from the block truth.
   * @param caller - acting principal.
   * @param documentId - document id.
   * @returns whether the stored Markdown changed.
   */
  rebuildMd(caller: DocumentCaller, documentId: string): boolean {
    this.assertVisible(caller, getDocument(this.db, caller.actor.workspaceId, documentId))
    return rebuildDocumentMd(this.db, caller.actor, { documentId }, this.options()).changed
  }

  /**
   * Build domain options.
   * @returns options with the configured clock.
   */
  private options(): { readonly now?: () => number } {
    return this.now === undefined ? {} : { now: this.now }
  }
}

/**
 * Project one tree node onto the wire shape.
 * @param node - domain tree node.
 * @returns the wire node.
 */
function toTreeNode(
  node: { readonly document: DocumentRecord; readonly children: readonly unknown[] },
  names: ReadonlyMap<string, string>,
): DocumentTreeNodeDto {
  const children = node.children as readonly { readonly document: DocumentRecord; readonly children: readonly unknown[] }[]
  return {
    document: toDocumentDto(node.document, names.get(node.document.createdBy)),
    children: children.map(child => toTreeNode(child, names)),
  }
}

/**
 * Project a node onto the editor wire shape.
 * @param record - stored node.
 * @returns editor payload.
 */
function editorOf(record: DocumentRecord): DocumentEditorDto {
  return {
    id: record.id,
    md: record.md ?? "",
    blocksJson: JSON.stringify(record.blocks ?? []),
    contentRev: record.contentRev,
  }
}

/**
 * Require exactly one content channel.
 * @param md - Markdown channel, when present.
 * @param blocksJson - serialized block channel, when present.
 */
function requireOneChannel(md: string | undefined, blocksJson: string | undefined): void {
  if (md !== undefined && blocksJson !== undefined) {
    throw new StorageError("storage/invalid-request", "one write carries either Markdown or blocks, not both")
  }
  if (md === undefined && blocksJson === undefined) {
    throw new StorageError("storage/invalid-request", "content write is empty")
  }
}

/**
 * Require a Markdown channel value.
 * @param md - caller value.
 * @returns the Markdown text.
 */
function requireMd(md: string | undefined): string {
  if (md === undefined) throw new Error("one content channel is required")
  return md
}
