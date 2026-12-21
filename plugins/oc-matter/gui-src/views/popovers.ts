/**
 * Filter and display popovers for the issue views.
 *
 * @module @matter/oc-matter/gui-src/views/popovers
 */

import ui from "@opencode/ui"
import { ISSUE_PRIORITIES, ISSUE_STATUSES, ISSUE_TYPES } from "../types"
import { priorityLabelKey, typeLabelKey } from "../domain/labels"
import type { IssueFilter } from "../domain/issue-view"
import { statusText, tt, versionOf, type ViewEnv } from "./common"

function FilterGroup(env: ViewEnv, key: string, title: string, children: UiNode[]): UiNode {
  return ui.col({ key, w: "full", gap: 2 }, [
    ui.text(title, { key: `${key}-title`, size: 11, weight: "medium", lineHeight: 16, color: "text-weak" }),
    ui.col({ key: `${key}-rows`, w: "full", gap: 2 }, children),
  ])
}

/** Filter popover body. */
export function FilterPopover(env: ViewEnv, view: View): UiNode | null {
  const controller = env.controller
  const active = controller.activeView()
  return view.Memo("matter-filter-popover", versionOf(env, `filter:${active.id}:${JSON.stringify(active.filters)}`), () => {
    const current = controller.activeView()
    const hasFilters =
      current.filters.statuses.length > 0 ||
      current.filters.priorities.length > 0 ||
      current.filters.types.length > 0 ||
      current.filters.query.trim() !== ""
    function toggle(kind: "statuses" | "priorities" | "types", value: string) {
      controller.toggleFilterList(kind, value)
    }
    const statusRows = ISSUE_STATUSES.map(status =>
      ui.checkbox({
        key: `filter-status-${status}`,
        text: statusText(env, status),
        checked: current.filters.statuses.includes(status),
        onChange: () => toggle("statuses", status),
      }),
    )
    const priorityRows = ISSUE_PRIORITIES.map(priority =>
      ui.checkbox({
        key: `filter-priority-${priority}`,
        text: tt(env, priorityLabelKey(priority)),
        checked: current.filters.priorities.includes(priority),
        onChange: () => toggle("priorities", priority),
      }),
    )
    const typeRows = ISSUE_TYPES.map(type =>
      ui.checkbox({
        key: `filter-type-${type}`,
        text: tt(env, typeLabelKey(type) ?? type),
        checked: current.filters.types.includes(type),
        onChange: () => toggle("types", type),
      }),
    )
    return ui.col({ key: "filter-popover", w: "full", gap: 8, pad: 6 }, [
      ui.row({ key: "filter-head", w: "full", gap: 8, align: "center" }, [
        ui.text(tt(env, "filter.title"), { size: 12, weight: "medium", lineHeight: 18, color: "text-strong", grow: 1 }),
        ui.button({
          key: "filter-clear",
          text: tt(env, "filter.clear"),
          size: "small",
          variant: "ghost",
          disabled: !hasFilters,
          onPress: () => controller.clearFilters(),
        }),
      ]),
      ui.col({ key: "filter-sections", w: "full", gap: 10, maxH: 360, scrollY: true }, [
        FilterGroup(env, "filter-group-status", tt(env, "issue.field.status"), statusRows),
        FilterGroup(env, "filter-group-priority", tt(env, "issue.field.priority"), priorityRows),
        FilterGroup(env, "filter-group-type", tt(env, "issue.field.type"), typeRows),
      ]),
    ])
  })
}

/** Display popover body. */
export function DisplayPopover(env: ViewEnv, view: View): UiNode | null {
  const controller = env.controller
  return view.Memo("matter-display-popover", versionOf(env, `display:${JSON.stringify(controller.activeView())}`), () => {
    const current = controller.activeView()
    const groupOptions = [
      { value: "status", label: tt(env, "display.group.status") },
      { value: "priority", label: tt(env, "display.group.priority") },
      { value: "assignee", label: tt(env, "display.group.assignee") },
      { value: "none", label: tt(env, "display.group.none") },
    ]
    const sortOptions = [
      { value: "updated", label: tt(env, "display.sort.updated") },
      { value: "created", label: tt(env, "display.sort.created") },
      { value: "priority", label: tt(env, "display.sort.priority") },
      { value: "title", label: tt(env, "display.sort.title") },
    ]
    return ui.col({ key: "display-popover", w: "full", gap: 10, pad: 6 }, [
      ui.row({ key: "display-head", w: "full", gap: 8, align: "center" }, [
        ui.text(tt(env, "display.title"), { size: 12, weight: "medium", lineHeight: 18, color: "text-strong", grow: 1 }),
      ]),
      ui.col({ key: "display-group", w: "full", gap: 4 }, [
        ui.text(tt(env, "display.groupBy"), { key: "display-group-label", size: 12, lineHeight: 18, color: "text-weak" }),
        ui.select({
          key: "display-group-select",
          value: current.groupBy,
          options: groupOptions,
          onChange: event => {
            const value = event.value
            if (value === "status" || value === "priority" || value === "assignee" || value === "none") {
              controller.setGroupBy(value)
            }
          },
        }),
      ]),
      ui.col({ key: "display-sort", w: "full", gap: 4 }, [
        ui.text(tt(env, "display.sortBy"), { key: "display-sort-label", size: 12, lineHeight: 18, color: "text-weak" }),
        ui.select({
          key: "display-sort-select",
          value: current.sortBy,
          options: sortOptions,
          onChange: event => {
            const value = event.value
            if (value === "updated" || value === "created" || value === "priority" || value === "title") {
              controller.setSortBy(value)
            }
          },
        }),
      ]),
      ui.col({ key: "display-toggles", w: "full", gap: 4 }, [
        ui.checkbox({
          key: "display-show-completed",
          text: tt(env, "display.showCompleted"),
          checked: current.showCompleted,
          onChange: event => controller.patchActiveView({ showCompleted: event.checked === true }),
        }),
        ui.checkbox({
          key: "display-compact",
          text: tt(env, "display.compact"),
          checked: current.compact,
          onChange: event => controller.patchActiveView({ compact: event.checked === true }),
        }),
      ]),
      ui.divider({ key: "display-divider", color: "border-weak" }),
      ui.row({ key: "display-actions", w: "full", justify: "end" }, [
        ui.button({
          key: "display-reset",
          text: tt(env, "display.reset"),
          size: "small",
          variant: "ghost",
          onPress: () => controller.patchActiveView({ groupBy: "status", sortBy: "updated", showCompleted: true, compact: false }),
        }),
      ]),
    ])
  })
}

/** Keep the imported filter type used when extending filter controls. */
export type { IssueFilter }
