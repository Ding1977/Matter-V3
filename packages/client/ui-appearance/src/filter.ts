/**
 * Theme search shared by the catalog and the picker row.
 *
 * @module @matter/ui-appearance/filter
 */

import type { ThemeFamily } from "./types.ts"

/** Filter families by display name or id. */
export function filterFamilies(families: readonly ThemeFamily[], query: string): readonly ThemeFamily[] {
  const normalized = query.trim().toLowerCase()
  if (normalized.length === 0) return families
  return families.filter((family) => family.name.toLowerCase().includes(normalized) || family.id.toLowerCase().includes(normalized))
}
