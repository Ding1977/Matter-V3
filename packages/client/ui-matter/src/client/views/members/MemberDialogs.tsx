/**
 * Modal dialogs for member management: shared modal shell, organization
 * profile edit (with the read-only organization address), invite member
 * (one-time token success page), change role (select with role guidance) and
 * remove confirmation (explains session and token revocation).
 *
 * @module @matter/ui-matter/client/views/members/MemberDialogs
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { MEMBER_ROLES } from "@matter/vocab"
import type {
  AgentRegistrationCodeDto,
  InviteCreatedDto,
  MemberDto,
  WhoAmIDto,
  WorkspaceDto,
} from "@matter/identity-controller/types"
import type { MatterIssueSource } from "../../contract/index.ts"
import type { Translate } from "../../locale.ts"
import { CloseIcon } from "../icons.tsx"
import { copyText } from "../issue-actions.ts"
import { formatCalendarDate, roleHintKey } from "./members-view-model.ts"
import { newMemberRequestId } from "./request-id.ts"
import dialogCss from "../form-dialog.module.css"
import css from "../members.module.css"

/** Focusable elements for the modal Tab trap. */
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

/** Props of the shared modal shell. */
export interface ModalShellProps {
  /** Heading id referenced by `aria-labelledby`. */
  readonly headingId: string
  /** Dialog title. */
  readonly title: string
  /** Dictionary lookup (close label). */
  readonly t: Translate
  /** Close request. */
  readonly onClose: () => void
  /** While true, Escape and mask clicks are ignored. */
  readonly busy?: boolean
  /** Extra attributes applied to the dialog element. */
  readonly dialogAttrs?: Readonly<Record<string, string>>
  /** Dialog body. */
  readonly children: ReactNode
  /** Footer buttons. */
  readonly footer?: ReactNode
}

/**
 * Render one modal dialog in a body portal with focus trap, Escape handling
 * and focus restoration, matching the team create dialog shell.
 * @param props - heading, close callback and body/footer.
 * @returns the portal element.
 */
export function ModalShell(props: ModalShellProps): ReactNode {
  const { headingId, title, t, onClose, busy = false, dialogAttrs, children, footer } = props
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    const first = dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE)
    first?.focus({ preventScroll: true })
    return () => {
      document.body.style.overflow = previousOverflow
      if (previousFocus?.isConnected === true) previousFocus.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault()
        if (!busy) onClose()
        return
      }
      if (event.key !== "Tab") return
      const dialog = dialogRef.current
      if (dialog === null) return
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE))
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (first === undefined || last === undefined) return
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [busy, onClose])

  return createPortal(
    <div className={dialogCss.root}>
      <div className={dialogCss.mask} aria-hidden="true" onClick={() => { if (!busy) onClose() }} />
      <div
        ref={dialogRef}
        className={dialogCss.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        {...(dialogAttrs ?? {})}
      >
        <div className={dialogCss.head}>
          <h2 id={headingId} className={dialogCss.heading}>{title}</h2>
          <button type="button" className={dialogCss.close} aria-label={t("close")} onClick={onClose} disabled={busy}>
            <CloseIcon />
          </button>
        </div>
        {children}
        {footer}
      </div>
    </div>,
    document.body,
  )
}

/** Props of the organization edit dialog. */
export interface OrgEditDialogProps {
  /** Current workspace profile. */
  readonly workspace: WorkspaceDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Persist the edited name and description. */
  readonly onSave: (name: string, description: string) => Promise<void>
  /** Close request. */
  readonly onClose: () => void
}

/**
 * Edit organization name and description; the slug row is read-only with copy.
 * @param props - workspace, save callback and dictionary.
 * @returns the dialog element.
 */
export function OrgEditDialog(props: OrgEditDialogProps): ReactNode {
  const { workspace, t, onSave, onClose } = props
  const [name, setName] = useState(workspace.name)
  const [description, setDescription] = useState(workspace.description ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [copied, setCopied] = useState(false)

  const submit = async (): Promise<void> => {
    if (busy || name.trim() === "") return
    setBusy(true)
    setError(undefined)
    try {
      await onSave(name.trim(), description)
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason))
      setBusy(false)
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void submit()
  }

  return (
    <ModalShell
      headingId="matter-org-edit-title"
      title={t("membersOrgEditTitle")}
      t={t}
      onClose={onClose}
      busy={busy}
      dialogAttrs={{ "data-org-settings": workspace.workspaceId }}
      footer={(
        <div className={dialogCss.footer}>
          <button type="button" className={dialogCss.secondaryBtn} onClick={onClose} disabled={busy}>{t("commonCancel")}</button>
          <button type="submit" form="matter-org-edit-form" className={dialogCss.primaryBtn} disabled={busy || name.trim() === ""}>
            {t("orgSave")}
          </button>
        </div>
      )}
    >
      <form id="matter-org-edit-form" className={dialogCss.form} onSubmit={onSubmit}>
        <div className={dialogCss.content}>
          <label className={css.dialogField}>
            <span className={css.dialogLabel}>{t("orgName")}</span>
            <input
              className={dialogCss.input}
              aria-label={t("orgName")}
              value={name}
              onChange={(event) => { setName(event.target.value); setError(undefined) }}
              disabled={busy}
            />
          </label>
          <label className={css.dialogField}>
            <span className={css.dialogLabel}>{t("orgDescription")}</span>
            <input
              className={dialogCss.input}
              aria-label={t("orgDescription")}
              value={description}
              onChange={(event) => { setDescription(event.target.value); setError(undefined) }}
              disabled={busy}
            />
          </label>
          <div className={css.orgSlugRow}>
            <span className={css.dialogLabel}>{t("orgSlug")}</span>
            <span className={css.orgSlugValue} data-org-slug={workspace.slug}>{workspace.slug}</span>
            <span className={css.spacer} />
            <button
              type="button"
              className={css.btn}
              aria-label={t("membersCopy")}
              onClick={() => {
                void copyText(workspace.slug).then((ok) => { if (ok) setCopied(true) })
              }}
            >
              {copied ? t("membersCopied") : t("membersCopy")}
            </button>
            <span className={css.hint}>{t("membersOrgAddressHint")}</span>
          </div>
          {error === undefined ? null : <p className={css.dialogError} role="alert">{error}</p>}
        </div>
      </form>
    </ModalShell>
  )
}

/** Props of the invite member dialog. */
export interface InviteDialogProps {
  /** Source carrying `inviteMember`. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Caller identity used for the owner option and read-only hint. */
  readonly me: WhoAmIDto | undefined
  /** Called after a successful invite so the list reloads. */
  readonly onInvited: () => void
  /** Close request. */
  readonly onClose: () => void
}

/**
 * Invite one member by email and role; the one-time token is shown on the
 * success page inside the dialog.
 * @param props - source, caller and callbacks.
 * @returns the dialog element.
 */
export function InviteDialog(props: InviteDialogProps): ReactNode {
  const { source, t, me, onInvited, onClose } = props
  const [email, setEmail] = useState("")
  const [role, setRole] = useState("member")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [token, setToken] = useState<string | undefined>(undefined)
  const [copied, setCopied] = useState(false)
  const requestIdRef = useRef(newMemberRequestId())
  const invite = source.inviteMember
  const allowOwner = me?.role === "owner"

  const submit = async (): Promise<void> => {
    if (busy || invite === undefined || email.trim() === "") return
    setBusy(true)
    setError(undefined)
    try {
      const created: InviteCreatedDto = await invite({
        requestId: requestIdRef.current,
        email: email.trim(),
        role,
      })
      setToken(created.token)
      onInvited()
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void submit()
  }

  if (token !== undefined) {
    return (
      <ModalShell
        headingId="matter-invite-title"
        title={t("membersInviteDialogTitle")}
        t={t}
        onClose={onClose}
        footer={(
          <div className={dialogCss.footer}>
            <button type="button" className={dialogCss.primaryBtn} onClick={onClose}>{t("membersInviteDone")}</button>
          </div>
        )}
      >
        <div className={dialogCss.content}>
          <p className={css.dialogNotice}>{t("membersInviteSuccess")}</p>
          <div className={css.secretBox} data-member-secret="invite">
            <span>{t("membersInviteToken")}</span>
            <code className={css.secretCode}>{token}</code>
            <div className={css.dialogCopyRow}>
              <button
                type="button"
                className={css.btn}
                onClick={() => {
                  if (token === undefined) return
                  void copyText(token).then((ok) => { if (ok) setCopied(true) })
                }}
              >
                {copied ? t("membersCopied") : t("membersCopy")}
              </button>
            </div>
          </div>
        </div>
      </ModalShell>
    )
  }

  return (
    <ModalShell
      headingId="matter-invite-title"
      title={t("membersInviteDialogTitle")}
      t={t}
      onClose={onClose}
      busy={busy}
      footer={(
        <div className={dialogCss.footer}>
          <button type="button" className={dialogCss.secondaryBtn} onClick={onClose} disabled={busy}>{t("commonCancel")}</button>
          <button type="submit" form="matter-invite-form" className={dialogCss.primaryBtn} disabled={busy || email.trim() === ""}>
            {t("membersInviteSubmit")}
          </button>
        </div>
      )}
    >
      <form id="matter-invite-form" className={dialogCss.form} onSubmit={onSubmit}>
        <div className={dialogCss.content}>
          <label className={css.dialogField}>
            <span className={css.dialogLabel}>{t("membersInviteEmail")}</span>
            <input
              className={dialogCss.input}
              aria-label={t("membersInviteEmail")}
              value={email}
              onChange={(event) => { setEmail(event.target.value); setError(undefined) }}
              placeholder={t("membersInviteEmail")}
              disabled={busy}
            />
          </label>
          <label className={css.dialogField}>
            <span className={css.dialogLabel}>{t("membersInviteRole")}</span>
            <select
              className={dialogCss.select}
              aria-label={t("membersInviteRole")}
              value={role}
              onChange={(event) => { setRole(event.target.value) }}
              disabled={busy}
            >
              {MEMBER_ROLES.filter(entry => allowOwner || entry !== "owner").map(entry => (
                <option key={entry} value={entry}>{t(`membersRole_${entry}`)} · {t(roleHintKey(entry))}</option>
              ))}
            </select>
            <span className={css.hint}>{t(roleHintKey(role))}</span>
          </label>
          {error === undefined ? null : <p className={css.dialogError} role="alert">{error}</p>}
        </div>
      </form>
    </ModalShell>
  )
}

/** Props of the change-role dialog. */
export interface RoleDialogProps {
  /** Target member. */
  readonly member: MemberDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Caller identity used to hide the owner option from admins. */
  readonly me: WhoAmIDto | undefined
  /** Persist the chosen role. */
  readonly onConfirm: (role: string) => Promise<void>
  /** Close request. */
  readonly onClose: () => void
}

/**
 * Pick a new workspace role with one-line guidance per option.
 * @param props - target member, confirm callback and dictionary.
 * @returns the dialog element.
 */
export function RoleDialog(props: RoleDialogProps): ReactNode {
  const { member, t, me, onConfirm, onClose } = props
  const [role, setRole] = useState(member.role)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const allowOwner = me?.role === "owner"

  const submit = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      await onConfirm(role)
      onClose()
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason))
      setBusy(false)
    }
  }

  return (
    <ModalShell
      headingId="matter-role-title"
      title={t("membersRoleDialogTitle")}
      t={t}
      onClose={onClose}
      busy={busy}
      footer={(
        <div className={dialogCss.footer}>
          <button type="button" className={dialogCss.secondaryBtn} onClick={onClose} disabled={busy}>{t("commonCancel")}</button>
          <button type="button" className={dialogCss.primaryBtn} data-confirm-role="" disabled={busy} onClick={() => { void submit() }}>
            {t("membersRoleDialogSave")}
          </button>
        </div>
      )}
    >
      <div className={dialogCss.content}>
        <p className={css.dialogNotice}>{t("membersRoleDialogDescription", { name: member.name })}</p>
        <label className={css.dialogField}>
          <span className={css.dialogLabel}>{t("membersRoleDialogSelect")}</span>
          <select
            className={dialogCss.select}
            aria-label={t("membersRoleDialogSelect")}
            value={role}
            onChange={(event) => { setRole(event.target.value); setError(undefined) }}
            disabled={busy}
          >
            {MEMBER_ROLES.filter(entry => allowOwner || entry !== "owner" || entry === member.role).map(entry => (
              <option key={entry} value={entry}>{t(`membersRole_${entry}`)} · {t(roleHintKey(entry))}</option>
            ))}
          </select>
          <span className={css.hint}>{t(roleHintKey(role))}</span>
        </label>
        {error === undefined ? null : <p className={css.dialogError} role="alert">{error}</p>}
      </div>
    </ModalShell>
  )
}

/** Props of the remove confirmation dialog. */
export interface RemoveDialogProps {
  /** Target member. */
  readonly member: MemberDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Confirm removal. */
  readonly onConfirm: () => Promise<void>
  /** Close request. */
  readonly onClose: () => void
}

/**
 * Confirm removing a member, explaining that sessions and tokens are revoked.
 * @param props - target member, confirm callback and dictionary.
 * @returns the dialog element.
 */
export function RemoveConfirmDialog(props: RemoveDialogProps): ReactNode {
  const { member, t, onConfirm, onClose } = props
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  const submit = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      await onConfirm()
      onClose()
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason))
      setBusy(false)
    }
  }

  return (
    <ModalShell
      headingId="matter-remove-title"
      title={t("membersRemoveDialogTitle")}
      t={t}
      onClose={onClose}
      busy={busy}
      footer={(
        <div className={dialogCss.footer}>
          <button type="button" className={dialogCss.secondaryBtn} onClick={onClose} disabled={busy}>{t("commonCancel")}</button>
          <button
            type="button"
            className={`${dialogCss.primaryBtn} ${css.danger}`}
            data-confirm-remove=""
            disabled={busy}
            onClick={() => { void submit() }}
          >
            {t("membersRemoveConfirmAction")}
          </button>
        </div>
      )}
    >
      <div className={dialogCss.content}>
        <p className={css.dialogNotice}>{t("membersRemoveConfirmBody", { name: member.name })}</p>
        {error === undefined ? null : <p className={css.dialogError} role="alert">{error}</p>}
      </div>
    </ModalShell>
  )
}

/** Props of the account status confirmation dialog. */
export interface StatusConfirmDialogProps {
  /** Target member. */
  readonly member: MemberDto
  /** Status to apply to the target account. */
  readonly status: "active" | "disabled"
  /** Dictionary lookup. */
  readonly t: Translate
  /** Confirm the status change. */
  readonly onConfirm: () => Promise<void>
  /** Close request. */
  readonly onClose: () => void
}

/**
 * Confirm disabling or enabling one account, explaining the effect on sessions
 * and personal tokens.
 * @param props - target member, target status, confirm callback and dictionary.
 * @returns the dialog element.
 */
export function StatusConfirmDialog(props: StatusConfirmDialogProps): ReactNode {
  const { member, status, t, onConfirm, onClose } = props
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const disabling = status === "disabled"

  const submit = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      await onConfirm()
      onClose()
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason))
      setBusy(false)
    }
  }

  return (
    <ModalShell
      headingId="matter-status-title"
      title={t(disabling ? "membersStatusDisableDialogTitle" : "membersStatusEnableDialogTitle")}
      t={t}
      onClose={onClose}
      busy={busy}
      footer={(
        <div className={dialogCss.footer}>
          <button type="button" className={dialogCss.secondaryBtn} onClick={onClose} disabled={busy}>{t("commonCancel")}</button>
          <button
            type="button"
            className={disabling ? `${dialogCss.primaryBtn} ${css.danger}` : dialogCss.primaryBtn}
            data-confirm-status=""
            disabled={busy}
            onClick={() => { void submit() }}
          >
            {t(disabling ? "membersStatusConfirmDisable" : "membersStatusConfirmEnable")}
          </button>
        </div>
      )}
    >
      <div className={dialogCss.content}>
        <p className={css.dialogNotice}>
          {t(disabling ? "membersStatusDisableConfirmBody" : "membersStatusEnableConfirmBody", { name: member.name })}
        </p>
        {error === undefined ? null : <p className={css.dialogError} role="alert">{error}</p>}
      </div>
    </ModalShell>
  )
}

/** Props of the one-time Agent registration code dialog. */
export interface AgentCredentialDialogProps {
  /** Issued one-time code shown once. */
  readonly code: AgentRegistrationCodeDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Close request. */
  readonly onClose: () => void
}

/**
 * Show a reissued Agent registration code with copy and expiry.
 * @param props - issued code, dictionary and close callback.
 * @returns the dialog element.
 */
export function AgentCredentialDialog(props: AgentCredentialDialogProps): ReactNode {
  const { code, t, onClose } = props
  const [copied, setCopied] = useState(false)

  return (
    <ModalShell
      headingId="matter-agent-credential-title"
      title={t("membersAgentResend")}
      t={t}
      onClose={onClose}
      footer={(
        <div className={dialogCss.footer}>
          <button type="button" className={dialogCss.primaryBtn} onClick={onClose}>{t("membersAgentDone")}</button>
        </div>
      )}
    >
      <div className={dialogCss.content} data-agent-form="">
        <p className={css.dialogNotice}>{t("membersAgentResendSuccess")}</p>
        <div className={css.secretBox} data-member-secret="registration">
          <span>{t("membersRegistrationCode")}</span>
          <code className={css.secretCode}>{code.code}</code>
          <div className={css.dialogCopyRow}>
            <button
              type="button"
              className={css.btn}
              onClick={() => {
                void copyText(code.code).then((ok) => { if (ok) setCopied(true) })
              }}
            >
              {copied ? t("membersCopied") : t("membersCopy")}
            </button>
          </div>
        </div>
        <p className={css.hint}>{t("membersAgentExpiresAt", { at: formatCalendarDate(code.expiresAt) })}</p>
      </div>
    </ModalShell>
  )
}
