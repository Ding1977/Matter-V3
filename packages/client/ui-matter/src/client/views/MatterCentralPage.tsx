/**
 * Central-panel host layout for the three Matter pages.
 *
 * One shared frame provides the optional right rail; pages that do not need a
 * third column simply omit it. The workspace views own their own content.
 *
 * @module @matter/ui-matter/client/views/MatterCentralPage
 */

import { useEffect, useState, type ReactNode } from "react"
import {
  RightRail,
  RightRailLayout,
  RightRailToggle,
  useRightRail,
  type RightRailLabels,
  type RightRailTab,
} from "@matter/ui-right-rail"
import type { IssueDto, MatterIssueSource, MatterSourceKind, ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { IssueDetailView } from "./IssueDetailView.tsx"
import { IssueDetailTopBar } from "./IssueDetailTopBar.tsx"
import { DeleteIssueDialog } from "./DeleteIssueDialog.tsx"
import { ProjectDetailView } from "./ProjectDetailView.tsx"
import { WorkspaceView } from "./WorkspaceView.tsx"
import css from "./central.module.css"
import workspaceCss from "./workspace.module.css"

/** One of the three central Matter panels. */
export type MatterDomain = "issues" | "projects" | "docs"

/** Props shared by every central page. */
export interface MatterCentralPageProps {
  /** Which page to render. */
  readonly domain: MatterDomain
  /** Read source for work items and their related namespaces. */
  readonly source: MatterIssueSource
  /** Whether the source is the Remote adapter or the built-in sample. */
  readonly sourceKind: MatterSourceKind
  /** Dictionary lookup. */
  readonly t: Translate
}

const DOMAIN_CONFIG: Readonly<Record<MatterDomain, { readonly titleKey: string; readonly introKey: string }>> = {
  issues: { titleKey: "tab_issues", introKey: "introIssues" },
  projects: { titleKey: "tab_projects", introKey: "introProjects" },
  docs: { titleKey: "tab_docs", introKey: "introDocs" },
}

/**
 * Render one central Matter page. Issues navigate to a full-page detail inside
 * the central pane; projects open their selected project in the optional right
 * rail; docs need no third column today.
 * @param props - domain, source, source kind and dictionary.
 * @returns the page element.
 */
export function MatterCentralPage(props: MatterCentralPageProps): ReactNode {
  const { domain, source, sourceKind, t } = props
  const config = DOMAIN_CONFIG[domain]
  if (domain === "projects") {
    return (
      <div className={css.centralRoot} data-matter-page="projects">
        <div className={css.centralPane}>
          <MatterProjectsPage source={source} sourceKind={sourceKind} t={t} config={config} />
        </div>
      </div>
    )
  }
  if (domain !== "issues") {
    return (
      <div className={css.centralRoot} data-matter-page={domain}>
        <div className={css.centralPane}>
          <WorkspaceView
            source={source}
            sourceKind={sourceKind}
            t={t}
            onOpenIssue={() => undefined}
            fixedSection={domain}
            titleKey={config.titleKey}
            introKey={config.introKey}
          />
        </div>
      </div>
    )
  }
  return (
    <div className={css.centralRoot} data-matter-page="issues">
      <div className={css.centralPane}>
        <MatterIssuesPage source={source} sourceKind={sourceKind} t={t} config={config} />
      </div>
    </div>
  )
}

/** Projects page: list in the main column, one project's detail in the optional rail. */
function MatterProjectsPage(props: {
  readonly source: MatterIssueSource
  readonly sourceKind: MatterSourceKind
  readonly t: Translate
  readonly config: { readonly titleKey: string; readonly introKey: string }
}): ReactNode {
  const { source, sourceKind, t, config } = props
  const rail = useRightRail({
    defaultOpen: false,
    defaultTab: "detail",
    defaultWidth: 420,
    minWidth: 340,
    maxWidth: 560,
    storageKey: "matter.central.rail.v1",
  })
  const [selected, setSelected] = useState<ProjectDto | undefined>(undefined)
  const [refreshKey, setRefreshKey] = useState(0)
  const labels: RightRailLabels = {
    expandAria: t("detailRailExpand"),
    collapseAria: t("detailRailCollapse"),
    tabsAria: t("detailRailTabs"),
  }
  const tabs: readonly RightRailTab[] = selected === undefined
    ? []
    : [{
      id: "detail",
      title: selected.title.trim() === "" ? selected.key : selected.title,
      content: (
        <ProjectDetailView
          key={selected.id}
          source={source}
          t={t}
          projectId={selected.id}
          onChanged={(updated) => {
            setSelected(updated)
            setRefreshKey(value => value + 1)
          }}
        />
      ),
    }]
  const openProject = (project: ProjectDto): void => {
    setSelected(project)
    rail.openTab("detail")
  }
  return (
    <RightRailLayout
      rail={rail}
      minMainWidth={390}
      railElement={<RightRail rail={rail} tabs={tabs} labels={labels} ariaLabel={t("detailRailTabs")} />}
    >
      <WorkspaceView
        source={source}
        sourceKind={sourceKind}
        t={t}
        onOpenIssue={() => undefined}
        fixedSection="projects"
        titleKey={config.titleKey}
        introKey={config.introKey}
        onOpenProject={openProject}
        {...(selected === undefined ? {} : { selectedProjectId: selected.id })}
        projectsRefreshKey={refreshKey}
        headerActions={selected === undefined ? undefined : <RightRailToggle rail={rail} labels={labels} />}
      />
    </RightRailLayout>
  )
}

/** Issues page: the list stays mounted while a full-page detail replaces it. */
function MatterIssuesPage(props: {
  readonly source: MatterIssueSource
  readonly sourceKind: MatterSourceKind
  readonly t: Translate
  readonly config: { readonly titleKey: string; readonly introKey: string }
}): ReactNode {
  const { source, sourceKind, t, config } = props
  const [selected, setSelected] = useState<IssueDto | undefined>(undefined)
  const [detailRefresh, setDetailRefresh] = useState(0)
  const [listRefresh, setListRefresh] = useState(0)
  const [deleteTarget, setDeleteTarget] = useState<IssueDto | null>(null)

  useEffect(() => {
    let alive = true
    let issueId: string | null = null
    try {
      issueId = new URLSearchParams(window.location.search).get("issue")
    } catch {
      issueId = null
    }
    if (issueId === null || issueId === "") return
    source.get(issueId).then((detail) => {
      if (alive) setSelected(detail.issue)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [source])

  const backToList = (): void => {
    setSelected(undefined)
    try {
      const url = new URL(window.location.href)
      if (url.searchParams.has("issue")) {
        url.searchParams.delete("issue")
        window.history.replaceState(null, "", url.toString())
      }
    } catch {
      // URL updates are best-effort; the list pane is already visible.
    }
  }

  return (
    <div className={workspaceCss.pageRoot}>
      <div
        className={selected === undefined ? workspaceCss.pagePane : `${workspaceCss.pagePane} ${workspaceCss.pagePaneHidden}`}
        data-matter-workspace-pane=""
      >
        <WorkspaceView
          source={source}
          sourceKind={sourceKind}
          t={t}
          onOpenIssue={(issue) => { setSelected(issue) }}
          fixedSection="issues"
          titleKey={config.titleKey}
          introKey={config.introKey}
          refreshKey={listRefresh}
        />
      </div>
      {deleteTarget === null
        ? null
        : (
          <DeleteIssueDialog
            issue={deleteTarget}
            t={t}
            onClose={() => { setDeleteTarget(null) }}
            onConfirm={async () => {
              const trash = source.trashIssue
              if (trash === undefined) return
              await trash.call(source, deleteTarget.id)
              backToList()
              setListRefresh((value) => value + 1)
            }}
          />
        )}
      {selected === undefined
        ? null
        : (
          <div className={workspaceCss.detailPane} data-matter-detail-view="open">
            <IssueDetailTopBar
              issue={selected}
              t={t}
              onBack={backToList}
              onRefresh={() => { setDetailRefresh((value) => value + 1) }}
              {...(source.trashIssue === undefined ? {} : { onDelete: () => { setDeleteTarget(selected) } })}
            />
            <div className={workspaceCss.detailBody}>
              <IssueDetailView
                key={selected.id}
                source={source}
                t={t}
                issueId={selected.id}
                refreshKey={detailRefresh}
                onIssueUpdated={(updated) => {
                  setSelected((current) => current?.id === updated.id ? { ...current, ...updated } : current)
                }}
              />
            </div>
          </div>
        )}
    </div>
  )
}
