/**
 * Worker activity entries: a single muted rail row for worker start and a
 * quiet card for worker finish. P1 renders fixtures only.
 *
 * @module @matter/ui-matter/client/detail/activity/ActivityWorkerRow
 */

import type { ReactNode } from "react"
import { Play } from "lucide-react"
import { ActivityActorAvatar, ActivityCard, ActivityTime, type ActivityCardProps } from "./ActivityCard.tsx"
import css from "./activity.module.css"

function agentMonogram(agent: string | undefined): string {
  if (agent === undefined) return ""
  const parts = agent.trim().split(/[\s_-]+/).filter(Boolean)
  if (parts.length >= 2) return `${parts[0]?.charAt(0) ?? ""}${parts[1]?.charAt(0) ?? ""}`.toUpperCase()
  return (parts[0] ?? "").slice(0, 2).toUpperCase()
}

function workerGlyph(agent: string | undefined): ReactNode {
  const monogram = agentMonogram(agent)
  return monogram === "" ? <Play size={12} aria-hidden="true" /> : <span aria-hidden="true">{monogram}</span>
}

/**
 * Single rail row for worker start.
 * @param props - view entry, dictionary and current clock.
 * @returns rail row with icon, actor-leading sentence and time.
 */
export function ActivityWorkerStartRow({ entry, t, now = Date.now() }: ActivityCardProps): ReactNode {
  const title = entry.worker?.title ?? entry.heading ?? entry.body ?? ""
  const agent = entry.worker?.agent
  return (
    <div
      className={css.workerRow}
      data-activity-item={entry.itemId}
      data-activity-kind={entry.kind}
      data-activity-worker="start"
    >
      <span className={css.workerIcon} data-agent={agent === undefined ? undefined : "true"} title={agent} aria-hidden="true">
        {workerGlyph(agent)}
      </span>
      <span className={css.workerText}>
        <b className={css.workerStrong}>{entry.actor.label}</b>{" "}
        {t("activityWorkerStarted")} <b className={css.workerStrong}>{title}</b>
      </span>
      <ActivityTime at={entry.at} now={now} t={t} />
    </div>
  )
}

/**
 * Quiet card for worker finish.
 * @param props - view entry, dictionary and current clock.
 * @returns quiet card with worker state, title and optional reason/report.
 */
export function ActivityWorkerFinishCard({ entry, t, now = Date.now() }: ActivityCardProps): ReactNode {
  const worker = entry.worker
  const failed = worker?.state === "failed" || worker?.state === "stopped"
  return (
    <ActivityCard
      card="worker-finish"
      itemId={entry.itemId}
      extraData={{ "data-activity-worker": "finish" }}
      avatar={<ActivityActorAvatar actor={entry.actor} />}
      name={entry.actor.label}
      at={entry.at}
      now={now}
      t={t}
      quiet={entry.quiet ?? true}
    >
      <div className={css.workerFinishBody}>
        <span className={css.workerFinishIcon} aria-hidden="true">
          <Play size={12} />
        </span>
        <div className={css.workerFinishText}>
          <p>
            {failed ? t("activityWorkerStopped") : t("activityWorkerFinished")}{" "}
            <b className={css.workerStrong}>{worker?.title ?? ""}</b>
          </p>
          {worker?.reason === undefined ? null : <p className={css.workerReason}>{worker.reason}</p>}
          {worker?.report === undefined ? null : <p className={css.workerReport}>{worker.report}</p>}
        </div>
      </div>
    </ActivityCard>
  )
}

/**
 * Dispatch one worker entry to its start row or finish card.
 * @param props - view entry, dictionary, current clock and optional actions.
 * @returns worker start rail row or finish quiet card.
 */
export function ActivityWorkerRow(props: ActivityCardProps): ReactNode {
  return props.entry.kind === "worker-finish"
    ? <ActivityWorkerFinishCard {...props} />
    : <ActivityWorkerStartRow {...props} />
}

/** Alias for the finish card name used by kind tables. */
export const ActivityWorkerCard = ActivityWorkerFinishCard
