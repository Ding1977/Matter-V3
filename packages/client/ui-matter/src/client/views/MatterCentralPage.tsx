/**
 * Central-panel host layout for the five Matter pages.
 *
 * One shared frame provides the optional right rail; pages that do not need a
 * third column simply omit it. The workspace views own their own content.
 *
 * @module @matter/ui-matter/client/views/MatterCentralPage
 */

import { useEffect, useState, type ReactNode } from "react"
import { ArrowUpRight, Check, Lock, Settings } from "lucide-react"
import { PROJECT_UPDATE_CADENCES } from "@matter/vocab"
import type { DocumentDto, IssueDto, MatterIssueSource, MatterSourceKind, ProjectDto, TeamDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { IssueDetailView } from "./IssueDetailView.tsx"
import { DocumentDetailView } from "./DocumentDetailView.tsx"
import { DocumentDetailTopBar } from "./DocumentDetailTopBar.tsx"
import { DocumentDeleteDialog } from "./DocumentDeleteDialog.tsx"
import { DocumentCreateView } from "./DocumentCreateView.tsx"
import { DocumentPermissionDialog } from "./DocumentPermissionDialog.tsx"
import { DocumentRelationsDialog } from "./DocumentRelationsDialog.tsx"
import { IssueDetailTopBar } from "./IssueDetailTopBar.tsx"
import { ISSUE_FAVORITES_KEY } from "./IssueDetailTopBar.tsx"
import { DetailTopBar, type DetailTopBarExtraItem } from "./DetailTopBar.tsx"
import { DeleteIssueDialog } from "./DeleteIssueDialog.tsx"
import { DeleteProjectDialog } from "./DeleteProjectDialog.tsx"
import { copyText, projectLink, issueLink, teamLink } from "./issue-actions.ts"
import { ProjectDetailView } from "./ProjectDetailView.tsx"
import { TeamDetailView } from "./TeamDetailView.tsx"
import { WorkspaceView } from "./WorkspaceView.tsx"
import { emitIssueSelection, emitProjectSelection, subscribeOpenIssue, subscribeOpenProject } from "./rail-sync.ts"
import css from "./central.module.css"
import workspaceCss from "./workspace.module.css"

/** One of the five central Matter panels. */
export type MatterDomain = "issues" | "projects" | "docs" | "members" | "teams"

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
  /** Open a project from a document property link when the host can switch panels. */
  readonly onOpenProject?: (projectId: string) => void
}

const DOMAIN_CONFIG: Readonly<Record<MatterDomain, { readonly titleKey: string; readonly introKey: string }>> = {
  issues: { titleKey: "tab_issues", introKey: "introIssues" },
  projects: { titleKey: "tab_projects", introKey: "introProjects" },
  docs: { titleKey: "tab_docs", introKey: "introDocs" },
  members: { titleKey: "tab_members", introKey: "introMembers" },
  teams: { titleKey: "tab_teams", introKey: "introTeams" },
}

/**
 * Render one central Matter page. Issues, projects, teams and documents
 * navigate to a full-page detail inside the central pane; no page needs a third
 * column today.
 * @param props - domain, source, source kind and dictionary.
 * @returns the page element.
 */
export function MatterCentralPage(props: MatterCentralPageProps): ReactNode {
  const { domain, source, sourceKind, t, onOpenProject } = props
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
  if (domain === "teams") {
    return (
      <div className={css.centralRoot} data-matter-page="teams">
        <div className={css.centralPane}>
          <MatterTeamsPage source={source} sourceKind={sourceKind} t={t} config={config} />
        </div>
      </div>
    )
  }
  if (domain === "docs") {
    return (
      <div className={css.centralRoot} data-matter-page="docs">
        <div className={css.centralPane}>
          <MatterDocsPage
            source={source}
            sourceKind={sourceKind}
            t={t}
            config={config}
            {...(onOpenProject === undefined ? {} : { onOpenProject })}
          />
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

/** Projects page: list stays mounted while a full-page detail replaces it, mirroring issues. */
function MatterProjectsPage(props: {
  readonly source: MatterIssueSource
  readonly sourceKind: MatterSourceKind
  readonly t: Translate
  readonly config: { readonly titleKey: string; readonly introKey: string }
}): ReactNode {
  const { source, sourceKind, t, config } = props
  const [selected, setSelected] = useState<ProjectDto | undefined>(undefined)
  const [selectedIssue, setSelectedIssue] = useState<IssueDto | undefined>(undefined)
  const [refreshKey, setRefreshKey] = useState(0)
  const [listRefresh, setListRefresh] = useState(0)
  const [detailRefresh, setDetailRefresh] = useState(0)
  const [issueRefresh, setIssueRefresh] = useState(0)
  const [deleteProject, setDeleteProject] = useState<ProjectDto | null>(null)
  const [deleteIssue, setDeleteIssue] = useState<IssueDto | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  // Mirror the open project (or its absence) to the right-column project rail list.
  useEffect(() => { emitProjectSelection(selected?.id ?? null) }, [selected?.id])
  useEffect(() => () => { emitProjectSelection(null) }, [])

  useEffect(() => {
    let alive = true
    let projectId: string | null = null
    try {
      projectId = new URLSearchParams(window.location.search).get("project")
    } catch {
      projectId = null
    }
    const openProjectById = (targetId: string): void => {
      if (source.listProjects === undefined) return
      source.listProjects({ includeArchived: true, includeDeleted: true }).then((list) => {
        if (!alive) return
        const found = list.find(entry => entry.id === targetId)
        if (found !== undefined) {
          setSelectedIssue(undefined)
          setSelected(found)
        }
      }).catch(() => undefined)
    }
    if (projectId !== null && projectId !== "" && source.listProjects !== undefined) openProjectById(projectId)
    // A right-column rail list can ask an already mounted projects panel to open one project.
    const unsubscribe = subscribeOpenProject(openProjectById)
    return () => { alive = false; unsubscribe() }
  }, [source])

  const setProjectParam = (projectId: string | undefined): void => {
    try {
      const url = new URL(window.location.href)
      if (projectId === undefined) url.searchParams.delete("project")
      else url.searchParams.set("project", projectId)
      window.history.replaceState(null, "", url.toString())
    } catch {
      // URL sync is best-effort; the pane state already changed.
    }
  }

  const openProject = (project: ProjectDto): void => {
    setActionNotice(null)
    setSelected(project)
    setSelectedIssue(undefined)
    setProjectParam(project.id)
  }
  const backToList = (): void => {
    setSelected(undefined)
    setSelectedIssue(undefined)
    setProjectParam(undefined)
    setListRefresh(value => value + 1)
  }
  const report = (caught: unknown): void => {
    setActionNotice(caught instanceof Error ? caught.message : String(caught))
  }

  const runProjectAction = async (id: string): Promise<void> => {
    if (selected === undefined) return
    try {
      if (id === "archive") {
        if (selected.archivedAt !== undefined || selected.status === "archived") {
          if (source.unarchiveProject === undefined) throw new Error(t("projectNoPort"))
          const updated = await source.unarchiveProject({
            projectId: selected.id,
            baseRev: selected.rev,
            ...(selected.status === "archived" ? { status: "planned" } : {}),
          })
          setSelected(updated)
        } else {
          if (source.archiveProject === undefined) throw new Error(t("projectNoPort"))
          const updated = await source.archiveProject({ projectId: selected.id, baseRev: selected.rev })
          setSelected(updated)
        }
        setDetailRefresh(value => value + 1)
        setListRefresh(value => value + 1)
      } else if (id === "restore") {
        if (source.restoreProject === undefined) throw new Error(t("projectNoPort"))
        const updated = await source.restoreProject({ projectId: selected.id, baseRev: selected.rev })
        setSelected(updated)
        setDetailRefresh(value => value + 1)
        setListRefresh(value => value + 1)
      }
    } catch (caught: unknown) {
      report(caught)
    }
  }

  const runProjectSettings = async (id: string): Promise<void> => {
    if (selected === undefined) return
    const updateProject = source.updateProject
    if (updateProject === undefined) return
    const cadence = PROJECT_UPDATE_CADENCES.find(value => `project-settings:cadence:${value}` === id)
    if (cadence === undefined) return
    try {
      setActionNotice(null)
      const updated = await updateProject.call(source, {
        projectId: selected.id,
        baseRev: selected.rev,
        patch: { updateCadence: cadence },
      })
      setSelected(updated)
      setDetailRefresh(value => value + 1)
      setListRefresh(value => value + 1)
    } catch (caught: unknown) {
      report(caught)
    }
  }

  const selectedTitle = selected === undefined ? "" : (selected.title.trim() === "" ? selected.key : selected.title)
  const selectedArchived = selected !== undefined && (selected.archivedAt !== undefined || selected.status === "archived")
  const settingsDisabled = selectedArchived || source.updateProject === undefined
  const extraItems: readonly DetailTopBarExtraItem[] = selected === undefined
    ? []
    : [
      {
        id: "project-settings",
        label: t("projectSettings"),
        icon: <Settings size={14} strokeWidth={1.5} aria-hidden="true" />,
        separatorBefore: true,
        disabled: settingsDisabled,
        submenu: [
          { type: "label", id: "project-settings-cadence", text: t("projectUpdateCadence") },
          ...PROJECT_UPDATE_CADENCES.map(cadence => ({
            id: `project-settings:cadence:${cadence}`,
            label: t(`projectCadence_${cadence}`),
            ...((selected.updateCadence ?? "off") === cadence
              ? { icon: <Check size={14} strokeWidth={1.5} aria-hidden="true" /> }
              : {}),
          })),
        ],
      },
      ...(selected.deletedAt !== undefined
        ? [{ id: "restore", label: t("projectRestore"), separatorBefore: true }]
        : [
          { id: "archive", label: selectedArchived ? t("projectUnarchive") : t("projectArchive"), separatorBefore: true },
          ...(source.trashProject === undefined
            ? []
            : [{ id: "trash", label: t("deleteProjectTitle"), danger: true }]),
        ]),
    ]
  const onExtraSelect = (id: string): void => {
    if (selected === undefined) return
    if (id === "trash") {
      setDeleteProject(selected)
      return
    }
    if (id.startsWith("project-settings:")) {
      void runProjectSettings(id)
      return
    }
    void runProjectAction(id)
  }

  return (
    <div className={workspaceCss.pageRoot} data-matter-page="projects">
      <div
        className={selected === undefined ? workspaceCss.pagePane : `${workspaceCss.pagePane} ${workspaceCss.pagePaneHidden}`}
        data-matter-workspace-pane=""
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
          projectsRefreshKey={refreshKey + listRefresh}
        />
      </div>
      {deleteProject === null
        ? null
        : (
          <DeleteProjectDialog
            project={deleteProject}
            t={t}
            onClose={() => { setDeleteProject(null) }}
            onConfirm={async () => {
              if (source.trashProject === undefined) return
              await source.trashProject({ projectId: deleteProject.id, baseRev: deleteProject.rev })
              setDeleteProject(null)
              backToList()
            }}
          />
        )}
      {deleteIssue === null
        ? null
        : (
          <DeleteIssueDialog
            issue={deleteIssue}
            t={t}
            onClose={() => { setDeleteIssue(null) }}
            onConfirm={async () => {
              if (source.trashIssue === undefined) return
              await source.trashIssue(deleteIssue.id)
              setDeleteIssue(null)
              setSelectedIssue(undefined)
              setIssueRefresh(value => value + 1)
              setDetailRefresh(value => value + 1)
            }}
          />
        )}
      {selected === undefined
        ? null
        : (
          <div className={workspaceCss.detailPane} data-matter-detail-view="open">
            {selectedIssue === undefined
              ? (
                <>
                  <DetailTopBar
                    t={t}
                    rootLabel={t("tab_projects")}
                    itemId={selected.id}
                    title={selected.title}
                    onBack={backToList}
                    onRefresh={() => { setDetailRefresh(value => value + 1) }}
                    linkValue={projectLink(selected.id)}
                    favoritesKey="matter.ui-matter.favorites.projects.v1"
                    extraItems={extraItems}
                    onExtraSelect={onExtraSelect}
                  />
                  {actionNotice === null
                    ? null
                    : <p className={workspaceCss.stateHint} role="alert" data-project-action-error>{actionNotice}</p>}
                  <div className={workspaceCss.detailBody}>
                    <ProjectDetailView
                      key={selected.id}
                      source={source}
                      t={t}
                      projectId={selected.id}
                      refreshKey={detailRefresh}
                      onOpenIssue={(issue) => { setSelectedIssue(issue) }}
                      onChanged={(updated) => {
                        setSelected(updated)
                        setRefreshKey(value => value + 1)
                      }}
                    />
                  </div>
                </>
              )
              : (
                <>
                  <DetailTopBar
                    t={t}
                    rootLabel={selectedTitle}
                    itemId={selectedIssue.id}
                    title={selectedIssue.title}
                    onBack={() => { setSelectedIssue(undefined) }}
                    onRefresh={() => { setIssueRefresh(value => value + 1) }}
                    linkValue={issueLink(selectedIssue.id)}
                    favoritesKey={ISSUE_FAVORITES_KEY}
                    deleteLabel={t("contextDeleteIssue")}
                    {...(source.trashIssue === undefined ? {} : { onDelete: () => { setDeleteIssue(selectedIssue) } })}
                  />
                  <div className={workspaceCss.detailBody}>
                    <IssueDetailView
                      key={selectedIssue.id}
                      source={source}
                      t={t}
                      issueId={selectedIssue.id}
                      refreshKey={issueRefresh}
                      onIssueUpdated={(updated) => {
                        setSelectedIssue(current => current?.id === updated.id ? { ...current, ...updated } : current)
                      }}
                    />
                  </div>
                </>
              )}
          </div>
        )}
    </div>
  )
}

/** Teams page: the list stays mounted while a full-page detail replaces it. */
function MatterTeamsPage(props: {
  readonly source: MatterIssueSource
  readonly sourceKind: MatterSourceKind
  readonly t: Translate
  readonly config: { readonly titleKey: string; readonly introKey: string }
}): ReactNode {
  const { source, sourceKind, t, config } = props
  const [selected, setSelected] = useState<TeamDto | undefined>(undefined)
  const [listRefresh, setListRefresh] = useState(0)
  const [detailRefresh, setDetailRefresh] = useState(0)

  useEffect(() => {
    let alive = true
    let teamId: string | null = null
    try {
      teamId = new URLSearchParams(window.location.search).get("team")
    } catch {
      teamId = null
    }
    if (teamId === null || teamId === "") return
    const load = async (): Promise<TeamDto | undefined> => {
      if (source.getTeam !== undefined) return source.getTeam(teamId)
      if (source.listTeams !== undefined) {
        return (await source.listTeams({ includeArchived: true })).find(entry => entry.id === teamId)
      }
      return undefined
    }
    load().then((team) => {
      if (alive && team !== undefined) setSelected(team)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [source])

  const setTeamParam = (teamId: string | undefined): void => {
    try {
      const url = new URL(window.location.href)
      if (teamId === undefined) url.searchParams.delete("team")
      else url.searchParams.set("team", teamId)
      window.history.replaceState(null, "", url.toString())
    } catch {
      // URL sync is best-effort; the pane state already changed.
    }
  }

  const openTeam = (team: TeamDto): void => {
    setSelected(team)
    setTeamParam(team.id)
  }
  const backToList = (): void => {
    setSelected(undefined)
    setTeamParam(undefined)
    setListRefresh(value => value + 1)
  }

  return (
    <div className={workspaceCss.pageRoot} data-matter-page="teams">
      <div
        className={selected === undefined ? workspaceCss.pagePane : `${workspaceCss.pagePane} ${workspaceCss.pagePaneHidden}`}
        data-matter-workspace-pane=""
      >
        <WorkspaceView
          source={source}
          sourceKind={sourceKind}
          t={t}
          onOpenIssue={() => undefined}
          fixedSection="teams"
          titleKey={config.titleKey}
          introKey={config.introKey}
          onOpenTeam={openTeam}
          {...(selected === undefined ? {} : { selectedTeamId: selected.id })}
          teamsRefreshKey={listRefresh}
        />
      </div>
      {selected === undefined
        ? null
        : (
          <div className={workspaceCss.detailPane} data-matter-detail-view="open">
            <DetailTopBar
              t={t}
              rootLabel={t("tab_teams")}
              itemId={selected.id}
              title={selected.name}
              onBack={backToList}
              onRefresh={() => { setDetailRefresh(value => value + 1) }}
              linkValue={teamLink(selected.id)}
              favoritesKey="matter.ui-matter.favorites.teams.v1"
            />
            <div className={workspaceCss.detailBody}>
              <TeamDetailView
                key={selected.id}
                source={source}
                t={t}
                teamId={selected.id}
                refreshKey={detailRefresh}
                onChanged={(updated) => {
                  setSelected(current => current?.id === updated.id ? updated : current)
                  setListRefresh(value => value + 1)
                }}
              />
            </div>
          </div>
        )}
    </div>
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
  // Mirror the open work item (or its absence) to the right-column issues rail list.
  useEffect(() => { emitIssueSelection(selected?.id ?? null) }, [selected?.id])
  useEffect(() => () => { emitIssueSelection(null) }, [])

  useEffect(() => {
    let alive = true
    let issueId: string | null = null
    try {
      issueId = new URLSearchParams(window.location.search).get("issue")
    } catch {
      issueId = null
    }
    const openIssueById = (targetId: string): void => {
      source.get(targetId).then((detail) => {
        if (alive) setSelected(detail.issue)
      }).catch(() => undefined)
    }
    if (issueId !== null && issueId !== "") openIssueById(issueId)
    // A right-column rail list can ask an already mounted issues panel to open one issue detail.
    const unsubscribe = subscribeOpenIssue(openIssueById)
    return () => { alive = false; unsubscribe() }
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

/** Documents page: the list stays mounted while a full-page detail or create page replaces it. */
function MatterDocsPage(props: {
  readonly source: MatterIssueSource
  readonly sourceKind: MatterSourceKind
  readonly t: Translate
  readonly config: { readonly titleKey: string; readonly introKey: string }
  readonly onOpenProject?: (projectId: string) => void
}): ReactNode {
  const { source, sourceKind, t, config, onOpenProject } = props
  const [selected, setSelected] = useState<DocumentDto | undefined>(undefined)
  const [creating, setCreating] = useState(false)
  const [deepLinkError, setDeepLinkError] = useState<string | null>(null)
  const [detailRefresh, setDetailRefresh] = useState(0)
  const [listRefresh, setListRefresh] = useState(0)
  const [deleteTarget, setDeleteTarget] = useState<DocumentDto | null>(null)
  const [permissionTarget, setPermissionTarget] = useState<DocumentDto | null>(null)
  const [relationTarget, setRelationTarget] = useState<DocumentDto | null>(null)

  useEffect(() => {
    let alive = true
    let docId: string | null = null
    try {
      docId = new URLSearchParams(window.location.search).get("doc")
    } catch {
      docId = null
    }
    if (docId === "new") {
      setDeepLinkError(null)
      setSelected(undefined)
      setCreating(true)
      return () => { alive = false }
    }
    if (docId === null || docId === "") return
    setDeepLinkError(null)
    const load = async (): Promise<DocumentDto> => {
      if (source.getDocument !== undefined) {
        const found = await source.getDocument(docId)
        if (found !== undefined) return found
      }
      if (source.listDocuments !== undefined) {
        const found = (await source.listDocuments()).find((entry) => entry.id === docId)
        if (found !== undefined) return found
      }
      throw new Error(`no document ${docId}`)
    }
    load().then((doc) => {
      if (alive) {
        setCreating(false)
        setSelected(doc)
      }
    }).catch((error: unknown) => {
      if (alive) setDeepLinkError(error instanceof Error ? error.message : String(error))
    })
    return () => { alive = false }
  }, [source])

  const setDocParam = (value: string | undefined): void => {
    try {
      const url = new URL(window.location.href)
      if (value === undefined) url.searchParams.delete("doc")
      else url.searchParams.set("doc", value)
      url.searchParams.delete("parent")
      window.history.replaceState(null, "", url.toString())
    } catch {
      // Deep-link updates are best-effort.
    }
  }

  const openDocument = (doc: DocumentDto): void => {
    setDeepLinkError(null)
    setCreating(false)
    setSelected(doc)
    setDocParam(doc.id)
  }

  const startCreate = (): void => {
    setDeepLinkError(null)
    setSelected(undefined)
    setCreating(true)
    setDocParam("new")
  }

  const backToList = (): void => {
    setDeepLinkError(null)
    setSelected(undefined)
    setCreating(false)
    setDocParam(undefined)
    setListRefresh((value) => value + 1)
  }

  const detailOpen = selected !== undefined || creating
  return (
    <div className={workspaceCss.pageRoot}>
      {deepLinkError === null
        ? null
        : (
          <p className={workspaceCss.deepLinkError} role="alert" data-doc-deeplink-error="">
            {t("loadFailed")}: {deepLinkError}
          </p>
        )}
      <div
        className={detailOpen ? `${workspaceCss.pagePane} ${workspaceCss.pagePaneHidden}` : workspaceCss.pagePane}
        data-matter-workspace-pane=""
      >
        <WorkspaceView
          source={source}
          sourceKind={sourceKind}
          t={t}
          onOpenIssue={() => undefined}
          fixedSection="docs"
          titleKey={config.titleKey}
          introKey={config.introKey}
          onOpenDocument={openDocument}
          onCreateDocument={startCreate}
          {...(selected === undefined ? {} : { selectedDocumentId: selected.id })}
          documentsRefreshKey={listRefresh}
        />
      </div>
      {creating
        ? (
          <div
            className={workspaceCss.detailPane}
            data-matter-detail-view="open"
            data-matter-document-create-view="open"
          >
            <DocumentCreateView
              key="root"
              source={source}
              t={t}
              onCreated={(created) => {
                setDocParam(created.id)
                setListRefresh((value) => value + 1)
              }}
              onSaved={() => { setListRefresh((value) => value + 1) }}
              onBack={backToList}
            />
          </div>
        )
        : null}
      {selected === undefined
        ? null
        : (
          <div className={workspaceCss.detailPane} data-matter-detail-view="open">
            <DocumentDetailTopBar
              document={selected}
              t={t}
              onBack={backToList}
              onRefresh={() => { setDetailRefresh((value) => value + 1) }}
              extraItems={[
                { id: "relations", label: t("docMoreRelations"), icon: <ArrowUpRight size={14} strokeWidth={1.5} aria-hidden="true" /> },
                { id: "permissions", label: t("docMorePermissions"), icon: <Lock size={14} strokeWidth={1.5} aria-hidden="true" /> },
                ...(selected.source === "repo" && selected.repoPath !== undefined
                  ? [{
                    id: "repo-info",
                    label: t("docMoreRepoInfo"),
                    separatorBefore: true,
                    submenu: [
                      { type: "label" as const, id: "repo-id", text: `${t("docMoreRepoId")}: ${selected.repoId ?? "—"}` },
                      { type: "label" as const, id: "repo-path", text: `${t("docMoreRepoPath")}: ${selected.repoPath}` },
                      { id: "open-repo-path", label: t("docMoreOpenPath") },
                    ],
                  }]
                  : []),
              ]}
              onExtraSelect={(id) => {
                if (id === "relations") {
                  setRelationTarget(selected)
                  return
                }
                if (id === "permissions") {
                  setPermissionTarget(selected)
                  return
                }
                if (id === "open-repo-path" && selected.repoPath !== undefined) {
                  void copyText(selected.repoPath)
                }
              }}
              {...(source.deleteDocument === undefined || selected.source !== "matter"
                ? {}
                : { onDelete: () => { setDeleteTarget(selected) } })}
            />
            <div className={workspaceCss.detailBody}>
              <DocumentDetailView
                key={selected.id}
                source={source}
                t={t}
                documentId={selected.id}
                refreshKey={detailRefresh}
                onOpenDocument={openDocument}
                {...(onOpenProject === undefined ? {} : { onOpenProject })}
                onDocumentUpdated={(updated) => {
                  setSelected((current) => current?.id === updated.id ? { ...current, ...updated } : current)
                  setListRefresh((value) => value + 1)
                }}
              />
            </div>
          </div>
        )}
      {permissionTarget === null
        ? null
        : (
          <DocumentPermissionDialog
            source={source}
            document={permissionTarget}
            t={t}
            onClose={() => { setPermissionTarget(null) }}
            onUpdated={(updated) => {
              setPermissionTarget(updated)
              setSelected((current) => current?.id === updated.id ? updated : current)
              setListRefresh((value) => value + 1)
            }}
          />
        )}
      {relationTarget === null
        ? null
        : (
          <DocumentRelationsDialog
            source={source}
            document={relationTarget}
            t={t}
            onClose={() => { setRelationTarget(null) }}
            onChanged={() => {
              setSelected((current) => current?.id === relationTarget.id ? { ...current } : current)
              setDetailRefresh((value) => value + 1)
              setListRefresh((value) => value + 1)
            }}
            onOpenDocument={openDocument}
            {...(onOpenProject === undefined ? {} : { onOpenProject })}
          />
        )}
      {deleteTarget === null
        ? null
        : (
          <DocumentDeleteDialog
            document={deleteTarget}
            t={t}
            onClose={() => { setDeleteTarget(null) }}
            onConfirm={async () => {
              const remove = source.deleteDocument
              if (remove === undefined) throw new Error("deleteDocument is unavailable")
              await remove.call(source, { documentId: deleteTarget.id, mode: "cascade" })
              setDeleteTarget(null)
              backToList()
              setListRefresh((value) => value + 1)
            }}
          />
        )}
    </div>
  )
}
