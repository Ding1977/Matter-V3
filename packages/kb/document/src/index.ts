/**
 * Document tree domain.
 *
 * A document node is either a folder or a document. Documents carry two content
 * truths: `matter` keeps the block tree and derives Markdown from it, while
 * `repo` keeps the Git file as truth and stores no blocks. Paths are built from
 * stable ids, so renaming or moving never rewrites an id and never depends on a
 * title.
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
  DOCUMENT_NODE_KINDS,
  DOCUMENT_SOURCES,
  DOCUMENT_VISIBILITIES,
  MAX_DOCUMENT_DEPTH,
  type DocumentNodeKind,
  type DocumentSource,
} from "@matter/vocab"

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
  /** Parent node; omitted for a root node. */
  readonly parentId?: string
  /** Project scope. */
  readonly projectId?: string
  /** Team scope. */
  readonly teamId?: string
  /** Initial Markdown for a `matter` or `repo` document. */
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
  /**
   * Visibility of the node; defaults to `inherit`.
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
  const content = initialContent(source, input)

  return db.transaction(tx => {
    const cached = tx.idempotency.get(CREATE_SCOPE, input.requestId)
    if (cached !== undefined) return JSON.parse(cached) as DocumentRecord

    const siblings = liveDocuments(tx, actor.workspaceId)
    assertTeamAssignable(tx, actor.workspaceId, input.teamId)
    const parent = input.parentId === undefined ? undefined : requireParent(siblings, input.parentId)
    const sequence = tx.sequences.next("document")
    const id = `DOC-${String(sequence)}`
    const path = parent === undefined ? `/${id}` : `${parent.path}/${id}`
    assertDepth(path)

    tx.watches.add({ workspaceId: actor.workspaceId, entityKind: "document", entityId: id, memberId: actor.actorId, createdAt: now })
    tx.documents.insert({
      id,
      workspaceId: actor.workspaceId,
      parentId: parent?.id,
      kind,
      source,
      path,
      sortKey: sortKeyOf(sequence),
      title,
      labels: normalizeLabels(input.labels),
      createdBy: actor.actorId,
      visibility: input.visibility === undefined ? "inherit" : requireVisibility(input.visibility),
      createdAt: now,
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      ...(input.teamId === undefined ? {} : { teamId: input.teamId }),
      ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
      ...(input.repoPath === undefined ? {} : { repoPath: input.repoPath }),
      ...(input.repoRef === undefined ? {} : { repoRef: input.repoRef }),
      ...(input.docTier === undefined ? {} : { docTier: input.docTier }),
      ...(input.lifecycle === undefined ? {} : { lifecycle: input.lifecycle }),
      ...(input.contentHash === undefined ? {} : { contentHash: input.contentHash }),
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
      payload: { title, kind, source, path },
    })
    tx.outbox.append({
      type: "document/created",
      entityKind: "document",
      entityId: id,
      rev: stored.rev,
      actorId: actor.actorId,
      at: now,
      payload: { title, kind, source, path },
    })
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
      readonly status?: string | null
      readonly visibility?: string
      /** Replacement user labels; an empty array clears. */
      readonly labels?: readonly string[]
      readonly teamId?: string | null
      readonly props?: unknown
      /** New repository path; moving a repository document keeps its id. */
      readonly repoPath?: string
      /** New document tier. */
      readonly docTier?: string
      /** New note lifecycle. */
      readonly lifecycle?: string
      /** New Markdown fingerprint. */
      readonly contentHash?: string
    }
  },
  options: DocumentOptions = {},
): DocumentRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    requireOwned(tx, actor.workspaceId, input.documentId)
    if (input.patch.teamId !== undefined && input.patch.teamId !== null) {
      assertTeamAssignable(tx, actor.workspaceId, input.patch.teamId)
    }
    const patch = {
      ...(input.patch.title === undefined ? {} : { title: requireTitle(input.patch.title) }),
      ...(input.patch.status === undefined ? {} : { status: input.patch.status }),
      ...(input.patch.visibility === undefined ? {} : { visibility: requireVisibility(input.patch.visibility) }),
      ...(input.patch.labels === undefined ? {} : { labels: normalizeLabels(input.patch.labels) }),
      ...(input.patch.teamId === undefined ? {} : { teamId: input.patch.teamId }),
      ...(input.patch.props === undefined ? {} : { props: input.patch.props }),
      ...(input.patch.repoPath === undefined ? {} : { repoPath: requireNonEmpty(input.patch.repoPath, "repoPath") }),
      ...(input.patch.docTier === undefined ? {} : { docTier: requireNonEmpty(input.patch.docTier, "docTier") }),
      ...(input.patch.lifecycle === undefined ? {} : { lifecycle: requireNonEmpty(input.patch.lifecycle, "lifecycle") }),
      ...(input.patch.contentHash === undefined ? {} : { contentHash: requireNonEmpty(input.patch.contentHash, "contentHash") }),
    }
    if (Object.keys(patch).length === 0) throw invalid("document update carries no fields")
    const updated = tx.documents.updateMeta(input.documentId, input.baseRev, patch, now)
    tx.activity.append({
      entityKind: "document",
      entityId: updated.id,
      event: "document/changed",
      actorId: actor.actorId,
      at: now,
      uid: `${updated.id}:changed:${String(updated.rev)}`,
      payload: {
        fields: { title: { from: input.patch.title === undefined ? updated.title : input.patch.title, to: updated.title } },
        ...(input.patch.labels === undefined ? {} : { labels: updated.labels }),
      },
    })
    tx.outbox.append({
      type: "document/changed",
      entityKind: "document",
      entityId: updated.id,
      rev: updated.rev,
      actorId: actor.actorId,
      at: now,
      payload: { title: updated.title },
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
 * Move a node, rejecting cycles and depth overflow and rewriting subtree paths.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - node id, revision, and destination.
 * @param options - clock override.
 * @returns the moved node.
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
    const all = liveDocuments(tx, actor.workspaceId)
    const parent = input.parentId === null ? undefined : requireParent(all, input.parentId)
    assertNotSelfOrDescendant(all, current.id, parent?.id)
    const nextPath = parent === undefined ? `/${current.id}` : `${parent.path}/${current.id}`
    assertSubtreeDepth(all, current, nextPath)

    const moved = tx.documents.updateMeta(current.id, input.baseRev, {
      parentId: parent?.id ?? null,
      path: nextPath,
      ...(input.sortKey === undefined ? {} : { sortKey: input.sortKey }),
    }, now)

    const rewrites = subtreePathRewrites(all, current.id, nextPath, moved.parentId, moved.sortKey)
    tx.documents.writePaths(rewrites.filter(entry => entry.id !== moved.id))
    tx.activity.append({
      entityKind: "document",
      entityId: moved.id,
      event: "document/moved",
      actorId: actor.actorId,
      at: now,
      uid: `${moved.id}:moved:${String(moved.rev)}`,
      payload: { from: current.path, to: moved.path },
    })
    tx.outbox.append({
      type: "document/moved",
      entityKind: "document",
      entityId: moved.id,
      rev: moved.rev,
      actorId: actor.actorId,
      at: now,
      payload: { from: current.path, to: moved.path },
    })
    return moved
  })
}

/**
 * Delete a node.
 * @param db - database handle.
 * @param actor - who is writing.
 * @param input - node id and delete mode.
 * @param options - clock override.
 * @returns how many nodes were soft-deleted.
 */
export function deleteDocument(
  db: MatterDb,
  actor: ActorContext,
  input: { readonly documentId: string; readonly mode: DeleteMode },
  options: DocumentOptions = {},
): number {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireOwned(tx, actor.workspaceId, input.documentId)
    const all = liveDocuments(tx, actor.workspaceId)
    const descendants = descendantIds(all, current.id)
    if (descendants.length > 0 && input.mode !== "cascade" && input.mode !== "reparent") {
      throw invalid(`delete mode ${String(input.mode)} is not supported`)
    }
    const affected = input.mode === "cascade" ? [current.id, ...descendants] : [current.id]
    if (input.mode === "reparent") {
      const parent = current.parentId === undefined ? undefined : requireParent(all, current.parentId)
      for (const childId of directChildren(all, current.id)) {
        const child = all.find(node => node.id === childId)
        if (child === undefined) continue
        const nextPath = parent === undefined ? `/${child.id}` : `${parent.path}/${child.id}`
        tx.documents.updateMeta(child.id, child.rev, { parentId: current.parentId ?? null, path: nextPath }, now)
        const rewrites = subtreePathRewrites(all, child.id, nextPath, current.parentId, undefined)
        for (const rewrite of rewrites) {
          if (rewrite.id === child.id) continue
          const node = all.find(entry => entry.id === rewrite.id)
          if (node === undefined) continue
          tx.documents.updateMeta(node.id, node.rev, { path: rewrite.path }, now)
        }
      }
    }
    for (const id of affected) {
      tx.documents.softDelete(id, now)
      tx.search.remove("document", id)
      clearDocumentEdges(tx, actor.workspaceId, id)
    }
    tx.activity.append({
      entityKind: "document",
      entityId: current.id,
      event: "document/deleted",
      actorId: actor.actorId,
      at: now,
      uid: `${current.id}:deleted:${String(now)}`,
      payload: { mode: input.mode, count: affected.length },
    })
    tx.outbox.append({
      type: "document/deleted",
      entityKind: "document",
      entityId: current.id,
      rev: current.rev,
      actorId: actor.actorId,
      at: now,
      payload: { mode: input.mode, ids: affected },
    })
    return affected.length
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
 * Render the tree for one workspace.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @returns root nodes with children.
 */
export function documentTree(
  db: MatterDb,
  workspaceId: string,
  options: DocumentListOptions = {},
): readonly DocumentTreeNode[] {
  const rows = db.read(tx => tx.documents.list(workspaceId))
  const visible = options.canView === undefined ? rows : rows.filter(options.canView)
  // Filtering before the tree is built keeps a hidden parent from dragging its
  // children into view; a child whose parent is hidden becomes a root instead of
  // disappearing, because the child itself may be visible.
  const visibleIds = new Set(visible.map(row => row.id))
  const rooted = visible.map(row => row.parentId !== undefined && !visibleIds.has(row.parentId)
    ? { ...row, parentId: undefined }
    : row)
  return buildTree(rooted, undefined)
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
  if (current.source === "repo") return { md: channel.md }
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
    if (input.md === undefined) throw invalid("a repository document needs its Markdown")
    return { md: input.md }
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
 * Read live documents in a transaction.
 * @param tx - transaction handle.
 * @param workspaceId - owning workspace.
 * @returns live nodes.
 */
function liveDocuments(tx: MatterTransaction, workspaceId: string): readonly DocumentRecord[] {
  return tx.documents.list(workspaceId)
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
 * Resolve a destination parent.
 * @param all - live nodes.
 * @param id - parent id.
 * @returns the parent node.
 */
function requireParent(all: readonly DocumentRecord[], id: string): DocumentRecord {
  const parent = all.find(node => node.id === id)
  if (parent === undefined) throw new StorageError("storage/not-found", `no document ${id}`)
  return parent
}

/**
 * Refuse a path deeper than the configured maximum.
 * @param path - candidate path.
 */
function assertDepth(path: string): void {
  const depth = path.split("/").filter(segment => segment !== "").length
  if (depth > MAX_DOCUMENT_DEPTH) {
    throw invalid(`document depth ${String(depth)} exceeds ${String(MAX_DOCUMENT_DEPTH)}`)
  }
}

/**
 * Refuse a move into the node itself or one of its descendants.
 * @param all - live nodes.
 * @param id - node being moved.
 * @param parentId - destination parent, when any.
 */
function assertNotSelfOrDescendant(all: readonly DocumentRecord[], id: string, parentId: string | undefined): void {
  if (parentId === undefined) return
  if (parentId === id || descendantIds(all, id).includes(parentId)) {
    throw invalid(`document ${id} cannot move into itself or its own descendant`)
  }
}

/**
 * Refuse a move that would push any descendant past the depth limit.
 * @param all - live nodes.
 * @param node - node being moved.
 * @param nextPath - destination path for that node.
 */
function assertSubtreeDepth(all: readonly DocumentRecord[], node: DocumentRecord, nextPath: string): void {
  const baseDepth = nextPath.split("/").filter(segment => segment !== "").length
  const currentDepth = node.path.split("/").filter(segment => segment !== "").length
  let deepest = 0
  for (const id of descendantIds(all, node.id)) {
    const child = all.find(candidate => candidate.id === id)
    if (child === undefined) continue
    const relative = child.path.split("/").filter(segment => segment !== "").length - currentDepth
    deepest = Math.max(deepest, relative)
  }
  if (baseDepth + deepest > MAX_DOCUMENT_DEPTH) {
    throw invalid(`moving ${node.id} would exceed ${String(MAX_DOCUMENT_DEPTH)} levels`)
  }
}

/**
 * Rewrite descendant paths after a move.
 * @param all - live nodes.
 * @param id - moved node.
 * @param nextPath - new path of the moved node.
 * @param _parentId - unused destination parent.
 * @param _sortKey - unused destination order.
 * @returns id to path pairs for the whole subtree.
 */
function subtreePathRewrites(
  all: readonly DocumentRecord[],
  id: string,
  nextPath: string,
  _parentId: string | undefined,
  _sortKey: string | undefined,
): readonly { readonly id: string; readonly path: string }[] {
  const rewrites: { id: string; path: string }[] = [{ id, path: nextPath }]
  const walk = (parentId: string, parentPath: string): void => {
    for (const childId of directChildren(all, parentId)) {
      const path = `${parentPath}/${childId}`
      rewrites.push({ id: childId, path })
      walk(childId, path)
    }
  }
  walk(id, nextPath)
  return rewrites
}

/**
 * Direct children of a node.
 * @param all - live nodes.
 * @param id - parent id.
 * @returns child ids.
 */
function directChildren(all: readonly DocumentRecord[], id: string): string[] {
  return all.filter(node => node.parentId === id).map(node => node.id)
}

/**
 * All descendants of a node.
 * @param all - live nodes.
 * @param id - parent id.
 * @returns descendant ids.
 */
function descendantIds(all: readonly DocumentRecord[], id: string): string[] {
  const out: string[] = []
  const walk = (parentId: string): void => {
    for (const childId of directChildren(all, parentId)) {
      out.push(childId)
      walk(childId)
    }
  }
  walk(id)
  return out
}

/**
 * Build a rendered tree.
 * @param all - live nodes.
 * @param parentId - parent to expand, `undefined` for roots.
 * @returns nodes with children.
 */
function buildTree(all: readonly DocumentRecord[], parentId: string | undefined): readonly DocumentTreeNode[] {
  return all
    .filter(node => node.parentId === parentId)
    .map(node => ({ document: node, children: buildTree(all, node.id) }))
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
