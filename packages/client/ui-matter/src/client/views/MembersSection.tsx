/**
 * Members and personal tokens section of the Matter workspace.
 *
 * Members, pending invitations, role/account status and the caller's personal
 * tokens are managed through the `matterIdentity` Remote namespace; a source
 * without the identity methods (the sample source) shows a connection hint.
 *
 * @module @matter/ui-matter/client/views/MembersSection
 */

import { useCallback, useEffect, useState, type ReactNode } from "react"
import { MEMBER_ROLES } from "@matter/vocab"
import type {
  AgentChannelOptionDto,
  AgentRegistrationCodeDto,
  InviteCreatedDto,
  InviteDto,
  IssuedTokenDto,
  MemberChannelDto,
  MemberDto,
  PersonalTokenDto,
  CreateAgentRegistrationCodeRequest,
  RegisterAgentRequest,
  RegisteredAgentDto,
  RotatedTokenDto,
  WhoAmIDto,
  WorkspaceDto,
} from "@matter/identity-controller/types"
import type { MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import css from "./members.module.css"

/** Props of the members section. */
export interface MembersSectionProps {
  /** Work-item source that also carries the identity port. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
}

type LoadState =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | { readonly status: "error"; readonly message: string }
  | {
    readonly status: "ready"
    readonly members: readonly MemberDto[]
    readonly invites: readonly InviteDto[]
    readonly tokens: readonly PersonalTokenDto[]
    readonly me: WhoAmIDto | undefined
    readonly workspace: WorkspaceDto | undefined
    readonly channels: readonly AgentChannelOptionDto[]
    readonly memberChannels: readonly MemberChannelDto[]
  }

type Secret = { readonly kind: "invite" | "token" | "agent" | "registration"; readonly text: string }

/**
 * Generate a client-side request id for idempotent identity writes.
 * @returns a fresh request id.
 */
function requestId(): string {
  return `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Parse comma-separated token scopes.
 * @param value - raw input.
 * @returns trimmed non-empty scope values.
 */
function scopesOf(value: string): readonly string[] {
  return value.split(/[,\s]+/).map(part => part.trim()).filter(part => part !== "")
}

/**
 * Render the members and tokens management section.
 * @param props - source and dictionary.
 * @returns the section element.
 */
export function MembersSection({ source, t }: MembersSectionProps): ReactNode {
  const available = typeof source.listMembers === "function"
  const [load, setLoad] = useState<LoadState>({ status: available ? "loading" : "unavailable" })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [secret, setSecret] = useState<Secret | undefined>(undefined)
  const [inviteEmail, setInviteEmail] = useState("")
  const [inviteRole, setInviteRole] = useState("member")
  const [tokenName, setTokenName] = useState("")
  const [tokenScopes, setTokenScopes] = useState("")
  const [orgName, setOrgName] = useState("")
  const [orgDescription, setOrgDescription] = useState("")
  const [showAgentForm, setShowAgentForm] = useState(false)
  const [agentName, setAgentName] = useState("")
  const [agentEmail, setAgentEmail] = useState("")
  const [agentRole, setAgentRole] = useState("member")
  const [agentChannelId, setAgentChannelId] = useState("")
  const [agentChannelRole, setAgentChannelRole] = useState<"worker" | "observer">("worker")
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    if (!available) {
      setLoad({ status: "unavailable" })
      return
    }
    let alive = true
    setLoad({ status: "loading" })
    const listMembers = source.listMembers!
    const whoami = source.whoami
    const listInvites = source.listInvites
    const listOwnTokens = source.listOwnTokens
    const getWorkspace = source.getWorkspace
    const listAgentChannels = source.listAgentChannels
    const listMemberChannels = source.listMemberChannels
    Promise.all([
      listMembers(),
      whoami === undefined ? Promise.resolve(undefined) : whoami().catch(() => undefined),
      listInvites === undefined ? Promise.resolve([]) : listInvites().catch(() => []),
      listOwnTokens === undefined ? Promise.resolve([]) : listOwnTokens().catch(() => []),
      getWorkspace === undefined ? Promise.resolve(undefined) : getWorkspace().catch(() => undefined),
      listAgentChannels === undefined ? Promise.resolve([]) : listAgentChannels().catch(() => []),
      listMemberChannels === undefined ? Promise.resolve([]) : listMemberChannels().catch(() => []),
    ]).then(([members, me, invites, tokens, workspace, channels, memberChannels]) => {
      if (!alive) return
      setLoad({ status: "ready", members, invites, tokens, me, workspace, channels, memberChannels })
    }).catch((reason: unknown) => {
      if (!alive) return
      setLoad({ status: "error", message: reason instanceof Error ? reason.message : String(reason) })
    })
    return () => { alive = false }
  }, [available, source, refresh])

  useEffect(() => {
    if (load.status !== "ready") return
    setOrgName(load.workspace?.name ?? "")
    setOrgDescription(load.workspace?.description ?? "")
    const manageable = load.channels.filter(channel => channel.canManage)
    if (manageable.length > 0) {
      setAgentChannelId(current => current !== "" && manageable.some(channel => channel.channelId === current) ? current : (manageable[0]?.channelId ?? ""))
    }
  }, [load])

  const reload = useCallback((): void => {
    setRefresh(value => value + 1)
  }, [])

  const run = useCallback(async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      await action()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }, [])

  if (load.status === "unavailable") {
    return (
      <div className={css.empty} data-matter-empty="members">
        <h2 className={css.emptyTitle}>{t("membersUnavailableTitle")}</h2>
        <p className={css.emptyBody}>{t("membersUnavailableBody")}</p>
      </div>
    )
  }
  if (load.status === "loading") {
    return <div className={css.empty} data-members-loading="true">{t("membersLoading")}</div>
  }
  if (load.status === "error") {
    return (
      <div className={css.empty} data-members-error="true">
        <span>{t("membersLoadFailed")}</span>
        <span className={css.hint}>{load.message}</span>
        <button type="button" className={css.btn} onClick={reload}>{t("retry")}</button>
      </div>
    )
  }

  const { members, invites, tokens, me, workspace, channels, memberChannels } = load
  const canManage = me !== undefined && (me.role === "owner" || me.role === "admin")
  const selfId = me?.userId
  const manageableChannels = channels.filter(channel => channel.canManage)

  const submitOrganization = (): void => {
    const update = source.updateWorkspace
    if (update === undefined || orgName.trim() === "") return
    void run(async () => {
      await update({ name: orgName.trim(), description: orgDescription })
      reload()
    })
  }

  const submitAgent = (): void => {
    const register = source.registerAgent
    if (register === undefined || agentName.trim() === "" || agentChannelId === "") return
    void run(async () => {
      const request: RegisterAgentRequest = {
        requestId: requestId(),
        name: agentName.trim(),
        ...(agentEmail.trim() === "" ? {} : { email: agentEmail.trim() }),
        role: agentRole,
        channelId: agentChannelId,
        channelRole: agentChannelRole,
      }
      const result: RegisteredAgentDto = await register(request)
      setSecret({ kind: "agent", text: result.token.token })
      setAgentName("")
      setAgentEmail("")
      setAgentRole("member")
      setAgentChannelRole("worker")
      setShowAgentForm(false)
      reload()
    })
  }

  const createRegistrationCode = (): void => {
    const create = source.createAgentRegistrationCode
    if (create === undefined || agentChannelId === "") return
    void run(async () => {
      const request: CreateAgentRegistrationCodeRequest = {
        requestId: requestId(),
        channelId: agentChannelId,
        role: agentRole,
        channelRole: agentChannelRole,
      }
      const result: AgentRegistrationCodeDto = await create(request)
      setSecret({ kind: "registration", text: result.code })
    })
  }

  const submitInvite = (): void => {
    const invite = source.inviteMember
    if (invite === undefined || inviteEmail.trim() === "") return
    void run(async () => {
      const created: InviteCreatedDto = await invite({
        requestId: requestId(),
        email: inviteEmail.trim(),
        role: inviteRole,
      })
      setSecret({ kind: "invite", text: created.token })
      setInviteEmail("")
      reload()
    })
  }

  const submitToken = (): void => {
    const create = source.createOwnToken
    if (create === undefined || tokenName.trim() === "") return
    void run(async () => {
      const issued: IssuedTokenDto = await create({
        requestId: requestId(),
        name: tokenName.trim(),
        scopes: scopesOf(tokenScopes),
      })
      setSecret({ kind: "token", text: issued.token })
      setTokenName("")
      setTokenScopes("")
      reload()
    })
  }

  const rotateToken = (token: PersonalTokenDto): void => {
    const rotate = source.rotateOwnToken
    if (rotate === undefined) return
    void run(async () => {
      const rotated: RotatedTokenDto = await rotate({
        requestId: requestId(),
        tokenId: token.tokenId,
        name: `${token.name}-rotated`,
        scopes: token.scopes,
      })
      setSecret({ kind: "token", text: rotated.token })
      reload()
    })
  }

  const revokeToken = (token: PersonalTokenDto): void => {
    const revoke = source.revokeOwnToken
    if (revoke === undefined) return
    void run(async () => {
      await revoke(token.tokenId)
      reload()
    })
  }

  return (
    <div className={css.root} data-matter-section="members">
      {error === undefined
        ? null
        : <div className={css.error} role="alert">{t("membersActionFailed")}: {error}</div>}
      {secret === undefined
        ? null
        : (
          <div className={css.secret} data-member-secret={secret.kind}>
            <span>
              {secret.kind === "invite"
                ? t("membersInviteToken")
                : secret.kind === "agent"
                  ? t("membersAgentToken")
                  : secret.kind === "registration" ? t("membersRegistrationCode") : t("tokensSecret")}
            </span>
            <code className={css.secretCode}>{secret.text}</code>
          </div>
        )}

      {workspace === undefined
        ? null
        : (
          <section className={css.panel} aria-label={t("orgTitle")} data-org-settings={workspace.workspaceId}>
            <header className={css.head}>
              <h2 className={css.heading}>{t("orgTitle")}</h2>
              <span className={css.spacer} />
              <span className={css.hint} data-org-slug={workspace.slug}>{t("orgSlug")}: {workspace.slug}</span>
            </header>
            {canManage && source.updateWorkspace !== undefined
              ? (
                <div className={css.form}>
                  <input
                    className={css.input}
                    placeholder={t("orgName")}
                    aria-label={t("orgName")}
                    value={orgName}
                    onChange={(event) => { setOrgName(event.target.value) }}
                  />
                  <input
                    className={css.input}
                    placeholder={t("orgDescription")}
                    aria-label={t("orgDescription")}
                    value={orgDescription}
                    onChange={(event) => { setOrgDescription(event.target.value) }}
                  />
                  <button
                    type="button"
                    className={css.btn}
                    disabled={busy || orgName.trim() === ""}
                    onClick={submitOrganization}
                  >
                    {t("orgSave")}
                  </button>
                </div>
              )
              : (
                <div className={css.row}>
                  <div className={css.rowMain}>
                    <span className={css.rowTitle}>{workspace.name}</span>
                    <span className={css.hint}>{workspace.description === undefined || workspace.description === "" ? t("orgEmpty") : workspace.description}</span>
                  </div>
                </div>
              )}
          </section>
        )}

      <section className={css.panel} aria-label={t("membersTitle")}>
        <header className={css.head}>
          <h2 className={css.heading}>{t("membersTitle")}</h2>
          <span className={css.count}>{members.length}</span>
          <span className={css.spacer} />
          {canManage && source.registerAgent !== undefined
            ? (
              <button
                type="button"
                className={css.btn}
                disabled={busy}
                aria-expanded={showAgentForm}
                onClick={() => { setShowAgentForm(value => !value) }}
              >
                {t("membersAgentAdd")}
              </button>
            )
            : null}
          <button type="button" className={css.btn} disabled={busy} onClick={reload}>{t("membersRefresh")}</button>
        </header>
        {showAgentForm && canManage && source.registerAgent !== undefined
          ? (
            <div className={css.form} data-agent-form="">
              <input
                className={css.input}
                placeholder={t("membersAgentName")}
                aria-label={t("membersAgentName")}
                value={agentName}
                onChange={(event) => { setAgentName(event.target.value) }}
              />
              <input
                className={css.input}
                placeholder={t("membersAgentEmail")}
                aria-label={t("membersAgentEmail")}
                value={agentEmail}
                onChange={(event) => { setAgentEmail(event.target.value) }}
              />
              <select
                className={css.select}
                aria-label={t("membersAgentRole")}
                value={agentRole}
                onChange={(event) => { setAgentRole(event.target.value) }}
              >
                {MEMBER_ROLES.filter(role => me?.role === "owner" || role !== "owner").map(role => (
                  <option key={role} value={role}>{t(`membersRole_${role}`)}</option>
                ))}
              </select>
              <select
                className={css.select}
                aria-label={t("membersAgentChannel")}
                value={agentChannelId}
                onChange={(event) => { setAgentChannelId(event.target.value) }}
              >
                {manageableChannels.length === 0
                  ? <option value="">{t("membersAgentNoChannelShort")}</option>
                  : manageableChannels.map(channel => (
                    <option key={channel.channelId} value={channel.channelId}>{channel.name}</option>
                  ))}
              </select>
              <select
                className={css.select}
                aria-label={t("membersAgentChannelRole")}
                value={agentChannelRole}
                onChange={(event) => { setAgentChannelRole(event.target.value === "observer" ? "observer" : "worker") }}
              >
                <option value="worker">{t("membersAgentChannelRole_worker")}</option>
                <option value="observer">{t("membersAgentChannelRole_observer")}</option>
              </select>
              <button
                type="button"
                className={css.btn}
                disabled={busy || agentName.trim() === "" || agentChannelId === ""}
                onClick={submitAgent}
              >
                {t("membersAgentSubmit")}
              </button>
              {source.createAgentRegistrationCode !== undefined
                ? (
                  <button
                    type="button"
                    className={css.btn}
                    disabled={busy || agentChannelId === ""}
                    onClick={createRegistrationCode}
                  >
                    {t("membersAgentCreateCode")}
                  </button>
                )
                : null}
              <button type="button" className={css.btn} disabled={busy} onClick={() => { setShowAgentForm(false) }}>
                {t("commonCancel")}
              </button>
              {manageableChannels.length === 0
                ? <p className={css.hint}>{t("membersAgentNoChannel")}</p>
                : null}
            </div>
          )
          : null}
        <ul className={css.list} data-members-list="">
          {members.map(member => {
            const self = member.userId === selfId
            const protectedOwner = member.role === "owner" && me?.role !== "owner"
            const canEdit = canManage && !self && !protectedOwner && !busy
            return (
              <li key={member.userId} className={css.row} data-member-row={member.userId}>
                <div className={css.rowMain}>
                  <span className={css.rowTitle}>
                    {member.name} {member.kind === "agent" ? <span className={css.badge} data-agent-badge="true">{t("membersKindAgent")}</span> : null}
                  </span>
                  <span className={css.hint}>{member.email} · {member.userId}{member.status === "active" ? "" : ` · ${t("membersStatusDisabled")}`}</span>
                  {(() => {
                    const rows = memberChannels.filter(row => row.memberId === member.userId)
                    if (rows.length === 0) return null
                    const showWorker = member.kind === "agent" || rows.some(row => row.workerRegistered === true)
                    const online = rows.some(row => row.workerOnline === true)
                    return (
                      <span className={css.channels} data-member-channels={member.userId}>
                        {showWorker
                          ? (
                            <span className={css.badge} data-worker-status={online ? "online" : "offline"}>
                              {online ? t("membersWorkerOnline") : t("membersWorkerOffline")}
                            </span>
                          )
                          : null}
                        {rows.map(row => (
                          <span key={`${row.channelId}:${row.role}`} className={css.badge}>
                            #{row.channelName} · {t(`membersAgentChannelRole_${row.role}`)}
                          </span>
                        ))}
                      </span>
                    )
                  })()}
                </div>
                <select
                  className={css.select}
                  aria-label={t("membersChangeRole", { name: member.name })}
                  value={member.role}
                  disabled={!canEdit || source.setMemberRole === undefined}
                  onChange={(event) => {
                    const role = event.target.value
                    const setRole = source.setMemberRole
                    if (setRole === undefined) return
                    void run(async () => {
                      await setRole({ userId: member.userId, role })
                      reload()
                    })
                  }}
                >
                  {MEMBER_ROLES.map(role => (
                    <option key={role} value={role}>{t(`membersRole_${role}`)}</option>
                  ))}
                </select>
                <button
                  type="button"
                  className={`${css.btn} ${css.danger}`}
                  disabled={!canEdit || source.removeMember === undefined}
                  onClick={() => {
                    const remove = source.removeMember
                    if (remove === undefined) return
                    void run(async () => {
                      await remove(member.userId)
                      reload()
                    })
                  }}
                >
                  {t("membersRemove")}
                </button>
              </li>
            )
          })}
        </ul>
        {members.length === 0 ? <p className={css.hint}>{t("membersEmpty")}</p> : null}
      </section>

      <section className={css.panel} aria-label={t("membersInvites")}>
        <header className={css.head}>
          <h2 className={css.heading}>{t("membersInvites")}</h2>
          <span className={css.count}>{invites.length}</span>
        </header>
        {canManage && source.inviteMember !== undefined
          ? (
            <div className={css.form}>
              <input
                className={css.input}
                placeholder={t("membersInviteEmail")}
                aria-label={t("membersInviteEmail")}
                value={inviteEmail}
                onChange={(event) => { setInviteEmail(event.target.value) }}
              />
              <select
                className={css.select}
                aria-label={t("membersInviteRole")}
                value={inviteRole}
                onChange={(event) => { setInviteRole(event.target.value) }}
              >
                {MEMBER_ROLES.filter(role => me?.role === "owner" || role !== "owner").map(role => (
                  <option key={role} value={role}>{t(`membersRole_${role}`)}</option>
                ))}
              </select>
              <button type="button" className={css.btn} disabled={busy || inviteEmail.trim() === ""} onClick={submitInvite}>
                {t("membersInviteSubmit")}
              </button>
            </div>
          )
          : <p className={css.hint}>{canManage ? t("membersUnavailableBody") : t("membersReadOnly")}</p>}
        {invites.length === 0
          ? <p className={css.hint}>{t("membersInviteEmpty")}</p>
          : (
            <ul className={css.list}>
              {invites.map((invite) => (
                <li key={invite.inviteId} className={css.row} data-invite-row={invite.inviteId}>
                  <div className={css.rowMain}>
                    <span className={css.rowTitle}>{invite.email}</span>
                    <span className={css.hint}>
                      {t(`membersRole_${invite.role}`)} · {invite.acceptedAt === undefined ? t("membersInvitePending") : t("membersInviteAccepted")}
                    </span>
                  </div>
                  {invite.acceptedAt === undefined && canManage && source.revokeInvite !== undefined
                    ? (
                      <button
                        type="button"
                        className={`${css.btn} ${css.danger}`}
                        disabled={busy}
                        onClick={() => {
                          const revoke = source.revokeInvite
                          if (revoke === undefined) return
                          void run(async () => { await revoke(invite.inviteId); reload() })
                        }}
                      >
                        {t("membersInviteRevoke")}
                      </button>
                    )
                    : null}
                </li>
              ))}
            </ul>
          )}
      </section>

      <section className={css.panel} aria-label={t("tokensTitle")}>
        <header className={css.head}>
          <h2 className={css.heading}>{t("tokensTitle")}</h2>
          <span className={css.count}>{tokens.length}</span>
        </header>
        <p className={css.hint}>{t("tokensScopesHint")}</p>
        {source.createOwnToken !== undefined
          ? (
            <div className={css.form}>
              <input
                className={css.input}
                placeholder={t("tokensName")}
                aria-label={t("tokensName")}
                value={tokenName}
                onChange={(event) => { setTokenName(event.target.value) }}
              />
              <input
                className={css.input}
                placeholder={t("tokensScopes")}
                aria-label={t("tokensScopes")}
                value={tokenScopes}
                onChange={(event) => { setTokenScopes(event.target.value) }}
              />
              <button type="button" className={css.btn} disabled={busy || tokenName.trim() === ""} onClick={submitToken}>
                {t("tokensCreate")}
              </button>
            </div>
          )
          : <p className={css.hint}>{t("membersUnavailableBody")}</p>}
        {tokens.length === 0
          ? <p className={css.hint}>{t("tokensEmpty")}</p>
          : (
            <ul className={css.list} data-token-list="">
              {tokens.map(token => (
                <li key={token.tokenId} className={css.row} data-token-row={token.tokenId}>
                  <div className={css.rowMain}>
                    <span className={css.rowTitle}>{token.name}</span>
                    <span className={css.hint}>
                      {token.scopes.length === 0 ? t("tokensFullRole") : token.scopes.join(", ")}
                      {token.revokedAt === undefined ? "" : ` · ${t("tokensRevoked")}`}
                    </span>
                  </div>
                  {token.revokedAt === undefined && source.rotateOwnToken !== undefined
                    ? (
                      <button type="button" className={css.btn} disabled={busy} onClick={() => { rotateToken(token) }}>
                        {t("tokensRotate")}
                      </button>
                    )
                    : null}
                  {token.revokedAt === undefined && source.revokeOwnToken !== undefined
                    ? (
                      <button type="button" className={`${css.btn} ${css.danger}`} disabled={busy} onClick={() => { revokeToken(token) }}>
                        {t("tokensRevoke")}
                      </button>
                    )
                    : null}
                </li>
              ))}
            </ul>
          )}
      </section>
    </div>
  )
}
