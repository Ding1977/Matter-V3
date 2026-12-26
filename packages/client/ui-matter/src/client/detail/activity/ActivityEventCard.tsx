/**
 * Event activity card: an actor-leading sentence in the header, change pills
 * and detail in the body. System/Orca-owned events (reserved for the Orca
 * projection) stay a muted single rail line with no card surface.
 *
 * @module @matter/ui-matter/client/detail/activity/ActivityEventCard
 */

import type { ReactNode } from "react"
import type { Translate } from "../../locale.ts"
import { PriorityIcon, StatusIcon } from "../../views/icons.tsx"
import type { ActivityChangeView } from "../activity-events.ts"
import { ActivityActorAvatar, ActivityCard, ActivityNeedsYouTag, ActivityTime, type ActivityCardProps } from "./ActivityCard.tsx"
import type { ActivityViewEntry } from "./activity-view-model.ts"
import css from "./activity.module.css"

function ChangeValue({ change, t }: { readonly change: ActivityChangeView; readonly t: Translate }): ReactNode {
  if (change.kind === "status" && change.rawTo !== undefined) {
    return (
      <span className={css.statusChange} data-activity-status={change.rawTo}>
        <StatusIcon status={change.rawTo} />
        <span>{change.to}</span>
      </span>
    )
  }
  if (change.kind === "priority" && change.rawTo !== undefined) {
    return (
      <span className={css.priorityChange} data-activity-priority={change.rawTo}>
        <PriorityIcon priority={change.rawTo} />
        <span>{change.to}</span>
      </span>
    )
  }
  return <span className={css.changeValue}>{change.to ?? t("noValue")}</span>
}

/**
 * Change capsules for one event: status and priority keep their canonical icon
 * and `data-activity-status` / `data-activity-priority` anchors.
 * @param props - changes and dictionary.
 * @returns wrapping capsule row.
 */
export function ActivityChangePills(props: {
  readonly changes: readonly ActivityChangeView[]
  readonly t: Translate
}): ReactNode {
  const { changes, t } = props
  return (
    <div className={css.changes}>
      {changes.map((change, index) => (
        <span className={css.change} key={`${change.label}:${String(index)}`}>
          <span className={css.changeLabel}>{change.label}</span>
          {change.from === undefined ? null : (
            <>
              <span className={css.changeFrom}>{change.from}</span>
              <span className={css.changeArrow} aria-hidden="true">→</span>
            </>
          )}
          <ChangeValue change={change} t={t} />
        </span>
      ))}
    </div>
  )
}

function EventHeading({ entry }: { readonly entry: ActivityViewEntry }): ReactNode {
  const actorLabel = entry.actor.label
  const sentence = entry.heading ?? actorLabel
  const rest = sentence.startsWith(`${actorLabel} `)
    ? sentence.slice(actorLabel.length + 1)
    : sentence === actorLabel ? "" : sentence
  return (
    <>
      <b className={css.eventActor}>{actorLabel}</b>
      {rest === "" ? null : <> {rest}</>}
    </>
  )
}

function eventExtraData(entry: ActivityViewEntry): Readonly<Record<string, string>> {
  const extra: Record<string, string> = {
    "data-activity-icon": entry.iconKey ?? "generic",
    "data-activity-tone": entry.tone ?? "neutral",
  }
  if (entry.eventType !== undefined) extra["data-activity-event"] = entry.eventType
  if (entry.source !== undefined) extra["data-activity-source"] = entry.source
  return extra
}

function SystemEventLine(props: ActivityCardProps & { readonly now: number }): ReactNode {
  const { entry, t, now } = props
  return (
    <div
      className={css.systemRow}
      data-activity-item={entry.itemId}
      data-activity-kind={entry.kind}
      {...eventExtraData(entry)}
    >
      <span className={css.systemIcon} aria-hidden="true">
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 8a4 4 0 100 8 4 4 0 000-8z" />
        </svg>
      </span>
      <div className={css.systemText}>
        <EventHeading entry={entry} />
        {entry.body === undefined ? null : <span> · {entry.body}</span>}
      </div>
      <ActivityTime at={entry.at} now={now} t={t} />
    </div>
  )
}

/**
 * Render one event activity entry as an Orca-style card, or as the reserved
 * muted rail line for system/Orca events.
 * @param props - view entry, dictionary, current clock and optional actions.
 * @returns event card or system line.
 */
export function ActivityEventCard({ entry, t, now = Date.now(), actions: _actions }: ActivityCardProps): ReactNode {
  void _actions
  const systemLine = entry.systemLine === true || entry.actor.avatarKind === "orca"
  if (systemLine) return <SystemEventLine entry={entry} t={t} now={now} />
  const hasBody = (entry.changes !== undefined && entry.changes.length > 0) || entry.body !== undefined
  return (
    <ActivityCard
      card="event"
      itemId={entry.itemId}
      extraData={eventExtraData(entry)}
      avatar={<ActivityActorAvatar actor={entry.actor} />}
      heading={<EventHeading entry={entry} />}
      at={entry.at}
      now={now}
      t={t}
      quiet={entry.quiet}
      tag={entry.tag === "needs-you" ? <ActivityNeedsYouTag t={t} /> : undefined}
    >
      {hasBody
        ? (
          <>
            {entry.changes !== undefined && entry.changes.length > 0
              ? <div className={css.changesWrap}><ActivityChangePills changes={entry.changes} t={t} /></div>
              : null}
            {entry.body === undefined ? null : <div className={css.eventBody}>{entry.body}</div>}
          </>
        )
        : null}
    </ActivityCard>
  )
}
