/**
 * Issue detail body: loads one work item with its assignees and document
 * links, then hands the resolved detail blocks to the display controller.
 * The container/template owns page geometry, plus the centred column whose
 * width the two edge handles set; the controller owns detail block layout and
 * the blocks themselves own their data and content.
 *
 * @module @matter/ui-matter/client/views/IssueDetailView
 */

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import type { IssueDetailDto, IssueDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { DetailDisplayController } from "../detail/DetailDisplayController.tsx"
import { issueDetailBuiltinBlocks } from "../detail/issue-blocks.tsx"
import { IssueTitle } from "../detail/IssueTitle.tsx"
import { snapshotDetailBlocks, subscribeDetailBlocks } from "../detail/registry.ts"
import { resolveIssueDetailBlocks } from "../detail/resolve.ts"
import { IssueDetailTemplate } from "../templates/index.ts"
import { WidthHandle } from "./WidthHandle.tsx"
import css from "./detail.module.css"
import { useDetailWidth } from "./useDetailWidth.ts"

/** Props the detail tab body receives. */
export interface IssueDetailViewProps {
  /** Read source for work items. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Work item to show. */
  readonly issueId: string
  /** Render inside the central right rail without the width handles. */
  readonly embedded?: boolean
  /** Increment to re-read the issue detail from the source. */
  readonly refreshKey?: number
  /** Notify the owning page when a write changes the issue summary. */
  readonly onIssueUpdated?: (issue: IssueDto) => void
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
  const { source, t, issueId, embedded = false, refreshKey = 0, onIssueUpdated: externalIssueUpdated } = props
  const [load, setLoad] = useState<DetailLoad>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const externalUpdateRef = useRef(externalIssueUpdated)
  externalUpdateRef.current = externalIssueUpdated
  const registered = useSyncExternalStore(subscribeDetailBlocks, snapshotDetailBlocks, snapshotDetailBlocks)
  const width = useDetailWidth()

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset" || (change.kind === "issue" && change.id === issueId)) {
        setReload((value) => value + 1)
      }
    })
  }, [source, issueId])

  useEffect(() => {
    let alive = true
    setLoad((current) => current.status === "ready" && current.detail.issue.id === issueId
      ? current
      : { status: "loading" })
    source.get(issueId).then((detail) => {
      if (!alive) return
      setLoad({ status: "ready", detail })
      externalUpdateRef.current?.(detail.issue)
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, issueId, reload, refreshKey])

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
    externalUpdateRef.current?.(updated)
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
  const saveTitle = async (title: string): Promise<void> => {
    const update = source.updateIssue
    if (update === undefined) throw new Error("issue update is unavailable")
    const updated = await update.call(source, { issueId: issue.id, baseRev: issue.rev, patch: { title } })
    onIssueUpdated(updated)
  }

  return (
    <div className={css.root} data-matter-detail={issue.id} data-matter-detail-embedded={embedded ? "true" : undefined}>
      <div className={css.scroll} ref={width.scrollRef}>
        <div className={css.column} style={embedded ? undefined : width.columnStyle} data-matter-detail-column="">
          <IssueDetailTemplate
            title={source.updateIssue === undefined
              ? issue.title
              : <IssueTitle value={issue.title} t={t} onSave={saveTitle} />}
            body={<DetailDisplayController blocks={blocks} t={t} />}
            containerProps={{ "data-matter-detail": "issue" }}
          />
          {!embedded && width.geometry.max > width.geometry.min
            ? (
              <>
                <WidthHandle
                  side="left"
                  min={width.geometry.min}
                  max={width.geometry.max}
                  value={width.geometry.width}
                  label={t("detailWidthLabelLeft")}
                  onChange={width.setWidth}
                />
                <WidthHandle
                  side="right"
                  min={width.geometry.min}
                  max={width.geometry.max}
                  value={width.geometry.width}
                  label={t("detailWidthLabelRight")}
                  onChange={width.setWidth}
                />
              </>
            )
            : null}
        </div>
      </div>
    </div>
  )
}
