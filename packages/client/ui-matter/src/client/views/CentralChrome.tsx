/**
 * Small chrome pieces contributed by the Matter client plugin to the shell:
 * the five system-sidebar entry icons, the right-sidebar guide launcher and
 * the compatibility page for previously saved right-sidebar tabs.
 *
 * @module @matter/ui-matter/client/views/CentralChrome
 */

import type { ReactNode } from "react"
import type { Translate } from "../locale.ts"
import css from "./central-chrome.module.css"

/** Shared props injected into the launcher components. */
export interface MatterLauncherProps {
  /** Dictionary lookup bound to the Matter namespace. */
  readonly translate: Translate
  /** Select the target central panel. */
  readonly onOpen: () => void
}

/** Props provided by the guide slot owner. */
export interface MatterGuideCardProps extends MatterLauncherProps {
  readonly title?: string
  readonly description?: string
}

/**
 * Guide-page card that opens the central Issues panel.
 * @param props - resolved guide copy and injected launcher.
 * @returns the card button.
 */
export function MatterGuideCard(props: MatterGuideCardProps): ReactNode {
  const { translate, onOpen, title, description } = props
  return (
    <button
      type="button"
      className={css.guideCard}
      data-matter-guide-entry=""
      onClick={onOpen}
    >
      <span className={css.guideIcon} aria-hidden="true"><IssuesGlyph size={18} /></span>
      <span className={css.guideText}>
        <span className={css.guideTitle}>{title ?? translate("guideListTitle")}</span>
        <span className={css.guideDescription}>{description ?? translate("guideListDescription")}</span>
      </span>
    </button>
  )
}

/**
 * Compatibility body for a previously saved right-sidebar Matter tab.
 * @param props - dictionary and open action.
 * @returns a short notice with the central-panel entry.
 */
export function MatterMovedTab(props: MatterLauncherProps): ReactNode {
  const { translate, onOpen } = props
  return (
    <div className={css.moved} data-matter-moved-tab="">
      <span className={css.movedIcon} aria-hidden="true"><IssuesGlyph size={22} /></span>
      <p className={css.movedTitle}>{translate("movedTitle")}</p>
      <p className={css.movedBody}>{translate("movedBody")}</p>
      <button type="button" className={css.movedButton} onClick={onOpen}>
        {translate("openInCentral")}
      </button>
    </div>
  )
}

interface GlyphProps {
  readonly size?: number
}

/**
 * Work-item sidebar glyph.
 * @param props - optional pixel size.
 * @returns the glyph.
 */
export function IssuesGlyph({ size = 18 }: GlyphProps): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false">
      <rect x="2.5" y="2.5" width="13" height="13" rx="3" stroke="currentColor" strokeWidth="1.35" />
      <path d="M5.6 6.8h6.8M5.6 9.3h4.6M5.6 11.8h5.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  )
}

/**
 * Projects sidebar glyph.
 * @param props - optional pixel size.
 * @returns the glyph.
 */
export function ProjectsGlyph({ size = 18 }: GlyphProps): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false">
      <path d="M2.8 5.2a1.4 1.4 0 0 1 1.4-1.4h3l1.4 1.5h5.2a1.4 1.4 0 0 1 1.4 1.4v6.4a1.4 1.4 0 0 1-1.4 1.4H4.2a1.4 1.4 0 0 1-1.4-1.4Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * Members sidebar glyph.
 * @param props - optional pixel size.
 * @returns the glyph.
 */
export function MembersGlyph({ size = 18 }: GlyphProps): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false">
      <circle cx="7" cy="6.4" r="2.4" stroke="currentColor" strokeWidth="1.35" />
      <path d="M2.8 14.2c.4-2.1 2-3.4 4.2-3.4s3.8 1.3 4.2 3.4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      <path d="M12.2 5.2a2.1 2.1 0 0 1 0 4.1M13 10.8c1.4.4 2.4 1.5 2.7 3.1" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  )
}

/**
 * Teams sidebar glyph.
 * @param props - optional pixel size.
 * @returns the glyph.
 */
export function TeamsGlyph({ size = 18 }: GlyphProps): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false">
      <circle cx="9" cy="4.3" r="1.8" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="4.5" cy="12.2" r="1.8" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="13.5" cy="12.2" r="1.8" stroke="currentColor" strokeWidth="1.35" />
      <path d="M7.9 5.8 5.3 10.4M10.1 5.8l2.6 4.6M6.3 12.2h5.4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  )
}

/**
 * Documents sidebar glyph.
 * @param props - optional pixel size.
 * @returns the glyph.
 */
export function DocsGlyph({ size = 18 }: GlyphProps): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false">
      <path d="M4.5 2.8h5.2l3.8 3.7v8.7a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1V3.8a1 1 0 0 1 1-1Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
      <path d="M9.5 2.8v4h4M6.5 10h5M6.5 12.4h3.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  )
}
