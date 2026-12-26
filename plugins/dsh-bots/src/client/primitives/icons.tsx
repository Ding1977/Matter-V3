/**
 * Self-drawn icons and the fish mark for the Matter sidebar shell.
 *
 * Shapes are original line icons with the `dsh-bots-` class prefix; the fish
 * silhouette geometry is the DSH 0.4.0-alpha.1 fallback brand mark copied from
 * `@deepseek-ai/dsh-client-ui-primitives` (MIT) without importing that package.
 */
import type { ReactNode } from 'react'
import { FISH_LOGO_PATH, FISH_LOGO_VIEWBOX } from './fish-logo-data.ts'

export interface IconProps {
  readonly size?: number
  readonly className?: string
}

function Svg({ size = 16, className, children }: IconProps & { readonly children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  )
}

/** DSH fallback brand mark (fish silhouette). */
export function FishLogo({ size = 24, className }: IconProps) {
  return (
    <svg
      width={size}
      height={(size * FISH_LOGO_VIEWBOX.height) / FISH_LOGO_VIEWBOX.width}
      viewBox={`0 0 ${FISH_LOGO_VIEWBOX.width} ${FISH_LOGO_VIEWBOX.height}`}
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path d={FISH_LOGO_PATH} fill="currentColor" />
    </svg>
  )
}

/** Panel-left toggle glyph. */
export function IconPanelLeft(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M9 4v16" />
    </Svg>
  )
}

/** New-session glyph (a chat bubble with a plus). */
export function IconNewChat(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 5H7a3 3 0 0 0-3 3v7a3 3 0 0 0 3 3h2l3 2.5V18h4a3 3 0 0 0 3-3v-2" />
      <path d="M16.5 3.5v6M13.5 6.5h6" />
    </Svg>
  )
}

/** Search magnifier. */
export function IconSearch(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m15.5 15.5 4.5 4.5" />
    </Svg>
  )
}

/** Plus sign. */
export function IconPlus(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  )
}

/** Ellipsis for the More launcher. */
export function IconEllipsis(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </Svg>
  )
}

/** Back chevron. */
export function IconChevronLeft(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m14.5 6-6 6 6 6" />
    </Svg>
  )
}

/** Forward chevron. */
export function IconChevronRight(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m9.5 6 6 6-6 6" />
    </Svg>
  )
}

/** Down chevron for expanding details. */
export function IconChevronDown(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m6 9.5 6 6 6-6" />
    </Svg>
  )
}

/** House glyph for the Bot main-chat row. */
export function IconHome(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4 10.5 12 4l8 6.5" />
      <path d="M6 9.5V20h12V9.5" />
      <path d="M10 20v-5h4v5" />
    </Svg>
  )
}

/** Stacked-layers glyph for the space/home entry on the rail. */
export function IconLayers(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8Z" />
      <path d="m3.5 12.5 8.5 4.5 8.5-4.5" />
      <path d="m3.5 16.5 8.5 4.5 8.5-4.5" />
    </Svg>
  )
}

/** Message bubble for the last-message preview line. */
export function IconMessage(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4.5 6.5A2.5 2.5 0 0 1 7 4h10a2.5 2.5 0 0 1 2.5 2.5v8A2.5 2.5 0 0 1 17 17H9l-4.5 3z" />
    </Svg>
  )
}

/** Document glyph for worker rows. */
export function IconDocument(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6.5 3.5h7L18.5 8v12.5h-12z" />
      <path d="M13 3.5V8h5.5" />
      <path d="M9 12h6M9 15.5h4" />
    </Svg>
  )
}

/** Filled pin for unpin action. */
export function IconPinFill(props: IconProps) {
  return (
    <Svg {...props}>
      <path
        d="M9 3.5h6l-.8 5.2 3 2.6v1.7h-4.4V20L12 21.5V13H7.7v-1.7l3-2.6z"
        fill="currentColor"
        stroke="none"
      />
    </Svg>
  )
}

/** Outline pin for pin action. */
export function IconPinOutline(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9 3.5h6l-.8 5.2 3 2.6v1.7h-4.4V20L12 21.5V13H7.7v-1.7l3-2.6z" />
    </Svg>
  )
}

/** Close cross. */
export function IconClose(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m6 6 12 12M18 6 6 18" />
    </Svg>
  )
}

/** Confirmation check. */
export function IconCheck(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </Svg>
  )
}

/** Retry/refresh arrow. */
export function IconRetry(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" />
      <path d="M4.5 4.5v4h4" />
    </Svg>
  )
}

/** Small warning triangle for error states. */
export function IconWarning(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 4 21 20H3z" />
      <path d="M12 10v4.5M12 17.3v.2" />
    </Svg>
  )
}

/** Kanban-board glyph for the Bots Board entry and header button. */
export function IconBoard(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M9 4.5v15M15 4.5v15" />
      <path d="M5.5 8h1.5M11 8h2M17 8h1.5" />
    </Svg>
  )
}

/** Gear glyph for Bot settings entry. */
export function IconSettings(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M18 6l-1.6 1.6M7.6 16.4 6 18" />
    </Svg>
  )
}

/** Copy glyph for issue id copying. */
export function IconCopy(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M5 15.5V6a1.5 1.5 0 0 1 1.5-1.5H15" />
    </Svg>
  )
}

/** Question mark in a circle for human blockers. */
export function IconQuestion(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M9.6 9.5a2.5 2.5 0 1 1 3.4 2.4c-.7.3-1 .9-1 1.6M12 16.7v.2" />
    </Svg>
  )
}

/** Clock glyph for external waits and relative times. */
export function IconClock(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 1.8" />
    </Svg>
  )
}

/** External-link arrow glyph. */
export function IconExternal(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M13 5h6v6M19 5l-8 8" />
      <path d="M11 6H7a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-4" />
    </Svg>
  )
}
