import { describe, expect, it } from "vitest"
import { apply, ISSUE_KIND, type MatterClientContext } from "../src/client/apply.ts"

/** 记录注册动作的假客户端上下文。 */
function createClient() {
  const tabs: { id: string; kind: string; title: () => string }[] = []
  const panes: { name: string; key: string; component: unknown }[] = []
  const effects: string[] = []
  const localeRegistrations: string[] = []
  const ctx: MatterClientContext = {
    effect: (execute, label) => {
      if (label !== undefined) effects.push(label)
      execute()
    },
    slots: {
      inject: (_name, callback) => { callback() },
      register: (definition, component) => {
        panes.push({ name: definition.name, key: definition.key, component })
        return undefined
      },
    },
    sidebarRightTabs: {
      register: (definition) => {
        tabs.push({ id: definition.id, kind: definition.kind, title: definition.title })
        return undefined
      },
    },
    locale: {
      bind: () => (key) => key,
      register: (namespace) => { localeRegistrations.push(namespace) },
    },
  }
  return { ctx, tabs, panes, effects, localeRegistrations }
}

describe("ui-matter client apply", () => {
  it("registers exactly one tab kind and one pane with the same key", () => {
    const client = createClient()
    apply(client.ctx)

    expect(client.tabs).toHaveLength(1)
    expect(client.tabs[0]?.kind).toBe(ISSUE_KIND)
    expect(client.panes).toHaveLength(1)
    expect(client.panes[0]?.name).toBe("sidebar.right.pane.tab")
    expect(client.panes[0]?.key).toBe(client.tabs[0]?.id)
  })

  it("wraps both registrations in their own effect", () => {
    const client = createClient()
    apply(client.ctx)
    expect(client.effects).toEqual(["ui-matter: issue tab type", "ui-matter: issue tab body"])
  })

  it("registers the panel dictionaries under one namespace", () => {
    const client = createClient()
    apply(client.ctx)
    expect(client.localeRegistrations).toEqual(["matter.panel"])
  })

  it("passes a component, not a thunk, to the slot registry", () => {
    const client = createClient()
    apply(client.ctx)
    const component = client.panes[0]?.component
    expect(typeof component).toBe("function")
    expect((component as { prototype?: unknown }).prototype).toBeDefined()
  })
})
