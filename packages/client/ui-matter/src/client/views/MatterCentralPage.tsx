/**
 * Central-panel host layout for the three Matter pages.
 *
 * One shared frame provides the optional right rail; pages that do not need a
 * third column simply omit it. The workspace views own their own content.
 *
 * @module @matter/ui-matter/client/views/MatterCentralPage
 */

import { useState, type ReactNode } from "react"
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
import { ProjectDetailView } from "./ProjectDetailView.tsx"
import { WorkspaceView } from "./WorkspaceView.tsx"
import css from "./central.module.css"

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
 * Render one central Matter page inside the shared optional-rail frame.
 * Issues open their selected work item in the right rail; projects and docs
 * need no third column today and render without one.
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

/** Issues page with a detail rail that appears only once an issue is selected. */
function MatterIssuesPage(props: {
  readonly source: MatterIssueSource
  readonly sourceKind: MatterSourceKind
  readonly t: Translate
  readonly config: { readonly titleKey: string; readonly introKey: string }
}): ReactNode {
  const { source, sourceKind, t, config } = props
  const rail = useRightRail({
    defaultOpen: false,
    defaultTab: "detail",
    defaultWidth: 380,
    minWidth: 320,
    maxWidth: 520,
    storageKey: "matter.central.rail.v1",
  })
  const [selected, setSelected] = useState<IssueDto | undefined>(undefined)
  const labels: RightRailLabels = {
    expandAria: t("detailRailExpand"),
    collapseAria: t("detailRailCollapse"),
    tabsAria: t("detailRailTabs"),
  }
  const tabs: readonly RightRailTab[] = selected === undefined
    ? []
    : [{
      id: "detail",
      title: selected.title.trim() === "" ? t("untitledIssue") : selected.title,
      content: (
        <IssueDetailView
          key={selected.id}
          embedded
          source={source}
          t={t}
          issueId={selected.id}
        />
      ),
    }]
  const openIssue = (issue: IssueDto): void => {
    setSelected(issue)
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
        onOpenIssue={openIssue}
        fixedSection="issues"
        titleKey={config.titleKey}
        introKey={config.introKey}
        headerActions={selected === undefined ? undefined : <RightRailToggle rail={rail} labels={labels} />}
      />
    </RightRailLayout>
  )
}
