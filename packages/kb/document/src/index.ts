/**
 * Document tree domain.
 *
 * A document node is either a folder or a document. Documents carry two content
 * truths: `matter` keeps the block tree and derives Markdown from it, while
 * `repo` keeps the Git file as the only truth and stores neither Markdown nor
 * blocks. Paths are built from stable ids, so renaming or moving never rewrites
 * an id and never depends on a title.
 *
 * @module @matter/document
 */

import { exportMarkdown, type Block } from "@matter/blocks"
import { parseMarkdown } from "@matter/blocks/parse-md"
import { clearDocumentEdges, refreshDocumentEdges } from "@matter/references"
import { assertTeamAssignable } from "@matter/team"
import {
  StorageError,
  type ActorContext,
  type DocumentRecord,
  type MatterDb,
  type MatterTransaction,
} from "@matter/storage"
import {
  DEFAULT_ENTITY_RELATION_TYPE,
  DOCUMENT_NODE_KINDS,
  DOCUMENT_SOURCES,
  DOCUMENT_STATUSES,
  DOCUMENT_VISIBILITIES,
  type DocumentNodeKind,
  type DocumentSource,
} from "@matter/vocab"
import type { EntityRelationRecord } from "@matter/storage"

/** Clock override. */
export type Clock = () => number

/** Options shared by every document operation. */
export interface DocumentOptions {
  /** Clock override, mainly for tests. */
  readonly now?: Clock
}

/** Input for {@link createDocument}. */
export interface CreateDocumentInput {
  /** Client request id; a retry with the same id returns the first result. */
  readonly requestId: string
  /** Node kind. */
  readonly kind: DocumentNodeKind
  /** Where the content truth lives. */
  readonly source: DocumentSource
  /** Display title. */
  readonly title: string
  /** Workspace user labels; system tags are derived, never stored. */
  readonly labels?: readonly string[]
  /** Legacy parent hint; ignored because document hierarchy has been removed. */
  readonly parentId?: string
  /** Project scope. */
  readonly projectId?: string
  /** Team scope. */
  readonly teamId?: string
  /** Initial Markdown for a `matter` document; ignored for a `repo` document. */
  readonly md?: string
  /** Initial block tree for a `matter` document. */
  readonly blocks?: readonly Block[]
  /** Repository identity for a `repo` document. */
  readonly repoId?: string
  /** Path inside that repository. */
  readonly repoPath?: string
  /** Repository revision the Markdown was read at. */
  readonly repoRef?: string
  /** Document tier for a repository-mapped document. */
  readonly docTier?: string
  /** Note lifecycle for a repository-mapped document. */
  readonly lifecycle?: string
  /** Markdown fingerprint for a repository-mapped document. */
  readonly contentHash?: string
  /** Disk modification time of the repository file in epoch milliseconds, for `source = repo`. */
  readonly repoModifiedAt?: number
  /** Status for a new document; defaults to `proposed`. */
  readonly status?: string
  /**
   * Visibility of the node; defaults to `workspace`.
   *
   * A private node is hidden from members without an explicit grant, so it has to
   * be settable at creation — otherwise the only way to make one private is a
   * second write, and the node is briefly visible to everyone.
   */
  readonly visibility?: string
}

/** One content channel write. */
export type ContentChannel =
  | { readonly md: string; readonly blocks?: undefined }
  | { readonly blocks: readonly Block[]; readonly md?: undefined }

/** Input for {@link updateDocumentContent}. */
export interface UpdateContentInput {
  /** Document to change. */
  readonly documentId: string
  /** Content revision the caller read. */
  readonly baseContentRev: number
  /** Exactly one channel. */
  readonly channel: ContentChannel
}

/** How a folder delete treats its children. */
export type DeleteMode = "cascade" | "reparent"

/** Longest accepted title. */
const MAX_TITLE = 200

/**
 * Reject a blank string field.
 * @param value - candidate.
 * @param field - field name for the message.
 * @returns the value.
 */
function requireNonEmpty(value: string, field: string): string {
  if (value.trim() === "") throw invalid(`${field} must not be blank`)
  return value
}

/** Idempotency scope for document creation. */
const CREATE_SCOPE = "document.create"

/** Read-side visibility filter for document listings. */
export interface DocumentListOptions {
  /**
   * Keep one node. Omit to return everything, which is what in-process callers and
   * tests expect; the Remote controllers pass the caller's predicate.
   */
  readonly canView?: (document: DocumentRecord) => boolean
}

/** One node in a rendered tree. */
export interface DocumentTreeNode {
  /** The node itself. */
  readonly document: DocumentRecord
  /** Child nodes, empty for a leaf. */
  readonly children: readonly DocumentTreeNode[]
}

/**
 * Create a document node.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - kind, source, title, and placement.
 * @param options - clock override.
 * @returns the stored node.
 */
export function createDocument(
  db: MatterDb,
  actor: ActorContext,
  input: CreateDocumentInput,
  options: DocumentOptions = {},
): DocumentRecord {
  const kind = requireKind(input.kind)
  const source = requireSource(input.source)
  const title = requireTitle(input.title)
  const now = (options.now ?? Date.now)()
  if (input.requestId.trim() === "") throw invalid("requestId must not be blank")
  if (source !== "repo" && input.repoModifiedAt !== undefined) {
    throw invalid("only a repository document carries repoModifiedAt")
  }
  const content = initialContent(source, input)

  return db.transaction(tx => {
    const cached = tx.idempotency.get(CREATE_SCOPE, input.requestId)
    if (cached !== undefined) return JSON.parse(cached) as DocumentRecord

    assertTeamAssignable(tx, actor.workspaceId, input.teamId)
    const sequence = tx.sequences.next("document")
    const id = `DOC-${String(sequence)}`
    const path = `/${id}`
    const status = input.status === undefined ? "proposed" : requireStatus(input.status)

    tx.watches.add({ workspaceId: actor.workspaceId, entityKind: "document", entityId: id, memberId: actor.actorId, createdAt: now })
    tx.documents.insert({
      id,
      workspaceId: actor.workspaceId,
      kind,
      source,
      path,
      sortKey: sortKeyOf(sequence),
      title,
      status,
      labels: normalizeLabels(input.labels),
      createdBy: actor.actorId,
      visibility: input.visibility === undefined ? "workspace" : requireVisibility(input.visibility),
      createdAt: now,
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      ...(input.teamId === undefined ? {} : { teamId: input.teamId }),
      ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
      ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
      ...(input.repoRef === undefined ? {} : { repoRef: input.repoRef }),
      ...(input.docTier === undefined ? {} : { docTier: input.docTier }),
      ...(input.lifecycle === undefined ? {} : { lifecycle: input.lifecycle }),
      ...(input.contentHash === undefined ? {} : { contentHash: input.contentHash }),
      ...(input.repoModifiedAt === undefined ? {} : { repoModifiedAt: requireTimestamp(input.repoModifiedAt, "repoModifiedAt") }),
      ...(content.md === undefined ? {} : { md: content.md }),
      ...(content.blocks === undefined ? {} : { blocks: content.blocks }),
    })
    const stored = requireDocument(tx, id)
    tx.activity.append({
      entityKind: "document",
      entityId: id,
      event: "document/created",
      actorId: actor.actorId,
      at: now,
      uid: input.requestId,
      payload: { title, kind, source, path, createdBy: actor.actorId, status, visibility: stored.visibility },
    })
    tx.outbox.append({
      type: "document/created",
      entityKind: "document",
      entityId: id,
      rev: stored.rev,
      actorId: actor.actorId,
      at: now,
      payload: { title, kind, source, path, createdBy: actor.actorId, status, visibility: stored.visibility },
    })
    // Repository rows carry no Markdown, so only their title enters the index.
    tx.search.upsert({ entityKind: "document", entityId: id, title, body: stored.md ?? "" })
    tx.idempotency.put(CREATE_SCOPE, input.requestId, JSON.stringify(stored), now)
    refreshDocumentEdges(tx, stored)
    return stored
  })
}

/**
 * Rename, re-scope, or re-order a node.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - node id, revision, and patch.
 * @param options - clock override.
 * @returns the updated node.
 */
export function updateDocumentMeta(
  db: MatterDb,
  actor: ActorContext,
  input: {
    readonly documentId: string
    readonly baseRev: number
    readonly patch: {
      readonly title?: string
      readonly status?: string
      readonly visibility?: string
      /** Replacement user labels; an empty array clears. */
      readonly labels?: readonly string[]
      readonly teamId?: string | null
      readonly props?: unknown
      /** New repository path; moving a repository document keeps its id. */
      readonly repoPath?: string
      /** New document tier; `null` clears it. */
      readonly docTier?: string | null
      /** New note lifecycle; `null` clears it. */
      readonly lifecycle?: string | null
      /** New Markdown fingerprint. */
      readonly contentHash?: string
      /** Disk modification time of the repository file; `null` clears it. */
      readonly repoModifiedAt?: number | null
    }
  },
  options: DocumentOptions = {},
): DocumentRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const previous = requireOwned(tx, actor.workspaceId, input.documentId)
    if (input.patch.teamId !== undefined && input.patch.teamId !== null) {
      assertTeamAssignable(tx, actor.workspaceId, input.patch.teamId)
    }
    if (input.patch.status === null) throw invalid("document status cannot be cleared")
    const patch = {
      ...(input.patch.title === undefined ? {} : { title: requireTitle(input.patch.title) }),
      ...(input.patch.status === undefined ? {} : { status: requireStatus(input.patch.status) }),
      ...(input.patch.visibility === undefined ? {} : { visibility: requireVisibility(input.patch.visibility) }),
      ...(input.patch.labels === undefined ? {} : { labels: normalizeLabels(input.patch.labels) }),
      ...(input.patch.teamId === undefined ? {} : { teamId: input.patch.teamId }),
      ...(input.patch.props === undefined ? {} : { props: input.patch.props }),
      ...(input.patch.repoPath === undefined ? {} : { repoPath: requireNonEmpty(input.patch.repoPath, "repoPath") }),
      ...(input.patch.docTier === undefined
        ? {}
        : { docTier: input.patch.docTier === null ? null : requireNonEmpty(input.patch.docTier, "docTier") }),
      ...(input.patch.lifecycle === undefined
        ? {}
        : { lifecycle: input.patch.lifecycle === null ? null : requireNonEmpty(input.patch.lifecycle, "lifecycle") }),
      ...(input.patch.contentHash === undefined ? {} : { contentHash: requireNonEmpty(input.patch.contentHash, "contentHash") }),
      ...(input.patch.repoModifiedAt === undefined
        ? {}
        : {
          repoModifiedAt: input.patch.repoModifiedAt === null
            ? null
            : requireTimestamp(input.patch.repoModifiedAt, "repoModifiedAt"),
        }),
    }
    if (Object.keys(patch).length === 0) throw invalid("document update carries no fields")
    const updated = tx.documents.updateMeta(input.documentId, input.baseRev, patch, now)
    const fields: Record<string, { readonly from: unknown; readonly to: unknown }> = {}
    const diff = (key: string, from: unknown, to: unknown): void => {
      if (JSON.stringify(from) !== JSON.stringify(to)) fields[key] = { from: from ?? null, to: to ?? null }
    }
    diff("title", previous.title, updated.title)
    diff("status", previous.status, updated.status)
    diff("visibility", previous.visibility, updated.visibility)
    diff("labels", previous.labels, updated.labels)
    diff("teamId", previous.teamId, updated.teamId)
    diff("docTier", previous.docTier, updated.docTier)
    diff("lifecycle", previous.lifecycle, updated.lifecycle)
    diff("repoPath", previous.repoPath, updated.repoPath)
    diff("repoModifiedAt", previous.repoModifiedAt, updated.repoModifiedAt)
    tx.activity.append({
      entityKind: "document",
      entityId: updated.id,
      event: "document/changed",
      actorId: actor.actorId,
      at: now,
      uid: `${updated.id}:changed:${String(updated.rev)}`,
      payload: {
        fields,
        ...(fields["labels"] === undefined ? {} : { labels: updated.labels }),
      },
    })
    tx.outbox.append({
      type: "document/changed",
      entityKind: "document",
      entityId: updated.id,
      rev: updated.rev,
      actorId: actor.actorId,
      at: now,
      payload: { title: updated.title, fields },
    })
    tx.search.upsert({ entityKind: "document", entityId: updated.id, title: updated.title, body: updated.md ?? "" })
    return updated
  })
}

/**
 * Replace a document's content through exactly one channel.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - node id, content revision, and channel.
 * @param options - clock override.
 * @returns the updated node.
 */
export function updateDocumentContent(
  db: MatterDb,
  actor: ActorContext,
  input: UpdateContentInput,
  options: DocumentOptions = {},
): DocumentRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireOwned(tx, actor.workspaceId, input.documentId)
    if (current.kind !== "doc") throw invalid(`document ${current.id} is a folder and carries no content`)
    if (current.source === "repo") {
      throw invalid(`document ${current.id} is repository-owned; its content changes with the repository`)
    }
    const content = channelContent(current, input.channel)
    const updated = tx.documents.updateContent(current.id, input.baseContentRev, content, now)
    tx.activity.append({
      entityKind: "document",
      entityId: updated.id,
      event: "document/content",
      actorId: actor.actorId,
      at: now,
      uid: `${updated.id}:content:${String(updated.contentRev)}`,
      payload: { contentRev: updated.contentRev },
    })
    tx.outbox.append({
      type: "document/content",
      entityKind: "document",
      entityId: updated.id,
      rev: updated.rev,
      actorId: actor.actorId,
      at: now,
      payload: { contentRev: updated.contentRev },
    })
    tx.search.upsert({ entityKind: "document", entityId: updated.id, title: updated.title, body: updated.md ?? "" })
    refreshDocumentEdges(tx, updated)
    return updated
  })
}

/**
 * Re-order a node. Document hierarchy has been removed, so a non-null
 * destination parent is rejected with `document/tree-removed`.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - node id, revision, and legacy destination.
 * @param options - clock override.
 * @returns the updated node.
 */
export function moveDocument(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly documentId: string; readonly baseRev: number; readonly parentId: string | null; readonly sortKey?: string },
  options: DocumentOptions = {},
): DocumentRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireOwned(tx, actor.workspaceId, input.documentId)
    if (input.parentId !== null) {
      throw new StorageError("document/tree-removed", "document hierarchy has been removed")
    }
    if (input.sortKey === undefined) return current
    return tx.documents.updateMeta(current.id, input.baseRev, { sortKey: input.sortKey }, now)
  })
}

/**
 * Soft-delete one document. Old delete modes are accepted for transport
 * compatibility but ignored: deleting a parent never touches other documents.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - node id and legacy delete mode.
 * @param options - clock override.
 * @returns how many nodes were soft-deleted (always 1).
 */
export function deleteDocument(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly documentId: string; readonly mode?: DeleteMode },
  options: DocumentOptions = {},
): number {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireOwned(tx, actor.workspaceId, input.documentId)
    tx.documents.softDelete(current.id, now)
    tx.search.remove("document", current.id)
    clearDocumentEdges(tx, actor.workspaceId, current.id)
    tx.activity.append({
      entityKind: "document",
      entityId: current.id,
      event: "document/deleted",
      actorId: actor.actorId,
      at: now,
      uid: `${current.id}:deleted:${String(now)}`,
      payload: { count: 1 },
    })
    tx.outbox.append({
      type: "document/deleted",
      entityKind: "document",
      entityId: current.id,
      rev: current.rev,
      actorId: actor.actorId,
      at: now,
      payload: { ids: [current.id] },
    })
    return 1
  })
}

/**
 * Recompute Markdown from the block tree and repair drift.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - node id.
 * @param options - clock override.
 * @returns whether the stored Markdown changed.
 */
export function rebuildDocumentMd(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly documentId: string },
  options: DocumentOptions = {},
): { readonly changed: boolean; readonly document: DocumentRecord } {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireOwned(tx, actor.workspaceId, input.documentId)
    if (current.source !== "matter") throw invalid(`document ${current.id} is repository-owned; its Markdown is the truth`)
    const blocks = blocksOf(current)
    const canonical = exportMarkdown(blocks)
    if (canonical === (current.md ?? "")) return { changed: false, document: current }
    const updated = tx.documents.updateContent(current.id, current.contentRev, { md: canonical, blocks }, now)
    tx.activity.append({
      entityKind: "document",
      entityId: current.id,
      event: "document/rebuilt",
      actorId: actor.actorId,
      at: now,
      uid: `${current.id}:rebuilt:${String(updated.contentRev)}`,
      payload: { contentRev: updated.contentRev },
    })
    refreshDocumentEdges(tx, updated)
    return { changed: true, document: updated }
  })
}

/** One document relation enriched with the other endpoint's row. */
export interface DocumentRelationView {
  /** Stored relation edge. */
  readonly relation: EntityRelationRecord
  /** Document on the other side of the edge. */
  readonly other: DocumentRecord
}

/**
 * List document-to-document relations touching one document, both directions.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param documentId - document id.
 * @param options - visibility filter applied to the other endpoint.
 * @returns relations in creation order.
 */
export function listDocumentRelations(
  db: MatterDb,
  workspaceId: string,
  documentId: string,
  options: { readonly canView?: (document: DocumentRecord) => boolean } = {},
): readonly DocumentRelationView[] {
  const rows = db.read(tx => tx.entityRelations.listForEntity(workspaceId, "document", documentId))
  const out: DocumentRelationView[] = []
  const seen = new Set<string>()
  for (const relation of rows) {
    if (seen.has(relation.id)) continue
    const otherId = relation.sourceKind === "document" && relation.sourceId === documentId
      ? (relation.targetKind === "document" ? relation.targetId : undefined)
      : (relation.targetKind === "document" && relation.targetId === documentId ? relation.sourceId : undefined)
    if (otherId === undefined || otherId === documentId) continue
    const other = db.read(tx => tx.documents.get(otherId))
    if (other === undefined || other.workspaceId !== workspaceId || other.deletedAt !== undefined) continue
    if (options.canView !== undefined && !options.canView(other)) continue
    seen.add(relation.id)
    out.push({ relation, other })
  }
  return out
}

/**
 * Add an explicit document-to-document relation. Adding an already present
 * undirected pair is idempotent and returns the existing relation.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - document, target document, relation type and optional description.
 * @param options - clock override and target visibility.
 * @returns the relation.
 */
export function addDocumentRelation(
  db: MatterDb,
  actor: ActorContext,
  input: {
    readonly documentId: string
    readonly targetDocumentId: string
    readonly relationType?: string
    readonly description?: string
  },
  options: DocumentOptions & { readonly canViewTarget?: (document: DocumentRecord) => boolean } = {},
): EntityRelationRecord {
  const now = (options.now ?? Date.now)()
  const relationType = normalizeRelationType(input.relationType)
  const description = normalizeDescription(input.description)
  if (input.documentId === input.targetDocumentId) throw invalid("a document cannot relate to itself")
  return db.transaction(tx => {
    const source = requireOwned(tx, actor.workspaceId, input.documentId)
    const target = requireOwned(tx, actor.workspaceId, input.targetDocumentId)
    if (options.canViewTarget !== undefined && !options.canViewTarget(target)) {
      throw new StorageError("storage/not-found", `no document ${target.id}`)
    }
    for (const relation of tx.entityRelations.listForEntity(actor.workspaceId, "document", source.id)) {
      const otherId = relation.sourceId === source.id ? relation.targetId : relation.sourceId
      if (otherId === target.id && relation.relationType === relationType && relation.origin === "manual") {
        return relation
      }
    }
    const sequence = tx.sequences.next("entity_relation")
    const relation: EntityRelationRecord = {
      id: `REL-${String(sequence)}`,
      workspaceId: actor.workspaceId,
      sourceKind: "document",
      sourceId: source.id,
      targetKind: "document",
      targetId: target.id,
      relationType,
      origin: "manual",
      createdBy: actor.actorId,
      createdAt: now,
      ...(description === undefined ? {} : { description }),
    }
    tx.entityRelations.insert(relation)
    appendRelationActivity(tx, actor, now, "document/linked", relation, source.id, target.id)
    return relation
  })
}

/**
 * Remove one explicit relation. The edge is removed for both sides.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - relation id and optional document context.
 * @param options - clock override.
 * @returns whether a live relation was removed.
 */
export function removeDocumentRelation(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly relationId: string; readonly documentId?: string },
  options: DocumentOptions = {},
): boolean {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const relation = tx.entityRelations.get(input.relationId)
    if (relation === undefined || relation.workspaceId !== actor.workspaceId || relation.deletedAt !== undefined) return false
    if (input.documentId !== undefined) {
      const touches = (relation.sourceKind === "document" && relation.sourceId === input.documentId)
        || (relation.targetKind === "document" && relation.targetId === input.documentId)
      if (!touches) return false
    }
    if (!tx.entityRelations.softDelete(relation.id, now)) return false
    const sourceId = relation.sourceKind === "document" ? relation.sourceId : undefined
    const targetId = relation.targetKind === "document" ? relation.targetId : undefined
    if (sourceId !== undefined && targetId !== undefined) {
      appendRelationActivity(tx, actor, now, "document/unlinked", relation, sourceId, targetId)
    }
    return true
  })
}

/**
 * Append one relation event to both endpoint documents' activity streams.
 * @param tx - active transaction.
 * @param actor - who is writing.
 * @param now - write instant.
 * @param event - event name.
 * @param relation - relation edge.
 * @param sourceId - source document id.
 * @param targetId - target document id.
 */
function appendRelationActivity(
  tx: MatterTransaction,
  actor: ActorContext,
  now: number,
  event: "document/linked" | "document/unlinked",
  relation: EntityRelationRecord,
  sourceId: string,
  targetId: string,
): void {
  const payload = {
    relationId: relation.id,
    relationType: relation.relationType,
    ...(relation.description === undefined ? {} : { description: relation.description }),
  }
  for (const [documentId, otherDocumentId] of [[sourceId, targetId], [targetId, sourceId]] as const) {
    tx.activity.append({
      entityKind: "document",
      entityId: documentId,
      event,
      actorId: actor.actorId,
      at: now,
      uid: `${relation.id}:${event}:${documentId}:${String(now)}`,
      payload: { ...payload, targetDocumentId: otherDocumentId },
    })
    tx.outbox.append({
      type: event,
      entityKind: "document",
      entityId: documentId,
      rev: 0,
      actorId: actor.actorId,
      at: now,
      payload: { ...payload, targetDocumentId: otherDocumentId },
    })
  }
}

/**
 * Normalize a relation type: trim, reject blank and overlong values. Relation
 * types are data-driven, so any non-empty token is accepted.
 * @param raw - caller relation type, or undefined for the default.
 * @returns the relation type.
 */
function normalizeRelationType(raw: string | undefined): string {
  const value = (raw ?? DEFAULT_ENTITY_RELATION_TYPE).trim()
  if (value === "") throw invalid("relation type must not be blank")
  if (value.length > 40) throw invalid("relation type exceeds 40 characters")
  return value
}

/**
 * Normalize an optional relation description.
 * @param raw - caller description.
 * @returns trimmed description or undefined when empty.
 */
function normalizeDescription(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const value = raw.trim()
  if (value === "") return undefined
  if (value.length > 120) throw invalid("relation description exceeds 120 characters")
  return value
}

/**
 * Read one document.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param documentId - document id.
 * @returns the node.
 */
export function getDocument(db: MatterDb, workspaceId: string, documentId: string): DocumentRecord {
  return db.read(tx => requireOwned(tx, workspaceId, documentId))
}

/**
 * List a workspace's live documents in path order.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @returns nodes.
 */
export function listDocuments(
  db: MatterDb,
  workspaceId: string,
  options: DocumentListOptions = {},
): readonly DocumentRecord[] {
  const rows = db.read(tx => tx.documents.list(workspaceId))
  return options.canView === undefined ? rows : rows.filter(options.canView)
}

/**
 * Render the flat compatibility list for one workspace. Every node has no
 * children because the document tree was removed.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param options - visibility filter.
 * @returns flat nodes.
 */
export function documentTree(
  db: MatterDb,
  workspaceId: string,
  options: DocumentListOptions = {},
): readonly DocumentTreeNode[] {
  const rows = db.read(tx => tx.documents.list(workspaceId))
  const visible = options.canView === undefined ? rows : rows.filter(options.canView)
  return visible.map(document => ({ document, children: [] }))
}

/**
 * Resolve one content channel into stored fields.
 * @param current - stored node.
 * @param channel - requested write.
 * @returns Markdown and blocks to store.
 */
function channelContent(current: DocumentRecord, channel: ContentChannel): { md: string; blocks?: readonly Block[] } {
  if (channel.md !== undefined && channel.blocks !== undefined) {
    throw invalid("one write carries either Markdown or blocks, not both")
  }
  if (channel.blocks !== undefined) {
    if (current.source !== "matter") throw invalid(`document ${current.id} is repository-owned and takes Markdown only`)
    return { md: exportMarkdown(channel.blocks), blocks: channel.blocks }
  }
  if (channel.md === undefined) throw invalid("content write is empty")
  const blocks = parseMarkdown(channel.md)
  return { md: exportMarkdown(blocks), blocks }
}

/**
 * Resolve initial content for a new node.
 * @param source - content truth source.
 * @param input - creation input.
 * @returns Markdown and blocks to store.
 */
function initialContent(source: DocumentSource, input: CreateDocumentInput): { md?: string; blocks?: readonly Block[] } {
  if (input.kind === "folder") {
    if (input.md !== undefined || input.blocks !== undefined) throw invalid("a folder carries no content")
    return {}
  }
  if (input.md !== undefined && input.blocks !== undefined) throw invalid("one write carries either Markdown or blocks, not both")
  if (source === "repo") {
    if (input.repoId === undefined || input.repoPath === undefined) {
      throw invalid("a repository document needs repoId and repoPath")
    }
    if (input.blocks !== undefined) throw invalid("a repository document carries no blocks")
    // A repository row is a pointer: the checkout holds the only content copy, so
    // an `md` supplied here is ignored and never stored.
    return {}
  }
  if (input.repoId !== undefined || input.repoPath !== undefined) {
    throw invalid("only a repository document carries repoId and repoPath")
  }
  if (input.blocks !== undefined) return { md: exportMarkdown(input.blocks), blocks: input.blocks }
  if (input.md === undefined) return {}
  const blocks = parseMarkdown(input.md)
  return { md: exportMarkdown(blocks), blocks }
}

/**
 * Read a node's block tree.
 * @param record - stored node.
 * @returns blocks, empty when absent.
 */
function blocksOf(record: DocumentRecord): readonly Block[] {
  if (record.blocks === undefined) return []
  return record.blocks as readonly Block[]
}

/**
 * Read a node and check workspace ownership.
 * @param tx - transaction handle.
 * @param workspaceId - expected workspace.
 * @param id - document id.
 * @returns the node.
 */
function requireOwned(tx: MatterTransaction, workspaceId: string, id: string): DocumentRecord {
  const record = tx.documents.get(id)
  if (record === undefined || record.workspaceId !== workspaceId || record.deletedAt !== undefined) {
    throw new StorageError("storage/not-found", `no document ${id}`)
  }
  return record
}

/**
 * Read a node inside a transaction.
 * @param tx - transaction handle.
 * @param id - document id.
 * @returns the node.
 */
function requireDocument(tx: MatterTransaction, id: string): DocumentRecord {
  const record = tx.documents.get(id)
  if (record === undefined) throw new StorageError("storage/not-found", `no document ${id}`)
  return record
}

/**
 * Sibling ordering key.
 * @param sequence - allocated document number.
 * @returns zero-padded sort key.
 */
function sortKeyOf(sequence: number): string {
  return String(sequence).padStart(8, "0")
}

/**
 * Validate a node kind.
 * @param kind - candidate kind.
 * @returns the kind.
 */
function requireKind(kind: string): DocumentNodeKind {
  const match = DOCUMENT_NODE_KINDS.find(candidate => candidate === kind)
  if (match === undefined) throw invalid(`unknown document kind ${JSON.stringify(kind)}`)
  return match
}

/**
 * Validate a content source.
 * @param source - candidate source.
 * @returns the source.
 */
function requireSource(source: string): DocumentSource {
  const match = DOCUMENT_SOURCES.find(candidate => candidate === source)
  if (match === undefined) throw invalid(`unknown document source ${JSON.stringify(source)}`)
  return match
}

/**
 * Normalize user labels: trim, reject blanks, drop duplicates, preserve order.
 * @param raw - caller labels, or undefined for an empty set.
 * @returns normalized labels.
 */
function normalizeLabels(raw: readonly string[] | undefined): readonly string[] {
  if (raw === undefined) return []
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry !== "string") throw invalid("document labels must be strings")
    const value = entry.trim()
    if (value === "") throw invalid("document label must not be blank")
    if (!out.includes(value)) out.push(value)
  }
  return out
}

/**
 * Validate an epoch-millisecond timestamp.
 * @param value - candidate.
 * @param field - field name for the message.
 * @returns the integer timestamp.
 */
function requireTimestamp(value: number, field: string): number {
  if (!Number.isFinite(value) || value < 0) throw invalid(`${field} must be a non-negative epoch millisecond`)
  return Math.trunc(value)
}

/**
 * Validate a document status value.
 * @param status - candidate status.
 * @returns the status.
 */
function requireStatus(status: string): string {
  const match = DOCUMENT_STATUSES.find(candidate => candidate === status)
  if (match === undefined) throw invalid(`unknown document status ${JSON.stringify(status)}`)
  return match
}

/**
 * Validate a visibility value.
 * @param visibility - candidate visibility.
 * @returns the visibility.
 */
function requireVisibility(visibility: string): string {
  const match = DOCUMENT_VISIBILITIES.find(candidate => candidate === visibility)
  if (match === undefined) throw invalid(`unknown visibility ${JSON.stringify(visibility)}`)
  return match
}

/**
 * Validate and trim a title.
 * @param raw - caller title.
 * @returns the trimmed title.
 */
function requireTitle(raw: string): string {
  const title = raw.trim()
  if (title === "") throw invalid("document title must not be blank")
  if (title.length > MAX_TITLE) throw invalid(`document title exceeds ${String(MAX_TITLE)} characters`)
  return title
}

/**
 * Build an invalid-request failure.
 * @param message - detail.
 * @returns the failure.
 */
function invalid(message: string): StorageError {
  return new StorageError("storage/invalid-request", message)
}
