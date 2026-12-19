/**
 * Top-level Matter issue panel: header, toolbar, list/board/detail layout,
 * loading/empty/error states and connection banner.
 *
 * Container width comes from PanelProps.width; wide panels split list and
 * detail with the host split pane, narrow panels drill into detail alone.
 *
 * @module @matter/oc-matter/gui-src/views/panel
 */

import ui from "@opencode/ui"
import { filterIssues, activeViewOf } from "../domain/issue-view"
import { IssueBoardView, IssueListView } from "./issue-list"
import { IssueDetailView } from "./issue-detail"
import {
  ConnectionBanner,
  asHostEditor,
  emptyState,
  errorState,
  loadingRows,
  tt,
  type ViewEnv,
} from "./common"

// Container breakpoint for showing list + detail side by side. Chosen for this
// plugin's split layout; it is not a DSH breakpoint.
const SPLIT_MIN_WIDTH = 760
const DETAIL_MIN_WIDTH = 320

function PanelHeader(env: ViewEnv): UiNode {
  const controller = env.controller
  const state = controller.state
  const active = controller.activeView()
  const total = state.issues.items.length
  const visible = state.issues.status === "ready" ? filterIssues(state.issues.items, active).length : 0
  const count =
    state.issues.status === "ready"
      ? tt(env, "issues.count", { visible, total })
      : tt(env, "loading.short")
  return ui.row(
    {
      key: "matter-panel-head",
      w: "full",
      h: 44,
      px: 12,
      gap: 8,
      align: "center",
      shrink: false,
      fill: "bg-base",
    },
    [
      ui.icon("matter-issues", { size: 16, color: "icon-base" }),
      ui.text(tt(env, "tab.title"), {
        size: 13,
        weight: "medium",
        lineHeight: 20,
        color: "text-strong",
      }),
      ui.text(count, { key: "head-count", size: 12, lineHeight: 18, color: "text-weaker", tabular: true }),
      ui.spacer(),
      ui.iconButton({
        key: "head-refresh",
        icon: "matter-refresh",
        label: tt(env, "common.refresh"),
        size: "small",
        variant: "ghost",
        disabled: state.issues.status === "loading",
        onPress: () => {
          void controller.refreshIssues()
        },
      }),
      ui.button({
        key: "head-new",
        text: tt(env, "issue.new"),
        icon: "matter-plus",
        size: "small",
        variant: "primary",
        onPress: () => controller.openCreateIssue(),
      }),
    ],
  )
}

function ViewToolbar(env: ViewEnv): UiNode {
  const controller = env.controller
  const active = controller.activeView()
  const views = controller.state.views
  const viewItems = views.views.map(view => ({
    id: view.id,
    label: view.name ?? tt(env, "view.defaultName"),
  }))
  return ui.col(
    {
      key: "issue-toolbar",
      w: "full",
      gap: 6,
      px: 12,
      pt: 4,
      pb: 8,
      shrink: false,
      fill: "bg-base",
    },
    [
      ui.row({ key: "toolbar-views", w: "full", gap: 4, align: "center" }, [
        ui.tabs({
          key: "view-tabs",
          value: views.activeId,
          items: viewItems,
          variant: "pill",
          size: "small",
          grow: 1,
          minW: 0,
          onChange: event => {
            if (typeof event.value === "string") controller.setActiveView(event.value)
          },
        }),
        ui.iconButton({
          key: "view-add-btn",
          icon: "matter-plus",
          label: tt(env, "view.add"),
          size: "small",
          variant: "ghost",
          onPress: () => {
            void controller.addView()
          },
        }),
        ui.iconButton({
          key: "view-actions-btn",
          icon: "matter-more",
          label: tt(env, "view.actions"),
          size: "small",
          variant: "ghost",
          onPress: () => {
            void (async () => {
              const items: MenuEntry[] = [{ id: "rename", title: tt(env, "view.rename") }]
              if (active.id !== "default") {
                items.push({ id: "delete", title: tt(env, "view.delete"), danger: true })
              }
              const picked = await env.menu.OpenAsync({
                anchorKey: "view-actions-btn",
                label: tt(env, "view.actions"),
                minWidth: 170,
                items,
              })
              if (picked === "rename") await controller.renameActiveView()
              else if (picked === "delete") await controller.deleteActiveView()
            })()
          },
        }),
      ]),
      ui.row({ key: "toolbar-controls", w: "full", gap: 6, align: "center", wrap: true }, [
        ui.field({
          key: "issue-search-field",
          editor: asHostEditor(controller.editors.search),
          variant: "filter",
          placeholder: tt(env, "issue.searchPlaceholder"),
          clearable: active.filters.query !== "",
          size: "small",
          grow: 1,
          minW: 120,
        }),
        ui.iconButton({
          key: "matter-filter-btn",
          icon: "matter-filter",
          label: tt(env, "filter.title"),
          size: "small",
          variant: active.filters.statuses.length + active.filters.priorities.length + active.filters.types.length > 0 ? "outline" : "ghost",
          help: tt(env, "filter.title"),
          onPress: () => {
            env.popover.Toggle({
              id: "filter",
              anchorKey: "matter-filter-btn",
              triggerKey: "matter-filter-btn",
            })
          },
        }),
        ui.iconButton({
          key: "matter-display-btn",
          icon: "matter-display",
          label: tt(env, "display.title"),
          size: "small",
          variant: "ghost",
          help: tt(env, "display.title"),
          onPress: () => {
            env.popover.Toggle({
              id: "display",
              anchorKey: "matter-display-btn",
              triggerKey: "matter-display-btn",
            })
          },
        }),
        ui.segmented({
          key: "issue-mode",
          value: active.mode,
          showLabels: true,
          shrink: false,
          items: [
            { id: "list", label: tt(env, "view.list"), icon: "matter-list" },
            { id: "board", label: tt(env, "view.board"), icon: "matter-board" },
          ],
          onChange: event => {
            const value = event.value
            if (value === "list" || value === "board") controller.setViewMode(value)
          },
        }),
      ]),
    ],
  )
}

function ListPane(env: ViewEnv, view: View): UiNode {
  const controller = env.controller
  const state = controller.state
  const active = activeViewOf(state.views)
  const inBoard = active.mode === "board"
  const filtered = filterIssues(state.issues.items, active)

  let content: UiNode
  if (state.issues.status === "idle" || state.issues.status === "loading") {
    content = ui.col({ key: "issues-loading-wrap", w: "full", grow: 1, minH: 0 }, [
      loadingRows(env, "issues-loading", 6),
    ])
  } else if (state.issues.status === "error" && state.issues.items.length === 0) {
    content = errorState(env, "issues-error", tt(env, "issues.loadFailed"), state.issues.failure, () => {
      void controller.refreshIssues()
    })
  } else if (state.issues.items.length === 0) {
    content = emptyState(
      env,
      "issues-empty",
      tt(env, "issues.emptyTitle"),
      tt(env, "issues.emptyBody"),
      ui.button({
        key: "empty-new",
        text: tt(env, "issue.new"),
        icon: "matter-plus",
        size: "small",
        variant: "primary",
        onPress: () => controller.openCreateIssue(),
      }),
    )
  } else if (filtered.length === 0) {
    content = emptyState(
      env,
      "issues-no-match",
      tt(env, "issues.noMatchTitle"),
      tt(env, "issues.noMatchBody"),
      ui.button({
        key: "empty-clear-filters",
        text: tt(env, "filter.clearAll"),
        size: "small",
        variant: "outline",
        onPress: () => controller.clearFilters(),
      }),
    )
  } else if (inBoard) {
    content = IssueBoardView(env, view)
  } else {
    content = IssueListView(env, view)
  }

  return ui.col(
    {
      key: "list-pane",
      w: "full",
      h: "full",
      minH: 0,
      fill: "bg-base",
    },
    [ViewToolbar(env), content],
  )
}

function MainArea(env: ViewEnv, view: View, props: PanelProps): UiNode {
  const controller = env.controller
  const selected = controller.state.selectedIssueId
  if (selected !== null) {
    if (props.width >= SPLIT_MIN_WIDTH) {
      const prefs = controller.state.prefs
      const maxSize = Math.max(240, props.width - DETAIL_MIN_WIDTH)
      const size = Math.max(240, Math.min(prefs.splitWidth, maxSize))
      return ui.splitPane(
        {
          key: "matter-split",
          dir: "horizontal",
          w: "full",
          grow: 1,
          minH: 0,
          size,
          minSize: 240,
          maxSize,
          onResize: event => {
            if (typeof event.size === "number") controller.setSplitWidth(event.size)
          },
        },
        [
          ListPane(env, view),
          ui.col(
            {
              key: "detail-pane",
              w: "full",
              h: "full",
              minH: 0,
              fill: "bg-base",
            },
            [IssueDetailView(env, { narrow: props.width - size < 520 })],
          ),
        ],
      )
    }
    return ui.col({ key: "detail-narrow", w: "full", h: "full", grow: 1, minH: 0 }, [
      IssueDetailView(env, { showBack: true, narrow: true }),
    ])
  }
  return ui.col({ key: "list-full", w: "full", h: "full", grow: 1, minH: 0 }, [ListPane(env, view)])
}

/** Draw the panel body for the active issue route. */
export function PanelView(env: ViewEnv, view: View, props: PanelProps): UiNode {
  return ui.col(
    {
      key: "matter-panel",
      w: "full",
      h: "full",
      minH: 0,
      fill: "bg-base",
    },
    [
      PanelHeader(env),
      ui.divider({ key: "matter-panel-divider", color: "border-weak" }),
      ConnectionBanner(env, env.controller.state.connection),
      MainArea(env, view, props),
    ],
  )
}
