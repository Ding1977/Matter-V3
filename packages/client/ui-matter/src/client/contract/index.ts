/**
 * Client contract for Matter's right-sidebar tabs: what a read source provides,
 * the navigation vocabulary the views share, and the tab information the bodies
 * read from the shell.
 *
 * No React and no host imports: domain and views both depend on this file.
 *
 * @module @matter/ui-matter/client/contract
 */

import type { IssueDetailDto, IssueDto, IssueLinkDto } from "@matter/issue-controller/types"

export type { IssueDetailDto, IssueDto, IssueLinkDto }

/** Reads the work-item screens consume. */
export interface MatterIssueSource {
  /** All work items of the workspace. */
  list(): Promise<readonly IssueDto[]>
  /** One work item with its assignees and document links. */
  get(issueId: string): Promise<IssueDetailDto>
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
