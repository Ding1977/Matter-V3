/**
 * Activity detail block shared by work items and projects: read-only
 * chronological projection of explicit activity items. The container owns
 * loading, pagination, empty/error states and kind dispatch; normalized kind
 * renderers own each item's presentation.
 *
 * @module @matter/ui-matter/client/detail/IssueActivityBlock
 */

import { useEffect, useState, type ReactNode } from "react"
import type { IssueActivityItemDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import type { IssueDetailBlockContext } from "./contract.ts"
import { activityKindRendererOf } from "./activity-registry.tsx"
import "./activity-registry.tsx"
import css from "./issue-activity.module.css"

const PAGE_SIZE = 8

type Load =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly items: readonly IssueActivityItemDto[]; readonly nextBeforeSeq?: number }

/**
 * Render one work item's or project's activity history.
 * @param props - source, either an issue id or a project id, and dictionary.
 * @returns activity block content.
 */
export function IssueActivityBlock(props: {
  readonly source: IssueDetailBlockContext["source"]
  readonly issueId?: string
  readonly projectId?: string
  readonly t: Translate
}): ReactNode {
  const { source, issueId, projectId, t } = props
  const isProject = projectId !== undefined
  const readIssue = issueId !== undefined ? source.getIssueActivity : undefined
  const readProject = projectId !== undefined ? source.listProjectActivity : undefined
  const read = isProject ? readProject : readIssue
  const [load, setLoad] = useState<Load>(() => read === undefined ? { status: "unavailable" } : { status: "loading" })
  const [epoch, setEpoch] = useState(0)
  const [busyOlder, setBusyOlder] = useState(false)
  const [olderError, setOlderError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (read === undefined) {
      setLoad({ status: "unavailable" })
      return
    }
    let alive = true
    setLoad({ status: "loading" })
    setOlderError(null)
    const request = isProject
      ? readProject!.call(source, { projectId: projectId!, limit: PAGE_SIZE })
      : readIssue!.call(source, { issueId: issueId!, limit: PAGE_SIZE })
    request.then((page) => {
      if (alive) setLoad({ status: "ready", items: page.items, ...(page.nextBeforeSeq === undefined ? {} : { nextBeforeSeq: page.nextBeforeSeq }) })
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, issueId, projectId, isProject, readProject, readIssue, read, epoch])

  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()) }, 60_000)
    return () => { clearInterval(timer) }
  }, [])

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset") {
        setEpoch((value) => value + 1)
        return
      }
      if (isProject ? change.kind === "project" : change.kind === "issue" && change.id === issueId) {
        setEpoch((value) => value + 1)
      }
    })
  }, [source, issueId, isProject])

  const loadOlder = (): void => {
    if (read === undefined || busyOlder || load.status !== "ready" || load.nextBeforeSeq === undefined) return
    setBusyOlder(true)
    setOlderError(null)
    const request = isProject
      ? readProject!.call(source, { projectId: projectId!, limit: PAGE_SIZE, beforeSeq: load.nextBeforeSeq })
      : readIssue!.call(source, { issueId: issueId!, limit: PAGE_SIZE, beforeSeq: load.nextBeforeSeq })
    request.then((page) => {
      setLoad((current) => current.status === "ready"
        ? {
          status: "ready",
          items: [...current.items, ...page.items],
          ...(page.nextBeforeSeq === undefined ? {} : { nextBeforeSeq: page.nextBeforeSeq }),
        }
        : current)
      setBusyOlder(false)
    }).catch((error: unknown) => {
      setBusyOlder(false)
      setOlderError(error instanceof Error ? error.message : String(error))
    })
  }

  if (load.status === "unavailable") {
    return (
      <p className={css.empty} data-activity-state="unavailable">
        {isProject ? t("projectActivityUnavailable") : t("activityUnavailable")}
      </p>
    )
  }
  if (load.status === "loading") return <p className={css.empty} data-activity-state="loading">{t("loading")}</p>
  if (load.status === "error") {
    return (
      <div className={css.error} role="alert" data-activity-state="error">
        <span>{t("activityLoadFailed")}: {load.message}</span>
        <button type="button" className={css.textBtn} onClick={() => { setEpoch((value) => value + 1) }}>{t("retry")}</button>
      </div>
    )
  }
  if (load.items.length === 0) {
    return (
      <p className={css.empty} data-activity-state="empty">
        {isProject ? t("projectActivityEmpty") : t("activityEmpty")}
      </p>
    )
  }

  const renderItem = (item: IssueActivityItemDto): ReactNode => {
    const renderer = activityKindRendererOf(item.kind)
    if (renderer === undefined) {
      return (
        <div className={css.unsupported} key={item.id} data-activity-item={item.id} data-activity-kind={item.kind}>
          {t("activityUnsupportedKind")}
        </div>
      )
    }
    return <div className={css.itemWrap} key={item.id}>{renderer({ item, t, now })}</div>
  }

  return (
    <div
      className={css.root}
      data-activity-state="ready"
      data-activity-scope={isProject ? "project" : "issue"}
      {...(isProject ? { "data-project-activity-feed": "" } : { "data-issue-activity": "" })}
    >
      <ol className={css.list} aria-label={isProject ? t("projectActivity") : t("detailTabActivity")}>
        {load.items.map(renderItem)}
      </ol>
      {load.nextBeforeSeq !== undefined || olderError !== null
        ? (
          <div className={css.footer}>
            {olderError === null ? null : <span className={css.footerError} role="alert">{olderError}</span>}
            {load.nextBeforeSeq === undefined
              ? null
              : (
                <button type="button" className={css.olderBtn} disabled={busyOlder} onClick={loadOlder}>
                  {busyOlder ? t("activityLoadingEarlier") : t("activityShowEarlier")}
                </button>
              )}
          </div>
        )
        : null}
    </div>
  )
}
