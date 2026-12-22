/**
 * Window-half entry for the Matter plugin.
 *
 * Wires host services to the controller, registers one issue panel, its
 * commands/menu entry, dialogs, popovers and settings page, and runs the
 * visible-panel event poll loop.
 *
 * @module @matter/oc-matter/gui-src/init
 */

import plugin from "@opencode/plugin"
import { MatterController, type EditorSet, type LayoutLike, type DialogLike, type ToastLike } from "./controller"
import { defaultViewsState } from "./domain/issue-view"
import { createRpcSource, type RpcCaller } from "./source"
import { PanelView } from "./views/panel"
import { CreateIssueDialog, LinkDocumentDialog, CloseGateDialog } from "./views/dialogs"
import { DisplayPopover, FilterPopover } from "./views/popovers"
import { MatterSettingsView } from "./views/settings"
import { MembersPanelView } from "./views/members"
import { versionOf, type ViewEnv } from "./views/common"

// The bundled plugin keeps the CommonJS export shape built-in GUI plugins use:
// `module.exports = plugin.defineWindow(...)`.
declare const module: { exports: unknown }

module.exports = plugin.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n")
  const Server = ctx.GetService("Server")
  const Store = ctx.GetService("Store")
  const Dialog = ctx.GetService("Dialog")
  const Menu = ctx.GetService("Menu")
  const Popover = ctx.GetService("Popover")
  const Toast = ctx.GetService("Toast")
  const Layout = ctx.GetService("Layout")
  const System = ctx.GetService("System")

  const changed = ctx.CreateSignal()
  const editors: EditorSet = {
    title: ctx.CreateEditor(""),
    content: ctx.CreateEditor(""),
    search: ctx.CreateEditor(""),
    closeReason: ctx.CreateEditor(""),
    createTitle: ctx.CreateEditor(""),
    createDescription: ctx.CreateEditor(""),
    createLabels: ctx.CreateEditor(""),
    createDueDate: ctx.CreateEditor(""),
  }

  const source = createRpcSource(Server as unknown as RpcCaller)
  const controller = new MatterController({
    source,
    editors,
    stores: {
      views: Store.Value("views", defaultViewsState()),
      prefs: Store.Value("prefs", { splitWidth: 320, contentPreview: false }),
      recent: Store.Value("recent", { issueIds: [] as string[] }),
      eventsCursor: Store.Value("eventsCursor", 0),
    },
    dialog: Dialog as unknown as DialogLike,
    toast: Toast as unknown as ToastLike,
    layout: Layout as unknown as LayoutLike,
    system: {
      RandomId: () => System.RandomId(),
      Now: () => System.Now(),
      OpenExternal: url => System.OpenExternal(url),
    },
    translate: (key, args) => I18n.T(key, args),
    changed,
  })
  const env: ViewEnv = { controller, i18n: I18n, menu: Menu, popover: Popover, dialog: Dialog }

  let disposed = false
  ctx.Disposing.Connect(() => {
    disposed = true
    controller.dispose()
    try {
      task.cancel(pollTask)
    } catch {
      // The pending wait may already be cancelled by host disposal.
    }
  })
  I18n.Changed.Connect(() => {
    changed.Fire()
  })

  const pollTask = task.spawn(async () => {
    while (!disposed) {
      try {
        await task.wait(1.5)
      } catch {
        break
      }
      if (disposed) break
      if (controller.panelVisible) {
        try {
          await controller.pollOnce()
        } catch {
          // Poll errors are recorded in controller state by pollOnce.
        }
      }
    }
  })

  void controller.ensureIssuesLoaded()
  void controller.loadSystemStatus()

  ctx.AddPanel({
    id: "issues",
    title: I18n.T("tab.title"),
    description: I18n.T("tab.description"),
    icon: "matter-issues",
    order: 30,
    launcher: true,
    wide: true,
    closed: { title: I18n.T("tab.title"), icon: "matter-issues" },
    mobile: { title: I18n.T("tab.title"), order: 30, kind: "tab", icon: "matter-issues" },
    render(view, props) {
      controller.panelVisible = props.active === true
      const extra = `${String(props.width)}:${String(props.active)}:${props.placement}:${String(view.dark)}:${props.sessionId}`
      return view.Memo("matter-issues-panel", versionOf(env, extra), () => PanelView(env, view, props))
    },
    onFocus() {
      controller.panelVisible = true
      void controller.ensureIssuesLoaded()
      void controller.pollOnce()
    },
    onClose() {
      controller.panelVisible = false
    },
  })

  ctx.AddPanel({
    id: "members",
    title: I18n.T("members.title"),
    description: I18n.T("members.description"),
    icon: "matter-issues",
    order: 31,
    launcher: true,
    wide: true,
    closed: { title: I18n.T("members.title"), icon: "matter-issues" },
    mobile: { title: I18n.T("members.title"), order: 31, kind: "tab", icon: "matter-issues" },
    render(view, props) {
      const extra = `${String(props.width)}:${String(props.active)}:${props.placement}:${String(view.dark)}`
      return view.Memo("matter-members-panel-view", versionOf(env, extra), () => MembersPanelView(env, view))
    },
    onFocus() {
      void controller.ensureMembersLoaded()
    },
  })

  ctx.AddMenuItem({
    menu: "session.panel",
    id: "open",
    title: I18n.T("tab.title"),
    icon: "matter-issues",
    order: 30,
    keybind: "matter.open",
    run(sessionId) {
      Layout.OpenPanel("issues", sessionId === undefined ? undefined : { sessionId })
    },
  })

  ctx.AddMenuItem({
    menu: "session.panel",
    id: "members",
    title: I18n.T("members.title"),
    icon: "matter-issues",
    order: 31,
    run(sessionId) {
      Layout.OpenPanel("members", sessionId === undefined ? undefined : { sessionId })
    },
  })

  ctx.AddCommand({
    id: "open",
    title: I18n.T("command.open"),
    description: I18n.T("command.openDescription"),
    group: I18n.T("command.group"),
    keywords: "matter issue issues ticket work item 工单",
    section: "navigation",
    bind: "mod+alt+i",
    requiresSession: true,
    slash: { name: "matter", arguments: true },
    run(input) {
      const raw = typeof input === "string" ? input.trim() : ""
      const lower = raw.toLowerCase()
      if (lower === "new" || lower === "create") {
        Layout.OpenPanel("issues")
        controller.openCreateIssue()
        return
      }
      if (lower.startsWith("issue ")) {
        const issueId = raw.slice(6).trim()
        Layout.OpenPanel("issues")
        if (issueId !== "") void controller.openIssue(issueId)
        return
      }
      Layout.OpenPanel("issues")
    },
  })

  ctx.AddDialog({
    id: "createIssue",
    title: I18n.T("create.title"),
    size: "tall",
    render: view => CreateIssueDialog(env, view),
    onDismiss: () => {
      controller.dismissCreateIssue()
      changed.Fire()
    },
  })

  ctx.AddDialog({
    id: "linkDocument",
    title: I18n.T("link.title"),
    size: "normal",
    render: view => LinkDocumentDialog(env, view),
    onDismiss: () => {
      controller.dismissLinkDialog()
      changed.Fire()
    },
  })

  ctx.AddDialog({
    id: "closeGate",
    title: I18n.T("closeGate.title"),
    size: "normal",
    render: view => CloseGateDialog(env, view),
    onDismiss: () => {
      controller.dismissCloseGate()
      changed.Fire()
    },
  })

  ctx.AddPopover({
    id: "filter",
    title: I18n.T("filter.title"),
    width: 300,
    render: view => FilterPopover(env, view),
  })

  ctx.AddPopover({
    id: "display",
    title: I18n.T("display.title"),
    width: 280,
    render: view => DisplayPopover(env, view),
  })

  ctx.AddSettingsPage({
    id: "matter",
    title: I18n.T("settings.title"),
    description: I18n.T("settings.description"),
    icon: "matter-settings",
    entries: [
      {
        id: "matter-connection-state",
        title: I18n.T("settings.connectionTitle"),
        description: I18n.T("settings.connectionDescription"),
      },
    ],
    render: view => MatterSettingsView(env, view),
  })
})
