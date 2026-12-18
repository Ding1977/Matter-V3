/**
 * The detail column's width: a stored preference, the scroll area's measured
 * room, and the geometry that fits one to the other.
 *
 * The preference lives in localStorage under `matter.detail.width`: a reading
 * width is the user's, not one Session's, and this page injects no Session
 * store. Storage that cannot be read or written leaves the default in place.
 *
 * @module @matter/ui-matter/client/views/useDetailWidth
 */

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react"
import {
  DETAIL_WIDTH_DEFAULT,
  DETAIL_WIDTH_MAX,
  DETAIL_WIDTH_MIN,
  detailWidthGeometry,
  type DetailWidthGeometry,
} from "../domain/index.ts"

/** localStorage key for the detail column's width preference. */
const STORAGE_KEY = "matter.detail.width"

/** Read the stored preference; anything missing or unusable is the default. */
function readPreference(): number {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    const value = raw === null ? Number.NaN : Number(raw)
    return Number.isFinite(value) && value > 0 ? value : DETAIL_WIDTH_DEFAULT
  } catch {
    // Storage is blocked (quota, sandbox, privacy mode): the default applies this session.
    return DETAIL_WIDTH_DEFAULT
  }
}

/** Persist the preference; a blocked storage leaves it to the next read's default. */
function writePreference(width: number): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, String(width))
  } catch {
    // Storage is blocked: the width still applies for this session.
  }
}

/** What the detail view needs to draw and resize its column. */
export interface DetailWidth {
  /** Ref for the scroll area whose content width is the column's room. */
  readonly scrollRef: (element: HTMLDivElement | null) => void
  /** Inline style for the column: its resolved width. */
  readonly columnStyle: CSSProperties
  /** Resize bounds and the width drawn. */
  readonly geometry: DetailWidthGeometry
  /** Set the width preference, clamped to the content range. */
  readonly setWidth: (width: number) => void
}

/**
 * Resolve the detail column's width from the stored preference and the room
 * the scroll area reports.
 * @returns the scroll ref, the column style, the geometry and the setter.
 */
export function useDetailWidth(): DetailWidth {
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const [preference, setPreference] = useState<number>(readPreference)
  const [available, setAvailable] = useState<number | undefined>(undefined)

  useEffect(() => {
    if (scrollElement === null || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]
      const width = entry?.contentBoxSize?.[0]?.inlineSize ?? entry?.contentRect.width
      if (width !== undefined) setAvailable(width)
    })
    observer.observe(scrollElement)
    return () => { observer.disconnect() }
  }, [scrollElement])

  const geometry = detailWidthGeometry(available, preference)
  const columnStyle = useMemo<CSSProperties>(() => ({ width: `${geometry.width}px` }), [geometry.width])
  const setWidth = useCallback((width: number) => {
    const next = Math.min(Math.max(width, DETAIL_WIDTH_MIN), DETAIL_WIDTH_MAX)
    setPreference(next)
    writePreference(next)
  }, [])
  return { scrollRef: setScrollElement, columnStyle, geometry, setWidth }
}
