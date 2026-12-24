/**
 * Add-Agent dialog: a user-facing name, where it works (channel + task /
 * observe role) and a collapsed advanced section for email and workspace role.
 * Registers through `registerAgent` or issues a one-time registration code;
 * the resulting credential is shown once on a success page.
 *
 * @module @matter/ui-matter/client/views/members/AgentOnboardingDialog
 */

import { useState, type FormEvent, type ReactNode } from "react"
import { MEMBER_ROLES } from "@matter/vocab"
import type {
  AgentChannelOptionDto,
  WhoAmIDto,
} from "@matter/identity-controller/types"
import type { MatterIssueSource } from "../../contract/index.ts"
import type { Translate } from "../../locale.ts"
import { copyText } from "../issue-actions.ts"
import type { RegisterAgentRequest } from "@matter/identity-controller/types"
import { ModalShell } from "./MemberDialogs.tsx"
import { newMemberRequestId } from "./request-id.ts"
import dialogCss from "../form-dialog.module.css"
import css from "../members.module.css"

/** Props of the add-Agent dialog. */
export interface AgentOnboardingDialogProps {
  /** Source carrying `registerAgent` and optional registration-code port. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Caller identity used for the owner option. */
  readonly me: WhoAmIDto | undefined
  /** Channels visible to the caller; manageable ones are offered. */
  readonly channels: readonly AgentChannelOptionDto[]
  /** Called after a successful registration so the directory reloads. */
  readonly onRegistered: () => void
  /** Close request. */
  readonly onClose: () => void
}

type AgentSecret = { readonly kind: "agent" | "registration"; readonly text: string }

/**
 * Render the add-Agent dialog in a body portal.
 * @param props - source, channels and callbacks.
 * @returns the dialog element.
 */
export function AgentOnboardingDialog(props: AgentOnboardingDialogProps): ReactNode {
  const { source, t, me, channels, onRegistered, onClose } = props
  const manageable = channels.filter(channel => channel.canManage)
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [role, setRole] = useState("member")
  const [channelId, setChannelId] = useState(manageable[0]?.channelId ?? "")
  const [channelRole, setChannelRole] = useState<"worker" | "observer">("worker")
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [secret, setSecret] = useState<AgentSecret | undefined>(undefined)
  const [copied, setCopied] = useState(false)
  const allowOwner = me?.role === "owner"

  const fail = (reason: unknown): void => {
    setError(reason instanceof Error ? reason.message : String(reason))
  }

  const submit = async (): Promise<void> => {
    const register = source.registerAgent
    if (busy || register === undefined || name.trim() === "" || channelId === "") return
    setBusy(true)
    setError(undefined)
    try {
      const request: RegisterAgentRequest = {
        requestId: newMemberRequestId(),
        name: name.trim(),
        ...(email.trim() === "" ? {} : { email: email.trim() }),
        role,
        channelId,
        channelRole,
      }
      const result = await register(request)
      setSecret({ kind: "agent", text: result.token.token })
      setName("")
      setEmail("")
      onRegistered()
    } catch (reason: unknown) {
      fail(reason)
    } finally {
      setBusy(false)
    }
  }

  const createCode = async (): Promise<void> => {
    const create = source.createAgentRegistrationCode
    if (busy || create === undefined || channelId === "") return
    setBusy(true)
    setError(undefined)
    try {
      const result = await create({
        requestId: newMemberRequestId(),
        channelId,
        role,
        channelRole,
      })
      setSecret({ kind: "registration", text: result.code })
    } catch (reason: unknown) {
      fail(reason)
    } finally {
      setBusy(false)
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void submit()
  }

  if (secret !== undefined) {
    return (
      <ModalShell
        headingId="matter-agent-title"
        title={t("membersAgentDialogTitle")}
        t={t}
        onClose={onClose}
        footer={(
          <div className={dialogCss.footer}>
            <button type="button" className={dialogCss.primaryBtn} onClick={onClose}>{t("membersAgentDone")}</button>
          </div>
        )}
      >
        <div className={dialogCss.content}>
          <p className={css.dialogNotice}>
            {secret.kind === "agent" ? t("membersAgentSuccess") : t("membersAgentSuccessCode")}
          </p>
          <div className={css.secretBox} data-member-secret={secret.kind}>
            <span>
              {secret.kind === "agent" ? t("membersAgentToken") : t("membersRegistrationCode")}
            </span>
            <code className={css.secretCode}>{secret.text}</code>
            <div className={css.dialogCopyRow}>
              <button
                type="button"
                className={css.btn}
                onClick={() => {
                  void copyText(secret.text).then((ok) => { if (ok) setCopied(true) })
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
      headingId="matter-agent-title"
      title={t("membersAgentDialogTitle")}
      t={t}
      onClose={onClose}
      busy={busy}
      footer={(
        <div className={dialogCss.footer}>
          <button type="button" className={dialogCss.secondaryBtn} onClick={onClose} disabled={busy}>{t("commonCancel")}</button>
          {source.createAgentRegistrationCode !== undefined
            ? (
              <button
                type="button"
                className={dialogCss.secondaryBtn}
                disabled={busy || channelId === ""}
                onClick={() => { void createCode() }}
              >
                {t("membersAgentCreateCode")}
              </button>
            )
            : null}
          <button
            type="submit"
            form="matter-agent-form"
            className={dialogCss.primaryBtn}
            disabled={busy || name.trim() === "" || channelId === ""}
          >
            {t("membersAgentSubmit")}
          </button>
        </div>
      )}
    >
      <form id="matter-agent-form" className={dialogCss.form} onSubmit={onSubmit}>
        <div className={dialogCss.content} data-agent-form="">
          <label className={css.dialogField}>
            <span className={css.dialogLabel}>{t("membersAgentName")}</span>
            <input
              className={dialogCss.input}
              aria-label={t("membersAgentName")}
              placeholder={t("membersAgentName")}
              value={name}
              onChange={(event) => { setName(event.target.value); setError(undefined) }}
              disabled={busy}
            />
          </label>
          <section className={css.fold}>
            <h3 className={css.sectionTitle}>{t("membersAgentWhere")}</h3>
            <label className={css.dialogField}>
              <span className={css.dialogLabel}>{t("membersAgentChannel")}</span>
              <select
                className={dialogCss.select}
                aria-label={t("membersAgentChannel")}
                value={channelId}
                onChange={(event) => { setChannelId(event.target.value); setError(undefined) }}
                disabled={busy}
              >
                {manageable.length === 0
                  ? <option value="">{t("membersAgentNoChannelShort")}</option>
                  : manageable.map(channel => (
                    <option key={channel.channelId} value={channel.channelId}>{channel.name}</option>
                  ))}
              </select>
              {manageable.length === 0 ? <p className={css.hint}>{t("membersAgentNoChannel")}</p> : null}
            </label>
            <label className={css.dialogField}>
              <span className={css.dialogLabel}>{t("membersAgentChannelRole")}</span>
              <select
                className={dialogCss.select}
                aria-label={t("membersAgentChannelRole")}
                value={channelRole}
                onChange={(event) => { setChannelRole(event.target.value === "observer" ? "observer" : "worker") }}
                disabled={busy}
              >
                <option value="worker">{t("membersAgentChannelTask")}</option>
                <option value="observer">{t("membersAgentChannelObserve")}</option>
              </select>
            </label>
          </section>
          <section className={css.fold}>
            <button
              type="button"
              className={css.foldToggle}
              aria-expanded={advancedOpen}
              aria-controls="matter-agent-advanced"
              onClick={() => { setAdvancedOpen(value => !value) }}
            >
              <span className={advancedOpen ? `${css.foldChevron} ${css.foldChevronOpen}` : css.foldChevron} aria-hidden="true">▸</span>
              {t("membersAgentAdvanced")}
            </button>
            <div id="matter-agent-advanced" className={css.foldBody} hidden={!advancedOpen}>
              <label className={css.dialogField}>
                <span className={css.dialogLabel}>{t("membersAgentEmail")}</span>
                <input
                  className={dialogCss.input}
                  aria-label={t("membersAgentEmail")}
                  placeholder={t("membersAgentEmail")}
                  value={email}
                  onChange={(event) => { setEmail(event.target.value) }}
                  disabled={busy}
                />
              </label>
              <label className={css.dialogField}>
                <span className={css.dialogLabel}>{t("membersAgentRole")}</span>
                <select
                  className={dialogCss.select}
                  aria-label={t("membersAgentRole")}
                  value={role}
                  onChange={(event) => { setRole(event.target.value) }}
                  disabled={busy}
                >
                  {MEMBER_ROLES.filter(entry => allowOwner || entry !== "owner").map(entry => (
                    <option key={entry} value={entry}>{t(`membersRole_${entry}`)}</option>
                  ))}
                </select>
              </label>
            </div>
          </section>
          {error === undefined ? null : <p className={css.dialogError} role="alert">{error}</p>}
        </div>
      </form>
    </ModalShell>
  )
}
