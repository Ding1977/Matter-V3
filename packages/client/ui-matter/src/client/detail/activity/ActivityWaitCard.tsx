/**
 * Waiting activity card: names who is waiting and what they wait for, with a
 * shimmer placeholder structure that stops under reduced motion. P1 renders
 * fixtures only; wait data arrives in P3.
 *
 * @module @matter/ui-matter/client/detail/activity/ActivityWaitCard
 */

import type { ReactNode } from "react"
import { Hourglass } from "lucide-react"
import { ActivityActorAvatar, ActivityCard, ActivityNeedsYouTag, type ActivityCardProps } from "./ActivityCard.tsx"
import { ActivityMarkdown } from "./ActivityMarkdown.tsx"
import css from "./activity.module.css"

/**
 * Render one wait activity entry.
 * @param props - view entry, dictionary, current clock and optional actions.
 * @returns wait card with waiting-by line, waiting-for body and shimmer.
 */
export function ActivityWaitCard({ entry, t, now = Date.now(), actions: _actions }: ActivityCardProps): ReactNode {
  void _actions
  const wait = entry.wait
  const waitingBy = wait?.waitingBy ?? entry.actor.label
  const waitingFor = wait?.waitingFor ?? entry.body ?? ""
  return (
    <ActivityCard
      card="wait"
      itemId={entry.itemId}
      avatar={<ActivityActorAvatar actor={entry.actor} />}
      name={entry.actor.label}
      at={entry.at}
      now={now}
      t={t}
      tag={entry.tag === "needs-you" ? <ActivityNeedsYouTag t={t} /> : undefined}
    >
      <div className={css.waitMeta} data-activity-waiting-by="">
        <Hourglass size={12} aria-hidden="true" />
        <span>{t("activityWaitingBy", { name: waitingBy })}</span>
      </div>
      <div className={css.waitFor} data-activity-wait-for="">
        {waitingFor.trim() === "" ? null : <ActivityMarkdown text={waitingFor} muted />}
      </div>
      <div className={css.shimmer} data-activity-shimmer="" aria-hidden="true">
        <span className={css.shimmerBar} data-width="full" />
        <span className={css.shimmerBar} data-width="short" />
      </div>
    </ActivityCard>
  )
}
