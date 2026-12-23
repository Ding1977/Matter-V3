import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync } from "node:fs"
import Module from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

type AnyRecord = Record<string, any>

function signal<A extends unknown[] = []>() {
  const listeners = new Set<(...args: A) => void>()
  return {
    Connect(callback: (...args: A) => void) {
      listeners.add(callback)
      return { Disconnect: () => listeners.delete(callback) }
    },
    emit(...args: A) {
      for (const listener of [...listeners]) listener(...args)
    },
  }
}

function loadBundle(pluginModule: AnyRecord): AnyRecord {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const bundlePath = path.resolve(here, "../gui/init.js")
  const code = readFileSync(bundlePath, "utf8")
  const originalLoad = (Module as unknown as { _load: (...args: unknown[]) => unknown })._load
  try {
    ;(Module as unknown as { _load: (...args: unknown[]) => unknown })._load = function (request: unknown) {
      if (request === "@opencode/plugin") return pluginModule
      return originalLoad.apply(this, arguments as never)
    }
    const mod = new Module(bundlePath)
    mod.filename = bundlePath
    ;(mod as unknown as { paths: string[] }).paths = (Module as unknown as { _nodeModulePaths: (dir: string) => string[] })._nodeModulePaths(path.dirname(bundlePath))
    ;(mod as unknown as { _compile: (code: string, filename: string) => void })._compile(code, bundlePath)
    return mod.exports as AnyRecord
  } finally {
    ;(Module as unknown as { _load: (...args: unknown[]) => unknown })._load = originalLoad
  }
}

async function flush(): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, 5))
  await new Promise<void>(resolve => setTimeout(resolve, 0))
}

function withTask(callback: () => Promise<void>): () => Promise<void> {
  return async () => {
    const prevTask = (globalThis as AnyRecord).task
    ;(globalThis as AnyRecord).task = {
      spawn: (fn: () => Promise<unknown>) => {
        void fn()
        return { cancel: () => undefined }
      },
      cancel: () => undefined,
      wait: () => new Promise<number>(resolve => setTimeout(() => resolve(0), 0)),
    }
    try {
      await callback()
    } finally {
      ;(globalThis as AnyRecord).task = prevTask
    }
  }
}

const DATA_DIR = "/tmp/oc-dsh-web-plugin-data"

function harness(options: AnyRecord = { autoStart: true, autoOpen: true, port: 0 }) {
  const spawned: AnyRecord[] = []
  const runCalls: AnyRecord[] = []
  const browserCalls: AnyRecord[] = []
  const toasts: AnyRecord[] = []
  const commands: AnyRecord[] = []
  const menuItems: AnyRecord[] = []
  const appFiles = new Map<string, string>()
  const output = signal<[string, string]>()
  const exited = signal<[AnyRecord]>()
  const disposed = signal<[unknown]>()
  const routedChanged = signal<[unknown]>()
  const routeChanged = signal<[unknown]>()
  let route: AnyRecord = { kind: "session", sessionId: "session-1" }
  let routed: AnyRecord | null = { id: "session-1" }
  let closed = false
  const browserContract: AnyRecord = {
    attached: (session: unknown) => typeof session === "string" && routed !== null && session === routed.id,
    canOpen: () => true,
    open: (session: string, url: string) => {
      browserCalls.push({ url, sessionId: session })
    },
    openFile: () => undefined,
    experimental: { open: () => "btab", close: () => true },
  }
  const handle: AnyRecord = {
    Id: 7,
    Running: () => !closed,
    Kill: () => {
      closed = true
      exited.emit({ killed: true, timedOut: false })
    },
    Output: output,
    Exited: exited,
  }
  const services: AnyRecord = {
    I18n: {
      T: (key: string, args?: Record<string, unknown>) => {
        let text = key
        for (const [k, v] of Object.entries(args ?? {})) text = text.replaceAll(`{{${k}}}`, String(v))
        return text
      },
    },
    App: {
      PluginDataDir: () => DATA_DIR,
      Route: () => route,
      RouteChanged: routeChanged,
      WriteDataFileAsync: async (relPath: string, content: string) => {
        appFiles.set(relPath, content)
        return { ok: true }
      },
    },
    Process: {
      Spawn: (spec: AnyRecord) => {
        spawned.push(spec)
        closed = false
        return handle
      },
      RunAsync: async (spec: AnyRecord) => {
        runCalls.push(spec)
        return { ok: true, stdout: "synced\n", stderr: "", timedOut: false }
      },
    },
    Contracts: {
      Use: (id: string) => ({
        Get: () => (id === "browser" ? browserContract : null),
      }),
    },
    Sessions: {
      Routed: () => routed,
      RoutedChanged: routedChanged,
    },
    Toast: {
      Error: (title: string, description?: string) => toasts.push({ level: "error", title, description }),
      Success: (title: string, description?: string) => toasts.push({ level: "success", title, description }),
    },
  }
  const ctx: AnyRecord = {
    id: "dsh-web",
    half: "window",
    contract: "1.22",
    options,
    GetService: (name: string) => services[name],
    Disposing: disposed,
    AddCommand: (spec: AnyRecord) => {
      commands.push(spec)
      return { Withdraw: () => undefined }
    },
    AddMenuItem: (spec: AnyRecord) => {
      menuItems.push(spec)
      return { Withdraw: () => undefined }
    },
  }
  return {
    ctx,
    services,
    browserContract,
    spawned,
    runCalls,
    browserCalls,
    toasts,
    commands,
    menuItems,
    appFiles,
    output,
    exited,
    disposed,
    routedChanged,
    routeChanged,
    setRouted: (value: AnyRecord | null) => {
      routed = value
      route = value === null ? { kind: "home" } : { kind: "session", sessionId: value.id }
    },
    setRoute: (value: AnyRecord) => {
      route = value
    },
    isHandleRunning: () => !closed,
  }
}

test(
  "bundle writes embedded sync script, runs it, spawns DSH Web and opens tokenized URL once",
  withTask(async () => {
    const compiled = loadBundle({ defineWindow: (setup: (ctx: AnyRecord) => void) => ({ setup }) })
    const h = harness()
    compiled.setup(h.ctx)
    await flush()
    assert.equal(h.runCalls.length, 1)
    const syncPath = `${DATA_DIR}/sync-web-profile.mjs`
    assert.equal(h.runCalls[0]?.args?.[0], syncPath)
    assert.match(String(h.runCalls[0]?.program), /DeepSeek Harness/)
    assert.equal(h.runCalls[0]?.env?.ELECTRON_RUN_AS_NODE, "1")
    assert.match(h.appFiles.get("sync-web-profile.mjs") ?? "", /WEB_BUNDLE_ALLOWLIST/)
    assert.equal(h.spawned.length, 1)
    const spec = h.spawned[0]
    assert.match(String(spec?.program), /DeepSeek Harness/)
    assert.deepEqual(spec?.args?.slice(1, 5), ["web", "--no-open", "--port", "0"])
    assert.equal(spec?.env?.ELECTRON_RUN_AS_NODE, "1")

    h.output.emit("stdout", "dsh web: http://127.0.0.1:53908/?token=tok-1\n")
    await flush()
    assert.equal(h.browserCalls.length, 1)
    assert.equal(h.browserCalls[0]?.url, "http://127.0.0.1:53908/?token=tok-1")
    assert.equal(h.browserCalls[0]?.sessionId, "session-1")

    // Duplicate output and routed-session changes do not open extra tabs.
    h.output.emit("stdout", "dsh web: http://127.0.0.1:53908/?token=tok-1\n")
    h.routedChanged.emit(undefined)
    await flush()
    assert.equal(h.browserCalls.length, 1)

    // The command opens the login-free root once the browser already holds the cookie.
    assert.equal(h.commands[0]?.id, "open")
    h.commands[0]?.run?.()
    await flush()
    assert.equal(h.browserCalls.length, 2)
    assert.equal(h.browserCalls[1]?.url, "http://127.0.0.1:53908/")
    assert.equal(h.browserCalls[1]?.sessionId, "session-1")

    // The session side-panel menu opens in the session it was invoked from.
    assert.equal(h.menuItems.length, 1)
    assert.equal(h.menuItems[0]?.menu, "session.panel")
    assert.equal(h.menuItems[0]?.id, "open")
    assert.equal(h.menuItems[0]?.icon, "globe")
    h.menuItems[0]?.run?.("session-1")
    await flush()
    assert.equal(h.browserCalls.length, 3)
    assert.equal(h.browserCalls[2]?.url, "http://127.0.0.1:53908/")
    assert.equal(h.browserCalls[2]?.sessionId, "session-1")

    assert.equal(h.isHandleRunning(), true)
    h.disposed.emit(undefined)
    assert.equal(h.isHandleRunning(), false)
  }),
)

test(
  "explicit syncScript overrides the embedded script and syncProfile false skips sync",
  withTask(async () => {
    const compiled = loadBundle({ defineWindow: (setup: (ctx: AnyRecord) => void) => ({ setup }) })
    const custom = harness({ syncScript: "/tmp/custom-sync.mjs", autoStart: true, autoOpen: false })
    compiled.setup(custom.ctx)
    await flush()
    assert.equal(custom.runCalls[0]?.args?.[0], "/tmp/custom-sync.mjs")
    assert.equal(custom.appFiles.has("sync-web-profile.mjs"), false)
    assert.equal(custom.spawned.length, 1)

    const skipped = harness({ syncProfile: false, autoStart: true, autoOpen: false })
    compiled.setup(skipped.ctx)
    await flush()
    assert.equal(skipped.runCalls.length, 0)
    assert.equal(skipped.appFiles.has("sync-web-profile.mjs"), false)
    assert.equal(skipped.spawned.length, 1)
  }),
)

test(
  "token arriving before a routed session waits for RoutedChanged",
  withTask(async () => {
    const compiled = loadBundle({ defineWindow: (setup: (ctx: AnyRecord) => void) => ({ setup }) })
    const h = harness()
    h.setRouted(null)
    compiled.setup(h.ctx)
    await flush()
    h.output.emit("stdout", "dsh web: http://127.0.0.1:6000/?token=tok-2\n")
    await flush()
    assert.equal(h.browserCalls.length, 0)
    h.setRouted({ id: "session-9" })
    h.routedChanged.emit(undefined)
    await flush()
    assert.equal(h.browserCalls.length, 1)
    assert.equal(h.browserCalls[0]?.url, "http://127.0.0.1:6000/?token=tok-2")
    assert.equal(h.browserCalls[0]?.sessionId, "session-9")
  }),
)

test(
  "auto-open opens the base URL in each newly routed session once",
  withTask(async () => {
    const compiled = loadBundle({ defineWindow: (setup: (ctx: AnyRecord) => void) => ({ setup }) })
    const h = harness()
    compiled.setup(h.ctx)
    await flush()
    h.output.emit("stdout", "dsh web: http://127.0.0.1:6300/?token=tok-5\n")
    await flush()
    assert.equal(h.browserCalls.length, 1)
    assert.equal(h.browserCalls[0]?.url, "http://127.0.0.1:6300/?token=tok-5")
    assert.equal(h.browserCalls[0]?.sessionId, "session-1")

    h.setRouted({ id: "session-2" })
    h.routeChanged.emit(undefined)
    await flush()
    assert.equal(h.browserCalls.length, 2)
    assert.equal(h.browserCalls[1]?.url, "http://127.0.0.1:6300/")
    assert.equal(h.browserCalls[1]?.sessionId, "session-2")

    h.setRouted({ id: "session-1" })
    h.routeChanged.emit(undefined)
    await flush()
    assert.equal(h.browserCalls.length, 2, "an already opened session is not reopened")
  }),
)

test(
  "menu item opens the token URL in its session when autoOpen is off",
  withTask(async () => {
    const compiled = loadBundle({ defineWindow: (setup: (ctx: AnyRecord) => void) => ({ setup }) })
    const h = harness({ autoStart: true, autoOpen: false, port: 0 })
    compiled.setup(h.ctx)
    await flush()
    h.output.emit("stdout", "dsh web: http://127.0.0.1:6100/?token=tok-3\n")
    await flush()
    assert.equal(h.browserCalls.length, 0)
    assert.equal(h.menuItems.length, 1)
    h.setRouted({ id: "session-7" })
    h.menuItems[0]?.run?.("session-7")
    await flush()
    assert.equal(h.browserCalls.length, 1)
    assert.equal(h.browserCalls[0]?.url, "http://127.0.0.1:6100/?token=tok-3")
    assert.equal(h.browserCalls[0]?.sessionId, "session-7")
  }),
)

test(
  "manual open starts DSH Web on demand and opens once its token arrives",
  withTask(async () => {
    const compiled = loadBundle({ defineWindow: (setup: (ctx: AnyRecord) => void) => ({ setup }) })
    const h = harness({ autoStart: false, autoOpen: false, port: 0 })
    compiled.setup(h.ctx)
    await flush()
    assert.equal(h.spawned.length, 0)
    assert.equal(h.browserCalls.length, 0)

    h.setRouted({ id: "session-4" })
    h.menuItems[0]?.run?.("session-4")
    await flush()
    assert.equal(h.spawned.length, 1)
    assert.equal(h.runCalls.length, 1)
    h.output.emit("stdout", "dsh web: http://127.0.0.1:6400/?token=tok-6\n")
    await flush()
    assert.equal(h.browserCalls.length, 1)
    assert.equal(h.browserCalls[0]?.url, "http://127.0.0.1:6400/?token=tok-6")
    assert.equal(h.browserCalls[0]?.sessionId, "session-4")
  }),
)

test(
  "auto-open waits for a session route and retries a null open result",
  withTask(async () => {
    const compiled = loadBundle({ defineWindow: (setup: (ctx: AnyRecord) => void) => ({ setup }) })
    const h = harness()
    h.setRoute({ kind: "settings" })
    h.setRouted(null)
    let attempts = 0
    const open = h.browserContract.open
    h.browserContract.open = (session: string, url: string) => {
      attempts++
      if (attempts < 3) throw new Error("browser not ready")
      open(session, url)
    }
    compiled.setup(h.ctx)
    await flush()
    h.output.emit("stdout", "dsh web: http://127.0.0.1:6200/?token=tok-4\n")
    await flush()
    assert.equal(attempts, 0, "no open attempt outside a session route")
    h.setRouted({ id: "session-11" })
    h.routedChanged.emit(undefined)
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(attempts, 3)
    assert.equal(h.browserCalls.length, 1)
    assert.equal(h.browserCalls[0]?.url, "http://127.0.0.1:6200/?token=tok-4")
    assert.equal(h.browserCalls[0]?.sessionId, "session-11")
  }),
)

test(
  "sync failure keeps DSH Web starting and start failure before a token reports once",
  withTask(async () => {
    const compiled = loadBundle({ defineWindow: (setup: (ctx: AnyRecord) => void) => ({ setup }) })
    const h = harness()
    const originalGet = h.ctx.GetService
    h.ctx.GetService = (name: string) => {
      const svc = originalGet(name)
      if (name === "Process") {
        return {
          ...svc,
          RunAsync: async () => ({ ok: false, stdout: "", stderr: "sync failed", timedOut: false }),
        }
      }
      return svc
    }
    compiled.setup(h.ctx)
    await flush()
    assert.equal(h.spawned.length, 1, "DSH Web still starts after failed sync")
    assert.equal(h.toasts.filter(toast => String(toast.description) === "error.syncFailed").length, 1)
    h.exited.emit({ code: 1, timedOut: false, killed: false })
    await flush()
    assert.equal(h.toasts.filter(toast => String(toast.description) === "error.startFailed").length, 1)
  }),
)

test(
  "sync script write failure is reported and DSH Web still starts",
  withTask(async () => {
    const compiled = loadBundle({ defineWindow: (setup: (ctx: AnyRecord) => void) => ({ setup }) })
    const h = harness()
    const originalGet = h.ctx.GetService
    h.ctx.GetService = (name: string) => {
      const svc = originalGet(name)
      if (name === "App") {
        return {
          ...svc,
          WriteDataFileAsync: async () => ({ ok: false, error: "disk full" }),
        }
      }
      return svc
    }
    compiled.setup(h.ctx)
    await flush()
    assert.equal(h.runCalls.length, 0)
    assert.equal(h.toasts.filter(toast => String(toast.description) === "error.syncFailed").length, 1)
    assert.equal(h.spawned.length, 1)
  }),
)
