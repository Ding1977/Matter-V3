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
import type { BotSummaryDto } from "../../contract/index.ts"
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
          {agent ? <span className={css.agentCorner} aria-hidden="true">{t("membersAgentCorner")}</span> : null}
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
  readonly bot: BotSummaryDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Open the read-only Bot detail. */
  readonly onOpen?: (bot: BotSummaryDto) => void
  /** Open the Bot settings summary or host settings surface. */
  readonly onOpenSettings?: (bot: BotSummaryDto) => void
}

/**
 * Render one read-only Bot row (only when the source projects `listBots`).
 * @param props - Bot summary, dictionary and detail callbacks.
 * @returns the list item element.
 */
export function BotRow(props: BotRowProps): ReactNode {
  const { bot, t, onOpen, onOpenSettings } = props
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const statusText = bot.paused === true
    ? t("membersBotPaused")
    : bot.paused === false
      ? t("membersBotRunning")
      : bot.status
  const summaryParts = [bot.purpose, bot.agent, bot.model].filter((part): part is string => part !== undefined && part !== "")
  const openDetail = (): void => { onOpen?.(bot) }
  const openSettings = (): void => { (onOpenSettings ?? onOpen)?.(bot) }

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

  return (
    <li
      className={css.memberRow}
      data-bot-row={bot.id}
      onClick={(event) => {
        const target = event.target
        if (target instanceof Element && target.closest("[data-bot-menu-root]") !== null) return
        openDetail()
      }}
    >
      <button type="button" className={css.rowButton} onClick={openDetail}>
        <span
          className={css.avatarWrap}
          {...(bot.avatarColor === undefined ? {} : { "data-bot-avatar-color": bot.avatarColor })}
        >
          <PersonAvatar name={bot.name} decorative />
        </span>
        <span className={css.rowMain}>
          <span className={css.rowTop}>
            <span className={css.memberName} title={bot.name}>{bot.name}</span>
            <span className={css.badge} data-bot-badge="true">{t("membersCategory_bot")}</span>
            {statusText === undefined
              ? null
              : (
                <span
                  className={css.badge}
                  data-bot-status={bot.paused === true ? "paused" : bot.paused === false ? "running" : "unknown"}
                >
                  {statusText}
                </span>
              )}
          </span>
          {summaryParts.length === 0
            ? null
            : (
              <span className={css.rowSub}>
                <span className={css.rowSummary} title={summaryParts.join(" · ")}>
                  {summaryParts.join(" · ")}
                </span>
                {bot.lastActiveAt === undefined
                  ? null
                  : (
                    <span
                      className={css.rowActive}
                      data-bot-last-active={bot.id}
                      title={new Date(bot.lastActiveAt).toISOString()}
                    >
                      {formatRelativeTime(bot.lastActiveAt, Date.now(), t)}
                    </span>
                  )}
              </span>
            )}
        </span>
      </button>
      <div ref={menuRef} className={css.menuWrap} data-bot-menu-root="">
        <button
          type="button"
          className={css.menuTrigger}
          data-bot-menu={bot.id}
          aria-label={t("membersMenuLabel", { name: bot.name })}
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
            <div className={css.menu} role="menu" data-bot-menu-list="">
              <button
                type="button"
                role="menuitem"
                className={css.menuItem}
                data-bot-menu-item="detail"
                onClick={(event) => {
                  event.stopPropagation()
                  setMenuOpen(false)
                  openDetail()
                }}
              >
                {t("membersMenuDetail")}
              </button>
              <button
                type="button"
                role="menuitem"
                className={css.menuItem}
                data-bot-menu-item="settings"
                onClick={(event) => {
                  event.stopPropagation()
                  setMenuOpen(false)
                  openSettings()
                }}
              >
                {t("membersBotMenuSettings")}
              </button>
            </div>
          )
          : null}
      </div>
    </li>
  )
}
