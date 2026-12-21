/**
 * Extensible activity item renderers. Normalized item kind selects a renderer;
 * core registers `event`, and plugins may register more kinds without editing
 * the timeline container or event description table.
 *
 * @module @matter/ui-matter/client/detail/activity-registry
 */

import type { ReactNode } from "react"
import type { IssueActivityItemDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { PersonAvatar } from "../components/Capsule.tsx"
import { PriorityIcon, StatusIcon } from "../views/icons.tsx"
import {
  activityActorOf,
  describeActivityEvent,
  formatActivityRelativeTime,
  formatActivityTime,
  type ActivityChangeView,
  type ActivityIconKey,
  type ActivityTone,
} from "./activity-events.ts"
import css from "./issue-activity.module.css"

/** Props every activity kind renderer receives. */
export interface ActivityKindRendererProps {
  readonly item: IssueActivityItemDto
  readonly t: Translate
  /** Current epoch milliseconds, refreshed while the timeline is mounted. */
  readonly now?: number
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

/** Small local glyphs for non-status events; no external icon dependency is added. */
function NodeGlyph({ iconKey }: { readonly iconKey: ActivityIconKey }): ReactNode {
  const paths: Readonly<Record<ActivityIconKey, string>> = {
    status: "", priority: "",
    created: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z",
    pencil: "M4 20l4.2-1L19 8.2 15.8 5 5 15.8 4 20z",
    content: "M6 4h9l4 4v12H6zM15 4v4h4M9 13h7M9 17h5",
    assignee: "M12 12a4 4 0 100-8 4 4 0 000 8zM5 20a7 7 0 0114 0",
    link: "M10 13a4 4 0 005.7 0l2-2A4 4 0 0012 5.3l-1 1M14 11a4 4 0 00-5.7 0l-2 2A4 4 0 0012 18.7l1-1",
    trash: "M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13M10 11v6M14 11v6",
    restore: "M4 12a8 8 0 101.8-5.1M4 4v5h5",
    conflict: "M12 4l9 16H3L12 4zM12 10v5M12 17.5v.5",
    generic: "M12 8a4 4 0 100 8 4 4 0 000-8z",
  }
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill={iconKey === "generic" ? "currentColor" : "none"}
      stroke="currentColor" strokeWidth={iconKey === "generic" ? 0 : 1.7} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true">
      <path d={paths[iconKey]} />
    </svg>
  )
}

function changeValue(change: ActivityChangeView, t: Translate): ReactNode {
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

function ChangePills({ changes, t }: { readonly changes: readonly ActivityChangeView[]; readonly t: Translate }): ReactNode {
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
          {changeValue(change, t)}
        </span>
      ))}
    </div>
  )
}

/** Core renderer for local atomic events. */
function EventActivityRow({ item, t, now = Date.now() }: ActivityKindRendererProps): ReactNode {
  const description = describeActivityEvent(item, t)
  const actor = activityActorOf(item, t)
  const roleIcon = description.changes?.find(change => change.kind === "status")?.rawTo
  const priorityIcon = description.changes?.find(change => change.kind === "priority")?.rawTo
  const node = roleIcon !== undefined
    ? <StatusIcon status={roleIcon} />
    : priorityIcon !== undefined ? <PriorityIcon priority={priorityIcon} /> : <NodeGlyph iconKey={description.iconKey} />
  return (
    <div
      className={css.item}
      data-activity-item={item.id}
      data-activity-event={item.eventType}
      data-activity-source={item.source}
      data-activity-icon={description.iconKey}
      data-activity-tone={description.tone}
    >
      <span className={css.rail} aria-hidden="true">
        <span className={css.node} data-tone={description.tone}>{node}</span>
      </span>
      <div className={css.body}>
        <div className={css.head}>
          {actor.agent
            ? <span className={css.actorAgent} aria-hidden="true"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M5 9h14v9H5zM12 5v4M4 13h1M19 13h1M9 13.5h.01M15 13.5h.01" /></svg></span>
            : actor.system ? <span className={css.actorSystem} aria-hidden="true">••</span> : <PersonAvatar name={actor.label} decorative />}
          <span className={css.actor}>{actor.label}</span>
          <span className={css.summary}>{description.summary}</span>
          <time className={css.time} dateTime={new Date(item.at).toISOString()} title={formatActivityTime(item.at)}>
            {formatActivityRelativeTime(item.at, now, t)}
          </time>
        </div>
        {description.changes !== undefined && description.changes.length > 0
          ? <ChangePills changes={description.changes} t={t} />
          : null}
        {description.detail === undefined ? null : <div className={css.detail}>{description.detail}</div>}
      </div>
    </div>
  )
}

registerActivityKind("event", EventActivityRow)
