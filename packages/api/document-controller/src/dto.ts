/**
 * Wire shapes for the document tree.
 *
 * Reads carry the Markdown projection and JSON-safe scalars. The block tree
 * crosses the boundary as serialized text only on the editor call, so list and
 * detail reads can never leak structure to agents or external HTTP.
 *
 * @module @matter/document-controller/dto
 */

import type { ActivityRow, DocumentRecord } from "@matter/storage"

/** One document node as the client receives it. */
export interface DocumentDto {
  /** Document id. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Project scope, when any. */
  readonly projectId?: string
  /** Team scope, when any. */
  readonly teamId?: string
  /** Parent node, when nested. */
  readonly parentId?: string
  /** `folder` or `doc`. */
  readonly kind: string
  /** `matter` or `repo`. */
  readonly source: string
  /** Materialized stable-id path. */
  readonly path: string
  /** Sibling ordering key. */
  readonly sortKey?: string
  /** Display title. */
  readonly title: string
  /** Status, when set. */
  readonly status?: string
  /** Workspace user labels. */
  readonly labels?: readonly string[]
  /** Document tier for repository-mapped documents. */
  readonly docTier?: string
  /** Repository revision the cached Markdown was read at. */
  readonly repoRef?: string
  /** Visibility. */
  readonly visibility: string
  /** Repository identity, for `repo` documents. */
  readonly repoId?: string
  /** Path inside that repository. */
  readonly repoPath?: string
  /** Note lifecycle, for repository notes. */
  readonly lifecycle?: string
  /** Markdown projection or cached repository text. */
  readonly md?: string
  /** Author member id. */
  readonly createdBy?: string
  /** Metadata revision. */
  readonly rev: number
  /** Content revision. */
  readonly contentRev: number
  /** Creation instant. */
  readonly createdAt: number
  /** Last write instant. */
  readonly updatedAt: number
}

/** One rendered tree node. */
export interface DocumentTreeNodeDto {
  /** The node. */
  readonly document: DocumentDto
  /** Child nodes. */
  readonly children: readonly DocumentTreeNodeDto[]
}

/** Normalized activity item, same shape as the work-item activity items. */
export interface DocumentActivityItemDto {
  /** Stable per-source item id. */
  readonly id: string
  /** Owning source. */
  readonly source: string
  /** Normalized item kind. */
  readonly kind: string
  /** Source event name. */
  readonly eventType: string
  /** Source-local sequence. */
  readonly seq: number
  /** Acting principal id. */
  readonly actorId: string
  /** Activity instant in epoch milliseconds. */
  readonly at: number
  /** Serialized detail payload. */
  readonly payloadJson?: string
}

/** `matterDocuments/getActivity` request. */
export interface GetDocumentActivityRequest {
  /** Document id. */
  readonly documentId: string
  /** Page size; defaults to 20. */
  readonly limit?: number
  /** Exclusive sequence cursor for older rows. */
  readonly beforeSeq?: number
}

/** One page of document activity, newest first. */
export interface DocumentActivityPageDto {
  /** Newest-first items. */
  readonly items: readonly DocumentActivityItemDto[]
  /** Cursor for the next older page. */
  readonly nextBeforeSeq?: number
}

/** One work-item link on a document, enriched with the work item summary. */
export interface DocumentLinkSummaryDto {
  /** Document id. */
  readonly documentId: string
  /** Linked work-item id. */
  readonly issueId: string
  /** Link role from the shared vocabulary. */
  readonly role: string
  /** Work-item title when the work item is readable. */
  readonly title?: string
  /** Work-item status when the work item is readable. */
  readonly status?: string
  /** Link creation instant. */
  readonly createdAt: number
}

/** Project one local activity row onto the normalized wire item. */
export function toDocumentActivityDto(row: ActivityRow): DocumentActivityItemDto {
  return {
    id: `matter:activity:${String(row.seq)}`,
    source: "matter",
    kind: "event",
    eventType: row.event,
    seq: row.seq,
    actorId: row.actorId,
    at: row.at,
    ...(row.payload === undefined ? {} : { payloadJson: JSON.stringify(row.payload) }),
  }
}

/** Editor-only read: Markdown, serialized blocks, and the content revision. */
export interface DocumentEditorDto {
  /** Document id. */
  readonly id: string
  /** Canonical Markdown. */
  readonly md: string
  /** Serialized block tree; empty for repository documents. */
  readonly blocksJson: string
  /** Content revision to send back with an edit. */
  readonly contentRev: number
}

/** Create request on the wire. */
export interface CreateDocumentRequest {
  /** Client request id. */
  readonly requestId: string
  /** `folder` or `doc`. */
  readonly kind: string
  /** `matter` or `repo`. */
  readonly source: string
  /** Display title. */
  readonly title: string
  /** Workspace user labels. */
  readonly labels?: readonly string[]
  /** Parent node. */
  readonly parentId?: string
  /** Project scope. */
  readonly projectId?: string
  /** Document tier for repository-mapped documents. */
  readonly docTier?: string
  /** Team scope. */
  readonly teamId?: string
  /** Initial Markdown. */
  readonly md?: string
  /** Initial body as serialized blocks. */
  readonly blocksJson?: string
  /** Repository identity. */
  readonly repoId?: string
  /** Path inside the repository. */
  readonly repoPath?: string
  /** Repository revision. */
  readonly repoRef?: string
  /** Note lifecycle. */
  readonly lifecycle?: string
  /** Markdown fingerprint. */
  readonly contentHash?: string
}

/** Metadata update on the wire. */
export interface UpdateDocumentRequest {
  /** Document id. */
  readonly documentId: string
  /** Revision the caller read. */
  readonly baseRev: number
  /** Fields to change. */
  readonly patch: {
    /** New title. */
    readonly title?: string
    /** New status. */
    readonly status?: string | null
    /** New visibility. */
    readonly visibility?: string
    /** Replacement user labels; an empty array clears. */
    readonly labels?: readonly string[]
    /** New team scope; `null` clears it. */
    readonly teamId?: string | null
  }
}

/** Body write on the wire; exactly one channel. */
export interface UpdateDocumentContentRequest {
  /** Document id. */
  readonly documentId: string
  /** Content revision the caller read. */
  readonly baseContentRev: number
  /** Markdown channel. */
  readonly md?: string
  /** Serialized block channel. */
  readonly blocksJson?: string
}

/** Move request on the wire. */
export interface MoveDocumentRequest {
  /** Document id. */
  readonly documentId: string
  /** Revision the caller read. */
  readonly baseRev: number
  /** Destination parent; `null` moves to the root. */
  readonly parentId: string | null
  /** New sibling order. */
  readonly sortKey?: string
}

/** Delete request on the wire. */
export interface DeleteDocumentRequest {
  /** Document id. */
  readonly documentId: string
  /** How children are treated. */
  readonly mode: "cascade" | "reparent"
}

/**
 * Project one stored node onto the wire shape.
 * @param record - stored node.
 * @returns the wire value.
 */
export function toDocumentDto(record: DocumentRecord): DocumentDto {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    kind: record.kind,
    source: record.source,
    path: record.path,
    sortKey: record.sortKey,
    createdBy: record.createdBy,
    title: record.title,
    labels: record.labels ?? [],
    visibility: record.visibility,
    rev: record.rev,
    contentRev: record.contentRev,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.projectId === undefined ? {} : { projectId: record.projectId }),
    ...(record.teamId === undefined ? {} : { teamId: record.teamId }),
    ...(record.parentId === undefined ? {} : { parentId: record.parentId }),
    ...(record.status === undefined ? {} : { status: record.status }),
    ...(record.repoId === undefined ? {} : { repoId: record.repoId }),
    ...(record.repoPath === undefined ? {} : { repoPath: record.repoPath }),
    ...(record.docTier === undefined ? {} : { docTier: record.docTier }),
    ...(record.repoRef === undefined ? {} : { repoRef: record.repoRef }),
    ...(record.lifecycle === undefined ? {} : { lifecycle: record.lifecycle }),
    ...(record.md === undefined ? {} : { md: record.md }),
  }
}
