/**
 * Window-half entry for the DSH Web launcher.
 *
 * On window load it optionally runs the profile sync script, starts the
 * bundled DSH Web process via the host process service, watches stdout for the
 * tokenized entry URL and opens that URL once in the routed session's built-in
 * browser tab. The token stays in memory only.
 *
 * @module @matter/oc-dsh-web/init
 */

import plugin from "@opencode/plugin"
import { baseUrlOf, childEnv, dshWebArgs, extractTokenUrl, normalizeOptions } from "./core"

declare const module: { exports: unknown }

const OUTPUT_BUFFER_LIMIT = 8192
const SYNC_SCRIPT_FILE = "sync-web-profile.mjs"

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
  let opened = false
  let opening = false
  let failedShown = false
  let outputBuffer = ""

  function showError(message: string): void {
    Toast.Error(I18n.T("plugin.title"), message)
  }

  async function ensureSyncScript(): Promise<string | null> {
    if (options.syncScript !== undefined) return options.syncScript
    if (!options.syncProfile) return null
    const result = await App.WriteDataFileAsync(SYNC_SCRIPT_FILE, __OC_DSH_WEB_SYNC_SCRIPT__)
    if (!result.ok) throw new Error(result.error ?? "sync script write failed")
    const dir = App.PluginDataDir().replace(/[\\/]+$/, "")
    return `${dir}/${SYNC_SCRIPT_FILE}`
  }

  function tryOpen(useBase: boolean, notify: boolean): boolean {
    if (disposed || opening || tokenUrl === null) return false
    const session = Sessions.Routed()
    if (session === null || session === undefined || session.id === "") return false
    const target = useBase && baseUrl !== null ? baseUrl : tokenUrl
    if (!Browser.Available()) {
      if (notify) showError(I18n.T("error.browserUnavailable"))
      return false
    }
    opening = true
    task.spawn(async () => {
      try {
        const tab = await Browser.OpenAsync({ url: target, sessionId: session.id })
        if (tab !== null && tab !== undefined) {
          opened = true
        } else if (notify || !opened) {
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

  function startWeb(): void {
    if (disposed) return
    if (proc !== null && proc.Running()) return
    tokenUrl = null
    baseUrl = null
    opened = false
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
      if (options.autoOpen) tryOpen(false, false)
    })
    handle.Exited.Connect(exit => {
      if (handle !== proc) return
      proc = null
      const hadToken = tokenUrl !== null
      tokenUrl = null
      baseUrl = null
      opened = false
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

  ctx.Disposing.Connect(() => {
    disposed = true
    const handle = proc
    proc = null
    if (handle !== null && handle.Running()) handle.Kill()
  })

  Sessions.RoutedChanged.Connect(() => {
    if (!disposed && tokenUrl !== null && !opened && options.autoOpen) tryOpen(false, false)
  })

  if (options.autoStart) {
    task.spawn(async () => {
      await prepareAndStart()
    })
  }

  ctx.AddCommand({
    id: "open",
    title: I18n.T("command.open"),
    description: I18n.T("command.description"),
    group: I18n.T("command.group"),
    section: "navigation",
    requiresSession: true,
    slash: { name: "dsh-web" },
    run() {
      if (preparing) return
      if (tokenUrl === null) {
        if (proc === null || !proc.Running()) {
          task.spawn(async () => {
            await prepareAndStart()
          })
        }
        return
      }
      if (!opened) {
        if (!tryOpen(false, true)) showError(I18n.T("error.openFailed"))
        return
      }
      if (!tryOpen(true, true)) showError(I18n.T("error.openFailed"))
    },
  })
})
