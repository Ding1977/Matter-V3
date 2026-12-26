/**
 * Issue detail top bar: a thin wrapper over the shared {@link DetailTopBar}
 * with the issue list breadcrumb, issue link and existing favorites key.
 *
 * @module @matter/ui-matter/client/views/IssueDetailTopBar
 */

import type { ReactNode } from "react"
import type { IssueDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { DetailTopBar } from "./DetailTopBar.tsx"
import { issueLink } from "./issue-actions.ts"

/** LocalStorage key for favorited issue ids. */
export const ISSUE_FAVORITES_KEY = "matter.ui-matter.favorites.v1"

/** Props of the detail top bar. */
export interface IssueDetailTopBarProps {
  /** Currently selected issue summary (id and title). */
  readonly issue: IssueDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Return to the hidden list pane. */
  readonly onBack: () => void
  /** Re-read the detail from the source. */
  readonly onRefresh: () => void
  /** Ask the owner to confirm moving this issue to Trash. */
  readonly onDelete?: () => void
}

/**
 * Render the full-page issue detail top bar.
 * @param props - issue summary, dictionary and navigation callbacks.
 * @returns the top bar element.
 */
export function IssueDetailTopBar(props: IssueDetailTopBarProps): ReactNode {
  const { issue, t, onBack, onRefresh, onDelete } = props
  return (
    <DetailTopBar
      t={t}
      rootLabel={t("tab_issues")}
      itemId={issue.id}
      title={issue.title}
      onBack={onBack}
      onRefresh={onRefresh}
      linkValue={issueLink(issue.id)}
      favoritesKey={ISSUE_FAVORITES_KEY}
      deleteLabel={t("contextDeleteIssue")}
      {...(onDelete === undefined ? {} : { onDelete })}
    />
  )
}
