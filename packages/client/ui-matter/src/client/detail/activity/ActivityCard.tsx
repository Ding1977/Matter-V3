/**
 * Shared activity card shell and small actor/time/tag pieces. Pure props only:
 * avatar (20px slot), name or actor-leading sentence, time, tag, quiet and
 * grows variants. No store, RPC or host state is read.
 *
 * @module @matter/ui-matter/client/detail/activity/ActivityCard
 */

import type { ReactNode } from "react"
import type { Translate } from "../../locale.ts"
import { PersonAvatar } from "../../components/Capsule.tsx"
import { formatActivityRelativeTime, formatActivityTime } from "../activity-events.ts"
import type { ActivityActorView, ActivityEntryKind, ActivityViewEntry } from "./activity-view-model.ts"
import css from "./activity.module.css"

/** Card kinds that render a real card surface (worker-start is a rail line). */
export type ActivityCardKind = Exclude<ActivityEntryKind, "worker-start">

/** Optional interaction callbacks injected into activity cards; P1 passes none. */
export interface ActivityCardActions {
  onToggleAsk?(id: string): void
  onRetrySend?(id: string): void
  onToggleWait?(id: string): void
  onReply?(id: string): void
}

/** Props every built-in activity card renderer receives. */
export interface ActivityCardProps {
  readonly entry: ActivityViewEntry
  readonly t: Translate
  /** Current epoch milliseconds, refreshed while the timeline is mounted. */
  readonly now?: number
  readonly actions?: ActivityCardActions
}

/** Props for the visual card shell shared by every card kind. */
export interface ActivityCardShellProps {
  readonly card: ActivityCardKind
  readonly itemId: string
  /** 20px avatar slot: an actor avatar or a Kind glyph. */
  readonly avatar?: ReactNode
  /** Actor name for name-headed cards. */
  readonly name?: string
  /** Whole actor-leading sentence replacing the name on event cards. */
  readonly heading?: ReactNode
  /** Activity instant in epoch milliseconds. */
  readonly at?: number
  readonly now: number
  readonly t: Translate
  /** Tag beside the name, for example Needs you. */
  readonly tag?: ReactNode
  /** Answered asks and worker finishes use the quieter surface. */
  readonly quiet?: boolean
  /** Reserved open-out animation modifier for future wait/answer cards. */
  readonly grows?: boolean
  /** Extra `data-*` anchors placed on the outer card element. */
  readonly extraData?: Readonly<Record<string, string>>
  readonly children?: ReactNode
}

function isoTime(at: number | undefined): string | undefined {
  if (at === undefined || !Number.isFinite(at)) return undefined
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

/**
 * Standard activity timestamp: relative text, exact local time in `title` and
 * UTC instant in `dateTime`.
 * @param props - instant, current clock, dictionary and optional class.
 * @returns one `<time>` element.
 */
export function ActivityTime(props: {
  readonly at: number | undefined
  readonly now: number
  readonly t: Translate
  readonly className?: string
}): ReactNode {
  const { at, now, t, className } = props
  const value = at ?? Number.NaN
  return (
    <time className={className ?? css.time} dateTime={isoTime(at)} title={formatActivityTime(value)}>
      {formatActivityRelativeTime(value, now, t)}
    </time>
  )
}

/**
 * 20px actor avatar: person initials for people, a local glyph for agents and
 * systems. Agent and Orca avatars are decorative next to the actor label.
 * @param props - actor view.
 * @returns avatar element.
 */
export function ActivityActorAvatar({ actor }: { readonly actor: ActivityActorView }): ReactNode {
  if (actor.avatarKind === "agent" || actor.avatarKind === "bot") {
    return (
      <span className={css.avatarAgent} data-avatar-kind={actor.avatarKind} aria-hidden="true" title={actor.agent ?? actor.label}>
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 9h14v9H5zM12 5v4M4 13h1M19 13h1M9 13.5h.01M15 13.5h.01" />
        </svg>
      </span>
    )
  }
  if (actor.avatarKind === "system") {
    return <span className={css.avatarSystem} data-avatar-kind="system" aria-hidden="true">••</span>
  }
  if (actor.avatarKind === "orca") {
    return (
      <span className={css.avatarOrca} data-avatar-kind="orca" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 8a4 4 0 100 8 4 4 0 000-8zM12 3v2M12 19v2M3 12h2M19 12h2" />
        </svg>
      </span>
    )
  }
  return <PersonAvatar name={actor.label} decorative />
}

/**
 * Needs you tag shared by ask and waiting-answer comment cards.
 * @param props - dictionary.
 * @returns capsule with a warning dot.
 */
export function ActivityNeedsYouTag({ t }: { readonly t: Translate }): ReactNode {
  return (
    <span className={css.needsYou} data-activity-tag="needs-you">
      <span className={css.needsYouDot} aria-hidden="true" />
      {t("activityNeedsYou")}
    </span>
  )
}

/**
 * Opaque card frame over the activity rail with an optional header.
 * @param props - avatar, name or heading, time, tag, quiet/grows flags and body.
 * @returns outer card slot element.
 */
export function ActivityCard(props: ActivityCardShellProps): ReactNode {
  const {
    card, itemId, avatar, name, heading, at, now, t, tag,
    quiet = false, grows = false, extraData, children,
  } = props
  const hasHeader = Boolean(avatar || name || heading || tag)
  const hasBody = children !== undefined && children !== null
  const head = hasHeader
    ? (
      <div className={css.cardHead} data-with-body={hasBody && !grows ? "true" : undefined}>
        {heading !== undefined
          ? (
            <div className={css.actorRow}>
              {avatar}
              <div className={css.heading}>{heading}</div>
            </div>
          )
          : (
            <div className={css.nameRow}>
              {avatar}
              <div className={css.nameGroup}>
                <b className={css.name} title={name}>{name}</b>
                {tag}
              </div>
            </div>
          )}
        <ActivityTime at={at} now={now} t={t} />
      </div>
    )
    : null
  return (
    <div className={css.card} data-activity-card={card} data-activity-item={itemId} {...extraData}>
      <div className={css.cardInner} data-quiet={quiet ? "true" : undefined} data-grows={grows ? "true" : undefined}>
        {head}
        {hasHeader
          ? children
          : (
            <div className={css.noHeader}>
              <div className={css.noHeaderBody}>{children}</div>
              <ActivityTime at={at} now={now} t={t} />
            </div>
          )}
      </div>
    </div>
  )
}
