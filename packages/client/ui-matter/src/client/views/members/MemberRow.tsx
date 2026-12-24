/**
 * Unified directory row: avatar, name, role capsule / Agent badge, channel and
 * Worker chips, one-line summary and the "…" action menu. Clicking anywhere on
 * the row except the menu opens the member detail page. Bot rows share the
 * skeleton with a Bot badge.
 *
 * @module @matter/ui-matter/client/views/members/MemberRow
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import type { MemberChannelDto, MemberDto, MemberWorkerDto, WhoAmIDto } from "@matter/identity-controller/types"
import { PersonAvatar } from "../../components/Capsule.tsx"
import type { Translate } from "../../locale.ts"
import {
  accessRoleKey,
  channelBadgeRoleKey,
  channelsOf,
  formatRelativeTime,
  isSelf,
  memberCategory,
  roleHintKey,
  showsWorker,
  workerOnlineOf,
  type MemberBotSummary,
} from "./members-view-model.ts"
import css from "../members.module.css"

/** Props of one member directory row. */
export interface MemberRowProps {
  /** Workspace member. */
  readonly member: MemberDto
  /** Caller identity. */
  readonly me: WhoAmIDto | undefined
  /** Dictionary lookup. */
  readonly t: Translate
  /** Channel participation rows of this member. */
  readonly channels: readonly MemberChannelDto[]
  /** Membership creation instant from the aggregated directory. */
  readonly joinedAt?: number
  /** Newest activity instant from the aggregated directory. */
  readonly lastActiveAt?: number
  /** Worker presence summary from the aggregated directory. */
  readonly worker?: MemberWorkerDto
  /** Open the full-page detail for this member. */
  readonly onOpen: (member: MemberDto) => void
  /** Whether the change-role action is offered for this member. */
  readonly canChangeRole: boolean
  /** Whether the remove action is offered for this member. */
  readonly canRemove: boolean
  /** Whether the account status action is offered for this member. */
  readonly canChangeStatus?: boolean
  /** Change-role request (undefined when the port is unavailable). */
  readonly onChangeRole?: (member: MemberDto) => void
  /** Remove request (undefined when the port is unavailable). */
  readonly onRemove?: (member: MemberDto) => void
  /** Status change request (undefined when the port is unavailable). */
  readonly onChangeStatus?: (member: MemberDto) => void
}

/**
 * Render one member directory row.
 * @param props - member, caller, channel rows and action callbacks.
 * @returns the list item element.
 */
export function MemberRow(props: MemberRowProps): ReactNode {
  const { member, me, t, channels, lastActiveAt, worker, onOpen, canChangeRole, canRemove, canChangeStatus = false, onChangeRole, onRemove, onChangeStatus } = props
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const agent = memberCategory(member) === "agent"
  const self = isSelf(me, member)
  const online = worker?.online ?? workerOnlineOf(channels)
  const showWorker = worker?.registered === true || showsWorker(member, channels)
  const firstChannel = channels[0]

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (menuRef.current?.contains(target) === true) return
      setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setMenuOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [menuOpen])

  const summary = agent
    ? firstChannel === undefined
      ? t("membersAgentSummaryNoChannel")
      : firstChannel.workerRuntime === undefined
        ? t("membersAgentSummaryNoRuntime", { channel: firstChannel.channelName, role: t(accessRoleKey(firstChannel.role)) })
        : t("membersAgentSummary", { channel: firstChannel.channelName, role: t(accessRoleKey(firstChannel.role)), runtime: firstChannel.workerRuntime })
    : t("membersRoleSummary", { role: t(`membersRole_${member.role}`), hint: t(roleHintKey(member.role)) })

  return (
    <li
      className={css.memberRow}
      data-member-row={member.userId}
      onClick={(event) => {
        const target = event.target
        if (target instanceof Element && target.closest("[data-member-menu-root]") !== null) return
        onOpen(member)
      }}
    >
      <button type="button" className={css.rowButton}>
        <span className={css.avatarWrap}>
          <PersonAvatar name={member.name} decorative />
          {agent ? <span className={css.agentCorner} aria-hidden="true">A</span> : null}
        </span>
        <span className={css.rowMain}>
          <span className={css.rowTop}>
            <span className={css.memberName} title={member.name}>{member.name}</span>
            {agent ? <span className={css.badge} data-agent-badge="true">{t("membersKindAgent")}</span> : null}
            <span className={self ? `${css.roleCapsule} ${css.roleCapsuleSelf}` : css.roleCapsule}>
              {t(`membersRole_${member.role}`)}{self ? ` · ${t("membersSelf")}` : ""}
            </span>
            {member.status === "active" ? null : <span className={css.badge}>{t("membersStatusDisabled")}</span>}
          </span>
          <span className={css.rowSub}>
            <span className={css.rowSummary}>{summary}</span>
            {lastActiveAt === undefined
              ? null
              : (
                <span
                  className={css.rowActive}
                  data-member-last-active={member.userId}
                  title={new Date(lastActiveAt).toISOString()}
                >
                  {formatRelativeTime(lastActiveAt, Date.now(), t)}
                </span>
              )}
            {channels.length === 0
              ? null
              : (
                <span className={css.channels} data-member-channels={member.userId}>
                  {showWorker
                    ? (
                      <span className={css.workerBadge} data-worker-status={online ? "online" : "offline"}>
                        <span className={css.statusDot} data-online={online ? "true" : "false"} aria-hidden="true" />
                        {online ? t("membersWorkerOnline") : t("membersWorkerOffline")}
                      </span>
                    )
                    : null}
                  {channels.map(row => (
                    <span key={`${row.channelId}:${row.role}`} className={css.badge}>
                      #{row.channelName} · {t(channelBadgeRoleKey(row.role))}
                    </span>
                  ))}
                </span>
              )}
          </span>
        </span>
      </button>
      <div ref={menuRef} className={css.menuWrap} data-member-menu-root="">
        <button
          type="button"
          className={css.menuTrigger}
          data-member-menu={member.userId}
          aria-label={t("membersMenuLabel", { name: member.name })}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            event.stopPropagation()
            setMenuOpen(value => !value)
          }}
        >
          ⋯
        </button>
        {menuOpen
          ? (
            <div className={css.menu} role="menu" data-member-menu-list="">
              <button
                type="button"
                role="menuitem"
                className={css.menuItem}
                onClick={(event) => {
                  event.stopPropagation()
                  setMenuOpen(false)
                  onOpen(member)
                }}
              >
                {t("membersMenuDetail")}
              </button>
              {canChangeRole && onChangeRole !== undefined
                ? (
                  <button
                    type="button"
                    role="menuitem"
                    className={css.menuItem}
                    onClick={(event) => {
                      event.stopPropagation()
                      setMenuOpen(false)
                      onChangeRole(member)
                    }}
                  >
                    {t("membersMenuChangeRole")}
                  </button>
                )
                : null}
              {canChangeStatus && onChangeStatus !== undefined
                ? (
                  <button
                    type="button"
                    role="menuitem"
                    className={member.status === "disabled" ? css.menuItem : `${css.menuItem} ${css.menuItemDanger}`}
                    onClick={(event) => {
                      event.stopPropagation()
                      setMenuOpen(false)
                      onChangeStatus(member)
                    }}
                  >
                    {member.status === "active" ? t("membersMenuDisable") : t("membersMenuEnable")}
                  </button>
                )
                : null}
              {canRemove && onRemove !== undefined
                ? (
                  <button
                    type="button"
                    role="menuitem"
                    className={`${css.menuItem} ${css.menuItemDanger}`}
                    onClick={(event) => {
                      event.stopPropagation()
                      setMenuOpen(false)
                      onRemove(member)
                    }}
                  >
                    {t("membersRemove")}
                  </button>
                )
                : null}
            </div>
          )
          : null}
      </div>
    </li>
  )
}

/** Props of one Bot projection row. */
export interface BotRowProps {
  /** Read-only Bot summary. */
  readonly bot: MemberBotSummary
  /** Dictionary lookup. */
  readonly t: Translate
}

/**
 * Render one read-only Bot row (only when the source projects `listBots`).
 * @param props - Bot summary and dictionary.
 * @returns the list item element.
 */
export function BotRow(props: BotRowProps): ReactNode {
  const { bot, t } = props
  return (
    <li className={css.memberRow} data-bot-row={bot.id}>
      <span className={css.rowButton}>
        <span className={css.avatarWrap}>
          <PersonAvatar name={bot.name} decorative />
        </span>
        <span className={css.rowMain}>
          <span className={css.rowTop}>
            <span className={css.memberName} title={bot.name}>{bot.name}</span>
            <span className={css.badge} data-bot-badge="true">{t("membersCategory_bot")}</span>
          </span>
          {bot.purpose === undefined
            ? null
            : (
              <span className={css.rowSub}>
                <span className={css.rowSummary}>{bot.purpose}</span>
              </span>
            )}
        </span>
      </span>
    </li>
  )
}
