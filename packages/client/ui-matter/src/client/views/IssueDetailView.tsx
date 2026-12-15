/**
 * Issue detail tab body: loads one work item with its assignees and document
 * links, then hands the resolved detail blocks to the display controller.
 * The container/template owns page geometry; the controller owns detail block
 * layout and the blocks themselves own their data and content.
 *
 * @module @matter/ui-matter/client/views/IssueDetailView
 */

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react"
import type { IssueDetailDto, IssueDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { DetailDisplayController } from "../detail/DetailDisplayController.tsx"
import { issueDetailBuiltinBlocks } from "../detail/issue-blocks.tsx"
import { snapshotDetailBlocks, subscribeDetailBlocks } from "../detail/registry.ts"
import { resolveIssueDetailBlocks } from "../detail/resolve.ts"
import { IssueDetailTemplate } from "../templates/index.ts"
import { StatusDot } from "./WorkspaceView.tsx"
import css from "./detail.module.css"

/** Props the detail tab body receives. */
export interface IssueDetailViewProps {
  /** Read source for work items. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Work item to show. */
  readonly issueId: string
}

/** Load state of one detail read. */
type DetailLoad =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly detail: IssueDetailDto }

/** Centered loading block. */
function DetailState(props: { readonly t: Translate }): ReactNode {
  return <div className={css.state}><span>{props.t("loading")}</span></div>
}

/**
 * Render one work item's detail.
 * @param props - source, dictionary and the work-item id.
 * @returns the detail element.
 */
export function IssueDetailView(props: IssueDetailViewProps): ReactNode {
  const { source, t, issueId } = props
  const [load, setLoad] = useState<DetailLoad>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const registered = useSyncExternalStore(subscribeDetailBlocks, snapshotDetailBlocks, snapshotDetailBlocks)

  useEffect(() => {
    let alive = true
    setLoad({ status: "loading" })
    source.get(issueId).then((detail) => {
      if (alive) setLoad({ status: "ready", detail })
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, issueId, reload])

  if (load.status === "loading") {
    return <div className={css.root} data-matter-detail="loading"><DetailState t={t} /></div>
  }
  if (load.status === "error") {
    return (
      <div className={css.root} data-matter-detail="error">
        <div className={css.state}>
          <span>{t("loadFailed")}</span>
          <span className={css.muted}>{load.message}</span>
          <button type="button" className={css.retry} onClick={() => { setReload((value) => value + 1) }}>
            {t("retry")}
          </button>
        </div>
      </div>
    )
  }

  const { issue } = load.detail
  const onIssueUpdated = (updated: IssueDto): void => {
    setLoad((current) => current.status === "ready" && current.detail.issue.id === updated.id
      ? { status: "ready", detail: { ...current.detail, issue: updated } }
      : current)
  }
  const onDetailUpdated = (detail: IssueDetailDto): void => {
    setLoad((current) => current.status === "ready" && current.detail.issue.id === detail.issue.id
      ? { status: "ready", detail }
      : current)
  }
  const builtinIds = new Set(issueDetailBuiltinBlocks.map((block) => block.id))
  const contributions = [
    ...issueDetailBuiltinBlocks,
    ...registered.filter((block) => block.scope === "issue" && !builtinIds.has(block.id)),
  ]
  const blocks = resolveIssueDetailBlocks(contributions, { detail: load.detail, source, t, onIssueUpdated, onDetailUpdated })

  return (
    <div className={css.root} data-matter-detail={issue.id}>
      <div className={css.scroll}>
        <IssueDetailTemplate
          title={issue.title}
          leading={<StatusDot status={issue.status} />}
          meta={issue.id}
          body={<DetailDisplayController blocks={blocks} t={t} />}
          containerProps={{ "data-matter-detail": "issue" }}
        />
      </div>
    </div>
  )
}
