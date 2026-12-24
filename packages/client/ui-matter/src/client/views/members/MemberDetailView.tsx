/**
 * Full-page member detail shown inside the members section: overview,
 * permissions and role, channel access and Worker runtime, and a collapsed
 * developer/advanced block. Reuses the same pure permission helpers as the
 * row menu so both surfaces agree on what the caller may do.
 *
 * @module @matter/ui-matter/client/views/members/MemberDetailView
 */

import { useEffect, useState, type ReactNode } from "react"
import type {
  MemberChannelDto,
  MemberDirectoryEntryDto,
  MemberDto,
  MemberProfileDto,
  WhoAmIDto,
} from "@matter/identity-controller/types"
import { PersonAvatar } from "../../components/Capsule.tsx"
import type { Translate } from "../../locale.ts"
import { ChevronLeftIcon } from "../icons.tsx"
import {
  accessRoleKey,
  activityEventKey,
  canChangeMemberRole,
  canRemoveMember,
  channelBadgeRoleKey,
  channelsOf,
  formatCalendarDate,
  formatRelativeTime,
  isProtectedOwner,
  isSelf,
  memberCategory,
  roleHintKey,
  scopeAllows,
  showsWorker,
  visibleEmail,
  workspacePermissions,
  workerOnlineOf,
} from "./members-view-model.ts"
import css from "../members.module.css"

/** Props of the member detail view. */
export interface MemberDetailViewProps {
  /** Member id opened from the list. */
  readonly memberId: string
  /** Member record, or undefined when it disappeared. */
  readonly member: MemberDto | undefined
  /** Aggregated directory entry for this member, when the source provides one. */
  readonly entry?: MemberDirectoryEntryDto
  /** All directory members, used to resolve activity actor names. */
  readonly members: readonly MemberDto[]
  /** Dictionary lookup. */
  readonly t: Translate
  /** Caller identity. */
  readonly me: WhoAmIDto | undefined
  /** All visible member-channel rows. */
  readonly memberChannels: readonly MemberChannelDto[]
  /** False when the source rejected `listMemberChannels` (narrow credentials). */
  readonly channelsVisible: boolean
  /** Optional detail profile port. */
  readonly getMemberProfile?: (userId: string) => Promise<MemberProfileDto>
  /** Directory reload counter; a change refetches the detail profile. */
  readonly profileVersion?: number | string
  /** Whether `setMemberRole` is available on the source. */
  readonly hasSetRolePort: boolean
  /** Whether `removeMember` is available on the source. */
  readonly hasRemovePort: boolean
  /** Return to the directory. */
  readonly onBack: () => void
  /** Escape returns when no dialog is open above the detail. */
  readonly allowEscape: boolean
  /** Open the change-role dialog. */
  readonly onChangeRole: (member: MemberDto) => void
  /** Open the remove confirmation dialog. */
  readonly onRemove: (member: MemberDto) => void
}

/**
 * Render one member's full-page detail.
 * @param props - member, caller, channel rows and action callbacks.
 * @returns the detail element.
 */
type ProfileState =
  | { readonly status: "unavailable" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly profile: MemberProfileDto }

export function MemberDetailView(props: MemberDetailViewProps): ReactNode {
  const {
    memberId, member, entry, members, t, me, memberChannels, channelsVisible,
    getMemberProfile, profileVersion, hasSetRolePort, hasRemovePort, onBack, allowEscape, onChangeRole, onRemove,
  } = props
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [profileState, setProfileState] = useState<ProfileState>(() =>
    getMemberProfile === undefined ? { status: "unavailable" } : { status: "loading" })
  const advancedId = `member-detail-advanced-${memberId}`

  useEffect(() => {
    if (getMemberProfile === undefined) {
      setProfileState({ status: "unavailable" })
      return
    }
    let alive = true
    setProfileState({ status: "loading" })
    getMemberProfile(memberId).then(
      (profile) => { if (alive) setProfileState({ status: "ready", profile }) },
      (reason: unknown) => {
        if (alive) setProfileState({ status: "error", message: reason instanceof Error ? reason.message : String(reason) })
      },
    )
    return () => { alive = false }
  }, [getMemberProfile, memberId, profileVersion])

  useEffect(() => {
    if (!allowEscape) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault()
        onBack()
      }
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [allowEscape, onBack])

  if (member === undefined) {
    return (
      <div className={css.detail} data-member-detail={memberId} data-member-detail-state="error">
        <div className={css.detailTop}>
          <button type="button" className={css.backButton} data-member-detail-back="" aria-label={t("membersDetailBack")} onClick={onBack}>
            <ChevronLeftIcon />
            {t("membersDetailBack")}
          </button>
        </div>
        <div className={css.detailCard} role="alert">
          <p className={css.dialogNotice}>{t("membersDetailNotFound")}</p>
        </div>
      </div>
    )
  }

  if (profileState.status === "loading") {
    return (
      <div className={css.detail} data-member-detail={member.userId} data-member-detail-state="loading" data-member-profile-state="loading">
        <div className={css.detailTop}>
          <button type="button" className={css.backButton} data-member-detail-back="" aria-label={t("membersDetailBack")} onClick={onBack}>
            <ChevronLeftIcon />
            {t("membersDetailBack")}
          </button>
          <span className={css.breadcrumb}>{t("membersDetailBreadcrumb", { name: member.name })}</span>
        </div>
        <div className={css.detailCard}>
          <p className={css.hint}>{t("membersDetailProfileLoading")}</p>
        </div>
      </div>
    )
  }

  if (profileState.status === "error") {
    return (
      <div className={css.detail} data-member-detail={member.userId} data-member-detail-state="error" data-member-profile-state="error">
        <div className={css.detailTop}>
          <button type="button" className={css.backButton} data-member-detail-back="" aria-label={t("membersDetailBack")} onClick={onBack}>
            <ChevronLeftIcon />
            {t("membersDetailBack")}
          </button>
          <span className={css.breadcrumb}>{t("membersDetailBreadcrumb", { name: member.name })}</span>
        </div>
        <div className={css.detailCard} role="alert">
          <p className={css.dialogNotice}>{t("membersDetailProfileFailed")}</p>
          <p className={css.hint}>{profileState.message}</p>
        </div>
      </div>
    )
  }

  const profile = profileState.status === "ready" ? profileState.profile : undefined
  const self = profile?.isSelf ?? entry?.isSelf ?? isSelf(me, member)
  const agent = memberCategory(member) === "agent"
  const allChannels = profile?.channels ?? entry?.channels ?? memberChannels
  const rows = channelsOf(member.userId, allChannels)
  const joinedAt = profile?.joinedAt ?? entry?.joinedAt
  const lastActiveAt = profile?.lastActiveAt ?? entry?.lastActiveAt
  const worker = profile?.worker ?? entry?.worker
  const online = worker?.online ?? workerOnlineOf(rows)
  const showWorker = worker?.registered === true || showsWorker(member, rows)
  const firstRow = rows[0]
  const runtime = firstRow?.workerRuntime ?? worker?.runtime
  const heartbeatAt = firstRow?.workerLastHeartbeatAt ?? worker?.lastHeartbeatAt
  const emailDisplay = profile !== undefined
    ? (profile.email ?? profile.emailMasked)
    : entry !== undefined
      ? entry.member.email
      : visibleEmail(me, member)
  const activity = profile?.activity ?? []
  const actorName = (actorId: string): string => members.find(row => row.userId === actorId)?.name ?? actorId
  const permissions = workspacePermissions(me)
  const roleAllowed = canChangeMemberRole(me, member) && hasSetRolePort
  const removeAllowed = canRemoveMember(me, member) && hasRemovePort
  const roleBlockedHint = !permissions.isAdmin
    ? t("membersReadOnly")
    : self
      ? t("membersRoleSelfHint")
      : isProtectedOwner(me, member)
        ? t("membersRoleProtectedOwner")
        : !scopeAllows(me, "member.setRole")
          ? t("membersRoleForbidden")
          : hasSetRolePort ? undefined : t("membersRoleNoPort")
  const removeBlockedHint = !permissions.isAdmin
    ? t("membersReadOnly")
    : self
      ? t("membersRemoveSelfHint")
      : isProtectedOwner(me, member)
        ? t("membersRoleProtectedOwner")
        : !scopeAllows(me, "member.remove")
          ? t("membersRoleForbidden")
          : hasRemovePort ? undefined : t("membersRemoveNoPort")

  return (
    <div className={css.detail} data-member-detail={member.userId} data-member-detail-state="ready" data-member-profile-state={profileState.status}>
      <div className={css.detailTop}>
        <button type="button" className={css.backButton} data-member-detail-back="" aria-label={t("membersDetailBack")} onClick={onBack}>
          <ChevronLeftIcon />
          {t("membersDetailBack")}
        </button>
        <span className={css.breadcrumb}>{t("membersDetailBreadcrumb", { name: member.name })}</span>
      </div>
      <div className={css.detailStack}>
        <section className={css.detailCard} data-member-detail-section="overview" aria-label={t("membersDetailSection_overview")}>
          <div className={css.overview}>
            <span className={css.overviewAvatar}>
              <PersonAvatar name={member.name} decorative />
            </span>
            <div className={css.overviewMain}>
              <div className={css.overviewName}>
                <span>{member.name}</span>
                {agent ? <span className={css.badge} data-agent-badge="true">{t("membersKindAgent")}</span> : null}
                <span className={css.roleCapsule}>
                  {t(`membersRole_${member.role}`)}{self ? ` · ${t("membersSelf")}` : ""}
                </span>
              </div>
              <span className={css.overviewSub}>{t(roleHintKey(member.role))}</span>
            </div>
          </div>
          <div className={css.metaGrid}>
            <div className={css.metaRow}>
              <span className={css.metaLabel}>{t("membersDetailEmail")}</span>
              {profile !== undefined && profile.email === undefined
                ? <span className={css.metaValue} data-member-detail-email-masked={member.userId}>{profile.emailMasked}</span>
                : <span className={css.metaValue} data-member-detail-email={member.userId}>{emailDisplay}</span>}
            </div>
            <div className={css.metaRow}>
              <span className={css.metaLabel}>{t("membersDetailStatus")}</span>
              <span className={css.metaValue}>
                {member.status === "active" ? t("membersDetailStatusActive") : t("membersStatusDisabled")}
              </span>
            </div>
            {joinedAt === undefined
              ? null
              : (
                <div className={css.metaRow}>
                  <span className={css.metaLabel}>{t("membersJoinedAt")}</span>
                  <span className={css.metaValue} data-member-detail-joined-at={member.userId}>
                    {formatCalendarDate(joinedAt)}
                  </span>
                </div>
              )}
            {lastActiveAt === undefined
              ? null
              : (
                <div className={css.metaRow}>
                  <span className={css.metaLabel}>{t("membersLastActive")}</span>
                  <span
                    className={css.metaValue}
                    data-member-detail-last-active={member.userId}
                    title={new Date(lastActiveAt).toISOString()}
                  >
                    {formatRelativeTime(lastActiveAt, Date.now(), t)}
                  </span>
                </div>
              )}
          </div>
        </section>

        <section className={css.detailCard} data-member-detail-section="permissions" aria-label={t("membersDetailSection_permissions")}>
          <h3 className={css.sectionTitle}>{t("membersDetailSection_permissions")}</h3>
          <div className={css.metaRow}>
            <span className={css.metaLabel}>{t("membersDetailRole")}</span>
            <span className={css.metaValue}>
              {t(`membersRole_${member.role}`)} · {t(roleHintKey(member.role))}
            </span>
          </div>
          <div className={css.detailActions}>
            <button
              type="button"
              className={roleAllowed ? css.primaryBtn : css.btn}
              data-member-detail-change-role=""
              disabled={!roleAllowed}
              title={roleAllowed ? undefined : roleBlockedHint}
              onClick={() => { onChangeRole(member) }}
            >
              {t("membersDetailChangeRole")}
            </button>
            {roleAllowed || roleBlockedHint === undefined ? null : <span className={css.hint}>{roleBlockedHint}</span>}
            {hasRemovePort
              ? (
                <button
                  type="button"
                  className={`${css.btn} ${css.danger}`}
                  data-member-detail-remove=""
                  disabled={!removeAllowed}
                  title={removeAllowed ? undefined : removeBlockedHint}
                  onClick={() => { onRemove(member) }}
                >
                  {t("membersRemove")}
                </button>
              )
              : null}
          </div>
        </section>

        <section className={css.detailCard} data-member-detail-section="access" aria-label={t("membersDetailSection_access")}>
          <h3 className={css.sectionTitle}>{t("membersDetailSection_access")}</h3>
          {channelsVisible
            ? (
              <>
                {showWorker
                  ? (
                    <div className={css.channelItem}>
                      <span className={css.workerBadge} data-worker-status={online ? "online" : "offline"}>
                        <span className={css.statusDot} data-online={online ? "true" : "false"} aria-hidden="true" />
                        {online ? t("membersWorkerOnline") : t("membersWorkerOffline")}
                      </span>
                      {runtime === undefined
                        ? null
                        : (
                          <span className={css.channelHint}>
                            {t("membersRuntime")}: {" "}
                            <span data-member-detail-runtime={runtime}>{runtime}</span>
                          </span>
                        )}
                      {heartbeatAt === undefined
                        ? null
                        : (
                          <span className={css.channelHint}>
                            {t("membersLastHeartbeat")}: {" "}
                            <span>{formatRelativeTime(heartbeatAt, Date.now(), t)}</span>
                          </span>
                        )}
                    </div>
                  )
                  : null}
                {rows.length === 0
                  ? <p className={css.hint}>{t("membersNoChannels")}</p>
                  : (
                    <ul className={css.channelList} data-member-detail-channels={member.userId}>
                      {rows.map(row => (
                        <li key={`${row.channelId}:${row.role}`} className={css.channelItem}>
                          <span className={css.channelName}>#{row.channelName}</span>
                          <span className={css.badge}>{t(accessRoleKey(row.role))}</span>
                          <span className={css.channelHint}>{t(channelBadgeRoleKey(row.role))}</span>
                        </li>
                      ))}
                    </ul>
                  )}
              </>
            )
            : <p className={css.hint} data-member-detail-channels-hidden="true">{t("membersChannelsHidden")}</p>}
        </section>

        <section className={css.detailCard} data-member-detail-section="activity" aria-label={t("membersDetailSection_activity")}>
          <h3 className={css.sectionTitle}>{t("membersDetailSection_activity")}</h3>
          {activity.length === 0
            ? <p className={css.hint} data-member-activity-empty="true">{t("membersNoActivity")}</p>
            : (
              <ul className={css.activityList} data-member-activity-list="">
                {activity.map(item => (
                  <li key={item.seq} className={css.activityRow} data-member-activity-item={item.seq}>
                    <span className={css.activityText}>
                      <span className={css.activityActor}>{actorName(item.actorId)}</span>{" "}
                      {t(activityEventKey(item.event))}
                    </span>
                    <span className={css.activityTime} title={new Date(item.at).toISOString()}>
                      {formatRelativeTime(item.at, Date.now(), t)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
        </section>

        <section className={css.detailCard} data-member-detail-section="advanced" aria-label={t("membersDetailSection_advanced")}>
          <button
            type="button"
            className={css.foldToggle}
            data-member-detail-advanced-toggle=""
            aria-expanded={advancedOpen}
            aria-controls={advancedId}
            onClick={() => { setAdvancedOpen(value => !value) }}
          >
            <span className={advancedOpen ? `${css.foldChevron} ${css.foldChevronOpen}` : css.foldChevron} aria-hidden="true">▸</span>
            {t("membersDetailAdvancedToggle")}
          </button>
          <div id={advancedId} className={css.advancedBody} hidden={!advancedOpen}>
            <p className={css.hint}>{t("membersDetailAdvancedHint")}</p>
            <div className={css.metaRow}>
              <span className={css.metaLabel}>{t("membersDetailUserId")}</span>
              <span className={css.metaValue} data-member-detail-user-id={member.userId}>{member.userId}</span>
            </div>
            <div className={css.metaRow}>
              <span className={css.metaLabel}>{t("membersDetailEmail")}</span>
              {profile !== undefined && profile.email === undefined
                ? <span className={css.metaValue} data-member-detail-email-masked={member.userId}>{profile.emailMasked}</span>
                : <span className={css.metaValue}>{emailDisplay}</span>}
            </div>
            {profile?.tokenCount === undefined
              ? null
              : (
                <div className={css.metaRow}>
                  <span className={css.metaLabel}>{t("membersDetailTokenCount")}</span>
                  <span className={css.metaValue} data-member-detail-token-count={member.userId}>{profile.tokenCount}</span>
                </div>
              )}
            {profile?.sessionCount === undefined
              ? null
              : (
                <div className={css.metaRow}>
                  <span className={css.metaLabel}>{t("membersDetailSessionCount")}</span>
                  <span className={css.metaValue} data-member-detail-session-count={member.userId}>{profile.sessionCount}</span>
                </div>
              )}
            {profile?.externalIdentities === undefined
              ? null
              : (
                <div className={css.metaRow}>
                  <span className={css.metaLabel}>{t("membersDetailExternalIdentities")}</span>
                  <span className={css.metaValue} data-member-detail-external-identities={member.userId}>
                    {profile.externalIdentities.length === 0
                      ? t("membersDetailExternalIdentitiesNone")
                      : profile.externalIdentities
                        .map(item => `${item.provider}:${item.externalId}${item.login === undefined ? "" : ` (${item.login})`}`)
                        .join(", ")}
                  </span>
                </div>
              )}
          </div>
        </section>
      </div>
    </div>
  )
}
