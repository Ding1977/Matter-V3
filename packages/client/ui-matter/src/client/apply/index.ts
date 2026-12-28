/**
 * Client plugin body: registers Matter as five standard central panels.
 *
 * ## Seats
 *
 * - `main` keyed slots: `matter-issues`, `matter-projects`, `matter-docs`,
 *   `matter-members`, `matter-teams`.
 * - `sidebar.panellist` entries: the same five ids and labels, so the DSH
 *   system sidebar selects the matching panel.
 * - Right sidebar: the `matter` tab type remains for the guide card, whose
 *   custom entry opens the central Issues panel; a light compatibility body
 *   handles right-sidebar tabs saved before the migration.
 *
 * ## Constraints
 *
 * ① `sidebarRightTabs.register()` must be wrapped in its own `ctx.effect()`.
 * ② `slots.register` second argument is the component itself, not a thunk.
 * ③ pane/entry keys equal the tab definition id.
 *
 * Copy is always read through `t()`.
 *
 * @module @matter/ui-matter/client/apply
 */

import { createElement, type ReactNode } from "react"
import { createTranslator, en, zh, type Translate } from "../locale.ts"
import { createMatterSource } from "../source.ts"
import type { MatterIssueSource } from "../contract/index.ts"
import { matterDetailBlocksService, type MatterDetailBlocksService } from "../detail/registry.ts"
import {
  createMatterAnnotationSessionBridge,
  setAnnotationSessionBridge,
  type MatterSessionContext,
} from "../editor/annotation-session.ts"
import { MatterCentralPage, type MatterDomain } from "../views/MatterCentralPage.tsx"
import { RailIssueList } from "../views/RailIssueList.tsx"
import { RailProjectList } from "../views/RailProjectList.tsx"
import {
  DocsGlyph,
  IssuesGlyph,
  MatterGuideCard,
  MatterMovedTab,
  MembersGlyph,
  ProjectsGlyph,
  TeamsGlyph,
} from "../views/CentralChrome.tsx"

/** Client services this plugin requires from the shell. */
export const inject = [
  "slots", "sidebarRightTabs", "sidebarRight", "layout", "locale", "remote", "sessions", "uiSession",
] as const

/** Right-sidebar tab type id; also the compatibility slot key and guide entry id. */
export const MATTER_TAB_ID = "matter-ui-matter"

/** Right-sidebar tab kind kept for saved records and the guide card. */
export const MATTER_KIND = "matter"

/** Central panel keys shared by `main` and `sidebar.panellist`. */
export const MATTER_ISSUES_PANEL_ID = "matter-issues"
/** Central Projects panel key. */
export const MATTER_PROJECTS_PANEL_ID = "matter-projects"
/** Central Docs panel key. */
export const MATTER_DOCS_PANEL_ID = "matter-docs"
/** Central Members panel key. */
export const MATTER_MEMBERS_PANEL_ID = "matter-members"
/** Central Teams panel key. */
export const MATTER_TEAMS_PANEL_ID = "matter-teams"

/** Sidebar order values for the five entries. */
export const MATTER_PANEL_ORDERS = {
  issues: 15,
  projects: 16,
  docs: 17,
  members: 18,
  teams: 19,
} as const

/** One guide capsule entry published by a tab type. */
export interface SidebarRightGuideEntry {
  readonly id: string
  readonly order: number
  readonly title: () => string
  readonly description?: () => string
}

/** Tab type definition as the right-sidebar registry accepts it. */
export interface SidebarRightTabDefinition {
  readonly id: string
  readonly kind: string
  readonly title: (address: string) => string
  readonly guide?: readonly SidebarRightGuideEntry[]
}

/** Right-sidebar tab type registry. */
export interface SidebarRightTabsRegistry {
  register(definition: SidebarRightTabDefinition): unknown
}

/** The slot registry surface this plugin uses. */
export interface SlotRegistry {
  inject(name: string, callback: () => unknown): unknown
  register(definition: {
    readonly name: string
    readonly key?: string
    readonly id?: string
    readonly order?: number
    readonly label?: () => string
    readonly locale?: string
    readonly inject?: () => unknown
  }, component: unknown): unknown
}

/** Minimal layout surface used to switch central panels. */
export interface MatterLayoutService {
  readonly panelInfo?: {
    getSnapshot(): { readonly activePanelId: string | null }
  }
  selectPanel?(id: string | null): void
}

/** Minimal client context surface this plugin uses. */
export interface MatterClientContext extends MatterSessionContext {
  readonly slots: SlotRegistry
  readonly sidebarRightTabs: SidebarRightTabsRegistry
  /** Official right-sidebar service; opens session-scoped resources such as changes-review. */
  readonly sidebarRight?: {
    openResource(address: string, options?: Readonly<{ params?: Readonly<Record<string, unknown>> }>): void
  }
  /** Official frame layout service; selects a global central panel. */
  readonly layout?: MatterLayoutService
  readonly remote?: { $mount(contribution: unknown): Promise<unknown> }
  /** Publish the detail block registry for other client plugins. */
  provide?(name: "matterDetailBlocks", value: MatterDetailBlocksService): void
  get?(name: string): unknown
  effect(execute: () => unknown, label?: string): void
  readonly locale?: {
    bind(namespace: "matter.panel"): Translate
    register?(namespace: "matter.panel", dictionaries: {
      readonly zh: Readonly<Record<string, string>>
      readonly en: Readonly<Record<string, string>>
    }): void
  }
}

/** Select one central panel when the layout service is mounted. */
function openPanel(ctx: MatterClientContext, id: string): void {
  ctx.layout?.selectPanel?.(id)
}

/**
 * Register the five Matter central panels, their system-sidebar entries and
 * the right-sidebar launcher/compatibility entries.
 * @param ctx - client context with the slot and right-sidebar services.
 */
export function apply(ctx: MatterClientContext): void {
  ctx.provide?.("matterDetailBlocks", matterDetailBlocksService)
  // The locale registry throws when a namespace already holds a locale; the
  // registration returns its own disposer, so it belongs to this plugin's
  // effect scope like the registrations below. Otherwise a re-apply (page
  // sync after a reload) fails on the leftover dictionaries.
  if (ctx.locale?.register !== undefined) {
    ctx.effect(() => ctx.locale?.register?.("matter.panel", { zh, en }), "ui-matter: locale dictionaries")
  }
  let uiWorkspace: MatterSessionContext["uiWorkspace"]
  try {
    uiWorkspace = ctx.uiWorkspace
  } catch {
    uiWorkspace = undefined
  }
  const annotationBridge = createMatterAnnotationSessionBridge({
    ...(ctx.sessions === undefined ? {} : { sessions: ctx.sessions }),
    ...(ctx.uiSession === undefined ? {} : { uiSession: ctx.uiSession }),
    ...(uiWorkspace === undefined ? {} : { uiWorkspace }),
    ...(ctx.get === undefined ? {} : { get: (name: string) => ctx.get?.(name) }),
  })
  ctx.effect(() => setAnnotationSessionBridge(annotationBridge), "ui-matter: annotation session bridge")
  const t: Translate = ctx.locale?.bind("matter.panel") ?? createTranslator()
  const handle = createMatterSource(ctx)
  const selectPanel = (id: string): void => { openPanel(ctx, id) }

  // R6 two-column fork: keyed right-column lists for the issues and projects rail entries.
  // `slots.inject` stays silent when the fork's `sidebar.rail.list` slot is not declared
  // (official one-column sidebar), so the official fallback is untouched.
  ctx.effect(() => ctx.slots.inject("sidebar.rail.list", () => ctx.slots.register({
    name: "sidebar.rail.list",
    key: MATTER_ISSUES_PANEL_ID,
    locale: "matter.panel",
    inject: () => ({
      source: handle.source,
      selectPanel,
      panelId: MATTER_ISSUES_PANEL_ID,
    }),
  }, RailIssueList)), "ui-matter: issues rail list")
  ctx.effect(() => ctx.slots.inject("sidebar.rail.list", () => ctx.slots.register({
    name: "sidebar.rail.list",
    key: MATTER_PROJECTS_PANEL_ID,
    locale: "matter.panel",
    inject: () => ({
      source: handle.source,
      selectPanel,
      panelId: MATTER_PROJECTS_PANEL_ID,
    }),
  }, RailProjectList)), "ui-matter: projects rail list")
  if (handle.dispose !== undefined) {
    const dispose = handle.dispose
    ctx.effect(() => dispose, "ui-matter: live event feed")
  }
  const baseSource: MatterIssueSource = {
    ...handle.source,
    openWorkspaceHub: (workspaceId?: string) => {
      try {
        if (workspaceId !== undefined && workspaceId !== "") {
          globalThis.localStorage?.setItem("matter.workspaceHub.focusWorkspace", workspaceId)
        }
      } catch {
        // Storage is optional; selecting the hub panel still navigates.
      }
      openPanel(ctx, "workspace-hub")
    },
  }
  const source = ctx.sidebarRight === undefined
    ? baseSource
    : {
      ...baseSource,
      openSessionResource: (address: string) => {
        // The official right sidebar has no mounted session surface while a
        // central panel is active; do not throw from a central-panel click.
        const active = ctx.layout?.panelInfo?.getSnapshot().activePanelId
        if (active === undefined || active === null) ctx.sidebarRight?.openResource(address)
      },
    }

  const openProjectPanel = (projectId: string): void => {
    try {
      const url = new URL(window.location.href)
      url.searchParams.delete("doc")
      url.searchParams.set("project", projectId)
      window.history.replaceState(null, "", url.toString())
    } catch {
      // URL sync is best-effort; switching panels still opens the project.
    }
    openPanel(ctx, MATTER_PROJECTS_PANEL_ID)
  }

  const panels: readonly {
    readonly domain: MatterDomain
    readonly id: string
    readonly labelKey: string
    readonly order: number
    readonly icon: () => ReactNode
  }[] = [
    { domain: "issues", id: MATTER_ISSUES_PANEL_ID, labelKey: "tab_issues", order: MATTER_PANEL_ORDERS.issues, icon: () => createElement(IssuesGlyph) },
    { domain: "projects", id: MATTER_PROJECTS_PANEL_ID, labelKey: "tab_projects", order: MATTER_PANEL_ORDERS.projects, icon: () => createElement(ProjectsGlyph) },
    { domain: "docs", id: MATTER_DOCS_PANEL_ID, labelKey: "tab_docs", order: MATTER_PANEL_ORDERS.docs, icon: () => createElement(DocsGlyph) },
    { domain: "members", id: MATTER_MEMBERS_PANEL_ID, labelKey: "tab_members", order: MATTER_PANEL_ORDERS.members, icon: () => createElement(MembersGlyph) },
    { domain: "teams", id: MATTER_TEAMS_PANEL_ID, labelKey: "tab_teams", order: MATTER_PANEL_ORDERS.teams, icon: () => createElement(TeamsGlyph) },
  ]

  for (const panel of panels) {
    const component = function MatterPanel(): ReactNode {
      return createElement(MatterCentralPage, {
        domain: panel.domain,
        source,
        sourceKind: handle.kind,
        t,
        ...(panel.domain === "docs" ? { onOpenProject: openProjectPanel } : {}),
      })
    }
    ctx.effect(() => ctx.slots.inject("main", () => ctx.slots.register({
      name: "main",
      key: panel.id,
      locale: "matter.panel",
    }, component)), `ui-matter: ${panel.domain} main panel`)

    const Icon = panel.icon
    ctx.effect(() => ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
      name: "sidebar.panellist",
      id: panel.id,
      order: panel.order,
      label: () => t(panel.labelKey),
      locale: "matter.panel",
    }, Icon)), `ui-matter: ${panel.domain} sidebar entry`)
  }

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: MATTER_TAB_ID,
    kind: MATTER_KIND,
    title: () => t("panel"),
    guide: [{
      id: MATTER_TAB_ID,
      order: 20,
      title: () => t("guideListTitle"),
      description: () => t("guideListDescription"),
    }],
  }), "ui-matter: matter tab type")

  ctx.effect(() => ctx.slots.inject("sidebar.right.tab.guide.entry", () => ctx.slots.register({
    name: "sidebar.right.tab.guide.entry",
    key: MATTER_TAB_ID,
    locale: "matter.panel",
    inject: () => ({ translate: t, onOpen: () => openPanel(ctx, MATTER_ISSUES_PANEL_ID) }),
  }, MatterGuideCard)), "ui-matter: guide launcher")

  ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
    name: "sidebar.right.pane.tab",
    key: MATTER_TAB_ID,
    locale: "matter.panel",
    inject: () => ({ translate: t, onOpen: () => openPanel(ctx, MATTER_ISSUES_PANEL_ID) }),
  }, MatterMovedTab)), "ui-matter: legacy tab body")
}
