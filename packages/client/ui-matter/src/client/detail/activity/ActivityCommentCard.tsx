/**
 * Comment activity card: Markdown body with three-line clamp for older plain
 * comments, plus reserved reply-quote and attachment slots. Waiting-answer
 * comments show a Needs you tag and are never clamped. P1 renders fixtures only.
 *
 * @module @matter/ui-matter/client/detail/activity/ActivityCommentCard
 */

import type { ReactNode } from "react"
import { CornerDownRight, Paperclip } from "lucide-react"
import { ActivityActorAvatar, ActivityCard, ActivityNeedsYouTag, type ActivityCardProps } from "./ActivityCard.tsx"
import { ActivityClampedText } from "./ActivityClampedText.tsx"
import { ActivityMarkdown } from "./ActivityMarkdown.tsx"
import css from "./activity.module.css"

/**
 * Render one comment activity entry.
 * @param props - view entry, dictionary, current clock and optional actions.
 * @returns comment card.
 */
export function ActivityCommentCard({ entry, t, now = Date.now(), actions: _actions }: ActivityCardProps): ReactNode {
  void _actions
  const comment = entry.comment
  const md = comment?.md ?? entry.body ?? ""
  const replyTo = comment?.replyTo
  const files = comment?.attachedFiles ?? []
  const clamp = entry.clamp === true
  return (
    <ActivityCard
      card="comment"
      itemId={entry.itemId}
      avatar={<ActivityActorAvatar actor={entry.actor} />}
      name={entry.actor.label}
      at={entry.at}
      now={now}
      t={t}
      quiet={entry.quiet}
      tag={entry.tag === "needs-you" ? <ActivityNeedsYouTag t={t} /> : undefined}
    >
      {replyTo === undefined
        ? null
        : (
          <div className={css.replyTo} data-activity-reply-to="">
            <CornerDownRight size={12} aria-hidden="true" />
            <span>{t("activityReplyingTo", { question: replyTo })}</span>
          </div>
        )}
      {md.trim() === ""
        ? null
        : clamp
          ? <ActivityClampedText text={md} t={t} variant="underlined" />
          : <ActivityMarkdown text={md} />}
      {files.length === 0
        ? null
        : (
          <div className={css.attachments} data-activity-attachments="">
            <span className={css.attachmentsLabel}>{t("activityAttachments")}</span>
            <ul className={css.attachmentList}>
              {files.map((file, index) => (
                <li className={css.attachment} key={`${file}:${String(index)}`} title={file}>
                  <Paperclip size={11} aria-hidden="true" />
                  <span>{file}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
    </ActivityCard>
  )
}
