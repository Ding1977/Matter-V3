/**
 * In-memory catalog of custom labels used by synchronous color lookups in list
 * rows and detail capsules. Pages load it through `useLabelCatalog`, which
 * updates both React state and this shared snapshot.
 *
 * @module @matter/ui-matter/client/label-catalog
 */

import type { LabelDto } from "./contract/index.ts"
import { areaColor, labelColorFor, labelColorHex, typeColor } from "./domain/labels.ts"

let customLabels: readonly LabelDto[] = []

/** Replace the snapshot read by row/capsule color helpers. */
export function setCatalogLabels(labels: readonly LabelDto[]): void {
  customLabels = labels
}

/** Current custom-label snapshot. */
export function catalogLabels(): readonly LabelDto[] {
  return customLabels
}

/** Hex color for a label name (system collaboration or custom). */
export function catalogLabelHex(name: string): string {
  return labelColorHex(labelColorFor(name, customLabels))
}

/** Hex color for an area value. */
export function catalogAreaHex(name: string): string {
  return labelColorHex(areaColor(name))
}

/** Hex color for an issue type value. */
export function catalogTypeHex(type: string): string {
  return labelColorHex(typeColor(type))
}
