/**
 * Project icon renderer. Stored project icons use the shared property icon
 * catalog ids (`dsh:<name>` or `lucide:<Name>`); legacy custom glyph strings
 * still render as plain text so existing projects stay readable.
 *
 * @module @matter/ui-matter/client/components/ProjectIcon
 */

import type { ReactNode } from "react"
import { renderPropertyIcon } from "./PropertyIcon.tsx"

/**
 * Render one stored project icon.
 * @param props - stored icon string, square size and wrapper class.
 * @returns the icon span, or null when the project has no icon.
 */
export function ProjectIconGlyph(props: {
  readonly icon: string | undefined
  readonly size?: number
  readonly className?: string
}): ReactNode {
  const { icon, size = 14, className } = props
  if (icon === undefined || icon === "") return null
  const rendered = renderPropertyIcon(icon, size)
  return (
    <span className={className} data-project-icon={icon} aria-hidden="true">
      {rendered === null ? icon : rendered}
    </span>
  )
}
