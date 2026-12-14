/**
 * Client contract for Matter's right-sidebar tabs: what a read source provides,
 * the navigation vocabulary the views share, and the tab information the bodies
 * read from the shell.
 *
 * No React and no host imports: domain and views both depend on this file.
 *
 * @module @matter/ui-matter/client/contract
 */

import type {
  CreateIssueRequest,
  IssueDetailDto,
  IssueDto,
  IssueEditorDto,
  IssueLinkDto,
  UpdateIssueContentRequest,
  UpdateIssueRequest,
} from "@matter/issue-controller/types"

export type { IssueDetailDto, IssueDto, IssueEditorDto, IssueLinkDto }

/** Create input sent once under a stable client request id. */
export type MatterIssueCreateInput = CreateIssueRequest

/** Field write carrying the latest field revision the page read. */
export type MatterIssueFieldsInput = UpdateIssueRequest

/** Body write carrying the latest content revision; exactly one channel is sent. */
export type MatterIssueContentInput = UpdateIssueContentRequest

/** A readable reference shown beside a work item instead of its raw id. */
export interface MatterNamedRef {
  readonly id: string
  readonly title: string
}

/** Read options carried through the page source port. */
export interface MatterReadOptions {
  /** Bypass the settled cache value and ask the Host again. */
  readonly refresh?: boolean
}

/** Reads the work-item screens consume. */
export interface MatterIssueSource {
  /** All visible work items of the workspace. */
  list(options?: MatterReadOptions): Promise<readonly IssueDto[]>
  /** One work item with its assignees and document links. */
  get(issueId: string, options?: MatterReadOptions): Promise<IssueDetailDto>
  /** Canonical Markdown and content revision for the Markdown editor. */
  getForEditor?(issueId: string, options?: MatterReadOptions): Promise<IssueEditorDto>
  /** Projects available to the filter and detail labels, when the source has them. */
  projects?(): Promise<readonly MatterNamedRef[]>
  /** Documents available to resolve linked document labels, when the source has them. */
  documents?(): Promise<readonly MatterNamedRef[]>
  /** Create one work item; absent on the read-only sample source. */
  create?(input: MatterIssueCreateInput): Promise<IssueDto>
  /** Update metadata fields under `baseRev`. */
  updateFields?(input: MatterIssueFieldsInput): Promise<IssueDto>
  /** Update Markdown under `baseContentRev`. */
  updateContent?(input: MatterIssueContentInput): Promise<IssueDto>
}

/** Which implementation backs a source; the sample one is shown with a hint. */
export type MatterSourceKind = "remote" | "sample"

/** A source plus where its data came from. */
export interface MatterSourceHandle {
  readonly kind: MatterSourceKind
  readonly source: MatterIssueSource
}

/** Sections the workspace tab can show; only `issues` has a body yet. */
export type MatterSection = "projects" | "issues" | "docs" | "deliverables" | "members"

/** How the issues section renders its data. */
export type IssuesView = "list" | "board"
