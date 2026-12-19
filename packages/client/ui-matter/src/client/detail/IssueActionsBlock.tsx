/**
 * Workflow actions block: current status capabilities plus explicit evidence. Progress itself is system activity and is not stored or inferred here.
 * It renders the shared action catalog and calls the existing domain status port
 * only for delivery and terminal reopen; it never persists stage progress.
 *
 * @module @matter/ui-matter/client/detail/IssueActionsBlock
 */

import { useEffect, useState, type ReactNode } from "react"
import { ISSUE_ACTIONS, ISSUE_STATUS_ACTIONS, issueStatusOf, type IssueAction, type IssueStatus } from "@matter/vocab"
import type { IssueDetailDto, MatterIssueSource, SessionLinkDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import css from "./issue-actions.module.css"

/** Props for the workflow actions block. */
export interface IssueActionsBlockProps {
  readonly source: MatterIssueSource
  readonly detail: IssueDetailDto
  readonly t: Translate
  readonly onIssueUpdated: (issue: IssueDetailDto["issue"]) => void
}

type Evidence = "present" | "missing" | "unavailable"

type SessionRead =
  | { readonly status: "unavailable" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly sessions: readonly SessionLinkDto[]; readonly reviewCount?: number }

/** Translate an action id via a stable locale key suffix. */
function actionLabel(action: IssueAction, t: Translate): string {
  return t(`action_${action}`)
}

/**
 * Render current-state actions and evidence that already exists for each action.
 * @param props - source, detail and dictionary.
 * @returns workflow actions content.
 */
export function IssueActionsBlock({ source, detail, t, onIssueUpdated }: IssueActionsBlockProps): ReactNode {
  const { issue, links } = detail
  const status = issueStatusOf(issue.status)
  const available = issue.actions ?? (status === undefined ? [] : ISSUE_STATUS_ACTIONS[status])
  const terminal = status === "done" || status === "canceled" || status === "duplicate"
  const readSessions = source.getIssueSessions
  const readReviews = source.getSessionReviews
  const [sessionRead, setSessionRead] = useState<SessionRead>(() => readSessions === undefined
    ? { status: "unavailable" }
    : { status: "loading" })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    if (readSessions === undefined) {
      setSessionRead({ status: "unavailable" })
      return () => { alive = false }
    }
    setSessionRead({ status: "loading" })
    readSessions.call(source, issue.id).then(async (sessions) => {
      if (readReviews === undefined) {
        if (alive) setSessionRead({ status: "ready", sessions })
        return
      }
      const reviewLists = await Promise.all(sessions.map(session => readReviews.call(source, session.sessionId)))
      if (alive) setSessionRead({
        status: "ready",
        sessions,
        reviewCount: reviewLists.reduce((sum, list) => sum + list.length, 0),
      })
    }).catch(() => {
      if (alive) setSessionRead({ status: "unavailable" })
    })
    return () => { alive = false }
  }, [source, issue.id, readSessions, readReviews])

  const hasLinks = (...roles: string[]): boolean => links.some(link => roles.includes(link.role))
  const evidenceOf = (action: IssueAction): Evidence => {
    switch (action) {
      case "proposal":
        return issue.title.trim() === "" ? "missing" : "present"
      case "clarification":
        return issue.md !== undefined && issue.md.trim() !== "" ? "present" : "missing"
      case "design":
        return hasLinks("proposal", "decision", "spec") ? "present" : "missing"
      case "planning":
        return hasLinks("plan") ? "present" : "missing"
      case "execution": {
        if ((issue.externalLinks ?? []).some(link => link.kind === "pr")) return "present"
        if (sessionRead.status === "unavailable" || sessionRead.status === "loading") return "unavailable"
        return sessionRead.sessions.length > 0 ? "present" : "missing"
      }
      case "review": {
        if (hasLinks("review")) return "present"
        if (sessionRead.status === "unavailable" || sessionRead.status === "loading") return "unavailable"
        if (sessionRead.reviewCount === undefined) return "unavailable"
        return sessionRead.reviewCount > 0 ? "present" : "missing"
      }
      case "delivery":
        return hasLinks("deliverable") || (issue.noDeliverableReason !== undefined && issue.noDeliverableReason.trim() !== "")
          ? "present"
          : "missing"
    }
  }

  const changeStatus = async (target: IssueStatus): Promise<void> => {
    const setStatus = source.setStatus
    if (setStatus === undefined || busy) return
    if (target === "backlog" && terminal && typeof globalThis.confirm === "function" && !globalThis.confirm(t("confirmReopenIssue"))) return
    setBusy(true)
    setError(null)
    try {
      const updated = await setStatus.call(source, { issueId: issue.id, baseRev: issue.rev, status: target })
      onIssueUpdated(updated)
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  const evidenceClass = (evidence: Evidence): string => evidence === "present"
    ? `${css.evidence} ${css.evidencePresent}`
    : evidence === "unavailable" ? `${css.evidence} ${css.evidenceUnavailable}` : `${css.evidence} ${css.evidenceMissing}`

  return (
    <div className={css.root} data-issue-actions="">
      <div className={css.actionList} data-issue-action-list="">
        {ISSUE_ACTIONS.map((action) => {
          const usable = available.includes(action)
          const evidence = evidenceOf(action)
          const isDelivery = action === "delivery" && usable && status === "in_review"
          return (
            <div
              key={action}
              className={usable ? css.row : `${css.row} ${css.rowUnavailable}`}
              data-issue-action={action}
              data-action-available={usable ? "true" : "false"}
              data-evidence={evidence}
            >
              <div className={css.actionMain}>
                <span className={css.actionName}>{actionLabel(action, t)}</span>
                <code className={css.actionId}>{action}</code>
                <span className={css.actionDesc}>{t(`actionDesc_${action}`)}</span>
              </div>
              <div className={css.meta}>
                <span className={css.availability}>{usable ? t("actionAvailable") : t("actionUnavailable")}</span>
                <span className={evidenceClass(evidence)}>
                  {t(evidence === "present" ? "evidencePresent" : evidence === "missing" ? "evidenceMissing" : "evidenceUnavailable")}
                </span>
                {isDelivery
                  ? (
                    <button type="button" className={css.primaryBtn} disabled={busy} onClick={() => { void changeStatus("done") }}>
                      {t("actionDeliveryCta")}
                    </button>
                  )
                  : null}
              </div>
            </div>
          )
        })}
      </div>
      {terminal
        ? (
          <div className={css.terminalRow}>
            <span>{t("actionTerminalHint")}</span>
            <button type="button" className={css.secondaryBtn} disabled={busy || source.setStatus === undefined} onClick={() => { void changeStatus("backlog") }}>
              {t("actionReopen")}
            </button>
          </div>
        )
        : null}
      {error === null ? null : <p className={css.error} role="alert">{error}</p>}
    </div>
  )
}
