import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync } from "node:fs"
import Module from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

type AnyRecord = Record<string, any>

interface FakeNode {
  __node: true
  type: string
  props: AnyRecord
  children: FakeNode[]
}

function makeNode(type: string, args: unknown[]): FakeNode {
  const first = args[0]
  const props: AnyRecord =
    typeof first === "object" && first !== null && !Array.isArray(first)
      ? { ...(first as AnyRecord) }
      : typeof first !== "object" && args[1] !== null && typeof args[1] === "object"
        ? { ...(args[1] as AnyRecord) }
        : {}
  const children: FakeNode[] = []
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) collect(item)
    } else if (typeof value === "object" && value !== null && (value as FakeNode).__node === true) {
      children.push(value as FakeNode)
    }
  }
  for (const arg of args) {
    if (arg !== first && arg !== props) collect(arg)
  }
  // Render virtual list rows synchronously like the host does on first frame.
  if (type === "virtualList" && typeof props.renderRow === "function") {
    const count = typeof props.count === "number" ? props.count : 0
    for (let index = 0; index < count; index += 1) collect(props.renderRow(index))
  }
  return { __node: true, type, props, children }
}

function makeUi(): Record<string, any> {
  const builders = new Set([
    "box", "row", "col", "frame", "spacer", "divider", "text", "rich", "icon", "image", "video", "shader", "canvas",
    "surface", "metric", "shimmer", "keybind", "button", "iconButton", "switch", "checkbox", "radio", "field",
    "listbox", "option", "select", "segmented", "loader", "progressCircle", "progressBar", "tabs", "collapsible",
    "slider", "table", "tree", "chart", "serverIndicator", "pill", "badge", "settingsRow", "settingsList",
    "flyoutRow", "dialogHeader", "tooltip", "dragItem", "dropZone", "splitPane", "code", "markdown", "virtualList",
    "terminalSurface", "terminalTabLabel", "browserSurface", "codeView", "diffView", "fileTree", "panelSidebar",
    "openInButton", "officePages", "officeSheet", "genUi", "embed", "perfChart",
  ])
  return new Proxy(
    { hex: (color: string) => color, each: (items: unknown[], _key: unknown, _v: unknown, build: (item: unknown, index: number) => FakeNode) => items.map(build) },
    {
      get(target, prop, receiver) {
        if (typeof prop === "string" && builders.has(prop)) {
          return (...args: unknown[]) => makeNode(prop, args)
        }
        return Reflect.get(target, prop, receiver)
      },
    },
  )
}

function signal<T>() {
  const listeners = new Set<(value: T) => void>()
  return {
    listeners,
    Connect(callback: (value: T) => void) {
      listeners.add(callback)
      return { Disconnect: () => listeners.delete(callback) }
    },
    emit(value: T) {
      for (const listener of [...listeners]) listener(value)
    },
  }
}

function fakeEditor(initial = "") {
  let text = initial
  const Changed = signal<string>()
  const Submitted = signal<string>()
  const FocusChanged = signal<boolean>()
  const KeyPressed = signal<string>()
  return {
    Text: () => text,
    SetText: (value: string) => { text = value },
    Version: () => 1,
    Focus: () => undefined,
    Blur: () => undefined,
    Changed,
    Submitted,
    FocusChanged,
    KeyPressed,
  }
}

function fakeStoreValue(initial: unknown) {
  let value = initial
  let version = 0
  const Changed = signal<unknown>()
  return {
    Get: () => value,
    Set: (next: unknown) => { value = next; version += 1; Changed.emit(next) },
    Version: () => version,
    Changed,
  }
}

function findNode(node: FakeNode | undefined, predicate: (node: FakeNode) => boolean): FakeNode | undefined {
  if (node === undefined) return undefined
  if (predicate(node)) return node
  for (const child of node.children) {
    const found = findNode(child, predicate)
    if (found !== undefined) return found
  }
  return undefined
}

function flatten(node: FakeNode | undefined, out: FakeNode[] = []): FakeNode[] {
  if (node === undefined) return out
  out.push(node)
  for (const child of node.children) flatten(child, out)
  return out
}

const issue1 = {
  id: "ISS-1",
  workspaceId: "default",
  title: "First issue",
  status: "todo",
  issueType: "task",
  priority: "p1",
  areas: [],
  labels: ["auth"],
  rev: 1,
  contentRev: 1,
  createdAt: 1000,
  updatedAt: 2000,
}

const issue2 = {
  id: "ISS-2",
  workspaceId: "default",
  title: "Second issue",
  status: "in_progress",
  issueType: "bug",
  areas: ["ui"],
  labels: [],
  rev: 1,
  contentRev: 1,
  createdAt: 1100,
  updatedAt: 1900,
}

const editorBody = { id: "ISS-1", md: "# First issue\n\nDetails.", blocksJson: "[]", contentRev: 1 }
const references = {
  status: "ok",
  id: "ISS-1",
  title: "First issue",
  issueType: "task",
  issueStatus: "todo",
  contentStatus: "ok",
  outgoing: [],
  incoming: [],
  linkedDocuments: [],
}

async function flush(): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, 0))
  await new Promise<void>(resolve => setTimeout(resolve, 0))
}

test("bundled GUI plugin registers contributions and renders list/detail/dialog/settings", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const bundlePath = path.resolve(here, "../gui/init.js")
  const code = readFileSync(bundlePath, "utf8")

  const registered: AnyRecord = { panels: [], menu: [], commands: [], dialogs: [], popovers: [], settings: [] }
  const openedDialogs: string[] = []
  const services: AnyRecord = {
    I18n: {
      T: (key: string, args?: Record<string, unknown>) => {
        let text = key
        for (const [name, value] of Object.entries(args ?? {})) text = text.replaceAll(`{{${name}}}`, String(value))
        return text
      },
      Locale: () => ({ id: "en", tag: "en-US", name: "English", direction: "ltr" }),
      Changed: signal<unknown>(),
    },
    Server: {
      RpcAsync: async (rpcId: string, method: string, input?: AnyRecord) => {
        if (rpcId === "matterIssues" && method === "list") {
          return { ok: true, status: 200, json: { output: { ok: true, value: [issue1, issue2] } } }
        }
        if (rpcId === "matterIssues" && method === "get") {
          const id = input?.["issueId"] ?? "ISS-1"
          const issue = id === "ISS-2" ? issue2 : issue1
          return { ok: true, status: 200, json: { output: { ok: true, value: { issue, assignees: [], links: [] } } } }
        }
        if (rpcId === "matterIssues" && method === "getForEditor") {
          return { ok: true, status: 200, json: { output: { ok: true, value: { ...editorBody, id: input?.["issueId"] ?? "ISS-1" } } } }
        }
        if (rpcId === "matterReferences" && method === "issueReferences") {
          return { ok: true, status: 200, json: { output: { ok: true, value: references } } }
        }
        if (rpcId === "matterEvents" && method === "poll") {
          return { ok: true, status: 200, json: { output: { ok: true, value: { events: [], next: input?.["since"] ?? 0, reset: false } } } }
        }
        if (rpcId === "matterSystem" && method === "status") {
          return {
            ok: true,
            status: 200,
            json: {
              output: {
                ok: true,
                value: {
                  configured: true,
                  baseUrl: "http://127.0.0.1:3211",
                  tokenEnv: "MATTER_TOKEN",
                  hasToken: true,
                  problem: null,
                  events: { state: "connected" },
                },
              },
            },
          }
        }
        if (rpcId === "matterSystem" && method === "test") {
          return {
            ok: true,
            status: 200,
            json: { output: { ok: true, value: { baseUrl: "http://127.0.0.1:3211", tokenEnv: "MATTER_TOKEN", health: true, authenticated: true } } },
          }
        }
        if (rpcId === "matterIssues" && method === "setStatus") {
          const issue = input?.["request"]?.["issueId"] === "ISS-2" ? issue2 : issue1
          return { ok: true, status: 200, json: { output: { ok: true, value: { ...issue, status: input?.["request"]?.["status"], rev: 2 } } } }
        }
        if (rpcId === "matterIssues" && method === "update") {
          return { ok: true, status: 200, json: { output: { ok: true, value: { ...issue1, rev: 2 } } } }
        }
        if (rpcId === "matterProjects" && method === "list") {
          return { ok: true, status: 200, json: { output: { ok: true, value: [] } } }
        }
        if (rpcId === "matterDocuments" && method === "list") {
          return { ok: true, status: 200, json: { output: { ok: true, value: [] } } }
        }
        return { ok: true, status: 200, json: { output: { ok: true, value: {} } } }
      },
    },
    Store: {
      Value: (_name: string, initial: unknown) => fakeStoreValue(initial),
      SessionValue: (_name: string, initial: unknown) => ({ Get: () => initial, Set: () => undefined }),
    },
    Dialog: {
      Open: (id: string) => { openedDialogs.push(id) },
      Close: () => undefined,
      IsOpen: (id: string) => openedDialogs.includes(id),
      AnyOpen: () => openedDialogs.length > 0,
      ConfirmAsync: async () => true,
      AlertAsync: async () => undefined,
      PromptAsync: async () => "Renamed",
    },
    Menu: { OpenAsync: async () => "done" },
    Popover: { Open: () => undefined, Toggle: () => undefined, Close: () => undefined, IsOpen: () => false },
    Toast: { Show: () => undefined, Info: () => undefined, Success: () => undefined, Error: () => undefined },
    Layout: {
      OpenPanel: () => undefined,
      TogglePanel: () => undefined,
      ClosePanel: () => undefined,
      OpenSettings: () => undefined,
    },
    System: {
      RandomId: () => "request-1",
      Now: () => 1700000000000,
      OpenExternal: () => undefined,
      CopyText: () => undefined,
    },
  }

  const ctx: AnyRecord = {
    id: "matter",
    half: "window",
    contract: "1.22",
    options: {},
    CreateSignal: () => {
      let version = 0
      return { Fire: () => { version += 1 }, Version: () => version }
    },
    CreateEditor: (initial?: string) => fakeEditor(initial),
    GetService: (name: string) => services[name],
    Disposing: signal<unknown>(),
    FocusChanged: signal<unknown>(),
    AddPanel: (spec: AnyRecord) => { registered.panels.push(spec); return { Withdraw: () => undefined, Refresh: () => undefined } },
    AddMenuItem: (spec: AnyRecord) => { registered.menu.push(spec); return { Withdraw: () => undefined } },
    AddCommand: (spec: AnyRecord) => { registered.commands.push(spec); return { Withdraw: () => undefined } },
    AddDialog: (spec: AnyRecord) => { registered.dialogs.push(spec); return { Withdraw: () => undefined } },
    AddPopover: (spec: AnyRecord) => { registered.popovers.push(spec); return { Withdraw: () => undefined } },
    AddSettingsPage: (spec: AnyRecord) => { registered.settings.push(spec); return { Withdraw: () => undefined } },
  }

  const pluginModule = {
    defineWindow: (setup: (ctx: AnyRecord) => void) => ({ setup }),
  }
  const uiModule = makeUi()
  const originalLoad = (Module as unknown as { _load: (...args: unknown[]) => unknown })._load
  let compiled: AnyRecord
  try {
    ;(Module as unknown as { _load: (...args: unknown[]) => unknown })._load = function (request: unknown) {
      if (request === "@opencode/plugin") return pluginModule
      if (request === "@opencode/ui") return uiModule
      return originalLoad.apply(this, arguments as never)
    }
    const mod = new Module(bundlePath)
    mod.filename = bundlePath
    ;(mod as unknown as { paths: string[] }).paths = (Module as unknown as { _nodeModulePaths: (dir: string) => string[] })._nodeModulePaths(path.dirname(bundlePath))
    ;(mod as unknown as { _compile: (code: string, filename: string) => void })._compile(code, bundlePath)
    compiled = mod.exports as AnyRecord
  } finally {
    ;(Module as unknown as { _load: (...args: unknown[]) => unknown })._load = originalLoad
  }

  assert.equal(typeof compiled.setup, "function", "bundle exports a plugin half with setup")
  assert.equal(typeof uiModule.row, "function")
  const previousTask = (globalThis as AnyRecord).task
  ;(globalThis as AnyRecord).task = {
    spawn: () => ({ cancel: () => undefined }),
    cancel: () => undefined,
    wait: () => new Promise(() => undefined),
  }
  try {
    compiled.setup(ctx)
    assert.equal(registered.panels[0]?.id, "issues")
    assert.equal(registered.panels[0]?.entry, undefined)
    assert.equal(registered.commands[0]?.id, "open")
    assert.equal(registered.menu[0]?.id, "open")
    assert.deepEqual(registered.dialogs.map((spec: AnyRecord) => spec.id), ["createIssue", "linkDocument", "closeGate"])
    assert.deepEqual(registered.popovers.map((spec: AnyRecord) => spec.id), ["filter", "display"])
    assert.equal(registered.settings[0]?.id, "matter")

    // Let initial list and system status requests settle.
    await flush()

    const view: AnyRecord = {
      dark: false,
      reducedMotion: false,
      Memo: (_key: string, _version: unknown, build: () => FakeNode | null) => build(),
      Handler: (handler: (event: unknown) => void) => handler,
    }
    const panelSpec = registered.panels[0]
    const panelProps = {
      sessionId: "session-1",
      directory: "/workspace",
      active: true,
      placement: "side",
      width: 1000,
      height: 800,
      drawer: undefined,
      pane: undefined,
      compact: false,
    }
    const tree = panelSpec.render(view, panelProps) as FakeNode
    assert.equal(tree.__node, true)
    assert.ok(findNode(tree, node => node.props.key === "matter-panel-head"), "panel header renders")
    assert.ok(findNode(tree, node => node.props.label === "ISS-1 First issue"), "issue row renders from loaded list")

    // Click a row to open its detail, wait for detail/editor/references.
    const row = findNode(tree, node => node.props.label === "ISS-1 First issue")
    assert.ok(row?.props.onPress)
    row.props.onPress({})
    await flush()
    const detailTree = panelSpec.render(view, panelProps) as FakeNode
    assert.ok(findNode(detailTree, node => node.props.key === "detail-title"), "detail title renders")
    assert.ok(findNode(detailTree, node => node.props.key === "detail-properties"), "detail properties render")
    assert.ok(findNode(detailTree, node => node.props.key === "detail-references"), "references render")
    assert.ok(findNode(detailTree, node => node.props.key === "content-read"), "markdown body renders")

    // Change status through the property menu: "done" on an issue without deliverable opens the close gate.
    const statusButton = findNode(detailTree, node => node.props.key === "prop-status-btn")
    assert.ok(statusButton?.props.onPress)
    await statusButton.props.onPress({})
    await flush()
    assert.ok(openedDialogs.includes("closeGate"), "close gate dialog opened")
    const closeGateSpec = registered.dialogs.find((spec: AnyRecord) => spec.id === "closeGate")
    const gateTree = closeGateSpec.render(view, { data: { issueId: "ISS-1" } }) as FakeNode
    assert.ok(findNode(gateTree, node => node.props.key === "close-gate-dialog"))

    // Command opens the create dialog; render its body.
    registered.commands[0].run("new")
    const createSpec = registered.dialogs.find((spec: AnyRecord) => spec.id === "createIssue")
    const createTree = createSpec.render(view, {}) as FakeNode
    assert.ok(findNode(createTree, node => node.props.key === "create-issue-dialog"))
    assert.ok(findNode(createTree, node => node.props.key === "create-title-field"))

    // Popovers and settings render without errors.
    for (const spec of registered.popovers) {
      const popoverTree = spec.render ? spec.render(view, {}) : undefined
      assert.ok(popoverTree?.__node === true, `popover ${spec.id} renders`)
    }
    const settingsTree = registered.settings[0].render(view, {}) as FakeNode
    assert.ok(findNode(settingsTree, node => node.props.key === "matter-settings"))
    assert.ok(findNode(settingsTree, node => node.props.key === "settings-config-snippet"))
  } finally {
    ;(globalThis as AnyRecord).task = previousTask
  }
})

test("bundled GUI plugin keeps the static-open state and error UI reachable with no data", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const bundlePath = path.resolve(here, "../gui/init.js")
  const code = readFileSync(bundlePath, "utf8")
  const registered: AnyRecord = { panel: undefined }
  const services: AnyRecord = {
    I18n: { T: (key: string) => key, Locale: () => ({ id: "zh", tag: "zh-CN", name: "中文", direction: "ltr" }), Changed: signal<unknown>() },
    Server: {
      RpcAsync: async (rpcId: string, method: string) => {
        if (rpcId === "matterSystem" && method === "status") {
          return {
            ok: true,
            status: 200,
            json: { output: { ok: true, value: { configured: false, baseUrl: null, tokenEnv: "MATTER_TOKEN", hasToken: false, problem: "missing", events: { state: "not-configured" } } } },
          }
        }
        return {
          ok: true,
          status: 200,
          json: { output: { ok: false, error: { code: "matter/not-configured", message: "Matter server URL is not configured." } } },
        }
      },
    },
    Store: {
      Value: (_name: string, initial: unknown) => fakeStoreValue(initial),
      SessionValue: (_name: string, initial: unknown) => ({ Get: () => initial, Set: () => undefined }),
    },
    Dialog: { Open: () => undefined, Close: () => undefined, IsOpen: () => false, AnyOpen: () => false, ConfirmAsync: async () => false, AlertAsync: async () => undefined, PromptAsync: async () => null },
    Menu: { OpenAsync: async () => null },
    Popover: { Open: () => undefined, Toggle: () => undefined, Close: () => undefined, IsOpen: () => false },
    Toast: { Show: () => undefined, Info: () => undefined, Success: () => undefined, Error: () => undefined },
    Layout: { OpenPanel: () => undefined, OpenSettings: () => undefined },
    System: { RandomId: () => "id", Now: () => 1, OpenExternal: () => undefined },
  }
  const ctx: AnyRecord = {
    id: "matter",
    half: "window",
    contract: "1.22",
    options: {},
    CreateSignal: () => ({ Fire: () => undefined, Version: () => 0 }),
    CreateEditor: (initial?: string) => fakeEditor(initial),
    GetService: (name: string) => services[name],
    Disposing: signal<unknown>(),
    FocusChanged: signal<unknown>(),
    AddPanel: (spec: AnyRecord) => { if (spec.id === "issues") registered.panel = spec; return { Withdraw: () => undefined } },
    AddMenuItem: () => ({ Withdraw: () => undefined }),
    AddCommand: () => ({ Withdraw: () => undefined }),
    AddDialog: () => ({ Withdraw: () => undefined }),
    AddPopover: () => ({ Withdraw: () => undefined }),
    AddSettingsPage: () => ({ Withdraw: () => undefined }),
  }
  const pluginModule = { defineWindow: (setup: (ctx: AnyRecord) => void) => ({ setup }) }
  const uiModule = makeUi()
  const originalLoad = (Module as unknown as { _load: (...args: unknown[]) => unknown })._load
  let compiled: AnyRecord
  try {
    ;(Module as unknown as { _load: (...args: unknown[]) => unknown })._load = function (request: unknown) {
      if (request === "@opencode/plugin") return pluginModule
      if (request === "@opencode/ui") return uiModule
      return originalLoad.apply(this, arguments as never)
    }
    const mod = new Module(bundlePath)
    mod.filename = bundlePath
    ;(mod as unknown as { paths: string[] }).paths = (Module as unknown as { _nodeModulePaths: (dir: string) => string[] })._nodeModulePaths(path.dirname(bundlePath))
    ;(mod as unknown as { _compile: (code: string, filename: string) => void })._compile(code, bundlePath)
    compiled = mod.exports as AnyRecord
  } finally {
    ;(Module as unknown as { _load: (...args: unknown[]) => unknown })._load = originalLoad
  }
  const previousTask = (globalThis as AnyRecord).task
  ;(globalThis as AnyRecord).task = {
    spawn: () => ({ cancel: () => undefined }),
    cancel: () => undefined,
    wait: () => new Promise(() => undefined),
  }
  try {
    compiled.setup(ctx)
    await flush()
    const view: AnyRecord = {
      dark: true,
      reducedMotion: false,
      Memo: (_key: string, _version: unknown, build: () => FakeNode | null) => build(),
      Handler: (handler: unknown) => handler,
    }
    const tree = registered.panel.render(view, {
      sessionId: "s",
      directory: "/w",
      active: true,
      placement: "mobile",
      width: 380,
      height: 700,
    }) as FakeNode
    const all = flatten(tree)
    assert.ok(all.some(node => node.props.key === "matter-connection-banner"), "connection banner renders")
    assert.ok(all.some(node => node.props.key === "issues-error"), "error state renders")
    assert.ok(all.some(node => node.props.key === "banner-settings"), "settings guidance button renders")
  } finally {
    ;(globalThis as AnyRecord).task = previousTask
  }
})
