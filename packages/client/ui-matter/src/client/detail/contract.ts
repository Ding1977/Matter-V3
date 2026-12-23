/**
 * Detail page extension contract. A detail page is a container of detail
 * blocks (properties, body, related documents, reviews, timeline, comments…).
 * Detail blocks are UI sections contributed by the shell or plugins; they are
 * distinct from @matter/blocks content blocks inside a document body.
 *
 * @module @matter/ui-matter/client/detail/contract
 */

import type { ReactNode } from "react"
import type { DocumentDto, IssueDetailDto, IssueDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"

/** Record scope a detail block can render for. */
export type DetailScope = "issue" | "document"

/** Context passed to document detail block renderers. */
export interface DocumentDetailBlockContext {
  /** Loaded document and the workspace document list used for parent/child navigation. */
  readonly detail: { readonly document: DocumentDto; readonly documents: readonly DocumentDto[] }
  /** Read/write source used by document blocks. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Propagate a saved document back to the detail view. */
  readonly onDocumentUpdated: (document: DocumentDto) => void
  /** Refresh the loaded document list after a structural write. */
  readonly onDocumentsUpdated: (documents: readonly DocumentDto[]) => void
  /** Open another document (parent or subdocument). */
  readonly onOpenDocument?: (document: DocumentDto) => void
  /** Open the owning project when the host exposes project navigation. */
  readonly onOpenProject?: (projectId: string) => void
  /** Start creating a direct subdocument under this document. */
  readonly onAddSubdocument?: (document: DocumentDto) => void
}

/** Context passed to issue detail block renderers. */
export interface IssueDetailBlockContext {
  /** Loaded issue detail payload. */
  readonly detail: IssueDetailDto
  /** Read/write issue source used by blocks such as the body editor. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Propagate a saved issue back to the detail view. */
  readonly onIssueUpdated: (issue: IssueDto) => void
  /** Replace the whole loaded detail (used after assignee edits that return only ids). */
  readonly onDetailUpdated: (detail: IssueDetailDto) => void
}

/**
 * One detail block contribution. The detail display controller decides where
 * and how the block is shown (tab, grouped stack, split column).
 */
export interface DetailBlockContribution<Context = IssueDetailBlockContext> {
  /** Stable id, namespaced for external plugins (for example plugin/attachment). */
  readonly id: string
  /** Record scope: issue or document contributions are rendered by their own resolver. */
  readonly scope: DetailScope
  /** Localized tab/section title. */
  readonly title: (t: Translate) => string
  /** Optional localized group title for grouped/split layouts. */
  readonly group?: (t: Translate) => string
  /** Optional icon rendered beside the title. */
  readonly icon?: (t: Translate) => ReactNode
  /** Order in the detail controller. */
  readonly order?: number
  /** Preferred tab when the controller has no remembered active block. */
  readonly defaultActive?: boolean
  /** Return false to hide the block for the current record/source. */
  readonly available?: (context: Context) => boolean
  /** Render the block content without its title (the controller owns titles). */
  readonly render: (context: Context) => ReactNode
}

/** Contribution type accepted by the issue detail registry. */
export type IssueDetailBlockContribution = DetailBlockContribution<IssueDetailBlockContext>

/** Contribution type accepted by the document detail registry. */
export type DocumentDetailBlockContribution = DetailBlockContribution<DocumentDetailBlockContext>

/** A resolved block ready for the display controller. */
export interface ResolvedDetailBlock {
  /** Stable block id. */
  readonly id: string
  /** Localized title. */
  readonly title: string
  /** Localized group title, when provided. */
  readonly group?: string
  /** Optional icon. */
  readonly icon?: ReactNode
  /** Sort order. */
  readonly order: number
  /** Preferred active tab. */
  readonly defaultActive?: boolean
  /** Rendered block content. */
  readonly content: ReactNode
  /** Optional block-level action shown beside the controller-owned title. */
  readonly action?: ReactNode
  /** Render like the page body: divider + content, without a block title row. */
  readonly headless?: boolean
  /** Optional DOM anchors for machine checks and business selectors. */
  readonly attrs?: Readonly<Record<string, string>>
}
