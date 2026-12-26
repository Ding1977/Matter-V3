/**
 * Create-team dialog: name, visibility and an initial roster built from the
 * workspace member directory (human and Agent accounts) with lead/member
 * roles. The creator is shown as the fixed lead because the backend always
 * merges them into the roster as a lead. Submission carries one idempotent
 * request id that is reused when a failed attempt is retried.
 *
 * @module @matter/ui-matter/client/views/TeamCreateDialog
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { TEAM_VISIBILITIES, type TeamVisibility } from "@matter/vocab"
import type { CreateTeamRequest, MatterIssueSource, MemberDto, TeamDto, WhoAmIDto } from "../contract/index.ts"
import type { TeamMemberInputDto } from "@matter/team-controller/types"
import type { Translate } from "../locale.ts"
import { teamErrorMessage, validateRoster } from "../teams-domain.ts"
import { CloseIcon } from "./icons.tsx"
import { TeamRosterEditor } from "./TeamRosterEditor.tsx"
import dialogCss from "./form-dialog.module.css"
import css from "./teams.module.css"

/** Props of the team create dialog. */
export interface TeamCreateDialogProps {
  /** Source carrying the team write port. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Workspace member directory, including Agent accounts. */
  readonly members: readonly MemberDto[]
  /** Current caller shown as the fixed creator lead when known. */
  readonly me?: WhoAmIDto
  /** Close without creating. */
  readonly onClose: () => void
  /** Called after a successful create. */
  readonly onCreated: (team: TeamDto) => void
}

/** One client request id for create idempotency. */
function newRequestId(): string {
  const crypto = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (typeof crypto?.randomUUID === "function") return crypto.randomUUID()
  return `team-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Focusable elements for the Tab trap. */
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

/**
 * Render the team create dialog in a body portal.
 * @param props - source, dictionary, directory, caller and callbacks.
 * @returns the portal element.
 */
export function TeamCreateDialog(props: TeamCreateDialogProps): ReactNode {
  const { source, t, members, me, onClose, onCreated } = props
  const [name, setName] = useState("")
  const [visibility, setVisibility] = useState<TeamVisibility>("workspace")
  const [roster, setRoster] = useState<readonly TeamMemberInputDto[]>(() =>
    me === undefined ? [] : [{ memberId: me.userId, role: "lead" }])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestIdRef = useRef(newRequestId())
  const nameRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const headingId = "matter-team-create-title"
  const lockedMemberIds = me === undefined ? [] : [me.userId]

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    nameRef.current?.focus({ preventScroll: true })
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

  const submit = async (): Promise<void> => {
    if (busy) return
    const trimmed = name.trim()
    if (trimmed === "") {
      setError(t("teamNameRequired"))
      nameRef.current?.focus({ preventScroll: true })
      return
    }
    const rosterError = validateRoster(roster, false)
    if (rosterError !== null) {
      setError(t(rosterError))
      return
    }
    const createTeam = source.createTeam
    if (createTeam === undefined) {
      setError(t("teamNoPort"))
      return
    }
    const request: CreateTeamRequest = {
      requestId: requestIdRef.current,
      name: trimmed,
      visibility,
      ...(roster.length === 0
        ? {}
        : { members: roster.map(member => ({ memberId: member.memberId, role: member.role })) }),
    }
    setBusy(true)
    setError(null)
    try {
      const created = await createTeam.call(source, request)
      setBusy(false)
      onCreated(created)
      onClose()
    } catch (caught: unknown) {
      setBusy(false)
      setError(teamErrorMessage(caught, t))
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void submit()
  }

  return createPortal(
    <div className={dialogCss.root}>
      <div className={dialogCss.mask} aria-hidden="true" onClick={() => { if (!busy) onClose() }} />
      <div ref={dialogRef} className={`${dialogCss.dialog} ${dialogCss.dialogWide}`} role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <div className={dialogCss.head}>
          <h2 id={headingId} className={dialogCss.heading}>{t("teamCreate")}</h2>
          <button type="button" className={dialogCss.close} aria-label={t("close")} onClick={onClose} disabled={busy}>
            <CloseIcon />
          </button>
        </div>
        <form className={dialogCss.form} onSubmit={onSubmit}>
          <div className={dialogCss.content}>
            <label className={dialogCss.field}>
              <span className={dialogCss.label}>{t("teamName")}</span>
              <input
                ref={nameRef}
                className={dialogCss.input}
                name="team-name"
                aria-label={t("teamName")}
                value={name}
                onChange={(event) => { setName(event.target.value); setError(null) }}
                placeholder={t("teamNamePlaceholder")}
                aria-required="true"
                autoComplete="off"
                maxLength={100}
                disabled={busy}
              />
            </label>
            <label className={dialogCss.field}>
              <span className={dialogCss.label}>{t("teamVisibility")}</span>
              <select
                className={dialogCss.select}
                name="team-visibility"
                aria-label={t("teamVisibility")}
                value={visibility}
                onChange={(event) => {
                  setVisibility(event.target.value === "private" ? "private" : "workspace")
                  setError(null)
                }}
                disabled={busy}
              >
                {TEAM_VISIBILITIES.map(entry => (
                  <option key={entry} value={entry}>{t(`teamVisibility_${entry}`)}</option>
                ))}
              </select>
              <span className={css.hint}>{t(`teamVisibilityHint_${visibility}`)}</span>
            </label>
            <section className={css.card} data-team-create-roster="">
              <header className={css.cardHead}>
                <h3 className={css.cardTitle}>{t("teamRoster")}</h3>
                <span className={css.cardMeta}>{t("teamMemberCount", { count: roster.length })}</span>
              </header>
              <p className={css.hint}>{t("teamCreatorAutoLead")}</p>
              <TeamRosterEditor
                members={members}
                roster={roster}
                onChange={(next) => { setRoster(next); setError(null) }}
                t={t}
                disabled={busy}
                lockedMemberIds={lockedMemberIds}
              />
            </section>
          </div>
          {error !== null ? <p className={dialogCss.error} role="alert">{error}</p> : null}
          <div className={dialogCss.footer}>
            <button type="button" className={dialogCss.secondaryBtn} onClick={onClose} disabled={busy}>{t("cancel")}</button>
            <button type="submit" className={dialogCss.primaryBtn} disabled={busy}>
              {busy ? t("creating") : t("teamCreateSubmit")}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
