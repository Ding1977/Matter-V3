/**
 * Four-step Add-Agent wizard: who it is (name, optional advanced email and
 * workspace role), where it works (channel and plain-language task/observe
 * role), how it joins (one-time registration code or direct registration), and
 * a completion page that shows the one-time credential with copy and expiry.
 * Wizard state stays inside the dialog so going back never loses input.
 *
 * @module @matter/ui-matter/client/views/members/AgentOnboardingDialog
 */

import { useState, type FormEvent, type ReactNode } from "react"
import { MEMBER_ROLES } from "@matter/vocab"
import type {
  AgentChannelOptionDto,
  RegisterAgentRequest,
  WhoAmIDto,
} from "@matter/identity-controller/types"
import type { MatterIssueSource } from "../../contract/index.ts"
import type { Translate } from "../../locale.ts"
import { copyText } from "../issue-actions.ts"
import { formatCalendarDate } from "./members-view-model.ts"
import { ModalShell } from "./MemberDialogs.tsx"
import { newMemberRequestId } from "./request-id.ts"
import dialogCss from "../form-dialog.module.css"
import css from "../members.module.css"

/** Props of the add-Agent wizard. */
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

type WizardStep = 1 | 2 | 3 | 4
type JoinMethod = "code" | "direct"
type AgentSecret = {
  readonly kind: "agent" | "registration"
  readonly text: string
  readonly expiresAt?: number
}

const STEP_TITLE_KEYS: Readonly<Record<WizardStep, string>> = {
  1: "membersAgentStepWho",
  2: "membersAgentStepWhere",
  3: "membersAgentStepHow",
  4: "membersAgentStepDone",
}

/**
 * Render the add-Agent wizard in a body portal.
 * @param props - source, channels and callbacks.
 * @returns the dialog element.
 */
export function AgentOnboardingDialog(props: AgentOnboardingDialogProps): ReactNode {
  const { source, t, me, channels, onRegistered, onClose } = props
  const manageable = channels.filter(channel => channel.canManage)
  const canCreateCode = source.createAgentRegistrationCode !== undefined
  const canRegister = source.registerAgent !== undefined
  const [step, setStep] = useState<WizardStep>(1)
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [role, setRole] = useState("member")
  const [channelId, setChannelId] = useState("")
  const [channelRole, setChannelRole] = useState<"worker" | "observer">("worker")
  const [method, setMethod] = useState<JoinMethod>(canCreateCode ? "code" : "direct")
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
    if (busy || channelId === "") return
    setBusy(true)
    setError(undefined)
    try {
      if (method === "code") {
        const create = source.createAgentRegistrationCode
        if (create === undefined) return
        const result = await create({
          requestId: newMemberRequestId(),
          channelId,
          role,
          channelRole,
        })
        setSecret({ kind: "registration", text: result.code, expiresAt: result.expiresAt })
        setStep(4)
        onRegistered()
      } else {
        const register = source.registerAgent
        if (register === undefined || name.trim() === "") return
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
        setStep(4)
        onRegistered()
      }
    } catch (reason: unknown) {
      fail(reason)
    } finally {
      setBusy(false)
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (step === 1) {
      if (name.trim() !== "") setStep(2)
      return
    }
    if (step === 2) {
      if (channelId !== "") setStep(3)
      return
    }
    if (step === 3) {
      void submit()
      return
    }
    onClose()
  }

  const currentStep = secret === undefined ? step : 4
  const canContinue = currentStep === 1
    ? name.trim() !== ""
    : currentStep === 2
      ? channelId !== ""
      : currentStep === 3
        ? busy || (method === "code" ? !canCreateCode : !canRegister || name.trim() === "")
          ? false
          : true
        : true
  const submitLabel = currentStep === 3
    ? method === "code" ? t("membersAgentCreateCode") : t("membersAgentSubmit")
    : currentStep === 4
      ? t("membersAgentDone")
      : t("membersAgentNext")

  return (
    <ModalShell
      headingId="matter-agent-title"
      title={t("membersAgentDialogTitle")}
      t={t}
      onClose={onClose}
      busy={busy}
      footer={(
        <div className={dialogCss.footer}>
          {currentStep > 1 && currentStep < 4
            ? (
              <button
                type="button"
                className={dialogCss.secondaryBtn}
                disabled={busy}
                onClick={() => { setError(undefined); setStep(step => (step > 1 ? (step - 1) as WizardStep : step)) }}
              >
                {t("membersAgentBack")}
              </button>
            )
            : null}
          {currentStep < 4 ? (
            <button type="button" className={dialogCss.secondaryBtn} onClick={onClose} disabled={busy}>
              {t("commonCancel")}
            </button>
          ) : null}
          <button
            type="submit"
            form="matter-agent-form"
            className={dialogCss.primaryBtn}
            disabled={busy || !canContinue}
          >
            {submitLabel}
          </button>
        </div>
      )}
    >
      <form id="matter-agent-form" className={dialogCss.form} onSubmit={onSubmit}>
        <div className={dialogCss.content} data-agent-form="" data-agent-step={currentStep}>
          <div className={css.wizardHead}>
            <span className={css.wizardStep}>{t("membersAgentStepCounter", { step: currentStep })}</span>
            <h3 className={css.sectionTitle}>{t(STEP_TITLE_KEYS[currentStep])}</h3>
          </div>

          {currentStep === 1
            ? (
              <>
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
              </>
            )
            : null}

          {currentStep === 2
            ? (
              <>
                <label className={css.dialogField}>
                  <span className={css.dialogLabel}>{t("membersAgentWhere")}</span>
                  <select
                    className={dialogCss.select}
                    aria-label={t("membersAgentChannel")}
                    value={channelId}
                    onChange={(event) => { setChannelId(event.target.value); setError(undefined) }}
                    disabled={busy}
                  >
                    <option value="">{t("membersAgentChannelSelect")}</option>
                    {manageable.map(channel => (
                      <option key={channel.channelId} value={channel.channelId}>{channel.name}</option>
                    ))}
                  </select>
                  {manageable.length === 0 ? <p className={css.hint}>{t("membersAgentNoChannel")}</p> : null}
                </label>
                <fieldset className={css.choiceGroup}>
                  <legend className={css.dialogLabel}>{t("membersAgentChannelRole")}</legend>
                  <label className={css.choice}>
                    <input
                      type="radio"
                      name="matter-agent-channel-role"
                      value="worker"
                      checked={channelRole === "worker"}
                      onChange={() => { setChannelRole("worker") }}
                      disabled={busy}
                    />
                    <span className={css.choiceText}>
                      <span className={css.choiceTitle}>{t("membersAgentChannelTask")}</span>
                    </span>
                  </label>
                  <label className={css.choice}>
                    <input
                      type="radio"
                      name="matter-agent-channel-role"
                      value="observer"
                      checked={channelRole === "observer"}
                      onChange={() => { setChannelRole("observer") }}
                      disabled={busy}
                    />
                    <span className={css.choiceText}>
                      <span className={css.choiceTitle}>{t("membersAgentChannelObserve")}</span>
                    </span>
                  </label>
                  <span className={css.hint}>{t("membersAgentChannelRoleHint")}</span>
                </fieldset>
              </>
            )
            : null}

          {currentStep === 3
            ? (
              <fieldset className={css.choiceGroup}>
                <legend className={css.dialogLabel}>{t("membersAgentHowTitle")}</legend>
                <label className={canCreateCode ? css.choice : `${css.choice} ${css.choiceDisabled}`}>
                  <input
                    type="radio"
                    name="matter-agent-method"
                    value="code"
                    checked={method === "code"}
                    onChange={() => { setMethod("code"); setError(undefined) }}
                    disabled={busy || !canCreateCode}
                  />
                  <span className={css.choiceText}>
                    <span className={css.choiceTitle}>
                      {t("membersAgentHowCode")}
                      <span className={css.badge}>{t("membersAgentHowRecommended")}</span>
                    </span>
                    <span className={css.hint}>
                      {canCreateCode ? t("membersAgentHowCodeDesc") : t("membersAgentNoCodePort")}
                    </span>
                  </span>
                </label>
                <label className={canRegister ? css.choice : `${css.choice} ${css.choiceDisabled}`}>
                  <input
                    type="radio"
                    name="matter-agent-method"
                    value="direct"
                    checked={method === "direct"}
                    onChange={() => { setMethod("direct"); setError(undefined) }}
                    disabled={busy || !canRegister}
                  />
                  <span className={css.choiceText}>
                    <span className={css.choiceTitle}>{t("membersAgentHowDirect")}</span>
                    <span className={css.hint}>
                      {canRegister ? t("membersAgentHowDirectDesc") : t("membersAgentNoDirectPort")}
                    </span>
                  </span>
                </label>
              </fieldset>
            )
            : null}

          {secret === undefined
            ? null
            : (
              <>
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
                {secret.expiresAt === undefined
                  ? null
                  : <p className={css.hint}>{t("membersAgentExpiresAt", { at: formatCalendarDate(secret.expiresAt) })}</p>}
                {secret.kind === "registration" ? <p className={css.hint}>{t("membersAgentSuccessCodeExpires")}</p> : null}
              </>
            )}

          {error === undefined ? null : <p className={css.dialogError} role="alert">{error}</p>}
        </div>
      </form>
    </ModalShell>
  )
}
