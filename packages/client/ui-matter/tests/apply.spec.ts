import { describe, expect, it } from "vitest"
import TYPERT_REMOTE from "@matter/issue-controller/remote"
import PROJECT_REMOTE from "@matter/project-controller/remote"
import DOCUMENT_REMOTE from "@matter/document-controller/remote"
import REALTIME_REMOTE from "@matter/realtime-controller/remote"
import REFERENCES_REMOTE from "@matter/references-controller/remote"
import IDENTITY_REMOTE from "@matter/identity-controller/remote"
import TEAM_REMOTE from "@matter/team-controller/remote"
import COMMENT_REMOTE from "@matter/comment-controller/remote"
import { getAnnotationSessionBridge, setAnnotationSessionBridge } from "../src/client/editor/annotation-session.ts"
import {
  apply,
  inject,
  MATTER_DOCS_PANEL_ID,
  MATTER_ISSUES_PANEL_ID,
  MATTER_KIND,
  MATTER_MEMBERS_PANEL_ID,
  MATTER_PANEL_ORDERS,
  MATTER_PROJECTS_PANEL_ID,
  MATTER_TEAMS_PANEL_ID,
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
  readonly locale?: string
  readonly inject?: () => unknown
  readonly component: unknown
}

/** Record every registration the plugin makes. */
function createClient(extra: Partial<MatterClientContext> = {}) {
  const tabs: SidebarRightTabDefinition[] = []
  const slots: Recorded[] = []
  const effects: string[] = []
  const locales: string[] = []
  const selected: (string | null)[] = []
  const ctx: MatterClientContext = {
    effect: (execute, label) => {
      if (label !== undefined) effects.push(label)
      execute()
    },
    slots: {
      inject: (_name, callback) => callback(),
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
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId: null }) },
      selectPanel: (id) => { selected.push(id) },
    },
    locale: {
      bind: () => (key) => key,
      register: (namespace) => { locales.push(namespace) },
    },
    ...extra,
  }
  return { ctx, tabs, slots, effects, locales, selected }
}

describe("ui-matter client apply", () => {
  it("declares layout as a required client service", () => {
    expect(inject).toContain("layout")
  })

  it("registers five main panels for issues, projects, docs, members and teams", () => {
    const client = createClient()
    apply(client.ctx)

    const mains = client.slots.filter((slot) => slot.name === "main")
    expect(mains.map((slot) => slot.key).sort()).toEqual([
      MATTER_DOCS_PANEL_ID, MATTER_ISSUES_PANEL_ID, MATTER_MEMBERS_PANEL_ID, MATTER_PROJECTS_PANEL_ID, MATTER_TEAMS_PANEL_ID,
    ])
    expect(mains.every((slot) => slot.locale === "matter.panel")).toBe(true)
    expect(mains.every((slot) => typeof slot.component === "function")).toBe(true)
    expect(mains.every((slot) => (slot.component as { prototype?: unknown }).prototype !== undefined)).toBe(true)
  })

  it("registers keyed sidebar.rail.list entries for issues and projects with the shared source and panel ids", () => {
    const client = createClient()
    apply(client.ctx)

    const railLists = client.slots.filter((slot) => slot.name === "sidebar.rail.list")
    expect(railLists.map((slot) => slot.key)).toEqual([MATTER_ISSUES_PANEL_ID, MATTER_PROJECTS_PANEL_ID])
    expect(railLists.every((slot) => slot.locale === "matter.panel")).toBe(true)
    for (const slot of railLists) {
      const injected = slot.inject?.() as { source?: { list?: unknown }; selectPanel?: (id: string) => void; panelId?: string } | undefined
      expect(typeof injected?.source?.list).toBe("function")
      expect(injected?.panelId).toBe(slot.key)
      injected?.selectPanel?.(slot.key!)
      expect(client.selected.at(-1)).toBe(slot.key)
    }
  })

  it("registers five system sidebar entries with matching ids and labels", () => {
    const client = createClient()
    apply(client.ctx)

    const entries = client.slots.filter((slot) => slot.name === "sidebar.panellist")
    expect(entries).toHaveLength(5)
    expect(entries.map((slot) => slot.id).sort()).toEqual([
      MATTER_DOCS_PANEL_ID, MATTER_ISSUES_PANEL_ID, MATTER_MEMBERS_PANEL_ID, MATTER_PROJECTS_PANEL_ID, MATTER_TEAMS_PANEL_ID,
    ])
    expect(entries.find((slot) => slot.id === MATTER_ISSUES_PANEL_ID)?.order).toBe(MATTER_PANEL_ORDERS.issues)
    expect(entries.find((slot) => slot.id === MATTER_PROJECTS_PANEL_ID)?.order).toBe(MATTER_PANEL_ORDERS.projects)
    expect(entries.find((slot) => slot.id === MATTER_DOCS_PANEL_ID)?.order).toBe(MATTER_PANEL_ORDERS.docs)
    expect(entries.find((slot) => slot.id === MATTER_MEMBERS_PANEL_ID)?.order).toBe(MATTER_PANEL_ORDERS.members)
    expect(entries.find((slot) => slot.id === MATTER_TEAMS_PANEL_ID)?.order).toBe(MATTER_PANEL_ORDERS.teams)
    expect(entries.find((slot) => slot.id === MATTER_ISSUES_PANEL_ID)?.label?.()).toBe("tab_issues")
    expect(entries.find((slot) => slot.id === MATTER_PROJECTS_PANEL_ID)?.label?.()).toBe("tab_projects")
    expect(entries.find((slot) => slot.id === MATTER_DOCS_PANEL_ID)?.label?.()).toBe("tab_docs")
    expect(entries.find((slot) => slot.id === MATTER_MEMBERS_PANEL_ID)?.label?.()).toBe("tab_members")
    expect(entries.find((slot) => slot.id === MATTER_TEAMS_PANEL_ID)?.label?.()).toBe("tab_teams")
  })

  it("keeps one right-sidebar tab type and contributes a launcher plus a legacy body", () => {
    const client = createClient()
    apply(client.ctx)

    expect(client.tabs).toHaveLength(1)
    expect(client.tabs[0]?.id).toBe(MATTER_TAB_ID)
    expect(client.tabs[0]?.kind).toBe(MATTER_KIND)
    expect(client.tabs[0]?.title("about:blank")).toBe("panel")
    const guide = client.tabs[0]?.guide
    expect(guide).toHaveLength(1)
    expect(guide?.[0]?.id).toBe(MATTER_TAB_ID)
    expect(guide?.[0]?.order).toBe(20)
    expect(guide?.[0]?.title()).toBe("guideListTitle")
    expect(guide?.[0]?.description?.()).toBe("guideListDescription")

    const guideEntry = client.slots.find((slot) => slot.name === "sidebar.right.tab.guide.entry")
    expect(guideEntry?.key).toBe(MATTER_TAB_ID)
    const guideInject = guideEntry?.inject?.() as { onOpen?: () => void; translate?: (key: string) => string } | undefined
    expect(guideInject?.translate?.("panel")).toBe("panel")
    guideInject?.onOpen?.()
    expect(client.selected).toEqual([MATTER_ISSUES_PANEL_ID])

    const legacy = client.slots.find((slot) => slot.name === "sidebar.right.pane.tab")
    expect(legacy?.key).toBe(MATTER_TAB_ID)
    const legacyInject = legacy?.inject?.() as { onOpen?: () => void } | undefined
    legacyInject?.onOpen?.()
    expect(client.selected).toEqual([MATTER_ISSUES_PANEL_ID, MATTER_ISSUES_PANEL_ID])
    expect(client.slots.map((slot) => slot.name)).not.toContain("sidebar.right.pane.tab.title")
  })

  it("wraps every registration in its own named effect", () => {
    const client = createClient()
    apply(client.ctx)

    expect(client.effects).toEqual([
      "ui-matter: locale dictionaries",
      "ui-matter: annotation session bridge",
      "ui-matter: issues rail list",
      "ui-matter: projects rail list",
      "ui-matter: issues main panel",
      "ui-matter: issues sidebar entry",
      "ui-matter: projects main panel",
      "ui-matter: projects sidebar entry",
      "ui-matter: docs main panel",
      "ui-matter: docs sidebar entry",
      "ui-matter: members main panel",
      "ui-matter: members sidebar entry",
      "ui-matter: teams main panel",
      "ui-matter: teams sidebar entry",
      "ui-matter: matter tab type",
      "ui-matter: guide launcher",
      "ui-matter: legacy tab body",
    ])
  })

  it("registers the dictionaries under one namespace", () => {
    const client = createClient()
    apply(client.ctx)

    expect(client.locales).toEqual(["matter.panel"])
  })

  it("returns the locale registration as its effect's disposer so a re-apply does not collide", () => {
    const owned = new Set<string>()
    const cleanups: (() => void)[] = []
    const client = createClient({
      effect: (execute) => {
        const dispose = execute()
        if (typeof dispose === "function") cleanups.push(dispose as () => void)
      },
      locale: {
        bind: () => (key) => key,
        register: (namespace, dictionaries) => {
          for (const locale of Object.keys(dictionaries)) {
            if (owned.has(`${namespace}:${locale}`)) throw new Error(`locale namespace "${namespace}" already has locale "${locale}"`)
          }
          for (const locale of Object.keys(dictionaries)) owned.add(`${namespace}:${locale}`)
          return () => {
            for (const locale of Object.keys(dictionaries)) owned.delete(`${namespace}:${locale}`)
          }
        },
      },
    })
    apply(client.ctx)
    expect(owned.size).toBe(2)
    expect(cleanups).toHaveLength(2)
    expect(getAnnotationSessionBridge()).not.toBeNull()
    cleanups[0]?.()
    expect(owned.size).toBe(0)
    cleanups[1]?.()
    expect(getAnnotationSessionBridge()).toBeNull()
    expect(() => { apply(client.ctx) }).not.toThrow()
    setAnnotationSessionBridge(null)
  })

  it("mounts the eight generated Remote contributions when a gateway exists", () => {
    const mounted: unknown[] = []
    const client = createClient({
      remote: { $mount: (contribution) => { mounted.push(contribution); return Promise.resolve() } },
    })
    apply(client.ctx)

    expect(mounted).toHaveLength(8)
    expect(mounted[0]).toBe(TYPERT_REMOTE)
    expect(mounted).toContain(PROJECT_REMOTE)
    expect(mounted).toContain(DOCUMENT_REMOTE)
    expect(mounted).toContain(REALTIME_REMOTE)
    expect(mounted).toContain(REFERENCES_REMOTE)
    expect(mounted).toContain(IDENTITY_REMOTE)
    expect(mounted).toContain(TEAM_REMOTE)
    expect(mounted).toContain(COMMENT_REMOTE)
    expect(client.effects).toContain("ui-matter: live event feed")
  })

  it("applies without a gateway and still registers all five panels and entries", () => {
    const client = createClient()
    apply(client.ctx)

    expect(client.tabs).toHaveLength(1)
    expect(client.slots.filter((slot) => slot.name === "main")).toHaveLength(5)
    expect(client.slots.filter((slot) => slot.name === "sidebar.panellist")).toHaveLength(5)
  })
})
