/**
 * Link existing work items into the current project: searchable checklist of
 * work items not already in this project. Confirming patches each selected
 * item's `projectId` under its own revision; failures stay in the dialog with
 * the failed reason and any already-linked items are removed from the list.
 *
 * @module @matter/ui-matter/client/views/ProjectLinkIssuesDialog
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { IssueDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { CloseIcon, SearchIcon, StatusIcon } from "./icons.tsx"
import css from "./project-link-issues.module.css"

/** Props of the link-work-items dialog. */
export interface ProjectLinkIssuesDialogProps {
  /** Source used to read candidates and patch their project. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Project that selected work items will belong to. */
  readonly projectId: string
  /** Close the dialog. */
  readonly onClose: () => void
  /** Called whenever at least one work item was linked. */
  readonly onLinked: () => void
}

type LoadState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly issues: readonly IssueDto[] }

/**
 * Render the project link-work-items modal in a body portal.
 * @param props - source, dictionary, project id and callbacks.
 * @returns the modal element.
 */
export function ProjectLinkIssuesDialog(props: ProjectLinkIssuesDialogProps): ReactNode {
  const { source, t, projectId, onClose, onLinked } = props
  const [load, setLoad] = useState<LoadState>({ status: "loading" })
  const [epoch, setEpoch] = useState(0)
  const [query, setQuery] = useState("")
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    searchRef.current?.focus({ preventScroll: true })
    return () => {
      if (previousFocus?.isConnected === true) previousFocus.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || busy) return
      event.stopPropagation()
      onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [busy, onClose])

  useEffect(() => {
    let alive = true
    setLoad({ status: "loading" })
    const list = source.list
    Promise.resolve(list.call(source, {})).then((issues) => {
      if (!alive) return
      setLoad({
        status: "ready",
        issues: issues.filter(issue => issue.deletedAt === undefined && issue.projectId !== projectId),
      })
    }).catch((caught: unknown) => {
      if (alive) setLoad({ status: "error", message: caught instanceof Error ? caught.message : String(caught) })
    })
    return () => { alive = false }
  }, [source, projectId, epoch])

  const readyIssues = load.status === "ready" ? load.issues : []
  const normalized = query.trim().toLowerCase()
  const visible = useMemo(() => {
    if (normalized === "") return readyIssues
    return readyIssues.filter(issue =>
      issue.id.toLowerCase().includes(normalized)
      || issue.title.toLowerCase().includes(normalized))
  }, [readyIssues, normalized])

  const toggle = (issueId: string): void => {
    if (busy) return
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(issueId)) next.delete(issueId)
      else next.add(issueId)
      return next
    })
  }

  const commit = async (): Promise<void> => {
    const updateIssue = source.updateIssue
    if (busy || updateIssue === undefined || selected.size === 0) return
    const targets = readyIssues.filter(issue => selected.has(issue.id))
    if (targets.length === 0) return
    setBusy(true)
    setError(null)
    const done = new Set<string>()
    try {
      for (const issue of targets) {
        await updateIssue.call(source, {
          issueId: issue.id,
          baseRev: issue.rev,
          patch: { projectId },
        })
        done.add(issue.id)
      }
      setBusy(false)
      onLinked()
      onClose()
    } catch (caught: unknown) {
      setBusy(false)
      if (done.size > 0) {
        setLoad(current => current.status === "ready"
          ? { status: "ready", issues: current.issues.filter(issue => !done.has(issue.id)) }
          : current)
        setSelected(new Set())
        onLinked()
      }
      setError(`${t("linkIssueSaveFailed")}: ${caught instanceof Error ? caught.message : String(caught)}`)
    }
  }

  let content: ReactNode
  if (load.status === "loading") {
    content = <p className={css.state} role="status">{t("loading")}</p>
  } else if (load.status === "error") {
    content = (
      <div className={css.state} role="alert">
        <span>{load.message}</span>
        <button type="button" className={css.secondary} onClick={() => { setEpoch(value => value + 1) }}>
          {t("retry")}
        </button>
      </div>
    )
  } else if (readyIssues.length === 0) {
    content = <p className={css.state} data-project-link-empty="">{t("linkIssueEmpty")}</p>
  } else if (visible.length === 0) {
    content = <p className={css.state}>{t("linkIssueNoMatch")}</p>
  } else {
    content = (
      <div className={css.list} data-project-link-list="">
        {visible.map(issue => (
          <label key={issue.id} className={css.row} data-link-issue-id={issue.id}>
            <span className={css.checkboxBox}>
              <input
                type="checkbox"
                className={css.checkbox}
                checked={selected.has(issue.id)}
                disabled={busy}
                aria-label={`${t("linkIssueAdd")} ${issue.id}`}
                onChange={() => { toggle(issue.id) }}
              />
              <svg className={css.checkMark} viewBox="0 0 12 12" aria-hidden="true">
                <path d="M2.5 6.2 5 8.5 9.5 3.7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className={css.status} data-status={issue.status}>
              <StatusIcon status={issue.status} />
            </span>
            <span className={css.issueId}>{issue.id}</span>
            <span className={css.issueTitle} title={issue.title}>
              {issue.title.trim() === "" ? t("untitledIssue") : issue.title}
            </span>
            {issue.projectId === undefined
              ? <span className={css.unassigned}>{t("linkIssueNoProject")}</span>
              : <span className={css.project} title={issue.projectId}>{issue.projectId}</span>}
          </label>
        ))}
      </div>
    )
  }
  const confirmLabel = busy
    ? t("saving")
    : selected.size === 0
      ? t("linkIssueAdd")
      : t("linkIssueConfirm", { count: selected.size })

  return createPortal(
    <div className={css.root} data-project-link-issues-dialog="">
      <div className={css.mask} aria-hidden="true" onClick={() => { if (!busy) onClose() }} />
      <div
        ref={dialogRef}
        className={css.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("linkIssueAdd")}
        tabIndex={-1}
      >
        <div className={css.head}>
          <h2 className={css.title}>{t("linkIssueAdd")}</h2>
          <button
            type="button"
            className={css.close}
            aria-label={t("close")}
            title={t("close")}
            disabled={busy}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <div className={css.body}>
          <div className={css.search}>
            <SearchIcon className={css.searchIcon} />
            <input
              ref={searchRef}
              type="search"
              name="project-link-issue-search"
              className={css.searchInput}
              value={query}
              placeholder={t("linkIssueSearchPlaceholder")}
              aria-label={t("linkIssueSearchLabel")}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              onChange={(event) => { setQuery(event.currentTarget.value) }}
            />
          </div>
          {content}
          {error === null ? null : <p className={css.error} role="alert">{error}</p>}
        </div>
        <div className={css.footer}>
          <button type="button" className={css.secondary} disabled={busy} onClick={onClose}>
            {t("cancel")}
          </button>
          <button
            type="button"
            className={css.primary}
            disabled={busy || selected.size === 0 || source.updateIssue === undefined}
            onClick={() => { void commit() }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
