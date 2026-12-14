/**
 * Status changes and the close gate.
 *
 * A move never writes optimistically: the page waits for the Host, re-reads the
 * work item for the advanced revision, and only then offers the next action.
 * A close refusal shows the two domain-sanctioned routes: link a deliverable or
 * write an explicit no-deliverable reason. The domain remains the judge.
 *
 * @module @matter/ui-matter/client/views/IssueStatusControl
 */

import { useEffect, useState, type ReactNode } from "react"
import { ISSUE_STATUSES } from "@matter/vocab"
import type { IssueDetailDto, IssueDto, MatterIssueSource, MatterNamedRef } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { roleLabelKey, statusLabelKey } from "../domain/index.ts"
import { IssueDialog, issueFailureOf, type IssueFailure } from "./IssueForms.tsx"
import formCss from "./issue-forms.module.css"
import css from "./issue-status.module.css"

/** One native status picker that always works with keyboard and touch. */
export function StatusSelect(props: {
  readonly label: string
  readonly value: string
  readonly t: Translate
  readonly busy?: boolean
  readonly onChange: (target: string) => void
}): ReactNode {
  const { label, value, t, busy = false, onChange } = props
  return (
    <select
      className={css.select}
      aria-label={label}
      value={value}
      disabled={busy}
      onChange={(event) => { onChange(event.target.value) }}
    >
      {ISSUE_STATUSES.map((status) => (
        <option key={status} value={status}>{t(statusLabelKey(status))}</option>
      ))}
    </select>
  )
}

/** State and action returned by the shared status-move hook. */
export interface IssueStatusMove {
  readonly move: (issue: IssueDto, target: string) => Promise<void>
  readonly busyIssue: string | undefined
  readonly error: { readonly issueId: string; readonly message: string } | undefined
  readonly gateIssue: IssueDto | undefined
  readonly closeGate: () => void
  readonly onGateClosed: (detail: IssueDetailDto) => void
}

/**
 * Run status writes for one view and own its close-gate dialog state.
 * @param source - work-item source port.
 * @param t - dictionary lookup.
 * @param onMoved - called with the re-read detail after a successful move.
 * @returns the move action and its visible state.
 */
export function useIssueStatusMove(
  source: MatterIssueSource,
  t: Translate,
  onMoved: (detail: IssueDetailDto) => void,
): IssueStatusMove {
  const [busyIssue, setBusyIssue] = useState<string | undefined>(undefined)
  const [error, setError] = useState<{ readonly issueId: string; readonly message: string } | undefined>(undefined)
  const [gateIssue, setGateIssue] = useState<IssueDto | undefined>(undefined)

  const move = async (issue: IssueDto, target: string): Promise<void> => {
    if (busyIssue !== undefined) return
    const setStatus = source.setStatus
    if (setStatus === undefined) {
      setError({ issueId: issue.id, message: t("sampleReadOnly") })
      return
    }
    setBusyIssue(issue.id)
    setError(undefined)
    try {
      await setStatus({ issueId: issue.id, baseRev: issue.rev, status: target })
      const fresh = await source.get(issue.id, { refresh: true })
      setBusyIssue(undefined)
      onMoved(fresh)
    } catch (error) {
      setBusyIssue(undefined)
      const failure = issueFailureOf(error)
      if (failure.code === "issue/deliverable-required" && target === "done") setGateIssue(issue)
      else setError({ issueId: issue.id, message: failure.message })
    }
  }

  return {
    move,
    busyIssue,
    error,
    gateIssue,
    closeGate: () => { setGateIssue(undefined) },
    onGateClosed: (detail) => {
      setGateIssue(undefined)
      onMoved(detail)
    },
  }
}

/** One close-gate dialog. */
export function CloseGateDialog(props: {
  readonly source: MatterIssueSource
  readonly issue: IssueDto
  readonly t: Translate
  readonly onClose: () => void
  readonly onClosed: (detail: IssueDetailDto) => void
}): ReactNode {
  const { source, issue, t, onClose, onClosed } = props
  const [epoch, setEpoch] = useState(0)
  const [load, setLoad] = useState<
    | { readonly status: "loading" }
    | { readonly status: "error"; readonly message: string }
    | { readonly status: "ready"; readonly detail: IssueDetailDto }
  >({ status: "loading" })
  const [documents, setDocuments] = useState<readonly MatterNamedRef[]>([])
  const [documentId, setDocumentId] = useState("")
  const [reason, setReason] = useState("")
  const [reasonError, setReasonError] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<IssueFailure | undefined>(undefined)

  useEffect(() => {
    let alive = true
    setLoad({ status: "loading" })
    setFailure(undefined)
    const documentsPromise = source.documents?.() ?? Promise.resolve([])
    Promise.all([source.get(issue.id, { refresh: true }), documentsPromise]).then(([detail, refs]) => {
      if (!alive) return
      setLoad({ status: "ready", detail })
      setDocuments(refs)
      setDocumentId((current) => {
        if (current !== "") return current
        return refs.find((ref) => !detail.links.some((link) => link.documentId === ref.id))?.id ?? refs[0]?.id ?? ""
      })
    }).catch((error: unknown) => {
      if (!alive) return
      setLoad({ status: "error", message: issueFailureOf(error).message })
    })
    return () => { alive = false }
  }, [source, issue.id, epoch])

  const retryLoad = (): void => { setEpoch((value) => value + 1) }
  const handleFailure = (error: unknown): void => {
    const next = issueFailureOf(error)
    if (next.code === "issue/conflict") {
      setFailure({ code: next.code, message: t("gateConflict") })
      setEpoch((value) => value + 1)
    } else {
      setFailure(next)
    }
  }

  const closeWith = async (detail: IssueDetailDto, patch: { readonly noDeliverableReason?: string }): Promise<void> => {
    const setStatus = source.setStatus
    if (setStatus === undefined) {
      setFailure({ code: "client/read-only", message: t("sampleReadOnly") })
      return
    }
    setBusy(true)
    setFailure(undefined)
    try {
      await setStatus({
        issueId: issue.id,
        baseRev: detail.issue.rev,
        status: "done",
        ...patch,
      })
      const fresh = await source.get(issue.id, { refresh: true })
      setBusy(false)
      onClosed(fresh)
    } catch (error) {
      setBusy(false)
      handleFailure(error)
    }
  }

  const closeWithReason = async (): Promise<void> => {
    if (load.status !== "ready" || busy) return
    if (reason.trim() === "") {
      setReasonError(t("reasonRequired"))
      return
    }
    setReasonError(undefined)
    await closeWith(load.detail, { noDeliverableReason: reason.trim() })
  }

  const linkAndClose = async (): Promise<void> => {
    if (load.status !== "ready" || busy) return
    const detail = load.detail
    const linkDocument = source.linkDocument
    const setStatus = source.setStatus
    if (linkDocument === undefined || setStatus === undefined) {
      setFailure({ code: "client/read-only", message: t("sampleReadOnly") })
      return
    }
    if (documentId === "") {
      setFailure({ code: "client/no-document", message: t("gateNoDocuments") })
      return
    }
    setBusy(true)
    setFailure(undefined)
    try {
      await linkDocument({ issueId: issue.id, documentId, role: "deliverable" })
      const linked = await source.get(issue.id, { refresh: true })
      setLoad({ status: "ready", detail: linked })
      try {
        await setStatus({ issueId: issue.id, baseRev: linked.issue.rev, status: "done" })
        const fresh = await source.get(issue.id, { refresh: true })
        setBusy(false)
        onClosed(fresh)
      } catch (error) {
        setBusy(false)
        handleFailure(error)
      }
    } catch (error) {
      setBusy(false)
      handleFailure(error)
    }
  }

  const title = t("gateTitle")
  if (load.status === "loading") {
    return (
      <IssueDialog title={title} t={t} busy onClose={onClose}
        footer={<button type="button" className={`${formCss.button} ${formCss.secondary}`} disabled onClick={onClose}>{t("cancel")}</button>}>
        <span className={formCss.hint}>{t("loading")}</span>
      </IssueDialog>
    )
  }
  if (load.status === "error") {
    return (
      <IssueDialog title={title} t={t} busy={false} onClose={onClose}
        footer={(
          <>
            <button type="button" className={`${formCss.button} ${formCss.secondary}`} onClick={onClose}>{t("cancel")}</button>
            <button type="button" className={`${formCss.button} ${formCss.primary}`} onClick={retryLoad}>{t("retry")}</button>
          </>
        )}>
        <div className={`${formCss.banner} ${formCss.error}`} role="alert">
          <strong>{t("loadFailed")}</strong>
          <span>{load.message}</span>
        </div>
      </IssueDialog>
    )
  }

  const detail = load.detail
  const hasDeliverable = detail.links.some((link) => link.role === "deliverable")
  const documentTitles = new Map(documents.map((ref) => [ref.id, ref.title]))

  return (
    <IssueDialog title={title} t={t} busy={busy} onClose={onClose}
      footer={<button type="button" className={`${formCss.button} ${formCss.secondary}`} disabled={busy} onClick={onClose}>{t("cancel")}</button>}>
      <p className={css.gateIntro}>{t("gateBody")}</p>
      {failure === undefined
        ? null
        : (
          <div className={`${formCss.banner} ${formCss.error}`} role="alert">
            <strong>{t("saveFailed")}</strong>
            <span>{failure.message}</span>
          </div>
        )}
      <section className={css.gateSection} data-close-gate="links">
        <h3 className={css.gateHeading}>{t("gateLinkedTitle")}</h3>
        {detail.links.length === 0
          ? <p className={formCss.hint}>{t("linksEmpty")}</p>
          : (
            <ul className={css.linkList}>
              {detail.links.map((link) => (
                <li key={`${link.documentId}:${link.role}`} className={css.linkRow}>
                  <span className={css.linkTitle}>{documentTitles.get(link.documentId) ?? link.documentId}</span>
                  <span className={css.linkMeta}>{link.documentId}</span>
                  <span className={css.linkMeta}>{t(roleLabelKey(link.role))}</span>
                </li>
              ))}
            </ul>
          )}
        {hasDeliverable
          ? (
            <div className={css.gateSection}>
              <span className={css.ready}>{t("gateDeliverableReady")}</span>
              <button type="button" className={`${formCss.button} ${formCss.primary}`} disabled={busy}
                onClick={() => { void closeWith(detail, {}) }}>
                {busy ? t("saving") : t("confirmClose")}
              </button>
            </div>
          )
          : null}
      </section>
      {hasDeliverable
        ? null
        : (
          <section className={css.gateSection} data-close-gate="deliverable">
            <h3 className={css.gateHeading}>{t("gateDeliverableSection")}</h3>
            <div className={css.gateRow}>
              <select
                className={css.select}
                aria-label={t("selectDocument")}
                value={documentId}
                disabled={busy || documents.length === 0}
                onChange={(event) => { setDocumentId(event.target.value) }}
              >
                {documents.length === 0
                  ? <option value="">{t("gateNoDocuments")}</option>
                  : documents.map((document) => (
                    <option key={document.id} value={document.id}>{document.title}</option>
                  ))}
              </select>
              <button type="button" className={`${formCss.button} ${formCss.primary}`}
                disabled={busy || documents.length === 0 || documentId === ""}
                onClick={() => { void linkAndClose() }}>
                {busy ? t("saving") : t("gateLinkAndClose")}
              </button>
            </div>
            <p className={formCss.hint}>{t("gateAddHint")}</p>
          </section>
        )}
      <section className={css.gateSection} data-close-gate="reason">
        <h3 className={css.gateHeading}>{t("gateReasonSection")}</h3>
        <label className={formCss.label} htmlFor={`matter-close-reason-${issue.id}`}>{t("reasonLabel")}</label>
        <textarea
          id={`matter-close-reason-${issue.id}`}
          className={css.reason}
          aria-label={t("reasonLabel")}
          value={reason}
          disabled={busy}
          placeholder={t("reasonPlaceholder")}
          onChange={(event) => { setReason(event.target.value); setReasonError(undefined) }}
        />
        {reasonError === undefined ? null : <span className={css.error}>{reasonError}</span>}
        <div>
          <button type="button" className={`${formCss.button} ${formCss.secondary}`} disabled={busy}
            onClick={() => { void closeWithReason() }}>
            {busy ? t("saving") : t("closeWithReason")}
          </button>
        </div>
      </section>
    </IssueDialog>
  )
}
