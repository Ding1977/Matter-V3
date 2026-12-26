/**
 * Members page of the Matter workspace, rebuilt as a user-facing team page:
 * organization bar with edit dialog, segmented category filter + search,
 * unified member rows with a "…" action menu, full-page member detail, add
 * menu (invite member / add Agent), collapsible pending invitations and a
 * developer fold holding the caller's personal tokens.
 *
 * @module @matter/ui-matter/client/views/MembersSection
 */

import { useCallback, useEffect, useState, type ReactNode } from "react"
import type {
  AgentChannelOptionDto,
  AgentRegistrationCodeDto,
  InviteDto,
  MemberChannelDto,
  MemberDirectoryDto,
  MemberDirectoryEntryDto,
  MemberDto,
  MemberProfileDto,
  PersonalTokenDto,
  WhoAmIDto,
  WorkspaceDto,
} from "@matter/identity-controller/types"
import type { BotSummaryDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { AgentOnboardingDialog } from "./members/AgentOnboardingDialog.tsx"
import { BotDetailView } from "./members/BotDetailView.tsx"
import { DeveloperSection } from "./members/DeveloperSection.tsx"
import {
  AgentCredentialDialog,
  InviteDialog,
  OrgEditDialog,
  RemoveConfirmDialog,
  RoleDialog,
  StatusConfirmDialog,
} from "./members/MemberDialogs.tsx"
import { BotRow, MemberRow } from "./members/MemberRow.tsx"
import { MemberDetailView } from "./members/MemberDetailView.tsx"
import { MembersToolbar } from "./members/MembersToolbar.tsx"
import {
  canChangeMemberRole,
  canChangeMemberStatus,
  canRemoveMember,
  channelsOf,
  directoryCounts,
  isSelf,
  matchesBotQuery,
  matchesMemberQuery,
  memberCategory,
  showFullMemberEmail,
  sortBots,
  sortMembers,
  workspacePermissions,
  type MembersFilter,
} from "./members/members-view-model.ts"
import { newMemberRequestId } from "./members/request-id.ts"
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
    readonly channelsVisible: boolean
    readonly bots: readonly BotSummaryDto[] | undefined
    readonly directory: MemberDirectoryDto | undefined
  }

type DialogState =
  | { readonly kind: "org" }
  | { readonly kind: "invite" }
  | { readonly kind: "agent" }
  | { readonly kind: "role"; readonly member: MemberDto }
  | { readonly kind: "remove"; readonly member: MemberDto }
  | { readonly kind: "status"; readonly member: MemberDto; readonly status: "active" | "disabled" }
  | { readonly kind: "resend"; readonly code: AgentRegistrationCodeDto }
  | undefined

/**
 * Render the members page.
 * @param props - source and dictionary.
 * @returns the section element.
 */
export function MembersSection({ source, t }: MembersSectionProps): ReactNode {
  const available = typeof source.listMembers === "function" || typeof source.listMemberDirectory === "function"
  const [load, setLoad] = useState<LoadState>({ status: available ? "loading" : "unavailable" })
  const [refresh, setRefresh] = useState(0)
  const [filter, setFilter] = useState<MembersFilter>("all")
  const [query, setQuery] = useState("")
  const [selectedMemberId, setSelectedMemberId] = useState<string | undefined>(undefined)
  const [selectedBotId, setSelectedBotId] = useState<string | undefined>(undefined)
  const [dialog, setDialog] = useState<DialogState>(undefined)
  const [invitesOpen, setInvitesOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (!available) {
      setLoad({ status: "unavailable" })
      return
    }
    let alive = true
    setLoad(current => (current.status === "ready" ? current : { status: "loading" }))
    const listMemberDirectory = source.listMemberDirectory
    const listMembers = source.listMembers
    const whoami = source.whoami
    const listInvites = source.listInvites
    const listOwnTokens = source.listOwnTokens
    const getWorkspace = source.getWorkspace
    const listAgentChannels = source.listAgentChannels
    const listMemberChannels = source.listMemberChannels
    const listBots = source.listBots
    const directoryPromise: Promise<MemberDirectoryDto | undefined> = listMemberDirectory === undefined
      ? Promise.resolve(undefined)
      : listMemberDirectory().then(directory => directory as MemberDirectoryDto | undefined).catch(() => undefined)
    const membersPromise = directoryPromise.then(async (directory) => {
      if (directory !== undefined) {
        return {
          directory,
          members: directory.entries.map(entry => entry.member),
          memberChannels: directory.entries.flatMap(entry => entry.channels),
          channelsVisible: directory.channelsVisible,
        }
      }
      if (listMembers === undefined) throw new Error("matterIdentity/listMembers Remote method is unavailable")
      const channelsPromise: Promise<{ readonly visible: boolean; readonly rows: readonly MemberChannelDto[] }> = listMemberChannels === undefined
        ? Promise.resolve({ visible: false, rows: [] })
        : listMemberChannels().then(rows => ({ visible: true, rows })).catch(() => ({ visible: false, rows: [] }))
      const [members, channelInfo] = await Promise.all([listMembers(), channelsPromise])
      return {
        directory: undefined,
        members,
        memberChannels: channelInfo.rows,
        channelsVisible: channelInfo.visible,
      }
    })
    const botsPromise: Promise<readonly BotSummaryDto[] | undefined> = listBots === undefined
      ? Promise.resolve(undefined)
      : listBots().then(rows => rows).catch(() => undefined)
    Promise.all([
      membersPromise,
      whoami === undefined ? Promise.resolve(undefined) : whoami().catch(() => undefined),
      listInvites === undefined ? Promise.resolve([]) : listInvites().catch(() => []),
      listOwnTokens === undefined ? Promise.resolve([]) : listOwnTokens().catch(() => []),
      getWorkspace === undefined ? Promise.resolve(undefined) : getWorkspace().catch(() => undefined),
      listAgentChannels === undefined ? Promise.resolve([]) : listAgentChannels().catch(() => []),
      botsPromise,
    ]).then(([memberInfo, me, invites, tokens, workspace, channels, bots]) => {
      if (!alive) return
      setLoad({
        status: "ready",
        members: memberInfo.members,
        invites,
        tokens,
        me,
        workspace,
        channels,
        memberChannels: memberInfo.memberChannels,
        channelsVisible: memberInfo.channelsVisible,
        bots,
        directory: memberInfo.directory,
      })
    }).catch((reason: unknown) => {
      if (!alive) return
      setLoad({ status: "error", message: reason instanceof Error ? reason.message : String(reason) })
    })
    return () => { alive = false }
  }, [available, source, refresh])

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset" || change.kind === "member") setRefresh(value => value + 1)
    })
  }, [source])

  const reload = useCallback((): void => {
    setRefresh(value => value + 1)
  }, [])

  const run = useCallback(async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      await action()
    } catch (reason: unknown) {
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

  const { members, invites, tokens, me, workspace, channels, memberChannels, channelsVisible, bots, directory } = load
  const entryOf = (userId: string): MemberDirectoryEntryDto | undefined =>
    directory?.entries.find(entry => entry.member.userId === userId)
  const permissions = workspacePermissions(me)
  const canEditOrg = permissions.canEditOrg && source.updateWorkspace !== undefined
  const canInvite = permissions.canInvite && source.inviteMember !== undefined
  const canAddAgent = permissions.canAddAgent && source.registerAgent !== undefined
  const selfId = me?.userId
  const counts = directoryCounts(members, bots)
  const sortedMembers = sortMembers(members, {
    ...(selfId === undefined ? {} : { selfId }),
    memberChannels,
  })
  const sortedBots = bots === undefined ? [] : sortBots(bots)
  const visibleMembers = sortedMembers.filter((member) => {
    const category = memberCategory(member)
    if (filter !== "all" && filter !== "bot" && category !== filter) return false
    if (filter === "bot") return false
    const entry = entryOf(member.userId)
    return matchesMemberQuery({
      member,
      channels: channelsOf(member.userId, memberChannels),
      query,
      t,
      emailVisible: entry === undefined ? showFullMemberEmail(me, member) : entry.emailRedacted !== true,
    })
  })
  const visibleBots = filter === "human" || filter === "agent" || bots === undefined
    ? []
    : sortedBots.filter(bot => matchesBotQuery(bot, query, t))
  const noMatches = visibleMembers.length === 0 && visibleBots.length === 0
  const searching = query.trim() !== ""
  const selectedMember = selectedMemberId === undefined ? undefined : members.find(member => member.userId === selectedMemberId)
  const selectedBot = selectedBotId === undefined ? undefined : bots?.find(bot => bot.id === selectedBotId)
  const detailSelf = selectedMember === undefined
    ? false
    : entryOf(selectedMember.userId)?.isSelf ?? isSelf(me, selectedMember)
  const clearFilters = (): void => { setFilter("all"); setQuery("") }
  const emptyText = searching
    ? t("membersSearchEmpty")
    : filter === "agent"
      ? t("membersEmptyAgent")
      : filter === "bot"
        ? t("membersEmptyBot")
        : filter === "human" ? t("membersEmptyHuman") : t("membersEmpty")

  const openMember = (member: MemberDto): void => { setSelectedBotId(undefined); setSelectedMemberId(member.userId) }
  const openBot = (bot: BotSummaryDto): void => { setSelectedMemberId(undefined); setSelectedBotId(bot.id) }
  const openBotSettings = (bot: BotSummaryDto): void => {
    if (source.openBotSettings !== undefined) source.openBotSettings(bot.id)
    else openBot(bot)
  }
  const closeDetail = (): void => { setSelectedMemberId(undefined); setSelectedBotId(undefined) }
  const closeDialog = (): void => { setDialog(undefined) }

  const saveOrg = async (name: string, description: string): Promise<void> => {
    const update = source.updateWorkspace
    if (update === undefined) throw new Error(t("membersNoPort"))
    await update({ name, description })
    setDialog(undefined)
    reload()
  }

  const confirmRole = async (role: string): Promise<void> => {
    if (dialog?.kind !== "role") return
    const setRole = source.setMemberRole
    if (setRole === undefined) throw new Error(t("membersRoleNoPort"))
    await setRole({ userId: dialog.member.userId, role })
    reload()
  }

  const confirmRemove = async (): Promise<void> => {
    if (dialog?.kind !== "remove") return
    const remove = source.removeMember
    if (remove === undefined) throw new Error(t("membersRemoveNoPort"))
    const targetId = dialog.member.userId
    await remove(targetId)
    if (selectedMemberId === targetId) setSelectedMemberId(undefined)
    reload()
  }

  const confirmStatus = async (): Promise<void> => {
    if (dialog?.kind !== "status") return
    const setStatus = source.setAccountStatus
    if (setStatus === undefined) throw new Error(t("membersStatusNoPort"))
    await setStatus({ userId: dialog.member.userId, status: dialog.status })
    reload()
  }

  const requestStatus = (member: MemberDto): void => {
    if (source.setAccountStatus === undefined) return
    setDialog({
      kind: "status",
      member,
      status: member.status === "active" ? "disabled" : "active",
    })
  }

  const resendCredentials = (member: MemberDto, channelId: string, channelRole: "worker" | "observer"): void => {
    const create = source.createAgentRegistrationCode
    if (create === undefined) return
    void run(async () => {
      const code = await create({
        requestId: newMemberRequestId(),
        channelId,
        role: member.role,
        channelRole,
      })
      setDialog({ kind: "resend", code })
    })
  }

  const revokeInvite = (inviteId: string): void => {
    const revoke = source.revokeInvite
    if (revoke === undefined) return
    void run(async () => {
      await revoke(inviteId)
      reload()
    })
  }

  return (
    <div className={css.root} data-matter-section="members">
      {error === undefined
        ? null
        : <div className={css.error} role="alert">{t("membersActionFailed")}: {error}</div>}
      {selectedMemberId === undefined && selectedBotId === undefined
        ? (
          <>
            {workspace === undefined
              ? null
              : (
                <section className={css.orgBar} data-org-settings={workspace.workspaceId} aria-label={t("orgTitle")}>
                  <div className={css.orgMain}>
                    <span className={css.orgName}>{workspace.name}</span>
                    <span className={css.orgDesc}>
                      {workspace.description === undefined || workspace.description === "" ? t("orgEmpty") : workspace.description}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={css.btn}
                    data-org-edit=""
                    disabled={!canEditOrg}
                    title={canEditOrg ? undefined : t("membersOrgReadOnly")}
                    onClick={() => { setDialog({ kind: "org" }) }}
                  >
                    {t("membersOrgEdit")}
                  </button>
                </section>
              )}
            <MembersToolbar
              t={t}
              filter={filter}
              counts={counts}
              showBots={bots !== undefined}
              query={query}
              onFilterChange={setFilter}
              onQueryChange={setQuery}
              canInvite={canInvite}
              canAddAgent={canAddAgent}
              onInvite={() => { setDialog({ kind: "invite" }) }}
              onAddAgent={() => { setDialog({ kind: "agent" }) }}
            />
            {noMatches
              ? (
                <div className={css.empty} data-members-empty="true">
                  <p className={css.emptyBody}>{emptyText}</p>
                  {searching || filter !== "all"
                    ? <button type="button" className={css.btn} onClick={clearFilters}>{t("membersClearFilter")}</button>
                    : null}
                </div>
              )
              : (
                <ul className={css.memberList} data-members-list="">
                  {visibleMembers.map((member) => {
                    const entry = entryOf(member.userId)
                    return (
                      <MemberRow
                        key={member.userId}
                        member={member}
                        me={me}
                        t={t}
                        channels={channelsOf(member.userId, memberChannels)}
                        joinedAt={entry?.joinedAt}
                        lastActiveAt={entry?.lastActiveAt}
                        worker={entry?.worker}
                        onOpen={openMember}
                        canChangeRole={canChangeMemberRole(me, member) && source.setMemberRole !== undefined}
                        canRemove={canRemoveMember(me, member) && source.removeMember !== undefined}
                        canChangeStatus={canChangeMemberStatus(me, member) && source.setAccountStatus !== undefined}
                        onChangeRole={(target) => { setDialog({ kind: "role", member: target }) }}
                        onRemove={(target) => { setDialog({ kind: "remove", member: target }) }}
                        onChangeStatus={requestStatus}
                      />
                    )
                  })}
                  {visibleBots.map(bot => (
                    <BotRow
                      key={bot.id}
                      bot={bot}
                      t={t}
                      onOpen={openBot}
                      onOpenSettings={openBotSettings}
                    />
                  ))}
                </ul>
              )}
            {bots === undefined
              ? null
              : (
                <div className={css.botHint} data-bot-create-hint="">
                  <span className={css.hint}>{t("membersBotCreateHint")}</span>
                  <button
                    type="button"
                    className={css.btn}
                    data-bot-create-entry=""
                    onClick={() => { source.openBotCreate?.() }}
                  >
                    {t("membersBotCreateAction")}
                  </button>
                </div>
              )}
            <section className={css.fold} data-members-invites="" aria-label={t("membersInvites")}>
              <button
                type="button"
                className={css.foldToggle}
                aria-expanded={invitesOpen}
                aria-controls="members-invites-panel"
                onClick={() => { setInvitesOpen(value => !value) }}
              >
                <span className={invitesOpen ? `${css.foldChevron} ${css.foldChevronOpen}` : css.foldChevron} aria-hidden="true">▸</span>
                {t("membersInvitesPendingGroup", { count: invites.length })}
              </button>
              <div id="members-invites-panel" className={css.foldBody} hidden={!invitesOpen}>
                {invites.length === 0
                  ? <p className={css.hint}>{t("membersInviteEmpty")}</p>
                  : (
                    <ul className={css.inviteList}>
                      {invites.map(invite => (
                        <li key={invite.inviteId} className={css.inviteRow} data-invite-row={invite.inviteId}>
                          <div className={css.inviteMain}>
                            <span className={css.inviteEmail}>{invite.email}</span>
                            <span className={css.hint}>
                              {t(`membersRole_${invite.role}`)} · {invite.acceptedAt === undefined ? t("membersInvitePending") : t("membersInviteAccepted")}
                            </span>
                          </div>
                          {invite.acceptedAt === undefined && canInvite && source.revokeInvite !== undefined
                            ? (
                              <button
                                type="button"
                                className={`${css.btn} ${css.danger}`}
                                disabled={busy}
                                onClick={() => { revokeInvite(invite.inviteId) }}
                              >
                                {t("membersInviteRevoke")}
                              </button>
                            )
                            : null}
                        </li>
                      ))}
                    </ul>
                  )}
              </div>
            </section>
            <DeveloperSection t={t} source={source} tokens={tokens} onChanged={reload} />
          </>
        )
        : selectedBotId !== undefined
          ? (
            <BotDetailView
              botId={selectedBotId}
              summary={selectedBot}
              t={t}
              getBot={source.getBot}
              detailVersion={refresh}
              onOpenSettings={source.openBotSettings}
              onBack={closeDetail}
              allowEscape={dialog === undefined}
            />
          )
          : (
            <MemberDetailView
              memberId={selectedMemberId!}
              member={selectedMember}
              entry={entryOf(selectedMemberId!)}
              members={members}
              t={t}
              me={me}
              memberChannels={memberChannels}
              channelsVisible={channelsVisible}
              getMemberProfile={source.getMemberProfile}
              profileVersion={refresh}
              hasSetRolePort={source.setMemberRole !== undefined}
              hasRemovePort={source.removeMember !== undefined}
              hasStatusPort={source.setAccountStatus !== undefined}
              hasResendPort={source.createAgentRegistrationCode !== undefined}
              listTokens={detailSelf ? source.listOwnTokens : source.listUserTokens}
              listSessions={detailSelf ? source.listOwnSessions : source.listUserSessions}
              listExternalIdentities={detailSelf ? source.listOwnExternalIdentities : source.listUserExternalIdentities}
              onBack={() => { setSelectedMemberId(undefined) }}
              allowEscape={dialog === undefined}
              onChangeRole={(member) => { setDialog({ kind: "role", member }) }}
              onRemove={(member) => { setDialog({ kind: "remove", member }) }}
              onChangeStatus={requestStatus}
              onResendCredentials={resendCredentials}
            />
          )}

      {dialog?.kind === "org" && workspace !== undefined
        ? <OrgEditDialog workspace={workspace} t={t} onSave={saveOrg} onClose={closeDialog} />
        : null}
      {dialog?.kind === "invite"
        ? <InviteDialog source={source} t={t} me={me} onInvited={reload} onClose={closeDialog} />
        : null}
      {dialog?.kind === "agent"
        ? <AgentOnboardingDialog source={source} t={t} me={me} channels={channels} onRegistered={reload} onClose={closeDialog} />
        : null}
      {dialog?.kind === "role"
        ? <RoleDialog member={dialog.member} t={t} me={me} onConfirm={confirmRole} onClose={closeDialog} />
        : null}
      {dialog?.kind === "remove"
        ? <RemoveConfirmDialog member={dialog.member} t={t} onConfirm={confirmRemove} onClose={closeDialog} />
        : null}
      {dialog?.kind === "status"
        ? <StatusConfirmDialog member={dialog.member} status={dialog.status} t={t} onConfirm={confirmStatus} onClose={closeDialog} />
        : null}
      {dialog?.kind === "resend"
        ? <AgentCredentialDialog code={dialog.code} t={t} onClose={closeDialog} />
        : null}
    </div>
  )
}
