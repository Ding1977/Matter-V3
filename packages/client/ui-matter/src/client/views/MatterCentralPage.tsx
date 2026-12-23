/**
 * Central-panel host layout for the three Matter pages.
 *
 * One shared frame provides the optional right rail; pages that do not need a
 * third column simply omit it. The workspace views own their own content.
 *
 * @module @matter/ui-matter/client/views/MatterCentralPage
 */

import { useEffect, useState, type ReactNode } from "react"
import type { DocumentDto, IssueDto, MatterIssueSource, MatterSourceKind, ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { IssueDetailView } from "./IssueDetailView.tsx"
import { DocumentDetailView } from "./DocumentDetailView.tsx"
import { DocumentDetailTopBar } from "./DocumentDetailTopBar.tsx"
import { DocumentDeleteDialog } from "./DocumentDeleteDialog.tsx"
import { DocumentCreateDialog } from "./DocumentCreateDialog.tsx"
import { IssueDetailTopBar } from "./IssueDetailTopBar.tsx"
import { DetailTopBar } from "./DetailTopBar.tsx"
import { DeleteIssueDialog } from "./DeleteIssueDialog.tsx"
import { DeleteProjectDialog } from "./DeleteProjectDialog.tsx"
import { projectLink, issueLink } from "./issue-actions.ts"
import { ProjectDetailView } from "./ProjectDetailView.tsx"
import { WorkspaceView } from "./WorkspaceView.tsx"
import css from "./central.module.css"
import workspaceCss from "./workspace.module.css"

/** One of the four central Matter panels. */
export type MatterDomain = "issues" | "projects" | "docs" | "members"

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
  members: { titleKey: "tab_members", introKey: "introMembers" },
}

/**
 * Render one central Matter page. Issues, projects and documents navigate to a
 * full-page detail inside the central pane; no page needs a third column today.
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
  if (domain === "docs") {
    return (
      <div className={css.centralRoot} data-matter-page="docs">
        <div className={css.centralPane}>
          <MatterDocsPage source={source} sourceKind={sourceKind} t={t} config={config} />
        </div>
      </div>
    )
  }
  if (domain === "members") {
    return (
      <div className={css.centralRoot} data-matter-page="members">
        <div className={css.centralPane}>
          <WorkspaceView
            source={source}
            sourceKind={sourceKind}
            t={t}
            onOpenIssue={() => undefined}
            fixedSection="members"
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

  useEffect(() => {
    let alive = true
    let projectId: string | null = null
    try {
      projectId = new URLSearchParams(window.location.search).get("project")
    } catch {
      projectId = null
    }
    if (projectId === null || projectId === "" || source.listProjects === undefined) return
    source.listProjects({ includeArchived: true, includeDeleted: true }).then((list) => {
      if (!alive) return
      const found = list.find(entry => entry.id === projectId)
      if (found !== undefined) setSelected(found)
    }).catch(() => undefined)
    return () => { alive = false }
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

  const selectedTitle = selected === undefined ? "" : (selected.title.trim() === "" ? selected.key : selected.title)
  const selectedArchived = selected !== undefined && (selected.archivedAt !== undefined || selected.status === "archived")
  const extraItems = selected === undefined
    ? []
    : [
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
                    recordId={selected.id}
                    recordTitle={selected.title}
                    untitledLabel={t("untitledIssue")}
                    link={projectLink(selected.id)}
                    onBack={backToList}
                    onRefresh={() => { setDetailRefresh(value => value + 1) }}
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
                    recordId={selectedIssue.id}
                    recordTitle={selectedIssue.title}
                    untitledLabel={t("untitledIssue")}
                    link={issueLink(selectedIssue.id)}
                    onBack={() => { setSelectedIssue(undefined) }}
                    onRefresh={() => { setIssueRefresh(value => value + 1) }}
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

/** Documents page: the document list stays mounted while a full-page detail replaces it. */
function MatterDocsPage(props: {
  readonly source: MatterIssueSource
  readonly sourceKind: MatterSourceKind
  readonly t: Translate
  readonly config: { readonly titleKey: string; readonly introKey: string }
}): ReactNode {
  const { source, sourceKind, t, config } = props
  const [selected, setSelected] = useState<DocumentDto | undefined>(undefined)
  const [detailRefresh, setDetailRefresh] = useState(0)
  const [listRefresh, setListRefresh] = useState(0)
  const [deleteTarget, setDeleteTarget] = useState<DocumentDto | null>(null)
  const [subdocParent, setSubdocParent] = useState<DocumentDto | null>(null)

  useEffect(() => {
    let alive = true
    let docId: string | null = null
    try {
      docId = new URLSearchParams(window.location.search).get("doc")
    } catch {
      docId = null
    }
    if (docId === null || docId === "") return
    const load = async (): Promise<DocumentDto | undefined> => {
      if (source.getDocument !== undefined) return source.getDocument(docId)
      if (source.listDocuments !== undefined) {
        return (await source.listDocuments()).find((entry) => entry.id === docId)
      }
      return undefined
    }
    load().then((doc) => {
      if (alive && doc !== undefined) setSelected(doc)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [source])

  const openDocument = (doc: DocumentDto): void => {
    setSelected(doc)
    try {
      const url = new URL(window.location.href)
      url.searchParams.set("doc", doc.id)
      window.history.replaceState(null, "", url.toString())
    } catch {
      // Deep-link updates are best-effort.
    }
  }

  const backToList = (): void => {
    setSelected(undefined)
    try {
      const url = new URL(window.location.href)
      if (url.searchParams.has("doc")) {
        url.searchParams.delete("doc")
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
          onOpenIssue={() => undefined}
          fixedSection="docs"
          titleKey={config.titleKey}
          introKey={config.introKey}
          onOpenDocument={openDocument}
          {...(selected === undefined ? {} : { selectedDocumentId: selected.id })}
          documentsRefreshKey={listRefresh}
        />
      </div>
      {selected === undefined
        ? null
        : (
          <div className={workspaceCss.detailPane} data-matter-detail-view="open">
            <DocumentDetailTopBar
              document={selected}
              t={t}
              onBack={backToList}
              onRefresh={() => { setDetailRefresh((value) => value + 1) }}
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
                onAddSubdocument={(doc) => { setSubdocParent(doc) }}
                onDocumentUpdated={(updated) => {
                  setSelected((current) => current?.id === updated.id ? { ...current, ...updated } : current)
                  setListRefresh((value) => value + 1)
                }}
              />
            </div>
          </div>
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
              if (remove === undefined) return
              await remove.call(source, { documentId: deleteTarget.id, mode: "cascade" })
              setDeleteTarget(null)
              backToList()
              setListRefresh((value) => value + 1)
            }}
          />
        )}
      {subdocParent === null
        ? null
        : (
          <DocumentCreateDialog
            source={source}
            t={t}
            folders={[subdocParent]}
            defaultParentId={subdocParent.id}
            onClose={() => { setSubdocParent(null) }}
            onCreated={() => {
              setSubdocParent(null)
              setDetailRefresh((value) => value + 1)
              setListRefresh((value) => value + 1)
            }}
          />
        )}
    </div>
  )
}
