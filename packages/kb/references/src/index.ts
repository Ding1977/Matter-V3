/**
 * Derived citation edges.
 *
 * An edge records that a source entity — a managed document's block tree, a
 * repository document's checkout Markdown, or a work item's block tree —
 * points at a document, a work item or an external URL. Edges are never truth:
 * managed sources can be recomputed from the stored blocks, while repository
 * rows store no Markdown and are refreshed by the sync that read the checkout.
 * This package is the only writer.
 *
 * ## Where edges are written
 *
 * The rebuilder takes a {@link MatterTransaction}, never a database handle, so it
 * runs inside the caller's own transaction and commits or rolls back with the
 * content that produced it. `@matter/document` and `@matter/issue` refresh the
 * edges of the source they just wrote; `@matter/repo-docs` refreshes each
 * repository document from its candidate Markdown through
 * {@link refreshDocumentMarkdownEdges} and then rebuilds the managed sources of
 * the workspace once a sync settles. {@link rebuildWorkspaceEdges} skips
 * repository rows and preserves their existing edges, because those rows carry
 * no Markdown to recompute them from.
 *
 * ## What becomes an edge
 *
 * | Source | Written as | `targetKind` | `origin` |
 * | --- | --- | --- | --- |
 * | Managed block tree | `docRef` block | `document` | `docRef` |
 * | Managed block tree | `issueRef` block | `issue` | `issueRef` |
 * | Managed block tree | inline `link` to `matter://doc/…` | `document` | `link` |
 * | Managed block tree | inline `link` to `matter://issue/…` | `issue` | `link` |
 * | Managed block tree | any other inline `link` | `url` | `link` |
 * | Repository Markdown | `[text](matter://doc/…)` | `document` | `link` |
 * | Repository Markdown | `[text](matter://issue/…)` | `issue` | `link` |
 * | Repository Markdown | `[text](https://…)` and other absolute URLs | `url` | `link` |
 *
 * A `syncedBlock` is not an edge itself; links written inside its children are.
 * In-page anchors (`#heading`) and repository-relative paths stay inside the
 * repository and are not edges. A source never gets an edge to itself.
 *
 * ## Position and identity
 *
 * `locator` is the block id for a block tree (with `line = 0`) and the one-based
 * line number as text for Markdown. `ordinal` counts, from zero, the edges that
 * share one locator in reading order, so identical repeats in one block or on one
 * line stay distinct rows. The primary key
 * `(workspace_id, source_kind, source_id, locator, ordinal)` therefore never
 * collides, and reading the same source twice yields the same rows in the same
 * order.
 *
 * ## Anchors and URLs
 *
 * `anchor` is the decoded fragment after `matter://…` or an external URL, `""`
 * when none. `targetId` for a URL is the normalized URL without fragment; see
 * `url.ts` for the exact rules. A string the URL parser rejects is kept verbatim
 * with an empty anchor.
 *
 * ## Lifecycle
 *
 * A soft-deleted source has no edges: deleting or trashing a source clears them
 * in the same transaction, and a full rebuild reads only live sources. Deleting
 * a target does not touch edges that point at it — the edge is a statement about
 * what the source wrote, and resolving a missing target is a reader concern.
 *
 * @module @matter/references
 */

import {
  extractBlockReferences,
  extractMarkdownReferences,
  type Block,
  type ExtractedReference,
} from "@matter/blocks"
import type {
  DocumentRecord,
  EntityEdgeRecord,
  IssueRecord,
  MatterTransaction,
} from "@matter/storage"
import { decodeAnchor, normalizeUrlTarget } from "./url.ts"

export { decodeAnchor, normalizeUrlTarget, normalizeUrlWithoutAnchor, type NormalizedUrl } from "./url.ts"

/** How an edge was written in its source. */
export type EdgeOrigin = "docRef" | "issueRef" | "link"

/** What an edge points at. */
export type EdgeTargetKind = "document" | "issue" | "url"

/** Source entity family of a managed document. */
const SOURCE_DOCUMENT = "document"
/** Source entity family of a work item. */
const SOURCE_ISSUE = "issue"

/**
 * Build one edge for a target written as a `matter://` reference or a URL.
 * @param base - fields shared by every edge of one source position.
 * @param target - managed or external destination with its decoded anchor.
 * @returns the edge.
 */
function edgeOf(
  base: Pick<EntityEdgeRecord, "workspaceId" | "sourceKind" | "sourceId" | "origin" | "locator" | "authorText" | "snippet" | "line" | "ordinal">,
  target: { readonly targetKind: EdgeTargetKind; readonly targetId: string; readonly anchor: string },
): EntityEdgeRecord {
  return { ...base, ...target }
}

/**
 * Turn one extracted block-tree reference into an edge, or skip it.
 * @param workspaceId - owning workspace.
 * @param sourceKind - `document` or `issue`.
 * @param sourceId - source entity id.
 * @param sourceDocId - `DOC-n` of a document source, used to drop self links.
 * @param reference - extracted reference.
 * @param ordinal - zero-based occurrence inside the block.
 * @returns the edge, or `undefined` when the reference produces none.
 */
function edgeOfBlockReference(
  workspaceId: string,
  sourceKind: string,
  sourceId: string,
  sourceDocId: string | undefined,
  reference: ExtractedReference,
  ordinal: number,
): EntityEdgeRecord | undefined {
  if (reference.origin === "syncedBlock") return undefined
  const base = {
    workspaceId,
    sourceKind,
    sourceId,
    origin: reference.origin as EdgeOrigin,
    locator: reference.blockId,
    authorText: reference.authorText,
    snippet: reference.snippet,
    line: 0,
    ordinal,
  }
  let target: { readonly targetKind: EdgeTargetKind; readonly targetId: string; readonly anchor: string }
  if (reference.origin === "docRef") {
    target = { targetKind: "document", targetId: reference.target.ref, anchor: "" }
  } else if (reference.origin === "issueRef") {
    target = { targetKind: "issue", targetId: reference.target.ref, anchor: "" }
  } else if (reference.target.kind === "doc") {
    target = { targetKind: "document", targetId: reference.target.ref, anchor: decodeAnchor(reference.anchor) }
  } else if (reference.target.kind === "issue") {
    target = { targetKind: "issue", targetId: reference.target.ref, anchor: decodeAnchor(reference.anchor) }
  } else if (reference.target.kind === "url") {
    const url = normalizeUrlTarget(reference.target.ref)
    target = { targetKind: "url", targetId: url.targetId, anchor: url.anchor }
  } else {
    return undefined
  }
  if (sourceKind === SOURCE_DOCUMENT && sourceDocId !== undefined && target.targetKind === "document" && target.targetId === sourceDocId) {
    return undefined
  }
  if (sourceKind === SOURCE_ISSUE && target.targetKind === "issue" && target.targetId === sourceId) {
    return undefined
  }
  return edgeOf(base, target)
}

/**
 * Derive the edges of a managed entity's block tree.
 * @param workspaceId - owning workspace.
 * @param sourceKind - `document` or `issue`.
 * @param sourceId - source entity id.
 * @param blocks - block tree roots.
 * @param sourceDocId - `DOC-n` when the source is a document.
 * @returns edges in reading order.
 */
export function edgesFromBlocks(
  workspaceId: string,
  sourceKind: typeof SOURCE_DOCUMENT | typeof SOURCE_ISSUE,
  sourceId: string,
  blocks: readonly Block[],
  sourceDocId?: string,
): readonly EntityEdgeRecord[] {
  const edges: EntityEdgeRecord[] = []
  const nextOrdinal = new Map<string, number>()
  for (const reference of extractBlockReferences(blocks)) {
    const ordinal = nextOrdinal.get(reference.blockId) ?? 0
    const edge = edgeOfBlockReference(workspaceId, sourceKind, sourceId, sourceDocId, reference, ordinal)
    if (edge === undefined) continue
    nextOrdinal.set(reference.blockId, ordinal + 1)
    edges.push(edge)
  }
  return edges
}

/**
 * Derive the edges of repository Markdown kept verbatim in a document row.
 * @param workspaceId - owning workspace.
 * @param sourceId - document id.
 * @param md - raw Markdown.
 * @returns edges in reading order.
 */
export function edgesFromMarkdown(workspaceId: string, sourceId: string, md: string): readonly EntityEdgeRecord[] {
  const edges: EntityEdgeRecord[] = []
  const nextOrdinal = new Map<number, number>()
  for (const reference of extractMarkdownReferences(md)) {
    const target = reference.target
    let kind: EdgeTargetKind
    let targetId: string
    let anchor = ""
    if (target.kind === "doc") {
      kind = "document"
      targetId = target.ref
      anchor = anchorOf(reference.href)
      if (targetId === sourceId) continue
    } else if (target.kind === "issue") {
      kind = "issue"
      targetId = target.ref
      anchor = anchorOf(reference.href)
    } else if (target.kind === "url") {
      kind = "url"
      const url = normalizeUrlTarget(reference.href)
      targetId = url.targetId
      anchor = url.anchor
    } else {
      // `anchor` stays in the page; `repo` stays in the repository.
      continue
    }
    const ordinal = nextOrdinal.get(reference.line) ?? 0
    nextOrdinal.set(reference.line, ordinal + 1)
    edges.push({
      workspaceId,
      sourceKind: SOURCE_DOCUMENT,
      sourceId,
      targetKind: kind,
      targetId,
      anchor,
      origin: "link",
      locator: String(reference.line),
      authorText: reference.authorText,
      snippet: reference.snippet,
      line: reference.line,
      ordinal,
    })
  }
  return edges
}

/**
 * Read the decoded fragment of a `matter://` link.
 * @param href - full destination as written.
 * @returns decoded fragment without `#`, or `""`.
 */
function anchorOf(href: string): string {
  const hash = href.indexOf("#")
  return hash < 0 ? "" : decodeAnchor(href.slice(hash + 1))
}

/**
 * Derive the edges that one document row currently contributes.
 * @param record - stored document.
 * @returns edges in reading order; empty for folders, soft-deleted rows and rows without content.
 */
export function documentEdges(record: DocumentRecord): readonly EntityEdgeRecord[] {
  if (record.deletedAt !== undefined) return []
  // Repository rows store no Markdown: their edges are written during sync from
  // the candidate Markdown, never derived from a stored copy.
  if (record.source === "repo") return []
  const blocks = record.blocks === undefined ? [] : record.blocks as readonly Block[]
  return edgesFromBlocks(record.workspaceId, SOURCE_DOCUMENT, record.id, blocks, record.id)
}

/**
 * Derive the edges that one work item row currently contributes.
 * @param record - stored work item.
 * @returns edges in reading order; empty when soft-deleted or without content.
 */
export function issueEdges(record: IssueRecord): readonly EntityEdgeRecord[] {
  if (record.deletedAt !== undefined) return []
  const blocks = record.blocks === undefined ? [] : record.blocks as readonly Block[]
  return edgesFromBlocks(record.workspaceId, SOURCE_ISSUE, record.id, blocks)
}

/**
 * Replace every edge of one document with what its stored content says now.
 *
 * Call inside the transaction that wrote the document. A soft-deleted row just
 * loses its edges.
 * @param tx - open transaction.
 * @param record - the document as stored after the write.
 * @returns how many edges were removed before the new ones were written.
 */
export function refreshDocumentEdges(tx: MatterTransaction, record: DocumentRecord): number {
  // A repository row has no stored Markdown; skipping keeps the edges that the
  // sync wrote from the checkout instead of wiping them with an empty set.
  if (record.source === "repo") return 0
  return replaceEdges(tx, record.workspaceId, SOURCE_DOCUMENT, record.id, documentEdges(record))
}

/**
 * Replace one repository document's edges with what candidate Markdown declares.
 *
 * Called by `@matter/repo-docs` during a sync while the checkout content is in
 * hand, because the stored row carries no Markdown. The edges are derived before
 * the old rows are cleared, and the write is idempotent.
 * @param tx - open transaction.
 * @param workspaceId - owning workspace.
 * @param documentId - repository document id.
 * @param md - candidate Markdown read from the checkout.
 * @returns how many edges were removed before the new ones were written.
 */
export function refreshDocumentMarkdownEdges(
  tx: MatterTransaction,
  workspaceId: string,
  documentId: string,
  md: string,
): number {
  const edges = edgesFromMarkdown(workspaceId, documentId, md)
  return replaceEdges(tx, workspaceId, SOURCE_DOCUMENT, documentId, edges)
}

/**
 * Replace every edge of one work item with what its stored content says now.
 *
 * Call inside the transaction that wrote the item. A soft-deleted row just loses
 * its edges.
 * @param tx - open transaction.
 * @param record - the work item as stored after the write.
 * @returns how many edges were removed before the new ones were written.
 */
export function refreshIssueEdges(tx: MatterTransaction, record: IssueRecord): number {
  return replaceEdges(tx, record.workspaceId, SOURCE_ISSUE, record.id, issueEdges(record))
}

/**
 * Drop the edges a removed document used to contribute.
 * @param tx - open transaction.
 * @param workspaceId - owning workspace.
 * @param documentId - document id.
 * @returns how many rows were removed.
 */
export function clearDocumentEdges(tx: MatterTransaction, workspaceId: string, documentId: string): number {
  return tx.edges.clearSource(workspaceId, SOURCE_DOCUMENT, documentId)
}

/**
 * Drop the edges a removed work item used to contribute.
 * @param tx - open transaction.
 * @param workspaceId - owning workspace.
 * @param issueId - work-item id.
 * @returns how many rows were removed.
 */
export function clearIssueEdges(tx: MatterTransaction, workspaceId: string, issueId: string): number {
  return tx.edges.clearSource(workspaceId, SOURCE_ISSUE, issueId)
}

function replaceEdges(
  tx: MatterTransaction,
  workspaceId: string,
  sourceKind: string,
  sourceId: string,
  edges: readonly EntityEdgeRecord[],
): number {
  const removed = tx.edges.clearSource(workspaceId, sourceKind, sourceId)
  for (const edge of edges) tx.edges.insert(edge)
  return removed
}

/**
 * Rebuild every edge of one workspace from the live documents and work items.
 *
 * All edges are derived before anything is cleared, so a parse failure leaves the
 * table as it was and the surrounding transaction rolls back. Only derived rows
 * of this workspace change: documents, work items, revisions, activity, outbox and
 * id sequences are never written, and running it twice gives identical rows.
 * @param tx - open transaction.
 * @param workspaceId - workspace whose edges are rebuilt.
 * @returns number of edges written.
 */
export function rebuildWorkspaceEdges(tx: MatterTransaction, workspaceId: string): number {
  const edges: EntityEdgeRecord[] = []
  const repoDocumentIds = new Set<string>()
  for (const document of tx.documents.list(workspaceId)) {
    if (document.workspaceId !== workspaceId) continue
    if (document.source === "repo") {
      // Repository rows carry no Markdown, so their edges can only come from the
      // checkout content the sync read; keep them instead of recomputing empty.
      repoDocumentIds.add(document.id)
      continue
    }
    edges.push(...documentEdges(document))
  }
  for (const issue of tx.issues.list(workspaceId)) {
    if (issue.workspaceId !== workspaceId) continue
    edges.push(...issueEdges(issue))
  }
  if (repoDocumentIds.size > 0) {
    for (const edge of tx.edges.list(workspaceId)) {
      if (edge.sourceKind === SOURCE_DOCUMENT && repoDocumentIds.has(edge.sourceId)) edges.push(edge)
    }
  }
  tx.edges.clearAll(workspaceId)
  for (const edge of edges) tx.edges.insert(edge)
  return edges.length
}
