import { describe, expect, it } from "vitest"
import TYPERT_REMOTE from "@matter/issue-controller/remote"
import PROJECT_REMOTE from "@matter/project-controller/remote"
import DOCUMENT_REMOTE from "@matter/document-controller/remote"
import {
  apply,
  MATTER_KIND,
  MATTER_TAB_ID,
  type MatterClientContext,
  type SidebarRightTabDefinition,
} from "../src/client/apply/index.ts"

/** One slot registration recorded by the fake registry. */
interface Recorded {
  readonly name: string
  readonly key?: string
  readonly id?: string
  readonly order?: number
  readonly label?: () => string
  readonly component: unknown
}

/** Record every registration the plugin makes. */
function createClient(extra: Partial<MatterClientContext> = {}) {
  const tabs: SidebarRightTabDefinition[] = []
  const slots: Recorded[] = []
  const effects: string[] = []
  const locales: string[] = []
  const ctx: MatterClientContext = {
    effect: (execute, label) => {
      if (label !== undefined) effects.push(label)
      execute()
    },
    slots: {
      inject: (_name, callback) => { callback() },
      register: (definition, component) => {
        slots.push({ ...definition, component })
        return undefined
      },
    },
    sidebarRightTabs: {
      register: (definition) => {
        tabs.push(definition)
        return undefined
      },
    },
    locale: {
      bind: () => (key) => key,
      register: (namespace) => { locales.push(namespace) },
    },
    ...extra,
  }
  return { ctx, tabs, slots, effects, locales }
}

describe("ui-matter client apply", () => {
  it("registers exactly one right-sidebar page type named matter", () => {
    const client = createClient()
    apply(client.ctx)

    expect(client.tabs).toHaveLength(1)
    expect(client.tabs[0]?.id).toBe(MATTER_TAB_ID)
    expect(client.tabs[0]?.kind).toBe(MATTER_KIND)
    expect(MATTER_KIND).toBe("matter")
    expect(client.tabs[0]?.title("about:blank")).toBe("panel")
  })

  it("publishes one guide entry so a session can open the Matter page", () => {
    const client = createClient()
    apply(client.ctx)

    const guide = client.tabs[0]?.guide
    expect(guide).toHaveLength(1)
    expect(guide?.[0]?.id).toBe(MATTER_TAB_ID)
    expect(guide?.[0]?.order).toBe(20)
    expect(guide?.[0]?.title()).toBe("guideListTitle")
    expect(guide?.[0]?.description?.()).toBe("guideListDescription")
  })

  it("registers one pane body under the page type id and nothing else", () => {
    const client = createClient()
    apply(client.ctx)

    expect(client.slots).toHaveLength(1)
    expect(client.slots[0]?.name).toBe("sidebar.right.pane.tab")
    expect(client.slots[0]?.key).toBe(MATTER_TAB_ID)
  })

  it("does not register a main panel, a sidebar entry or a title slot any more", () => {
    const client = createClient()
    apply(client.ctx)

    const names = client.slots.map((entry) => entry.name)
    expect(names).not.toContain("main")
    expect(names).not.toContain("sidebar.panellist")
    expect(names).not.toContain("sidebar.right.pane.tab.title")
  })

  it("wraps every registration in its own named effect", () => {
    const client = createClient()
    apply(client.ctx)

    expect(client.effects).toEqual([
      "ui-matter: matter tab type",
      "ui-matter: matter tab body",
    ])
  })

  it("registers the dictionaries under one namespace", () => {
    const client = createClient()
    apply(client.ctx)

    expect(client.locales).toEqual(["matter.panel"])
  })

  it("passes the component itself, not a thunk, to the slot registry", () => {
    const client = createClient()
    apply(client.ctx)

    const component = client.slots[0]?.component
    expect(typeof component).toBe("function")
    expect((component as { prototype?: unknown }).prototype).toBeDefined()
  })

  it("mounts the generated matterIssues contribution when a gateway exists", () => {
    const mounted: unknown[] = []
    const client = createClient({
      remote: { $mount: (contribution) => { mounted.push(contribution); return Promise.resolve() } },
    })
    apply(client.ctx)

    expect(mounted).toHaveLength(3)
    expect(mounted[0]).toBe(TYPERT_REMOTE)
    expect(mounted).toContain(PROJECT_REMOTE)
    expect(mounted).toContain(DOCUMENT_REMOTE)
  })

  it("applies without a gateway and still registers the page", () => {
    const client = createClient()
    apply(client.ctx)

    expect(client.tabs).toHaveLength(1)
    expect(client.slots).toHaveLength(1)
  })
})
