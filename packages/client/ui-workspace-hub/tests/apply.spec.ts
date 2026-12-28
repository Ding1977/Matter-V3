import { describe, expect, it, vi } from "vitest"
import { apply, inject, PANEL_ID, PANEL_ORDER, SHORTCUT_ID } from "../src/client/index.ts"
import { dictionaryFor, zh, en } from "../src/client/locales.ts"
import { createRuntime } from "../src/client/runtime.ts"

function createClient() {
  const commands = new Map<string, any>()
  const slots: { name: string; definition: any; component: unknown }[] = []
  const cleanups: (() => void)[] = []
  let active = "zh"
  let activePanelId: string | null = null
  const selected: (string | null)[] = []
  const ctx: any = {
    effect(callback: () => unknown) {
      const cleanup = callback()
      if (typeof cleanup === "function") cleanups.push(cleanup as () => void)
      return () => {}
    },
    locale: {
      getSnapshot: () => ({ active, revision: 0 }),
      subscribe: () => () => {},
      register: () => () => {},
      bind: () => (key: string) => key,
    },
    shortcuts: {
      catalog: { getSnapshot: () => [], subscribe: () => () => {} },
      register: (command: any) => {
        commands.set(command.id, command)
        return () => { commands.delete(command.id) }
      },
    },
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId }), subscribe: () => () => {} },
      selectPanel: (id: string | null) => {
        selected.push(id)
        activePanelId = id
      },
    },
    slots: {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (definition: any, component: unknown) => {
        slots.push({ name: definition.name, definition, component })
        return () => {}
      },
    },
    sessions: { refreshProjections: async () => {}, refresh: async () => {} },
    uiWorkspace: { openSession: () => {} },
    remote: {},
  }
  return {
    ctx, commands, slots, cleanups, selected,
    setLocale(locale: string) { active = locale },
  }
}

describe("Home plugin registration", () => {
  it("uses only the declared main, sidebar and shortcut extension points", () => {
    const client = createClient()
    apply(client.ctx)
    expect(client.slots.map(slot => slot.name).sort()).toEqual([
      "main", "sidebar.panellist", "workspaceHub.session.card", "workspaceHub.session.card.metrics",
    ])
    const main = client.slots.find(slot => slot.name === "main")
    expect(main?.definition.key).toBe(PANEL_ID)
    expect(main?.definition.children).toEqual({
      "workspaceHub.session.card": { kind: "list", scope: "root" },
    })
    const card = client.slots.find(slot => slot.name === "workspaceHub.session.card")
    expect(card?.definition).toMatchObject({ id: "base" })
    expect(card?.definition.children).toEqual({
      "workspaceHub.session.card.metrics": { kind: "list", scope: "root" },
    })
    const sidebar = client.slots.find(slot => slot.name === "sidebar.panellist")
    expect(sidebar?.definition).toMatchObject({ id: PANEL_ID, order: PANEL_ORDER })
    expect(typeof sidebar?.definition.label).toBe("function")
    expect(sidebar?.definition.label()).toBe("主页")
    client.setLocale("en")
    expect(sidebar?.definition.label()).toBe("Home")
    expect(client.commands.has(SHORTCUT_ID)).toBe(true)
  })

  it("declares an explicit inject face with Session hooks but without optional Forge or Timeline", () => {
    expect(inject).toEqual([
      "slots", "locale", "layout", "shortcuts", "sessions", "uiSession", "uiSession.sessionStatus",
      "uiWorkspace", "remote", "contextMenus", "workspaces",
    ])
    expect(inject).toContain("uiSession")
    expect(inject).toContain("uiSession.sessionStatus")
    expect(inject).not.toContain("remote.forgePanel")
    expect(inject).not.toContain("jobs")
  })

  it("propagates errors raised while wiring optional services", () => {
    const jobsFailure = new Error("jobs wiring failed")
    const jobsCtx: any = {
      inject: (_services: readonly string[], callback: (scope: any) => void) => {
        callback({ get jobs(): never { throw jobsFailure } })
      },
    }
    expect(() => createRuntime(jobsCtx)).toThrow(jobsFailure)

    const forgeFailure = new Error("forge wiring failed")
    const forgeCtx: any = {
      inject: (services: readonly string[], callback: (scope: any) => void) => {
        if (services.length === 1 && services[0] === "remote.forgePanel") {
          callback({ get remote(): never { throw forgeFailure } })
        }
      },
    }
    expect(() => createRuntime(forgeCtx)).toThrow(forgeFailure)
  })

  it("registers a conflict-free shortcut profile and toggles the central panel", () => {
    const client = createClient()
    apply(client.ctx)
    const command = client.commands.get(SHORTCUT_ID)
    expect(command.label()).toBe("打开主页")
    expect(Object.keys(command.defaults).sort()).toEqual([
      "desktop:linux", "desktop:macos", "desktop:windows", "web:macos", "web:windows",
    ])
    expect(command.defaults["desktop:macos"]).toEqual({ code: "KeyH", modifiers: ["primary", "shift"] })
    expect(command.defaults["desktop:windows"]).toEqual({ code: "KeyH", modifiers: ["primary", "shift"] })
    expect(command.defaults["desktop:linux"]).toEqual({ code: "KeyL", modifiers: ["primary", "shift"] })
    expect(command.defaults["web:macos"]).toEqual({ code: "KeyL", modifiers: ["primary", "shift"] })
    expect(command.defaults["web:windows"]).toEqual({ code: "KeyL", modifiers: ["primary", "shift"] })
    for (const binding of Object.values(command.defaults) as { code: string; modifiers: string[] }[]) {
      expect(binding.modifiers).toHaveLength(2)
    }
    expect(command.defaults["web:linux"]).toBeUndefined()
    expect(command.regions).toEqual(["page", "editable"])

    const first = command.resolve({ modal: null, region: "page" })
    expect(first.status).toBe("handled")
    first.run()
    expect(client.selected).toEqual([PANEL_ID])
    const second = command.resolve({ modal: null, region: "page" })
    expect(second.status).toBe("handled")
    second.run()
    expect(client.selected).toEqual([PANEL_ID, null])
  })

  it("keeps modal and terminal input on the priority desktop shortcut path", () => {
    const client = createClient()
    apply(client.ctx)
    const command = client.commands.get(SHORTCUT_ID)
    expect(command.resolve({ modal: "settings", region: "page" }).status).toBe("pass")
    expect(command.resolve({ modal: null, region: "terminal" }).status).toBe("pass")
    expect(client.selected).toEqual([])
  })

  it("ships balanced dictionaries for the main user-visible copy", () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    expect(dictionaryFor("zh-CN")["nav.title"]).toBe("主页")
    expect(dictionaryFor("en-US")["nav.title"]).toBe("Home")
  })

  it("maps native search, workspace creation and navigation services through the runtime bridge", async () => {
    const calls: unknown[] = []
    const ctx: any = {
      locale: { getSnapshot: () => ({ active: "en", revision: 0 }), subscribe: () => () => {} },
      shortcuts: { catalog: { getSnapshot: () => [], subscribe: () => () => {} } },
      sessions: {
        searchResultLimit: 20,
        search: async (query: string, signal: AbortSignal) => {
          calls.push(["search", query, signal instanceof AbortSignal])
          return { ok: true, value: { items: [{ sessionId: "s1", snippet: "match" }], hasMore: false } }
        },
        refreshProjections: async () => {},
        refresh: async () => {},
      },
      uiWorkspace: {
        openSession: (id: string) => { calls.push(["open", id]) },
        startSession: (id: string | undefined, options: unknown) => { calls.push(["start", id, options]) },
      },
      workspaces: {
        create: async (input: { path: string }) => {
          calls.push(["create", input])
          return { workspaceId: "w1", path: input.path, title: "w1", sessionIds: [], createdAt: "", updatedAt: "" }
        },
      },
      remote: {},
    }
    const runtime = createRuntime(ctx)
    expect(runtime.searchResultLimit).toBe(20)
    const controller = new AbortController()
    await expect(runtime.searchSessions("login", controller.signal)).resolves.toEqual({
      items: [{ sessionId: "s1", snippet: "match" }], hasMore: false,
    })
    await expect(runtime.createWorkspace("/tmp/work")).resolves.toEqual({ workspaceId: "w1" })
    runtime.startSession("w92")
    runtime.openSession("s1")
    expect(calls).toEqual([
      ["search", "login", true],
      ["create", { path: "/tmp/work" }],
      ["start", "w92", { clearPreviousDraft: false }],
      ["open", "s1"],
    ])
    ctx.sessions.search = async () => ({ ok: false, error: { message: "search unavailable" } })
    await expect(runtime.searchSessions("login", controller.signal)).rejects.toThrow("search unavailable")
  })

  it("prefers DSH 0.4.0-rc.1 streamed session search and accumulates matches frames", async () => {
    const requests: unknown[] = []
    const ctx: any = {
      sessions: {
        searchResultLimit: 20,
        searchStream: async function* (request: unknown, signal: AbortSignal) {
          requests.push([request, signal instanceof AbortSignal])
          yield { type: "matches", items: [{ sessionId: "s1", snippet: "first" }] }
          yield { type: "matches", items: [{ sessionId: "s2", snippet: "second" }] }
          yield { type: "done", hasMore: true, available: true, complete: true }
          yield { type: "done", hasMore: false, available: true, complete: true }
        },
        refreshProjections: async () => {},
        refresh: async () => {},
      },
      remote: {},
    }
    const runtime = createRuntime(ctx)
    const controller = new AbortController()
    await expect(runtime.searchSessions("login", controller.signal, "include")).resolves.toEqual({
      items: [{ sessionId: "s1", snippet: "first" }, { sessionId: "s2", snippet: "second" }],
      hasMore: true,
      available: true,
      complete: true,
    })
    expect(requests).toEqual([[{ query: "login", archived: "include" }, true]])
  })

  it("reports the rc.1 done frame availability and propagates stream failures", async () => {
    const ctx: any = {
      sessions: {
        searchResultLimit: 20,
        searchStream: async function* () {
          yield { type: "done", hasMore: false, available: false, complete: false }
        },
        refreshProjections: async () => {},
        refresh: async () => {},
      },
      remote: {},
    }
    const runtime = createRuntime(ctx)
    await expect(runtime.searchSessions("login", new AbortController().signal)).resolves.toEqual({
      items: [], hasMore: false, available: false, complete: false,
    })
    const failing: any = {
      sessions: {
        searchResultLimit: 20,
        searchStream: async function* () { throw new Error("stream offline") },
        refreshProjections: async () => {},
        refresh: async () => {},
      },
      remote: {},
    }
    await expect(createRuntime(failing).searchSessions("login", new AbortController().signal))
      .rejects.toThrow("stream offline")
  })

  it("releases the worktree check Session retain once after the follow stream ends", async () => {
    const release = vi.fn()
    const retain = vi.fn(() => ({
      ready: Promise.resolve({ session: { getSnapshot: () => ({ openState: "open" }) } }),
      release,
    }))
    const follow = vi.fn(async function* () {
      yield { checkout: { state: "ready", checkout: { branch: "main" } }, local: { files: [] } }
    })
    const ctx: any = {
      inject: (services: readonly string[], callback: (scope: any) => void) => {
        if (services.length === 1 && services[0] === "remote.forgePanel") {
          callback({ remote: { forgePanel: { changeRequestStates: async function* () {}, follow } } })
        }
      },
      sessions: { retain, searchResultLimit: 20, refresh: async () => {}, refreshProjections: async () => {} },
      remote: {},
    }
    const runtime = createRuntime(ctx)
    let onReady: (() => void) | undefined
    const ready = new Promise<void>((resolve) => { onReady = resolve })
    const cleanup = runtime.startWorktreeCheck("s1", check => {
      if (check.state === "ready") onReady?.()
    })
    await ready
    await Promise.resolve()
    expect(retain).toHaveBeenCalledWith("s1", expect.objectContaining({ source: "workspaceHub" }))
    expect(follow).toHaveBeenCalledWith("s1", expect.any(AbortSignal))
    expect(release).toHaveBeenCalledTimes(1)
    cleanup()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it("follows a live Timeline projection face and releases its Session reference on cleanup", async () => {
    const release = vi.fn()
    const stop = vi.fn()
    let notify: (() => void) | undefined
    let snapshot: unknown = { trees: [], activeTreeId: null, reports: [] }
    const face = {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        notify = listener
        return stop
      },
    }
    const retain = vi.fn(() => ({
      ready: Promise.resolve({
        session: { projections: { faceOf: (key: string) => { expect(key).toBe("timeline"); return face } } },
      }),
      release,
    }))
    const runtime = createRuntime({ sessions: { retain }, remote: {} })
    const received: unknown[] = []
    const cleanup = runtime.followTimeline!("s1", view => received.push(view))
    await Promise.resolve()
    await Promise.resolve()
    expect(retain).toHaveBeenCalledWith("s1", expect.objectContaining({ source: "workspaceHub" }))
    expect(received).toHaveLength(1)
    snapshot = { trees: [{ id: "t1", title: "Live", tasks: [] }], activeTreeId: "t1", reports: [] }
    notify?.()
    expect(received).toHaveLength(2)
    cleanup()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledTimes(1)
  })
})
