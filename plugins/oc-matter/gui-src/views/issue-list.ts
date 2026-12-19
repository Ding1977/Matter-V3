/**
 * Issue list and board views.
 *
 * Rows follow the host's compact list metrics (`ui.table` rows 26 / 32),
 * semantic surface tokens and native drag/drop for board moves.
 *
 * @module @matter/oc-matter/gui-src/views/issue-list
 */

import ui from "@opencode/ui"
import type { IssueDto } from "../types"
import {
  activeViewOf,
  boardColumns,
  listRows,
  type IssueListRow,
  type IssueViewConfig,
} from "../domain/issue-view"
import {
  memberDisplay,
  priorityColor,
  priorityIconName,
  priorityLabelKey,
  statusColor,
  statusIconName,
  statusLabelKey,
  typeLabelKey,
  typeIconName,
} from "../domain/labels"
import { MemberAvatar, tt, versionOf, type ViewEnv } from "./common"

function groupLabel(env: ViewEnv, view: IssueViewConfig, key: string): string {
  if (view.groupBy === "status") {
    const labelKey = statusLabelKey(key)
    return labelKey === undefined ? key : tt(env, labelKey)
  }
  if (view.groupBy === "priority") return tt(env, priorityLabelKey(key))
  if (view.groupBy === "assignee") return key === "" ? tt(env, "issue.unassigned") : memberDisplay(key)
  return tt(env, "view.allIssues")
}

function GroupIcon(env: ViewEnv, view: IssueViewConfig, key: string): UiNode {
  if (view.groupBy === "status") {
    return ui.icon(statusIconName(key), { size: 13, color: statusColor(key), shrink: false })
  }
  if (view.groupBy === "priority") {
    return ui.icon(priorityIconName(key), { size: 13, color: priorityColor(key), shrink: false })
  }
  if (view.groupBy === "assignee") return key === "" ? ui.icon("matter-user", { size: 13, color: "icon-weaker" }) : MemberAvatar(key)
  return ui.icon("matter-list", { size: 13, color: "icon-weaker" })
}

/** One issue row shared by grouped list rows. */
export function IssueRow(env: ViewEnv, issue: IssueDto, view: IssueViewConfig): UiNode {
  const controller = env.controller
  const selected = controller.state.selectedIssueId === issue.id
  const height = view.compact ? 26 : 32
  const children: UiNode[] = [
    ui.icon(priorityIconName(issue.priority), { size: 13, color: priorityColor(issue.priority) }),
    ui.icon(statusIconName(issue.status), { size: 14, color: statusColor(issue.status) }),
    ui.text(issue.id, { size: 12, lineHeight: 18, mono: true, color: "text-weaker", noWrap: true, shrink: false }),
    ui.text(issue.title, {
      size: 13,
      lineHeight: 18,
      color: "text-base",
      truncate: true,
      grow: 1,
      minW: 0,
    }),
  ]
  if (!view.compact) {
    const trailing: UiNode[] = []
    for (const label of issue.labels.slice(0, 2)) {
      trailing.push(ui.badge({ key: `label-${label}`, text: label, variant: "subtle" }))
    }
    if (issue.labels.length > 2) {
      trailing.push(ui.text(`+${String(issue.labels.length - 2)}`, { size: 11, lineHeight: 18, color: "text-weaker" }))
    }
    if (issue.dueDate !== undefined) {
      trailing.push(ui.text(issue.dueDate, { size: 11, lineHeight: 18, mono: true, color: "text-weak", noWrap: true }))
    }
    const assignee = issue.assignees?.[0]
    if (assignee !== undefined && assignee !== "") {
      trailing.push(MemberAvatar(assignee, `avatar-${issue.id}`))
    }
    const typeKey = typeLabelKey(issue.issueType)
    if (typeKey !== undefined) {
      trailing.push(ui.icon(typeIconName(issue.issueType), { size: 13, color: "icon-weak" }))
    }
    children.push(ui.row({ key: "trailing", gap: 6, align: "center", shrink: false }, trailing))
  }
  return ui.row(
    {
      key: `issue-row-${issue.id}`,
      w: "full",
      h: height,
      px: 8,
      gap: 7,
      align: "center",
      radius: 4,
      selected,
      hover: "surface-hover",
      press: "surface-press",
      hoverTransition: "instant",
      focusable: true,
      role: "button",
      label: `${issue.id} ${issue.title}`,
      onPress: () => {
        void controller.openIssue(issue.id)
      },
    },
    children,
  )
}

function GroupRow(env: ViewEnv, view: IssueViewConfig, row: Extract<IssueListRow, { kind: "group" }>): UiNode {
  const controller = env.controller
  const groupKey = row.key
  const rawKey = groupKey.slice(groupKey.indexOf(":") + 1)
  return ui.row(
    {
      key: `group-${row.key}`,
      w: "full",
      h: 26,
      px: 6,
      gap: 6,
      align: "center",
      radius: 4,
      hover: "surface-hover",
      hoverTransition: "instant",
      role: "button",
      focusable: true,
      label: tt(env, "issue.toggleGroup", { group: groupLabel(env, view, rawKey) }),
      onPress: () => {
        controller.toggleGroupCollapsed(row.key)
      },
    },
    [
      ui.icon(row.collapsed ? "matter-chevron-right" : "matter-chevron-down", { size: 12, color: "icon-weak" }),
      GroupIcon(env, view, rawKey),
      ui.text(groupLabel(env, view, rawKey), {
        size: 12,
        weight: "medium",
        lineHeight: 18,
        color: "text-base",
        truncate: true,
        grow: 1,
      }),
      ui.text(String(row.count), { size: 11, lineHeight: 18, color: "text-weaker", tabular: true }),
    ],
  )
}

/** Virtualized issue list for the active view. */
export function IssueListView(env: ViewEnv, view: View): UiNode {
  const controller = env.controller
  const active = activeViewOf(controller.state.views)
  const rows = listRows(controller.state.issues.items, active, controller.state.collapsedGroups)
  const version = versionOf(env, `list:${active.id}:${JSON.stringify(active)}:${controller.state.collapsedGroups ? JSON.stringify(controller.state.collapsedGroups) : ""}`)
  return view.Memo("issue-list-view", version, () =>
    ui.virtualList({
      key: "issue-list",
      w: "full",
      grow: 1,
      minH: 0,
      count: rows.length,
      estimatedRowHeight: active.compact ? 26 : 32,
      version,
      rowKey: (index: number) => rows[index]?.key ?? `row-${String(index)}`,
      renderRow: (index: number) => {
        const row = rows[index]
        if (row === undefined) return ui.spacer({ key: `empty-${String(index)}` })
        if (row.kind === "group") return GroupRow(env, active, row)
        return IssueRow(env, row.issue, active)
      },
    }),
  ) ?? ui.spacer({ key: "issue-list-empty" })
}

/** Board card for one issue. */
function IssueCard(env: ViewEnv, issue: IssueDto, closed: boolean): UiNode {
  const controller = env.controller
  const labels: UiNode[] = issue.labels.slice(0, 2).map(label => ui.badge({ key: label, text: label, variant: "subtle" }))
  const meta: UiNode[] = []
  if (issue.dueDate !== undefined) {
    meta.push(ui.text(issue.dueDate, { size: 11, lineHeight: 16, mono: true, color: "text-weak" }))
  }
  const assignee = issue.assignees?.[0]
  if (assignee !== undefined && assignee !== "") meta.push(MemberAvatar(assignee, "assignee"))
  const card = ui.col(
    {
      key: `card-${issue.id}`,
      w: "full",
      gap: 5,
      pad: 8,
      radius: 6,
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 0.5,
      hover: "surface-hover",
      press: "surface-press",
      hoverTransition: "instant",
      focusable: true,
      role: "button",
      label: `${issue.id} ${issue.title}`,
      onPress: () => {
        void controller.openIssue(issue.id)
      },
    },
    [
      ui.row({ key: "card-head", w: "full", gap: 6, align: "center" }, [
        ui.icon(priorityIconName(issue.priority), { size: 13, color: priorityColor(issue.priority) }),
        ui.text(issue.id, { size: 11, lineHeight: 16, mono: true, color: "text-weaker", noWrap: true }),
        ui.spacer(),
        ui.icon(typeIconName(issue.issueType), { size: 13, color: "icon-weak" }),
      ]),
      ui.text(issue.title, { key: "card-title", size: 13, lineHeight: 18, color: "text-base", wrap: true }),
      labels.length > 0 ? ui.row({ key: "card-labels", w: "full", gap: 4, wrap: true }, labels) : null,
      meta.length > 0 ? ui.row({ key: "card-meta", w: "full", gap: 6, align: "center" }, meta) : null,
    ],
  )
  return ui.dragItem(
    {
      key: `drag-${issue.id}`,
      w: "full",
      group: "matter-issue-status",
      data: issue.id,
      label: issue.title,
      disabled: closed,
    },
    [card],
  )
}

/** Board grouped by workflow status with drag-and-drop status changes. */
export function IssueBoardView(env: ViewEnv, view: View): UiNode {
  const controller = env.controller
  const active = activeViewOf(controller.state.views)
  const version = versionOf(env, `board:${active.id}:${JSON.stringify(active)}`)
  return view.Memo("issue-board-view", version, () => {
    const columns = boardColumns(controller.state.issues.items, active).map(column => {
      const closed = column.closed === true
      const label = closed
        ? tt(env, "board.closed")
        : statusLabelKey(column.status ?? "") === undefined
          ? (column.status ?? "")
          : tt(env, statusLabelKey(column.status ?? "") ?? "")
      const header = ui.row({ key: "column-head", w: "full", gap: 6, align: "center", px: 2 }, [
        ui.icon(
          closed ? "matter-status-canceled" : statusIconName(column.status ?? ""),
          { size: 13, color: closed ? "icon-weaker" : statusColor(column.status ?? "") },
        ),
        ui.text(label, { size: 12, weight: "medium", lineHeight: 18, color: "text-base", grow: 1, truncate: true }),
        ui.text(String(column.issues.length), { size: 11, lineHeight: 18, color: "text-weaker", tabular: true }),
      ])
      const cards = column.issues.map(issue => IssueCard(env, issue, closed))
      const body =
        cards.length > 0
          ? ui.col({ key: "cards", w: "full", gap: 6 }, cards)
          : ui.text(tt(env, "board.empty"), {
              key: "empty",
              size: 12,
              lineHeight: 18,
              color: "text-weaker",
              px: 4,
              py: 10,
            })
      return ui.dropZone(
        {
          key: `drop-${column.key}`,
          w: 248,
          shrink: false,
          group: "matter-issue-status",
          disabled: closed,
          onDrop: event => {
            if (closed) return
            const issueId = event.data
            const status = column.status
            if (typeof issueId === "string" && issueId !== "" && status !== undefined) {
              void controller.requestStatusChange(issueId, status)
            }
          },
        },
        [
          ui.col(
            {
              key: `column-${column.key}`,
              w: "full",
              gap: 8,
              pad: 8,
              radius: 8,
              fill: "bg-weak",
              border: "border-weak",
              borderWidth: 0.5,
              minH: 120,
            },
            [header, body],
          ),
        ],
      )
    })
    return ui.row(
      {
        key: "issue-board",
        w: "full",
        grow: 1,
        gap: 10,
        px: 12,
        pb: 12,
        align: "start",
        scrollX: true,
      },
      columns,
    )
  }) ?? ui.spacer({ key: "issue-board-empty" })
}
