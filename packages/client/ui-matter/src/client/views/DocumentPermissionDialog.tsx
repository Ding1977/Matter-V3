/**
 * Document access-settings dialog opened from the detail top bar's More menu.
 * Owners/admins can switch the document between workspace-visible and private
 * and manage the explicit `document.viewPrivate` grant list; other roles see
 * the current scope read-only.
 *
 * @module @matter/ui-matter/src/client/views/DocumentPermissionDialog
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { DocumentDto, MatterIssueSource, MemberDto, ResourceGrantDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { CloseIcon } from "./icons.tsx"
import dialogCss from "./issue-links-dialog.module.css"
import formCss from "./form-dialog.module.css"
import css from "./document-relations.module.css"
import deleteCss from "./delete-issue.module.css"

/** Props of the document permission dialog. */
export interface DocumentPermissionDialogProps {
  /** Source exposing document updates, member listing and grant management. */
  readonly source: MatterIssueSource
  /** Current document summary. */
  readonly document: DocumentDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Close the dialog. */
  readonly onClose: () => void
  /** Propagate a visibility update back to the detail view. */
  readonly onUpdated: (document: DocumentDto) => void
}

/**
 * Render the access-settings modal.
 * @param props - source, document, dictionary and callbacks.
 * @returns the portal element.
 */
export function DocumentPermissionDialog(props: DocumentPermissionDialogProps): ReactNode {
  const { source, document: doc, t, onClose, onUpdated } = props
  const [members, setMembers] = useState<readonly MemberDto[]>([])
  const [grants, setGrants] = useState<readonly ResourceGrantDto[]>([])
  const [canManage, setCanManage] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedMember, setSelectedMember] = useState("")
  const [visibility, setVisibility] = useState<"workspace" | "private">(doc.visibility === "private" ? "private" : "workspace")
  const dialogRef = useRef<HTMLDivElement>(null)
  const canGrant = typeof source.listResourceGrants === "function"
    && typeof source.grantResource === "function"
    && typeof source.revokeResource === "function"

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true })
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || busy) return
      event.stopPropagation()
      onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [busy, onClose])

  useEffect(() => {
    setVisibility(doc.visibility === "private" ? "private" : "workspace")
  }, [doc.id, doc.visibility])

  const reloadGrants = async (): Promise<void> => {
    if (!canGrant) return
    const rows = await source.listResourceGrants!({ resourceKind: "document", resourceId: doc.id })
    setGrants(rows)
  }

  useEffect(() => {
    let alive = true
    setLoading(true)
    Promise.all([
      source.listMembers === undefined ? Promise.resolve<readonly MemberDto[]>([]) : source.listMembers.call(source),
      source.whoami === undefined ? Promise.resolve(undefined) : source.whoami.call(source),
      canGrant ? source.listResourceGrants!({ resourceKind: "document", resourceId: doc.id }).catch(() => [] as readonly ResourceGrantDto[]) : Promise.resolve([] as readonly ResourceGrantDto[]),
    ]).then(([membersList, me, grantsList]) => {
      if (!alive) return
      setMembers(membersList)
      setCanManage(me === undefined || me.role === "owner" || me.role === "admin")
      setGrants(grantsList)
      setLoading(false)
    }).catch((caught: unknown) => {
      if (!alive) return
      setError(`${t("docPermissionLoadFailed")}: ${caught instanceof Error ? caught.message : String(caught)}`)
      setLoading(false)
    })
    return () => { alive = false }
  }, [source, doc.id, canGrant, t])

  const changeVisibility = (next: "workspace" | "private"): void => {
    if (busy || !canManage || next === visibility) return
    const update = source.updateDocument
    if (update === undefined) {
      setError(t("docPermissionSaveFailed"))
      return
    }
    setBusy(true)
    setError(null)
    update.call(source, { documentId: doc.id, baseRev: doc.rev, patch: { visibility: next } }).then((updated) => {
      setVisibility(next)
      setBusy(false)
      onUpdated(updated)
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(`${t("docPermissionSaveFailed")}: ${caught instanceof Error ? caught.message : String(caught)}`)
    })
  }

  const grant = (): void => {
    if (busy || selectedMember === "" || source.grantResource === undefined) return
    setBusy(true)
    setError(null)
    source.grantResource.call(source, {
      resourceKind: "document",
      resourceId: doc.id,
      userId: selectedMember,
      action: "document.viewPrivate",
    }).then(async () => {
      setSelectedMember("")
      await reloadGrants()
      setBusy(false)
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(caught instanceof Error ? caught.message : String(caught))
    })
  }

  const revoke = (memberId: string): void => {
    if (busy || source.revokeResource === undefined) return
    setBusy(true)
    setError(null)
    source.revokeResource.call(source, {
      resourceKind: "document",
      resourceId: doc.id,
      userId: memberId,
      action: "document.viewPrivate",
    }).then(async () => {
      await reloadGrants()
      setBusy(false)
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(caught instanceof Error ? caught.message : String(caught))
    })
  }

  const nameOf = (memberId: string): string => members.find(entry => entry.userId === memberId)?.name ?? memberId
  const grantedIds = new Set(grants.map(entry => entry.memberId))
  const candidates = members.filter(entry => !grantedIds.has(entry.userId))

  return createPortal(
    <div className={dialogCss.root} data-matter-document-permission-dialog="">
      <div className={dialogCss.mask} aria-hidden="true" onClick={() => { if (!busy) onClose() }} />
      <div
        ref={dialogRef}
        className={dialogCss.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("docPermissionTitle")}
        tabIndex={-1}
      >
        <div className={dialogCss.head}>
          <h2 className={dialogCss.title}>{t("docPermissionTitle")}</h2>
          <button type="button" className={dialogCss.close} aria-label={t("close")} title={t("close")} disabled={busy} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className={dialogCss.body}>
          <p className={deleteCss.message}>{doc.id} · {doc.title}</p>
          {error === null ? null : <p className={css.error} role="alert">{error}</p>}
          {loading
            ? <p className={css.empty} role="status">{t("loading")}</p>
            : (
              <>
                <div className={css.section} data-doc-permission-scope="">
                  <h3 className={css.sectionTitle}>{t("docPermissionVisibility")}</h3>
                  <div className={css.radioRow}>
                    <label className={css.radioOption}>
                      <input
                        type="radio"
                        name="doc-visibility"
                        value="workspace"
                        checked={visibility === "workspace"}
                        disabled={!canManage || busy}
                        onChange={() => { changeVisibility("workspace") }}
                      />
                      <span>
                        <span>{t("docPermissionWorkspace")}</span>
                        <p className={css.radioHint}>{t("docPermissionWorkspaceHint")}</p>
                      </span>
                    </label>
                    <label className={css.radioOption}>
                      <input
                        type="radio"
                        name="doc-visibility"
                        value="private"
                        checked={visibility === "private"}
                        disabled={!canManage || busy}
                        onChange={() => { changeVisibility("private") }}
                      />
                      <span>
                        <span>{t("docPermissionPrivate")}</span>
                        <p className={css.radioHint}>{t("docPermissionPrivateHint")}</p>
                      </span>
                    </label>
                  </div>
                  {!canManage ? <p className={css.empty}>{t("docPermissionReadonly")}</p> : null}
                  {doc.teamId === undefined ? null : <p className={css.radioHint}>{t("docPermissionTeam", { team: doc.teamId })}</p>}
                </div>
                {visibility !== "private"
                  ? null
                  : (
                    <div className={css.section} data-doc-permission-grants="">
                      <h3 className={css.sectionTitle}>{t("docPermissionMembers")}</h3>
                      {grants.length === 0
                        ? <p className={css.empty}>{t("docPermissionEmpty")}</p>
                        : (
                          <div className={css.list}>
                            {grants.map((grant) => (
                              <div key={grant.memberId} className={css.grantRow} data-doc-permission-grant={grant.memberId}>
                                <span>{nameOf(grant.memberId)}</span>
                                {canManage && source.revokeResource !== undefined
                                  ? (
                                    <button
                                      type="button"
                                      className={css.linkBtn}
                                      disabled={busy}
                                      onClick={() => { revoke(grant.memberId) }}
                                    >
                                      {t("docPermissionRevoke")}
                                    </button>
                                  )
                                  : null}
                              </div>
                            ))}
                          </div>
                        )}
                      {canManage && canGrant
                        ? (
                          <div className={css.grantForm}>
                            <select
                              className={css.formSelect}
                              aria-label={t("docPermissionMemberPlaceholder")}
                              value={selectedMember}
                              disabled={busy}
                              onChange={(event) => { setSelectedMember(event.target.value) }}
                            >
                              <option value="">{t("docPermissionMemberPlaceholder")}</option>
                              {candidates.map(entry => (
                                <option key={entry.userId} value={entry.userId}>{entry.name}</option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className={formCss.primaryBtn}
                              disabled={busy || selectedMember === ""}
                              onClick={grant}
                            >
                              {t("docPermissionGrant")}
                            </button>
                          </div>
                        )
                        : null}
                    </div>
                  )}
              </>
            )}
          <div className={deleteCss.actions}>
            <button type="button" className={deleteCss.secondary} disabled={busy} onClick={onClose}>
              {t("close")}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
