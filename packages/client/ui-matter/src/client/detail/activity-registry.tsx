/**
 * Extensible activity item renderers. Normalized item kind selects a renderer;
 * core registers the six built-in kinds (event, comment, ask, worker-start,
 * worker-finish, wait), and plugins may register more without editing the
 * timeline container or event description table.
 *
 * @module @matter/ui-matter/client/detail/activity-registry
 */

import type { ReactNode } from "react"
import type { IssueActivityItemDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { ActivityAskCard } from "./activity/ActivityAskCard.tsx"
import type { ActivityCardActions, ActivityCardProps } from "./activity/ActivityCard.tsx"
import { ActivityCommentCard } from "./activity/ActivityCommentCard.tsx"
import { ActivityEventCard } from "./activity/ActivityEventCard.tsx"
import { ActivityWaitCard } from "./activity/ActivityWaitCard.tsx"
import { ActivityWorkerRow } from "./activity/ActivityWorkerRow.tsx"
import { activityEntryOf, type ActivityViewEntry } from "./activity/activity-view-model.ts"
import issueCss from "./issue-activity.module.css"

/** Optional interactions passed to activity cards; P1 passes none. */
export type { ActivityCardActions } from "./activity/ActivityCard.tsx"

/** Props every activity kind renderer receives. */
export interface ActivityKindRendererProps {
  readonly item: IssueActivityItemDto
  readonly t: Translate
  /** Current epoch milliseconds, refreshed while the timeline is mounted. */
  readonly now?: number
  /** Pre-projected display entry when the built-in view model knows the kind. */
  readonly entry?: ActivityViewEntry
  /** Optional injected actions; built-in cards stay read-only when absent. */
  readonly actions?: ActivityCardActions
}

/** One kind renderer. */
export type ActivityKindRenderer = (props: ActivityKindRendererProps) => ReactNode

const renderers = new Map<string, ActivityKindRenderer>()

/**
 * Register or replace a renderer for one normalized activity kind.
 * @param kind - normalized item kind, for example `event` or `pull-request`.
 * @param renderer - React renderer.
 * @returns disposer removing only this registration.
 */
export function registerActivityKind(kind: string, renderer: ActivityKindRenderer): () => void {
  if (kind.trim() === "") throw new Error("activity kind must not be blank")
  renderers.set(kind, renderer)
  return () => {
    if (renderers.get(kind) === renderer) renderers.delete(kind)
  }
}

/**
 * Resolve a renderer for one normalized kind.
 * @param kind - item kind.
 * @returns renderer or undefined when no plugin registered one.
 */
export function activityKindRendererOf(kind: string): ActivityKindRenderer | undefined {
  return renderers.get(kind)
}

/**
 * Fallback line for an item whose kind has no renderer or whose built-in entry
 * cannot be projected. Keeps the item and kind anchors so the container never
 * drops the row or leaks raw payload fields.
 * @param props - normalized item and dictionary.
 * @returns muted unsupported-kind line.
 */
export function ActivityUnsupportedItem(props: { readonly item: IssueActivityItemDto; readonly t: Translate }): ReactNode {
  const { item, t } = props
  return (
    <div className={issueCss.unsupported} data-activity-item={item.id} data-activity-kind={item.kind}>
      {t("activityUnsupportedKind")}
    </div>
  )
}

function cardPropsOf(props: ActivityKindRendererProps, entry: ActivityViewEntry): ActivityCardProps {
  return {
    entry,
    t: props.t,
    ...(props.now === undefined ? {} : { now: props.now }),
    ...(props.actions === undefined ? {} : { actions: props.actions }),
  }
}

function builtin(render: (props: ActivityCardProps) => ReactNode): ActivityKindRenderer {
  return (props: ActivityKindRendererProps): ReactNode => {
    const entry = props.entry ?? activityEntryOf(props.item, { t: props.t })
    if (entry === undefined) return <ActivityUnsupportedItem item={props.item} t={props.t} />
    return render(cardPropsOf(props, entry))
  }
}

registerActivityKind("event", builtin(ActivityEventCard))
registerActivityKind("comment", builtin(ActivityCommentCard))
registerActivityKind("ask", builtin(ActivityAskCard))
registerActivityKind("worker-start", builtin(ActivityWorkerRow))
registerActivityKind("worker-finish", builtin(ActivityWorkerRow))
registerActivityKind("wait", builtin(ActivityWaitCard))
