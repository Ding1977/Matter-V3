/**
 * Shared capsule components (Linear-style): layer surface, hairline border,
 * 999px radius with round corner shape, small type, optional semantic dot or
 * person avatar. Detail property rows and list rows read the same component
 * and stylesheet so every capsule stays one visual system.
 *
 * @module @matter/ui-matter/client/components/Capsule
 */

import type { ReactNode } from "react"
import { labelTone } from "../domain/index.ts"
import { PriorityIcon, StatusIcon } from "../views/icons.tsx"
import css from "./capsule.module.css"

/** Semantic dot tone for a capsule. */
export type CapsuleTone = "neutral" | "success" | "info" | "warning" | "danger"

/**
 * One capsule tag/value.
 * @param props - label, tone, optional dot and empty state.
 * @returns capsule element.
 */
export function Capsule(props: {
  readonly label: string
  readonly tone?: CapsuleTone
  readonly dot?: boolean
  readonly empty?: boolean
  readonly title?: string
  /** Replace the dot with a v2-style status / priority icon. */
  readonly icon?: ReactNode
  /** Explicit system label color hex; takes precedence over the semantic tone. */
  readonly dotColor?: string
}): ReactNode {
  const { label, tone = "neutral", dot = true, empty = false, title, icon, dotColor } = props
  return (
    <span className={css.capsule} title={title ?? label} data-empty={empty ? "true" : undefined}>
      {icon === undefined
        ? (dot ? <span className={css.dot} data-tone={empty ? "empty" : tone} {...(dotColor === undefined || empty ? {} : { style: { background: dotColor } })} aria-hidden="true" /> : null)
        : <span className={css.capsuleIcon} aria-hidden="true">{icon}</span>}
      <span className={css.capsuleLabel}>{label}</span>
    </span>
  )
}

/**
 * Interactive capsule rendered as an internal button or an anchor. Shares the
 * capsule geometry with read-only property values so links stay in the same
 * visual system.
 * @param props - label, link target/click handler, disabled state and capsule display options.
 * @returns capsule link element.
 */
export function CapsuleLink(props: {
  readonly label: string
  readonly onClick?: () => void
  readonly href?: string
  readonly external?: boolean
  readonly disabled?: boolean
  readonly title?: string
  readonly dot?: boolean
  readonly empty?: boolean
  readonly dotColor?: string
  readonly ariaLabel?: string
}): ReactNode {
  const { label, onClick, href, external = false, disabled = false, title, dot, empty, dotColor, ariaLabel } = props
  const content = (
    <Capsule
      label={label}
      {...(dot === undefined ? {} : { dot })}
      {...(empty === undefined ? {} : { empty })}
      {...(dotColor === undefined ? {} : { dotColor })}
      {...(title === undefined ? {} : { title })}
    />
  )
  const labelProps = {
    ...(ariaLabel === undefined ? {} : { "aria-label": ariaLabel }),
    ...(title === undefined ? {} : { title }),
  }
  if (href !== undefined) {
    return (
      <a
        className={css.capsuleLink}
        href={href}
        {...labelProps}
        {...(external ? { target: "_blank", rel: "noreferrer noopener" } : {})}
      >
        {content}
      </a>
    )
  }
  return (
    <button
      type="button"
      className={css.capsuleLink}
      disabled={disabled || onClick === undefined}
      {...labelProps}
      onClick={() => { onClick?.() }}
    >
      {content}
    </button>
  )
}

/**
 * Status icon wrapper colored by the canonical status.
 * @param props - status value.
 * @returns icon element.
 */
export function StatusCapsuleIcon(props: { readonly status: string }): ReactNode {
  return (
    <span className={css.statusIcon} data-status={props.status}>
      <StatusIcon status={props.status} />
    </span>
  )
}

/**
 * Priority icon wrapper colored by the canonical priority.
 * @param props - priority value.
 * @returns icon element.
 */
export function PriorityCapsuleIcon(props: { readonly priority?: string }): ReactNode {
  return (
    <span className={css.priorityIcon}>
      <PriorityIcon priority={props.priority} />
    </span>
  )
}

/**
 * Initial avatar shared by list rows and property capsules.
 * @param props - display name and decorative flag for capsules with a text label.
 * @returns avatar element.
 */
export function PersonAvatar(props: { readonly name: string; readonly decorative?: boolean }): ReactNode {
  const initial = props.name.trim().charAt(0).toUpperCase()
  const accessibility = props.decorative === true
    ? { "aria-hidden": true }
    : { role: "img", "aria-label": props.name, title: props.name }
  return (
    <span
      className={css.avatar}
      data-tone={String(labelTone(props.name))}
      {...accessibility}
    >
      {initial === "" ? "?" : initial}
    </span>
  )
}

/**
 * Person capsule with initial avatar.
 * @param props - display name.
 * @returns person capsule element.
 */
export function PersonCapsule(props: { readonly label: string }): ReactNode {
  return (
    <span className={css.personCapsule} title={props.label}>
      <PersonAvatar name={props.label} decorative />
      <span className={css.capsuleLabel}>{props.label}</span>
    </span>
  )
}

/**
 * Wrap several chips in a wrapping flex row.
 * @param props - chips.
 * @returns wrapping chip row.
 */
export function CapsuleList(props: { readonly children: ReactNode }): ReactNode {
  return <span className={css.chips}>{props.children}</span>
}

/**
 * Map a work-item status to a capsule tone.
 * @param status - status value.
 * @returns capsule tone.
 */
export function statusCapsuleTone(status: string): CapsuleTone {
  switch (status) {
    case "in_progress":
    case "in_review":
      return "info"
    case "done":
      return "success"
    case "blocked":
      return "danger"
    default:
      return "neutral"
  }
}

/**
 * Map a priority value to a capsule tone.
 * @param priority - optional priority value.
 * @returns capsule tone.
 */
export function priorityCapsuleTone(priority?: string): CapsuleTone {
  switch (priority) {
    case "p0":
      return "danger"
    case "p1":
      return "warning"
    case "p2":
      return "info"
    default:
      return "neutral"
  }
}
