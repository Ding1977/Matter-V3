/**
 * Activity list rail: an ordered list whose vertical line runs behind the card
 * avatar column. Item semantics stay `<ol>` / `<li>` in the block container.
 *
 * @module @matter/ui-matter/client/detail/activity/ActivityRail
 */

import type { ReactNode } from "react"
import css from "./activity.module.css"

/**
 * Render the activity list rail around item list elements.
 * @param props - accessible list label and `<li>` children.
 * @returns ordered list with rail styling and container query scope.
 */
export function ActivityRail(props: { readonly label: string; readonly children: ReactNode }): ReactNode {
  return <ol className={css.list} aria-label={props.label}>{props.children}</ol>
}
