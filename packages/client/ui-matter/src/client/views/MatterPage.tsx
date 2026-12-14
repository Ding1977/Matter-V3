/**
 * The single Matter page registered on the right sidebar.
 *
 * The workspace (header, section tabs, list / board) and one issue's detail are
 * two states of this page, not two right-sidebar tabs. Opening a work item
 * hides the workspace without unmounting it, so section, view and scroll
 * position survive the round trip; the back bar returns to the workspace.
 *
 * @module @matter/ui-matter/client/views/MatterPage
 */

import { useState, type ReactNode } from "react"
import type { IssueDto, MatterIssueSource, MatterSourceKind } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { IssueDetailView } from "./IssueDetailView.tsx"
import { WorkspaceView } from "./WorkspaceView.tsx"
import { ChevronLeftIcon } from "./icons.tsx"
import css from "./workspace.module.css"

/** Props the Matter page body receives. */
export interface MatterPageProps {
  /** Read source for work items. */
  readonly source: MatterIssueSource
  /** Whether the source is the Remote adapter or the built-in sample. */
  readonly sourceKind: MatterSourceKind
  /** Dictionary lookup. */
  readonly t: Translate
}

/**
 * Render the Matter page: workspace or one work item's detail.
 * @param props - source, source kind and dictionary.
 * @returns the page element.
 */
export function MatterPage(props: MatterPageProps): ReactNode {
  const { source, sourceKind, t } = props
  const [selected, setSelected] = useState<IssueDto | undefined>(undefined)
  const [revision, setRevision] = useState(0)
  const bumpRevision = (): void => { setRevision((value) => value + 1) }

  return (
    <div className={css.pageRoot} data-matter-page="matter">
      <div
        className={selected === undefined ? css.pagePane : `${css.pagePane} ${css.pagePaneHidden}`}
        data-matter-workspace-pane=""
      >
        <WorkspaceView
          source={source}
          sourceKind={sourceKind}
          t={t}
          revision={revision}
          onOpenIssue={(issue) => { setSelected(issue) }}
          onIssueCreated={(issue) => {
            bumpRevision()
            setSelected(issue)
          }}
        />
      </div>
      {selected === undefined
        ? null
        : (
          <div className={css.detailPane} data-matter-detail-view="open">
            <div className={css.backBar}>
              <button type="button" className={css.backBtn} onClick={() => { setSelected(undefined) }}>
                <ChevronLeftIcon />
                {t("backToList")}
              </button>
            </div>
            <div className={css.detailBody}>
              <IssueDetailView
                source={source}
                t={t}
                issueId={selected.id}
                revision={revision}
                onChanged={bumpRevision}
              />
            </div>
          </div>
        )}
    </div>
  )
}
