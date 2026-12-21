/**
 * Full-page issue detail top bar: composes the shared DetailTopBar with the
 * issue breadcrumb root and issue link helper.
 *
 * @module @matter/ui-matter/client/views/IssueDetailTopBar
 */

import type { ReactNode } from "react"
import type { IssueDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { issueLink } from "./issue-actions.ts"
import { DetailTopBar } from "./DetailTopBar.tsx"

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
      rootLabel={t("tab_issues")}
      recordId={issue.id}
      recordTitle={issue.title}
      untitledLabel={t("untitledIssue")}
      link={issueLink(issue.id)}
      t={t}
      onBack={onBack}
      onRefresh={onRefresh}
      {...(onDelete === undefined ? {} : { onDelete })}
      deleteLabel={t("contextDeleteIssue")}
    />
  )
}
