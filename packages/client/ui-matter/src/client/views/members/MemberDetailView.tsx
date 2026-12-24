/**
 * Full-page member detail shown inside the members section: overview,
 * permissions and role, channel access and Worker runtime, and a collapsed
 * developer/advanced block. Reuses the same pure permission helpers as the
 * row menu so both surfaces agree on what the caller may do.
 *
 * @module @matter/ui-matter/client/views/members/MemberDetailView
 */

import { useEffect, useState, type ReactNode } from "react"
import type { MemberChannelDto, MemberDto, WhoAmIDto } from "@matter/identity-controller/types"
import { PersonAvatar } from "../../components/Capsule.tsx"
import type { Translate } from "../../locale.ts"
import { ChevronLeftIcon } from "../icons.tsx"
import {
  accessRoleKey,
  canChangeMemberRole,
  canRemoveMember,
  channelBadgeRoleKey,
  channelsOf,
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
  /** Dictionary lookup. */
  readonly t: Translate
  /** Caller identity. */
  readonly me: WhoAmIDto | undefined
  /** All visible member-channel rows. */
  readonly memberChannels: readonly MemberChannelDto[]
  /** False when the source rejected `listMemberChannels` (narrow credentials). */
  readonly channelsVisible: boolean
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
export function MemberDetailView(props: MemberDetailViewProps): ReactNode {
  const {
    memberId, member, t, me, memberChannels, channelsVisible,
    hasSetRolePort, hasRemovePort, onBack, allowEscape, onChangeRole, onRemove,
  } = props
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const advancedId = `member-detail-advanced-${memberId}`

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

  const self = isSelf(me, member)
  const agent = memberCategory(member) === "agent"
  const rows = channelsOf(member.userId, memberChannels)
  const online = workerOnlineOf(rows)
  const showWorker = showsWorker(member, rows)
  const firstRow = rows[0]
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
    <div className={css.detail} data-member-detail={member.userId} data-member-detail-state="ready">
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
              <span className={css.metaValue} data-member-detail-email={member.userId}>{visibleEmail(me, member)}</span>
            </div>
            <div className={css.metaRow}>
              <span className={css.metaLabel}>{t("membersDetailStatus")}</span>
              <span className={css.metaValue}>
                {member.status === "active" ? t("membersDetailStatusActive") : t("membersStatusDisabled")}
              </span>
            </div>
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
                      {firstRow?.workerRuntime === undefined
                        ? null
                        : (
                          <span className={css.channelHint}>
                            {t("membersRuntime")}: {" "}
                            <span data-member-detail-runtime={firstRow.workerRuntime}>{firstRow.workerRuntime}</span>
                          </span>
                        )}
                      {firstRow?.workerLastHeartbeatAt === undefined
                        ? null
                        : (
                          <span className={css.channelHint}>
                            {t("membersLastHeartbeat")}: {" "}
                            <span>{formatRelativeTime(firstRow.workerLastHeartbeatAt, Date.now(), t)}</span>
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
              <span className={css.metaValue}>{visibleEmail(me, member)}</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
