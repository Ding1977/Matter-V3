/**
 * Load the workspace custom label catalog through a source and keep the shared
 * color snapshot in sync. Pages call this once; pickers and chips read the
 * snapshot synchronously.
 *
 * @module @matter/ui-matter/client/components/useLabelCatalog
 */

import { useCallback, useEffect, useState } from "react"
import type { LabelDto, MatterIssueSource } from "../contract/index.ts"
import { setCatalogLabels } from "../label-catalog.ts"

/** Result of loading the custom label catalog. */
export interface LabelCatalogState {
  /** All custom labels, including archived rows. */
  readonly labels: readonly LabelDto[]
  /** Replace the catalog after a create/recolor/archive write. */
  readonly setLabels: (labels: readonly LabelDto[]) => void
}

/**
 * Load custom labels from the source when available.
 * @param source - active data source.
 * @returns labels and a local setter that updates the shared snapshot too.
 */
export function useLabelCatalog(source?: MatterIssueSource): LabelCatalogState {
  const [labels, setLabelsState] = useState<readonly LabelDto[]>([])
  const setLabels = useCallback((next: readonly LabelDto[]): void => {
    setLabelsState(next)
    setCatalogLabels(next)
  }, [])
  useEffect(() => {
    let alive = true
    const list = source?.listLabels
    if (source === undefined || list === undefined) {
      setLabels([])
      return
    }
    list.call(source).then((entries) => {
      if (alive) setLabels(entries)
    }).catch(() => {
      if (alive) setLabels([])
    })
    return () => { alive = false }
  }, [source, setLabels])
  return { labels, setLabels }
}
