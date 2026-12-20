/**
 * Window-half entry for Matter v3 (DSH Web launcher).
 *
 * On window load it runs the profile sync script, starts the bundled DSH Web
 * process via the host process service, watches stdout for the tokenized entry
 * URL and opens that URL once in the session's built-in browser tab. The token
 * stays in memory only. The session's side-panel menu and the `/matter-v3`
 * command open or reuse the running server manually.
 *
 * @module @matter/oc-dsh-web/init
 */

import plugin from "@opencode/plugin"
import { baseUrlOf, childEnv, dshWebArgs, extractTokenUrl, normalizeOptions } from "./core"

declare const module: { exports: unknown }

const OUTPUT_BUFFER_LIMIT = 8192
const SYNC_SCRIPT_FILE = "sync-web-profile.mjs"
const AUTO_OPEN_WAIT_ATTEMPTS = 240

module.exports = plugin.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n")
  const App = ctx.GetService("App")
  const Process = ctx.GetService("Process")
  const Browser = ctx.GetService("Browser")
  const Sessions = ctx.GetService("Sessions")
  const Toast = ctx.GetService("Toast")

  const options = normalizeOptions(ctx.options)
  let disposed = false
  let preparing = false
  let proc: ProcessHandle | null = null
  let tokenUrl: string | null = null
  let baseUrl: string | null = null
  let openedOnce = false
  const openedSessions = new Set<string>()
  let opening = false
  let failedShown = false
  let outputBuffer = ""
  let autoOpenTask: TaskHandle | null = null

  function showError(message: string): void {
    Toast.Error(I18n.T("plugin.title"), message)
  }

  function activeRouteSessionId(): string | null {
    const route = App.Route()
    if (route === null || route === undefined || route.kind !== "session") return null
    const sessionId = route.sessionId
    return typeof sessionId === "string" && sessionId !== "" ? sessionId : null
  }

  async function ensureSyncScript(): Promise<string | null> {
    if (options.syncScript !== undefined) return options.syncScript
    if (!options.syncProfile) return null
    const result = await App.WriteDataFileAsync(SYNC_SCRIPT_FILE, __OC_DSH_WEB_SYNC_SCRIPT__)
    if (!result.ok) throw new Error(result.error ?? "sync script write failed")
    const dir = App.PluginDataDir().replace(/[\\/]+$/, "")
    return `${dir}/${SYNC_SCRIPT_FILE}`
  }

  function tryOpen(useBase: boolean, notify: boolean, explicitSessionId?: string): boolean {
    if (disposed || opening || tokenUrl === null) return false
    const routeSessionId = activeRouteSessionId()
    if (routeSessionId === null) return false
    const targetSessionId = explicitSessionId ?? routeSessionId
    const target = useBase && baseUrl !== null ? baseUrl : tokenUrl
    if (!Browser.Available()) {
      if (notify) showError(I18n.T("error.browserUnavailable"))
      return false
    }
    const spec: BrowserOpenSpec = { url: target }
    try {
      Browser.Prepare(60)
    } catch {
      // Preparing the engine is advisory; OpenAsync still reports availability.
    }
    opening = true
    task.spawn(async () => {
      try {
        const tab = await Browser.OpenAsync(spec)
        if (tab !== null && tab !== undefined) {
          openedOnce = true
          openedSessions.add(targetSessionId)
        } else if (notify) {
          showError(I18n.T("error.openFailed"))
        }
      } catch {
        showError(I18n.T("error.openFailed"))
      } finally {
        opening = false
      }
    })
    return true
  }

  function scheduleAutoOpen(): void {
    if (!options.autoOpen || disposed || tokenUrl === null || autoOpenTask !== null) return
    const currentSessionId = activeRouteSessionId()
    if (currentSessionId !== null && openedSessions.has(currentSessionId)) return
    autoOpenTask = task.spawn(async () => {
      try {
        for (let attempt = 0; attempt < AUTO_OPEN_WAIT_ATTEMPTS; attempt++) {
          if (disposed || tokenUrl === null || !options.autoOpen) break
          const sessionId = activeRouteSessionId()
          if (sessionId !== null && !openedSessions.has(sessionId)) {
            tryOpen(openedOnce, false)
            await task.wait(1)
            if (openedSessions.has(sessionId)) break
            continue
          }
          await task.wait(0.5)
        }
      } catch {
        // task.wait rejects when disposal cancels the wait.
      } finally {
        autoOpenTask = null
      }
    })
  }

  function cancelAutoOpen(): void {
    if (autoOpenTask === null) return
    try {
      task.cancel(autoOpenTask)
    } catch {
      // The pending wait may already be cancelled by host disposal.
    }
    autoOpenTask = null
  }

  function startWeb(): void {
    if (disposed) return
    if (proc !== null && proc.Running()) return
    cancelAutoOpen()
    tokenUrl = null
    baseUrl = null
    openedOnce = false
    openedSessions.clear()
    opening = false
    failedShown = false
    outputBuffer = ""
    const handle = Process.Spawn({
      program: options.dshApp,
      args: dshWebArgs(options),
      env: childEnv(options),
      encoding: "utf8",
    })
    proc = handle
    handle.Output.Connect((stream, text) => {
      if (stream !== "stdout" || handle !== proc) return
      outputBuffer = `${outputBuffer}${text}`.slice(-OUTPUT_BUFFER_LIMIT)
      if (tokenUrl !== null) return
      const found = extractTokenUrl(outputBuffer)
      if (found === null) return
      outputBuffer = ""
      tokenUrl = found
      baseUrl = baseUrlOf(found)
      scheduleAutoOpen()
    })
    handle.Exited.Connect(exit => {
      if (handle !== proc) return
      proc = null
      cancelAutoOpen()
      const hadToken = tokenUrl !== null
      tokenUrl = null
      baseUrl = null
      openedOnce = false
      openedSessions.clear()
      if (!hadToken && !disposed && !exit.killed && !failedShown) {
        failedShown = true
        if (exit.error !== undefined) {
          showError(I18n.T("error.startFailedDetail", { reason: exit.error }))
        } else {
          showError(I18n.T("error.startFailed"))
        }
      }
    })
  }

  async function prepareAndStart(): Promise<void> {
    if (disposed || preparing) return
    preparing = true
    try {
      let script: string | null = null
      try {
        script = await ensureSyncScript()
      } catch {
        if (!disposed) showError(I18n.T("error.syncFailed"))
      }
      if (script !== null && !disposed) {
        try {
          const result = await Process.RunAsync({
            program: options.dshApp,
            args: [script],
            env: childEnv(options),
            encoding: "utf8",
            timeout: 30,
          })
          if (!result.ok && !disposed) showError(I18n.T("error.syncFailed"))
        } catch {
          if (!disposed) showError(I18n.T("error.syncFailed"))
        }
      }
      if (!disposed) startWeb()
    } finally {
      preparing = false
    }
  }

  function openManually(sessionId?: string): void {
    if (disposed || preparing || opening) return
    if (tokenUrl === null) {
      if (proc === null || !proc.Running()) {
        task.spawn(async () => {
          await prepareAndStart()
        })
      }
      return
    }
    if (!tryOpen(openedOnce, true, sessionId)) showError(I18n.T("error.openFailed"))
  }

  ctx.Disposing.Connect(() => {
    disposed = true
    cancelAutoOpen()
    const handle = proc
    proc = null
    if (handle !== null && handle.Running()) handle.Kill()
  })

  Sessions.RoutedChanged.Connect(() => {
    scheduleAutoOpen()
  })
  App.RouteChanged.Connect(() => {
    scheduleAutoOpen()
  })

  if (options.autoStart) {
    task.spawn(async () => {
      await prepareAndStart()
    })
  }

  ctx.AddMenuItem({
    menu: "session.panel",
    id: "open",
    title: I18n.T("command.open"),
    description: I18n.T("command.description"),
    icon: "globe",
    order: 31,
    run(sessionId) {
      openManually(sessionId)
    },
  })

  ctx.AddCommand({
    id: "open",
    title: I18n.T("command.open"),
    description: I18n.T("command.description"),
    group: I18n.T("command.group"),
    keywords: "matter v3 dsh deepseek harness web browser 浏览器",
    section: "navigation",
    requiresSession: true,
    slash: { name: "matter-v3" },
    run() {
      openManually()
    },
  })
})
