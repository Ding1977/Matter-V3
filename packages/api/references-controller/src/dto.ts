/**
 * Wire shapes for the read-only references Remote surface.
 *
 * A response is either `{ status: "unavailable" }` or a reader-specific view.
 * Unavailable is one shape on purpose: a missing entity, a foreign-workspace id,
 * and an entity the reader may not see are indistinguishable on the wire.
 *
 * Body content is projected on the host into neutral read-only nodes. No shape
 * carries editable revisions, raw Markdown, or a writable block tree.
 *
 * @module @matter/references-controller/dto
 */

/** Response for a source that does not exist, is trashed, or is not visible to the reader. */
export interface UnavailableReferencesDto {
  /** Always `unavailable`. */
  readonly status: "unavailable"
}

/** One read-only inline run inside a projection node. */
export interface ProjectionInlineDto {
  /** `text`, `mention`, `link`, `code`, or `hardBreak`. */
  readonly kind: string
  /** Literal text for text, code, mention, and link runs; absent on a hard break. */
  readonly text?: string
  /** Active formatting mark names: `bold`, `italic`, `underline`, `strike`, `code`. */
  readonly marks?: readonly string[]
  /** Colour value when a colour mark is active. */
  readonly color?: string
  /** Destination for a link run; kept as the author wrote it. */
  readonly href?: string
  /** Member id of a mention run. */
  readonly memberId?: string
  /** Display label of a mention run. */
  readonly label?: string
}

/** One line item of a list projection node. */
export interface ProjectionListItemDto {
  /** Inline runs of the item, without the bullet or number. */
  readonly inline: readonly ProjectionInlineDto[]
}

/** One row of a table projection node. */
export interface ProjectionTableRowDto {
  /** Cell texts in column order. */
  readonly cells: readonly string[]
}

/**
 * Where one projected node came from in its source, so a reader can open the
 * body at the node that holds a citation.
 *
 * A hosted block locator is its block id with `line: 0`; a repository Markdown
 * locator is the decimal string of its one-based first source line. Both equal
 * the `locator` an extracted edge carries. Locators address a block or a
 * Markdown line, not a character range inside a node.
 */
export interface ProjectionNodeLocatorDto {
  /** Block id for a hosted block, or the decimal first line for a Markdown node. */
  readonly locator: string
  /** One-based first source line for Markdown; `0` for a hosted block. */
  readonly line: number
}

/** One read-only body node, produced on the host from a block tree or repository Markdown. */
export interface ProjectionNodeDto {
  /** `heading`, `paragraph`, `list`, `todo`, `quote`, `code`, `table`, `divider`, `image`, `callout`, `toggle`, or `unsupported`. */
  readonly kind: string
  /** Inline runs of a heading, paragraph, quote, todo, callout, or toggle title. */
  readonly inline?: readonly ProjectionInlineDto[]
  /** Heading level, `1` through `6`. */
  readonly level?: number
  /** True for an ordered list; false for a bullet list. */
  readonly ordered?: boolean
  /** First number of an ordered list, when it does not start at `1`. */
  readonly start?: number
  /** Items of a list node. */
  readonly items?: readonly ProjectionListItemDto[]
  /** Whether a todo item is checked. */
  readonly checked?: boolean
  /** Fenced code text. */
  readonly code?: string
  /** Fence language, when the author declared one. */
  readonly language?: string
  /** Rows of a table node. */
  readonly rows?: readonly ProjectionTableRowDto[]
  /** Image destination. */
  readonly url?: string
  /** Optional caption of an image node. */
  readonly caption?: string
  /** Tone of a callout: `info`, `warn`, `success`, or `error`. */
  readonly tone?: string
  /** Block type name for an `unsupported` node, so the reader can see what was not rendered. */
  readonly blockType?: string
  /** Short plain text kept for an unsupported node: a target id, name, or destination. */
  readonly text?: string
}

/** One outgoing citation written in the source body. */
export interface OutgoingReferenceDto {
  /** `document`, `issue`, or `url`. */
  readonly targetKind: string
  /** Target entity id, or the normalized URL without its fragment. */
  readonly targetId: string
  /** Heading anchor or block id the author pointed at, decoded; empty for the start. */
  readonly anchor: string
  /** How the reference was written: `docRef`, `issueRef`, or `link`. */
  readonly origin: string
  /** Source block id for block trees, or the one-based source line for repository Markdown. */
  readonly locator: string
  /** One-based line in repository Markdown; `0` for block-tree references. */
  readonly line: number
  /** Zero-based occurrence index within the locator. */
  readonly ordinal: number
  /** Text the author wrote for the reference; kept even when the target cannot be resolved. */
  readonly authorText: string
  /** Fragment of the source around the reference; kept even when the target cannot be resolved. */
  readonly snippet: string
  /** Resolution: `ok`, `target-deleted`, `anchor-invalid`, `unavailable`, or `source-unavailable`. */
  readonly status: string
  /** Title of the visible target; absent for url targets, trashed targets, and unavailable ones. */
  readonly targetTitle?: string
}

/** One incoming citation written by another visible, live entity. */
export interface IncomingReferenceDto {
  /** Source family: `document` or `issue`. */
  readonly sourceKind: string
  /** Source entity id. */
  readonly sourceId: string
  /** Title of the source entity. */
  readonly sourceTitle: string
  /** How the reference was written: `docRef`, `issueRef`, or `link`. */
  readonly origin: string
  /** Anchor the source pointed at, decoded; empty for the start. */
  readonly anchor: string
  /** Source block id, or the one-based source line for repository Markdown. */
  readonly locator: string
  /** One-based line in repository Markdown; `0` for block-tree references. */
  readonly line: number
  /** Zero-based occurrence index within the locator. */
  readonly ordinal: number
  /** Text the source author wrote for the reference. */
  readonly authorText: string
  /** Fragment of the source around the reference. */
  readonly snippet: string
}

/** One work item linked to a document through `document_link`. */
export interface DocumentDeliverableDto {
  /** Linked work-item id. */
  readonly issueId: string
  /** Link role, such as `proposal`, `spec`, or `deliverable`. */
  readonly role: string
  /** Work-item title. */
  readonly title: string
  /** Work-item type. */
  readonly issueType: string
  /** Work-item workflow status. */
  readonly issueStatus: string
}

/** Document view for a reader allowed to see the document. */
export interface DocumentReferencesAvailableDto {
  /** Always `ok`. */
  readonly status: "ok"
  /** Document id. */
  readonly id: string
  /** `doc` or `folder`. */
  readonly kind: string
  /** Content truth source: `matter` or `repo`. */
  readonly source: string
  /** Display title. */
  readonly title: string
  /** Visibility: `inherit`, `workspace`, or `private`. */
  readonly visibility: string
  /** Project scope, when any. */
  readonly projectId?: string
  /** Repository identity, for a repository document. */
  readonly repoId?: string
  /** Path inside the repository, for a repository document. */
  readonly repoPath?: string
  /** `ok` when the body could be projected, `source-unavailable` when the stored content could not be read. */
  readonly contentStatus: string
  /** Read-only body nodes; empty when the body is empty or unavailable. */
  readonly nodes: readonly ProjectionNodeDto[]
  /** One node locator per body node, in node order; absent in responses from hosts that do not report positions. */
  readonly nodeLocators?: readonly ProjectionNodeLocatorDto[]
  /** Citations written in this document's body, with per-reader resolution. */
  readonly outgoing: readonly OutgoingReferenceDto[]
  /** Citations by other visible, live entities that point at this document. */
  readonly incoming: readonly IncomingReferenceDto[]
  /** Work items linked to this document through `document_link`, with their roles. */
  readonly deliverables: readonly DocumentDeliverableDto[]
}

/** Document body and reference view. */
export type DocumentReferencesDto = DocumentReferencesAvailableDto | UnavailableReferencesDto

/** One document linked to a work item through `document_link`. */
export interface IssueLinkedDocumentDto {
  /** Linked document id. */
  readonly documentId: string
  /** Link role, such as `proposal`, `spec`, or `deliverable`. */
  readonly role: string
  /** Document title. */
  readonly title: string
  /** `doc` or `folder`. */
  readonly kind: string
  /** Content truth source: `matter` or `repo`. */
  readonly source: string
}

/** Work-item view for a reader allowed to see the item. */
export interface IssueReferencesAvailableDto {
  /** Always `ok`. */
  readonly status: "ok"
  /** Work-item id. */
  readonly id: string
  /** Work-item title. */
  readonly title: string
  /** Work-item type: `feature`, `bug`, or `task`. */
  readonly issueType: string
  /** Work-item workflow status. */
  readonly issueStatus: string
  /** `ok` when the body could be projected, `source-unavailable` when the stored content could not be read. */
  readonly contentStatus: string
  /** Read-only body nodes; empty when the body is empty or unavailable. */
  readonly nodes: readonly ProjectionNodeDto[]
  /** One node locator per body node, in node order; absent in responses from hosts that do not report positions. */
  readonly nodeLocators?: readonly ProjectionNodeLocatorDto[]
  /** Citations written in this work item's body, with per-reader resolution. */
  readonly outgoing: readonly OutgoingReferenceDto[]
  /** Citations by other visible, live entities that point at this work item. */
  readonly incoming: readonly IncomingReferenceDto[]
  /** Documents linked to this work item through `document_link`, with their roles. */
  readonly linkedDocuments: readonly IssueLinkedDocumentDto[]
}

/** Work-item body and reference view. */
export type IssueReferencesDto = IssueReferencesAvailableDto | UnavailableReferencesDto
