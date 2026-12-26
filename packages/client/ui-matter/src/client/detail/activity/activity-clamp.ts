/**
 * Pure clamp rules for activity text. A block only collapses when hiding its
 * tail would hide at least three full line-heights; short overflow (one or two
 * hidden lines) stays whole with no toggle.
 *
 * @module @matter/ui-matter/client/detail/activity/activity-clamp
 */

/** Tolerance for fractional line-height math at an exact multiple. */
export const FLOAT_EPSILON = 1e-6

/** Lines shown by a collapsed activity body. */
export const ACTIVITY_CLAMP_LINES = 3

/**
 * How many of `total` rows show under `limit`; when fewer than `minHidden`
 * would hide, every row shows.
 * @param total - total row count.
 * @param limit - rows visible under the limit.
 * @param minHidden - fewest rows worth hiding behind a toggle.
 * @returns row count to show.
 */
export function shownRowCount(total: number, limit: number, minHidden = 2): number {
  const count = Math.max(0, total)
  const cap = Math.max(0, limit)
  return count - cap < Math.max(1, minHidden) ? count : cap
}

/**
 * Whether text of `fullHeight` collapses to `clampedHeight`: only when hidden
 * height is at least `minHiddenLines` line-heights.
 * @param fullHeight - complete content height in pixels.
 * @param clampedHeight - collapsed height in pixels.
 * @param lineHeight - one line in pixels; non-positive values never collapse.
 * @param minHiddenLines - fewest hidden lines worth a toggle.
 * @param tolerancePx - extra height tolerance for subpixel rounding.
 * @returns true when a toggle is needed.
 */
export function textCollapses(
  fullHeight: number,
  clampedHeight: number,
  lineHeight: number,
  minHiddenLines = 3,
  tolerancePx = 0,
): boolean {
  if (!(lineHeight > 0) || fullHeight <= clampedHeight) return false
  const visibleLines = Math.max(0, clampedHeight) / lineHeight
  const totalLines = (fullHeight + Math.max(0, tolerancePx)) / lineHeight + FLOAT_EPSILON
  return shownRowCount(totalLines, visibleLines, minHiddenLines) < totalLines
}
