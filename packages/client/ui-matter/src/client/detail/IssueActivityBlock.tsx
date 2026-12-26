/**
 * Activity detail block shared by work items and projects: read-only
 * chronological projection of explicit activity items. The container owns
 * loading, pagination, empty/error states and kind dispatch; normalized kind
 * renderers own each item's presentation.
 *
 * @module @matter/ui-matter/client/detail/IssueActivityBlock
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import type { DocumentDto, IssueActivityItemDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import type { IssueDetailBlockContext } from "./contract.ts"
import { ActivityCommentComposer } from "./activity/ActivityCommentComposer.tsx"
import { activityEntryOf } from "./activity/activity-view-model.ts"
import { ActivityRail } from "./activity/ActivityRail.tsx"
import { ActivityUnsupportedItem, activityKindRendererOf } from "./activity-registry.tsx"
import "./activity-registry.tsx"
import { documentUpdatedAt, formatDocumentTime } from "../domain/document-relations.ts"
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
  /** Work-item id; omit when reading a document's activity. */
  readonly issueId?: string
  /** Document id; switches the read to the document namespace. */
  readonly documentId?: string
  /** Current document summary used for the last-updated/created header. */
  readonly document?: DocumentDto
  /** Project id; switches the read to the project activity namespace. */
  readonly projectId?: string
  readonly t: Translate
}): ReactNode {
  const { source, issueId, documentId, document: documentSummary, projectId, t } = props
  const projectMode = projectId !== undefined
  const documentMode = !projectMode && documentId !== undefined
  const entityId = projectMode ? projectId : documentMode ? documentId ?? "" : issueId ?? ""
  const entityKind = projectMode ? "project" : documentMode ? "document" : "issue"
  const read = projectMode ? source.listProjectActivity : documentMode ? source.getDocumentActivity : source.getIssueActivity
  const [load, setLoad] = useState<Load>(() => read === undefined ? { status: "unavailable" } : { status: "loading" })
  const [epoch, setEpoch] = useState(0)
  const [busyOlder, setBusyOlder] = useState(false)
  const [olderError, setOlderError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const commentRequestId = useRef<string | null>(null)
  const createComment = source.createComment
  const submitComment = async (md: string): Promise<void> => {
    if (createComment === undefined) return
    if (commentRequestId.current === null) {
      const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
      commentRequestId.current = `comment-${random}`
    }
    await createComment.call(source, { requestId: commentRequestId.current, entityKind, entityId, md })
    commentRequestId.current = null
    setEpoch((value) => value + 1)
  }
  const composer = createComment === undefined
    ? null
    : <ActivityCommentComposer t={t} onSubmit={submitComment} />

  useEffect(() => {
    if (read === undefined) {
      setLoad({ status: "unavailable" })
      return
    }
    let alive = true
    setLoad({ status: "loading" })
    setOlderError(null)
    const request = projectMode
      ? { projectId: entityId, limit: PAGE_SIZE }
      : documentMode
        ? { documentId: entityId, limit: PAGE_SIZE }
        : { issueId: entityId, limit: PAGE_SIZE }
    read.call(source, request as never).then((page) => {
      if (alive) setLoad({ status: "ready", items: page.items, ...(page.nextBeforeSeq === undefined ? {} : { nextBeforeSeq: page.nextBeforeSeq }) })
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, entityId, projectMode, documentMode, read, epoch])

  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()) }, 60_000)
    return () => { clearInterval(timer) }
  }, [])

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset"
        || (projectMode
          ? change.kind === "project" && change.id === entityId
          : documentMode
            ? change.kind === "document" && change.id === entityId
            : change.kind === "issue" && change.id === entityId)) {
        setEpoch((value) => value + 1)
      }
    })
  }, [source, entityId, projectMode, documentMode])

  const loadOlder = (): void => {
    if (read === undefined || busyOlder || load.status !== "ready" || load.nextBeforeSeq === undefined) return
    setBusyOlder(true)
    setOlderError(null)
    const request = projectMode
      ? { projectId: entityId, limit: PAGE_SIZE, beforeSeq: load.nextBeforeSeq }
      : documentMode
        ? { documentId: entityId, limit: PAGE_SIZE, beforeSeq: load.nextBeforeSeq }
        : { issueId: entityId, limit: PAGE_SIZE, beforeSeq: load.nextBeforeSeq }
    read.call(source, request as never).then((page) => {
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
        {projectMode ? t("projectActivityUnavailable") : t("activityUnavailable")}
      </p>
    )
  }
  if (load.status === "loading") return <p className={css.empty} data-activity-state="loading">{t("loading")}</p>
  if (load.status === "error") {
    return (
      <div className={css.root}>
        <div className={css.error} role="alert" data-activity-state="error">
          <span>{t("activityLoadFailed")}: {load.message}</span>
          <button type="button" className={css.textBtn} onClick={() => { setEpoch((value) => value + 1) }}>{t("retry")}</button>
        </div>
        {composer}
      </div>
    )
  }
  if (load.items.length === 0) {
    return (
      <div className={css.root}>
        <div data-activity-state="empty">
          {documentMode && documentSummary !== undefined
          ? (
            <div className={css.summary} data-document-activity-summary="">
              <span>{t("activityDocLastUpdated", { time: formatDocumentTime(documentUpdatedAt(documentSummary)) })}</span>
              <span>
                {t("activityDocCreatedBy", {
                  name: documentSummary.authorName ?? documentSummary.createdBy ?? t("activityActorUnknown"),
                  time: formatDocumentTime(documentSummary.createdAt),
                })}
              </span>
            </div>
          )
          : null}
          <p className={css.empty}>
            {projectMode ? t("projectActivityEmpty") : t("activityEmpty")}
          </p>
        </div>
        {composer}
      </div>
    )
  }

  const renderItem = (item: IssueActivityItemDto): ReactNode => {
    const renderer = activityKindRendererOf(item.kind)
    if (renderer === undefined) {
      return (
        <li className={css.itemWrap} key={item.id}>
          <ActivityUnsupportedItem item={item} t={t} />
        </li>
      )
    }
    const entry = activityEntryOf(item, { t })
    return (
      <li className={css.itemWrap} key={item.id}>
        {renderer({ item, t, now, ...(entry === undefined ? {} : { entry }) })}
      </li>
    )
  }

  return (
    <div
      className={css.root}
      data-issue-activity={!projectMode && !documentMode ? "" : undefined}
      data-document-activity={documentMode ? "true" : undefined}
      data-project-activity-feed={projectMode ? "" : undefined}
      data-activity-scope={projectMode ? "project" : undefined}
      data-activity-state="ready"
    >
      {documentMode && documentSummary !== undefined
        ? (
          <div className={css.summary} data-document-activity-summary="">
            <span>{t("activityDocLastUpdated", { time: formatDocumentTime(documentUpdatedAt(documentSummary)) })}</span>
            <span>
              {t("activityDocCreatedBy", {
                name: documentSummary.authorName ?? documentSummary.createdBy ?? t("activityActorUnknown"),
                time: formatDocumentTime(documentSummary.createdAt),
              })}
            </span>
          </div>
        )
        : null}
      <ActivityRail label={projectMode ? t("projectActivity") : t("detailTabActivity")}>
        {load.items.map(renderItem)}
      </ActivityRail>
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
      {composer}
    </div>
  )
}
