/**
 * Window-half entry for Matter v3 (DSH Web launcher).
 *
 * On window load it runs the profile sync script and starts the bundled DSH Web
 * process via the host process service. The tokenized entry URL stays in memory
 * and is opened in the session's built-in browser only when the user invokes
 * the session's side-panel menu or the `/matter-v3` command. When an optional
 * `autoOpen` is enabled, the URL also opens automatically for routed sessions.
 *
 * @module @matter/oc-dsh-web/init
 */

import plugin from "@opencode/plugin"
import { baseUrlOf, childEnv, dshWebArgs, extractTokenUrl, normalizeOptions } from "./core"

declare const module: { exports: unknown }

const OUTPUT_BUFFER_LIMIT = 8192
const SYNC_SCRIPT_FILE = "sync-web-profile.mjs"
const OPEN_WAIT_ATTEMPTS = 240

module.exports = plugin.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n")
  const App = ctx.GetService("App")
  const Process = ctx.GetService("Process")
  const Contracts = ctx.GetService("Contracts")
  const Sessions = ctx.GetService("Sessions")
  const Toast = ctx.GetService("Toast")
  const BrowserContract = Contracts.Use("browser")

  const options = normalizeOptions(ctx.options)
  let disposed = false
  let preparing = false
  let proc: ProcessHandle | null = null
  let tokenUrl: string | null = null
  let baseUrl: string | null = null
  let openedOnce = false
  const openedSessions = new Set<string>()
  let failedShown = false
  let outputBuffer = ""
  let autoOpening = false
  let autoOpenGeneration = 0
  let manualOpenRequested = false
  let manualOpenSessionId: string | null = null
  let manualOpenGeneration = 0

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
    if (disposed || tokenUrl === null) return false
    const routeSessionId = activeRouteSessionId()
    if (routeSessionId === null) return false
    const targetSessionId = explicitSessionId ?? routeSessionId
    const target = useBase && baseUrl !== null ? baseUrl : tokenUrl
    const contract = BrowserContract.Get()
    if (contract === null || contract === undefined) {
      if (notify) showError(I18n.T("error.browserUnavailable"))
      return false
    }
    if (!contract.attached(targetSessionId)) return false
    try {
      contract.open(targetSessionId, target)
      openedOnce = true
      openedSessions.add(targetSessionId)
      return true
    } catch {
      if (notify) showError(I18n.T("error.openFailed"))
      return false
    }
  }

  function scheduleAutoOpen(): void {
    if (!options.autoOpen || disposed || tokenUrl === null || autoOpening) return
    const currentSessionId = activeRouteSessionId()
    if (currentSessionId !== null && openedSessions.has(currentSessionId)) return
    const generation = ++autoOpenGeneration
    autoOpening = true
    task.spawn(async () => {
      try {
        for (let attempt = 0; attempt < OPEN_WAIT_ATTEMPTS; attempt++) {
          if (disposed || generation !== autoOpenGeneration || tokenUrl === null || !options.autoOpen) break
          const sessionId = activeRouteSessionId()
          if (sessionId !== null && !openedSessions.has(sessionId)) {
            if (tryOpen(openedOnce, false)) break
            await task.wait(1)
            continue
          }
          await task.wait(0.5)
        }
      } catch {
        // task.wait rejects when disposal cancels the wait.
      } finally {
        if (generation === autoOpenGeneration) autoOpening = false
      }
    })
  }

  function cancelAutoOpen(): void {
    autoOpenGeneration++
    autoOpening = false
  }

  function stopManualWait(): void {
    manualOpenGeneration++
  }

  function clearManualRequest(): void {
    manualOpenRequested = false
    manualOpenSessionId = null
    stopManualWait()
  }

  function scheduleManualOpen(): void {
    if (disposed || !manualOpenRequested || tokenUrl === null) return
    const generation = ++manualOpenGeneration
    task.spawn(async () => {
      try {
        for (let attempt = 0; attempt < OPEN_WAIT_ATTEMPTS; attempt++) {
          if (disposed || generation !== manualOpenGeneration || tokenUrl === null) return
          const sessionId = manualOpenSessionId ?? activeRouteSessionId()
          if (sessionId !== null && tryOpen(openedOnce, false, sessionId)) {
            clearManualRequest()
            return
          }
          await task.wait(0.5)
        }
        if (!disposed && generation === manualOpenGeneration) {
          clearManualRequest()
          showError(I18n.T("error.openFailed"))
        }
      } catch {
        // task.wait rejects when disposal cancels the wait.
      }
    })
  }

  function startWeb(): void {
    if (disposed) return
    if (proc !== null && proc.Running()) return
    cancelAutoOpen()
    stopManualWait()
    tokenUrl = null
    baseUrl = null
    openedOnce = false
    openedSessions.clear()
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
      scheduleManualOpen()
    })
    handle.Exited.Connect(exit => {
      if (handle !== proc) return
      proc = null
      cancelAutoOpen()
      clearManualRequest()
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
    if (disposed) return
    const targetSessionId = sessionId ?? activeRouteSessionId()
    if (tokenUrl !== null) {
      if (targetSessionId !== null && tryOpen(openedOnce, false, targetSessionId)) {
        clearManualRequest()
        return
      }
      manualOpenRequested = true
      manualOpenSessionId = targetSessionId
      scheduleManualOpen()
      return
    }
    manualOpenRequested = true
    manualOpenSessionId = targetSessionId
    if (proc === null || !proc.Running()) {
      task.spawn(async () => {
        await prepareAndStart()
      })
    }
  }

  ctx.Disposing.Connect(() => {
    disposed = true
    cancelAutoOpen()
    clearManualRequest()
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
