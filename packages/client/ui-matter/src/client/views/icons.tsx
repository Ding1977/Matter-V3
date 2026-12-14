/**
 * Inline glyphs used by the Matter views. Decorative only: every interactive
 * use carries its label from the dictionary on the button.
 *
 * @module @matter/ui-matter/client/views/icons
 */

import type { ReactNode } from "react"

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
 * Render a circular refresh arrow.
 * @param props - optional class.
 * @returns the glyph.
 */
export function RefreshIcon({ className }: GlyphProps): ReactNode {
  return (
    <svg {...stroke} className={className}>
      <path d="M13.2 8a5.2 5.2 0 1 1-1.52-3.68" />
      <path d="M13.2 2.8v3h-3" />
    </svg>
  )
}

/**
 * Render a plus.
 * @param props - optional class.
 * @returns the glyph.
 */
export function PlusIcon({ className }: GlyphProps): ReactNode {
  return (
    <svg {...stroke} className={className}>
      <path d="M8 3v10M3 8h10" />
    </svg>
  )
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
