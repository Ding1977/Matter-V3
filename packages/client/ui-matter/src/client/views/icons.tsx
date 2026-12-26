/**
 * Inline glyphs used by the Matter views. Decorative only: every interactive
 * use carries its label from the dictionary on the button.
 *
 * @module @matter/ui-matter/client/views/icons
 */

import type { ReactNode } from "react"
import { Funnel } from "lucide-react"

/** Shared attributes of the 14px status and priority marks. */
const markSvg = {
  width: 14,
  height: 14,
  viewBox: "0 0 14 14",
  "aria-hidden": true as const,
  focusable: "false" as const,
}

/** Props every glyph accepts. */
export interface GlyphProps {
  /** Extra class from the owning view's stylesheet. */
  readonly className?: string
}

/** Shared stroke attributes: the views' glyphs match at 16px boxes. */
const stroke = {
  width: 14,
  height: 14,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.4,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true as const,
}

/**
 * Use a glyph from DSH's theme icon sprite, exactly as the official
 * product-icon components do. The theme remains free to replace the symbol.
 * Official 28px icon buttons draw 16px icons.
 * @param props - sprite name (without the `dsw-icon-` prefix and `-regular` suffix), size and class.
 * @returns the icon element.
 */
export function DswIcon(props: {
  readonly name: string
  readonly size?: number
  readonly className?: string
}): ReactNode {
  const id = `dsw-icon-${props.name}-regular`
  return (
    <svg
      width={props.size ?? 16}
      height={props.size ?? 16}
      className={props.className}
      data-icon={id}
      aria-hidden="true"
    >
      <use href={`#${id}`} />
    </svg>
  )
}

/**
 * Render a circular refresh arrow.
 * @param props - optional class.
 * @returns the glyph.
 */
export function RefreshIcon({ className }: GlyphProps): ReactNode {
  return <DswIcon name="refresh-outline" className={className} />
}

/**
 * Render a plus.
 * @param props - optional class.
 * @returns the glyph.
 */
export function PlusIcon({ className }: GlyphProps): ReactNode {
  return <DswIcon name="plus-outline" className={className} />
}

/**
 * Render a magnifier for the list search action and field.
 * @param props - optional class.
 * @returns the glyph.
 */
export function SearchIcon({ className }: GlyphProps): ReactNode {
  return <DswIcon name="search-outline" className={className} />
}

/**
 * Render a close mark for clearing and dismissing the search field.
 * @param props - optional class.
 * @returns the glyph.
 */
export function CloseIcon({ className }: GlyphProps): ReactNode {
  return <DswIcon name="close-outline" className={className} />
}

/**
 * Render the filter trigger glyph. DSH's theme sprite has no filter/funnel
 * symbol, so use Lucide's Funnel at the shared 16px slot with a 1.5 stroke
 * (renders as the same 1px stroke as the 16-box theme symbols).
 * @param props - optional class.
 * @returns the glyph.
 */
export function FilterIcon({ className }: GlyphProps): ReactNode {
  return <Funnel size={16} strokeWidth={1.5} className={className} aria-hidden="true" />
}

/**
 * Render the display trigger glyph.
 * @param props - optional class.
 * @returns the glyph.
 */
export function SlidersIcon({ className }: GlyphProps): ReactNode {
  return <DswIcon name="sliders-two-outline" className={className} />
}

/**
 * Render an up arrow for the sort direction control.
 * @param props - optional class.
 * @returns the glyph.
 */
export function ArrowUpIcon({ className }: GlyphProps): ReactNode {
  return (
    <svg {...stroke} className={className}>
      <path d="M8 12.5v-9M4.5 7 8 3.5 11.5 7" />
    </svg>
  )
}

/**
 * Render a down arrow for the sort direction control.
 * @param props - optional class.
 * @returns the glyph.
 */
export function ArrowDownIcon({ className }: GlyphProps): ReactNode {
  return (
    <svg {...stroke} className={className}>
      <path d="M8 3.5v9M4.5 9 8 12.5 11.5 9" />
    </svg>
  )
}

/**
 * Render a trash can for removing a filter condition.
 * @param props - optional class.
 * @returns the glyph.
 */
export function TrashIcon({ className }: GlyphProps): ReactNode {
  return <DswIcon name="trash-outline" className={className} />
}

/**
 * Render the list view-type glyph.
 * @param props - optional class.
 * @returns the glyph.
 */
export function ListIcon({ className }: GlyphProps): ReactNode {
  return (
    <svg {...stroke} className={className}>
      <path d="M5.5 4h8M5.5 8h8M5.5 12h8" />
      <circle cx="2.8" cy="4" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="2.8" cy="8" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="2.8" cy="12" r="0.8" fill="currentColor" stroke="none" />
    </svg>
  )
}

/**
 * Render the board view-type glyph.
 * @param props - optional class.
 * @returns the glyph.
 */
export function BoardIcon({ className }: GlyphProps): ReactNode {
  return (
    <svg {...stroke} className={className}>
      <rect x="2" y="3" width="3" height="10" rx="1" />
      <rect x="6.5" y="3" width="3" height="7" rx="1" />
      <rect x="11" y="3" width="3" height="4" rx="1" />
    </svg>
  )
}

/**
 * Render the timeline view-type glyph.
 * @param props - optional class.
 * @returns the glyph.
 */
export function TimelineIcon({ className }: GlyphProps): ReactNode {
  return (
    <svg {...stroke} className={className}>
      <path d="M3 4.5h4M7 8h4.5M5.5 11.5h5M2 2v12" />
    </svg>
  )
}

/**
 * Render a square with a pencil for the new-work-item action.
 * @param props - optional class.
 * @returns the glyph.
 */
export function ComposeIcon({ className }: GlyphProps): ReactNode {
  return <DswIcon name="edit-outline" className={className} />
}

/**
 * Render the neutral placeholder glyph for a section without a body yet.
 * @param props - optional class.
 * @returns the glyph.
 */
export function EmptySectionIcon({ className }: GlyphProps): ReactNode {
  return (
    <svg {...stroke} width={20} height={20} className={className}>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2.5" />
      <path d="M5.5 8h5" />
    </svg>
  )
}


/** Rounded-square exclamation used for the urgent priority. */
const URGENT_PATH = "M3 1C1.91067 1 1 1.91067 1 3V13C1 14.0893 1.91067 15 3 15H13C14.0893 15 15 14.0893 15 13V3C15 1.91067 14.0893 1 13 1H3ZM7 4L9 4L8.75391 8.99836H7.25L7 4ZM9 11C9 11.5523 8.55228 12 8 12C7.44772 12 7 11.5523 7 11C7 10.4477 7.44772 10 8 10C8.55228 10 9 10.4477 9 11Z"

/** Filled status glyphs share the 14px frame and cut their marks out of the disc. */
const STATUS_GLYPHS: Readonly<Record<string, string>> = {
  done: "M7 0C3.13401 0 0 3.13401 0 7C0 10.866 3.13401 14 7 14C10.866 14 14 10.866 14 7C14 3.13401 10.866 0 7 0ZM11.101 5.10104C11.433 4.76909 11.433 4.23091 11.101 3.89896C10.7691 3.56701 10.2309 3.56701 9.89896 3.89896L5.5 8.29792L4.10104 6.89896C3.7691 6.56701 3.2309 6.56701 2.89896 6.89896C2.56701 7.2309 2.56701 7.7691 2.89896 8.10104L4.89896 10.101C5.2309 10.433 5.7691 10.433 6.10104 10.101L11.101 5.10104Z",
  canceled: "M7 14C10.866 14 14 10.866 14 7C14 3.13401 10.866 0 7 0C3.13401 0 0 3.13401 0 7C0 10.866 3.13401 14 7 14ZM5.03033 3.96967C4.73744 3.67678 4.26256 3.67678 3.96967 3.96967C3.67678 4.26256 3.67678 4.73744 3.96967 5.03033L5.93934 7L3.96967 8.96967C3.67678 9.26256 3.67678 9.73744 3.96967 10.0303C4.26256 10.3232 4.73744 10.3232 5.03033 10.0303L7 8.06066L8.96967 10.0303C9.26256 10.3232 9.73744 10.3232 10.0303 10.0303C10.3232 9.73744 10.3232 9.26256 10.0303 8.96967L8.06066 7L10.0303 5.03033C10.3232 4.73744 10.3232 4.26256 10.0303 3.96967C9.73744 3.67678 9.26256 3.67678 8.96967 3.96967L7 5.93934L5.03033 3.96967Z",
  duplicate: "M7 14C10.866 14 14 10.866 14 7C14 3.13401 10.866 0 7 0C3.13401 0 0 3.13401 0 7C0 10.866 3.13401 14 7 14ZM9.5791 5.71973C9.872 5.42684 10.3468 5.42686 10.6396 5.71973C10.9325 6.01262 10.9325 6.48738 10.6396 6.78027L6.78027 10.6396C6.48738 10.9325 6.01262 10.9325 5.71973 10.6396C5.42686 10.3468 5.42684 9.872 5.71973 9.5791L9.5791 5.71973ZM7.21973 3.36035C7.51261 3.06746 7.98738 3.06747 8.28027 3.36035C8.57315 3.65325 8.57316 4.12801 8.28027 4.4209L4.4209 8.28027C4.12801 8.57316 3.65325 8.57315 3.36035 8.28027C3.06747 7.98738 3.06746 7.51261 3.36035 7.21973L7.21973 3.36035Z",
}

/** Backlog gear (v2 new-tree path). */
const GEAR_PATH =
  "M13.9408 7.91426L11.9576 7.65557C11.9855 7.4419 12 7.22314 12 7C12 6.77686 11.9855 6.5581 11.9576 6.34443L13.9408 6.08573C13.9799 6.38496 14 6.69013 14 7C14 7.30987 13.9799 7.61504 13.9408 7.91426ZM13.4688 4.32049C13.2328 3.7514 12.9239 3.22019 12.5538 2.73851L10.968 3.95716C11.2328 4.30185 11.4533 4.68119 11.6214 5.08659L13.4688 4.32049ZM11.2615 1.4462L10.0428 3.03204C9.69815 2.76716 9.31881 2.54673 8.91341 2.37862L9.67951 0.531163C10.2486 0.767153 10.7798 1.07605 11.2615 1.4462ZM7.91426 0.0591659L7.65557 2.04237C7.4419 2.01449 7.22314 2 7 2C6.77686 2 6.5581 2.01449 6.34443 2.04237L6.08574 0.059166C6.38496 0.0201343 6.69013 0 7 0C7.30987 0 7.61504 0.0201343 7.91426 0.0591659ZM4.32049 0.531164L5.08659 2.37862C4.68119 2.54673 4.30185 2.76716 3.95716 3.03204L2.73851 1.4462C3.22019 1.07605 3.7514 0.767153 4.32049 0.531164ZM1.4462 2.73851L3.03204 3.95716C2.76716 4.30185 2.54673 4.68119 2.37862 5.08659L0.531164 4.32049C0.767153 3.7514 1.07605 3.22019 1.4462 2.73851ZM0.0591659 6.08574C0.0201343 6.38496 0 6.69013 0 7C0 7.30987 0.0201343 7.61504 0.059166 7.91426L2.04237 7.65557C2.01449 7.4419 2 7.22314 2 7C2 6.77686 2.01449 6.5581 2.04237 6.34443L0.0591659 6.08574ZM0.531164 9.67951L2.37862 8.91341C2.54673 9.31881 2.76716 9.69815 3.03204 10.0428L1.4462 11.2615C1.07605 10.7798 0.767153 10.2486 0.531164 9.67951ZM2.73851 12.5538L3.95716 10.968C4.30185 11.2328 4.68119 11.4533 5.08659 11.6214L4.32049 13.4688C3.7514 13.2328 3.22019 12.9239 2.73851 12.5538ZM6.08574 13.9408L6.34443 11.9576C6.5581 11.9855 6.77686 12 7 12C7.22314 12 7.4419 11.9855 7.65557 11.9576L7.91427 13.9408C7.61504 13.9799 7.30987 14 7 14C6.69013 14 6.38496 13.9799 6.08574 13.9408ZM9.67951 13.4688L8.91341 11.6214C9.31881 11.4533 9.69815 11.2328 10.0428 10.968L11.2615 12.5538C10.7798 12.9239 10.2486 13.2328 9.67951 13.4688ZM12.5538 11.2615L10.968 10.0428C11.2328 9.69815 11.4533 9.31881 11.6214 8.91341L13.4688 9.67951C13.2328 10.2486 12.924 10.7798 12.5538 11.2615Z"

const GearIcon = (props: { readonly className?: string }): ReactNode => (
  <svg {...markSvg} className={props.className} fill="currentColor">
    <path d={GEAR_PATH} stroke="none" />
  </svg>
)

/** Rounded-square progress ring with an optional filled wedge (v2 new-tree pie). */
function ProgressIcon({ fraction }: { readonly fraction: number }): ReactNode {
  const clamped = Math.max(0, Math.min(fraction, 0.9999))
  const angle = clamped * 2 * Math.PI
  const x = 3.5 + 3.5 * Math.sin(angle)
  const y = 3.5 - 3.5 * Math.cos(angle)
  const largeArc = clamped > 0.5 ? 1 : 0
  return (
    <svg {...markSvg} fill="none">
      <rect x="1" y="1" width="12" height="12" rx="6" stroke="currentColor" strokeWidth="1.5" />
      {clamped > 0
        ? <path fill="currentColor" stroke="none" d={`M 3.5,3.5 L3.5,0 A3.5,3.5 0 ${String(largeArc)},1 ${x.toFixed(4)},${y.toFixed(4)} z`} transform="translate(3.5,3.5)" />
        : null}
    </svg>
  )
}

/** Ring with pause bars, the Linear-style project status mark for paused work. */
function PauseIcon(): ReactNode {
  return (
    <svg {...markSvg} fill="none">
      <rect x="1" y="1" width="12" height="12" rx="6" stroke="currentColor" strokeWidth="1.5" />
      <rect x="5.1" y="4.5" width="1.5" height="5" rx="0.75" fill="currentColor" />
      <rect x="7.4" y="4.5" width="1.5" height="5" rx="0.75" fill="currentColor" />
    </svg>
  )
}

/** Project workflow values that map onto the shared Linear-style status set. */
const PROJECT_STATUS_ALIASES: Readonly<Record<string, string>> = {
  planned: "todo",
  active: "in_progress",
  paused: "paused",
  completed: "done",
  canceled: "canceled",
  archived: "archived",
}

/**
 * Render the status mark for a work item or project.
 * @param props - status value.
 * @returns the status glyph.
 */
export function StatusIcon({ status }: { readonly status: string }): ReactNode {
  const resolved = PROJECT_STATUS_ALIASES[status] ?? status
  if (resolved === "paused") return <PauseIcon />
  const disc = STATUS_GLYPHS[resolved]
  if (disc !== undefined) {
    return (
      <svg {...markSvg} fill="currentColor">
        <path fillRule="evenodd" clipRule="evenodd" d={disc} />
      </svg>
    )
  }
  if (resolved === "backlog") return <GearIcon />
  if (resolved === "in_progress") return <ProgressIcon fraction={0.25} />
  if (resolved === "in_review") return <ProgressIcon fraction={0.4} />
  return <ProgressIcon fraction={0} />
}

/**
 * Render a project health trend mark (rising / volatile / falling).
 * @param props - health value (`on-track` / `at-risk` / `off-track`).
 * @returns the health glyph.
 */
export function HealthIcon({ health }: { readonly health: string }): ReactNode {
  const path = health === "at-risk"
    ? "M2.5 9.4 L5.4 6.8 L7.9 9.6 L12.8 7"
    : health === "off-track"
      ? "M2.5 5.4 L5.4 8 L7.9 6.4 L12.8 10.4"
      : "M2.5 10.2 L5.4 7.2 L7.7 9.4 L12.8 5"
  return (
    <svg {...markSvg} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d={path} />
    </svg>
  )
}

/**
 * Render the priority signal bars.
 * @param props - priority value (`p0`–`p3`, `none`, or absent).
 * @returns the priority glyph.
 */
export function PriorityIcon({ priority }: { readonly priority?: string }): ReactNode {
  const bars = (third: number, second: number, first: number): ReactNode => (
    <>
      <rect x="1.5" y="8" width="3" height="6" rx="1" fillOpacity={third} />
      <rect x="6.5" y="5" width="3" height="9" rx="1" fillOpacity={second} />
      <rect x="11.5" y="2" width="3" height="12" rx="1" fillOpacity={first} />
    </>
  )
  let glyph: ReactNode
  if (priority === "p0") glyph = <path d={URGENT_PATH} />
  else if (priority === "p1") glyph = bars(1, 1, 1)
  else if (priority === "p2") glyph = bars(1, 1, 0.4)
  else if (priority === "p3") glyph = bars(1, 0.4, 0.4)
  else {
    glyph = (
      <>
        <rect x="1.5" y="7.25" width="3" height="1.5" rx="0.75" opacity="0.9" />
        <rect x="6.5" y="7.25" width="3" height="1.5" rx="0.75" opacity="0.9" />
        <rect x="11.5" y="7.25" width="3" height="1.5" rx="0.75" opacity="0.9" />
      </>
    )
  }
  return (
    <svg {...markSvg} viewBox="0 0 16 16" fill="currentColor">
      {glyph}
    </svg>
  )
}

/**
 * Render a left chevron for the detail's back action.
 * @param props - optional class.
 * @returns the glyph.
 */
export function ChevronLeftIcon({ className }: GlyphProps): ReactNode {
  return (
    <svg {...stroke} className={className}>
      <path d="m9.5 3.5-4.5 4.5 4.5 4.5" />
    </svg>
  )
}

/**
 * Render a chevron that points down when expanded and right when collapsed.
 * @param props - class and expansion state.
 * @returns the glyph.
 */
export function ChevronIcon({ className, expanded }: GlyphProps & { readonly expanded?: boolean }): ReactNode {
  return (
    <svg {...stroke} className={className} style={{ transform: expanded === true ? "rotate(90deg)" : undefined, transition: "transform 120ms ease" }}>
      <path d="m5.5 3.5 4.5 4.5-4.5 4.5" />
    </svg>
  )
}

/**
 * Render a document sheet glyph.
 * @param props - optional class.
 * @returns the glyph.
 */
export function DocIcon({ className }: GlyphProps): ReactNode {
  return (
    <svg {...stroke} className={className}>
      <path d="M3.5 1.75h5.25l3.75 3.75v8.75h-9z" />
      <path d="M8.5 1.75v4h4" />
    </svg>
  )
}

/**
 * Render a folder glyph.
 * @param props - optional class.
 * @returns the glyph.
 */
export function FolderIcon({ className }: GlyphProps): ReactNode {
  return (
    <svg {...stroke} className={className}>
      <path d="M1.75 4.25v8h12.5v-6.5H8L6.5 3.5H1.75z" />
    </svg>
  )
}
