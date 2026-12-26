/**
 * Ask activity card: a Needs you tag and question-group structure while open;
 * an answered ask folds to one "Answered <question>" summary that expands to
 * the whole ask. P1 renders fixtures only; interactions arrive in P3/P4.
 *
 * @module @matter/ui-matter/client/detail/activity/ActivityAskCard
 */

import { useId, useState, type ReactNode } from "react"
import { ChevronRight } from "lucide-react"
import { ActivityActorAvatar, ActivityCard, ActivityNeedsYouTag, type ActivityCardProps } from "./ActivityCard.tsx"
import { ActivityMarkdown } from "./ActivityMarkdown.tsx"
import css from "./activity.module.css"

/**
 * Render one ask activity entry.
 * @param props - view entry, dictionary, current clock and optional actions.
 * @returns ask card, folded to its summary once answered.
 */
export function ActivityAskCard({ entry, t, now = Date.now(), actions: _actions }: ActivityCardProps): ReactNode {
  void _actions
  const [unfolded, setUnfolded] = useState(false)
  const bodyId = useId()
  const ask = entry.ask
  const question = ask?.question ?? entry.body ?? ""
  const steps = ask?.steps ?? []
  const total = ask?.total ?? Math.max(steps.length, 0)
  const answeredCount = ask?.answeredCount ?? 0
  const answered = ask?.state === "answered" || (total > 0 && answeredCount >= total)
  const folded = answered && !unfolded
  return (
    <ActivityCard
      card="ask"
      itemId={entry.itemId}
      avatar={<ActivityActorAvatar actor={entry.actor} />}
      name={entry.actor.label}
      at={entry.at}
      now={now}
      t={t}
      quiet={entry.quiet}
      tag={entry.tag === "needs-you" ? <ActivityNeedsYouTag t={t} /> : undefined}
    >
      {folded
        ? (
          <button
            type="button"
            className={css.askSummary}
            data-activity-ask-summary=""
            aria-expanded={false}
            aria-controls={bodyId}
            onClick={() => { setUnfolded(true) }}
          >
            <span className={css.askSummaryLabel}>{t("activityAnswered")}</span>
            <span className={css.askSummaryQuestion}>{question}</span>
            <ChevronRight className={css.askSummaryChevron} size={12} aria-hidden="true" />
          </button>
        )
        : null}
      <div className={css.askBody} id={bodyId} data-activity-ask-state={ask?.state ?? "open"} hidden={folded}>
        {question.trim() === "" ? null : <div className={css.askQuestion}><ActivityMarkdown text={question} /></div>}
        {steps.length === 0
          ? null
          : (
            <ol className={css.askSteps} data-activity-ask-steps="">
              {steps.map((step, index) => (
                <li className={css.askStep} key={`${step.question}:${String(index)}`}>
                  <span className={css.askStepQuestion}>{step.question}</span>
                  {step.answer === undefined
                    ? null
                    : (
                      <>
                        <span className={css.askArrow} aria-hidden="true">→</span>
                        <span className={css.askStepAnswer}>{step.answer}</span>
                      </>
                    )}
                </li>
              ))}
            </ol>
          )}
        {total > 0
          ? <div className={css.askMeta}>{t("activityAskProgress", { answered: answeredCount, total })}</div>
          : null}
      </div>
    </ActivityCard>
  )
}
