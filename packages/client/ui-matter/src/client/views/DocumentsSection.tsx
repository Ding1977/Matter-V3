/**
 * Documents workspace section: the same shared workspace page layout, list
 * toolbar and list template used by work items and projects. It owns only the
 * document-specific view settings, row slots, context menu and dialogs; page
 * header geometry and the list/detail page shell come from WorkspaceView and
 * MatterCentralPage.
 *
 * @module @matter/ui-matter/client/views/DocumentsSection
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import type { DocumentDto, LabelDto, MatterIssueSource } from "../contract/index.ts"
import { Tooltip } from "@deepseek-ai/dsh-client-ui-primitives/client"
import type { Translate } from "../locale.ts"
import { Capsule } from "../components/Capsule.tsx"
import { useLabelCatalog } from "../components/useLabelCatalog.ts"
import { LABEL_COLOR_HEX, labelColorHex } from "../domain/labels.ts"
import {
  documentLifecycleLabel,
  documentSourceLabel,
  documentTierLabel,
  documentLifecycleMeta,
  documentSourceMeta,
  documentTierMeta,
} from "../domain/document-labels.ts"
import {
  addDocumentView,
  childDocuments,
  defaultDocumentView,
  deleteDocumentView,
  filterDocuments,
  groupDocuments,
  isDocumentDisplayDefault,
  loadDocumentViewState,
  patchDocumentView,
  renameDocumentView,
  resetDocumentDisplay,
  saveDocumentViewState,
  selectDocumentView,
  sortDocuments,
  updateActiveDocumentView,
  type DocumentDisplayProperties,
  type DocumentGroupBy,
  type DocumentViewConfig,
  type DocumentViewState,
} from "../doc-views.ts"
import { ListTemplate, type TemplateGroup, type TemplateListState, type TemplateRow } from "../templates/index.ts"
import { ContextMenu, type ContextMenuItem } from "./ContextMenu.tsx"
import { DocumentCreateDialog } from "./DocumentCreateDialog.tsx"
import { DocumentDeleteDialog } from "./DocumentDeleteDialog.tsx"
import { DocumentDisplayPanel } from "./DocumentDisplayPanel.tsx"
import { DocumentFilterPanel } from "./DocumentFilterPanel.tsx"
import { DocumentLabelsDialog } from "./DocumentLabelsDialog.tsx"
import { ListToolbar } from "./ListToolbar.tsx"
import { copyText, issueLink } from "./issue-actions.ts"
import { DocIcon, PlusIcon, RefreshIcon } from "./icons.tsx"
import css from "./documents.module.css"
import toolbarCss from "./toolbar.module.css"
import workspaceCss from "./workspace.module.css"

/** Props of the documents workspace section. */
export interface DocumentsSectionProps {
  /** Source exposing listDocuments, create/update/delete and references. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Open one document's full-page detail; omitted keeps the list read-only. */
  readonly onOpenDocument?: (document: DocumentDto) => void
  /** Open the full-page create view; omitted keeps the legacy create dialog. */
  readonly onCreateDocument?: (parent: DocumentDto | null) => void
  /** Highlight the selected document row while its detail is open. */
  readonly selectedDocumentId?: string
  /** Bump to re-read the list after an external write. */
  readonly refreshKey?: number
}

/** Load state of the flat document list. */
type Load =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly docs: readonly DocumentDto[] }

/** Format an epoch instant as YYYY-MM-DD in local time. */
function formatStamp(ms: number): string {
  const date = new Date(ms)
  const pad = (value: number): string => String(value).padStart(2, "0")
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Copyable link for one document without leaking the one-time token. */
function documentLink(documentId: string): string {
  return issueLink(documentId).replace("?issue=", "?doc=").replace("&issue=", "&doc=")
}

/** Group header label for one document group. */
function groupLabel(
  groupBy: DocumentGroupBy,
  key: string,
  t: Translate,
): string {
  switch (groupBy) {
    case "labels":
      return key === "" ? t("docNoLabel") : key
    case "tier":
      return key === "" ? t("docNoTier") : documentTierLabel(key, t)
    case "source":
      return key === "" ? t("docNoSource") : documentSourceLabel(key, t)
    case "lifecycle":
      return key === "" ? t("docNoLifecycle") : documentLifecycleLabel(key, t)
    default:
      return ""
  }
}

/** Palette hex for a system tag color key. */
function paletteHex(color: string): string {
  return LABEL_COLOR_HEX[color as keyof typeof LABEL_COLOR_HEX] ?? LABEL_COLOR_HEX.gray
}

/** Build trailing capsules for one row according to visible properties. */
function trailingOf(
  doc: DocumentDto,
  properties: DocumentDisplayProperties,
  customLabels: readonly LabelDto[],
  t: Translate,
): ReactNode {
  const tags: { readonly key: string; readonly node: ReactNode }[] = []
  if (properties.source) {
    const meta = documentSourceMeta(doc.source)
    tags.push({
      key: "source",
      node: <Capsule label={documentSourceLabel(doc.source, t)} dotColor={paletteHex(meta.color)} />,
    })
  }
  if (properties.tier && doc.docTier !== undefined) {
    const meta = documentTierMeta(doc.docTier)
    tags.push({
      key: "tier",
      node: <Capsule label={documentTierLabel(doc.docTier, t)} dotColor={meta === undefined ? undefined : paletteHex(meta.color)} />,
    })
  }
  if (properties.lifecycle && doc.lifecycle !== undefined) {
    const meta = documentLifecycleMeta(doc.lifecycle)
    tags.push({
      key: "lifecycle",
      node: <Capsule label={documentLifecycleLabel(doc.lifecycle, t)} dotColor={meta === undefined ? undefined : paletteHex(meta.color)} />,
    })
  }
  if (properties.project && doc.projectId !== undefined) {
    tags.push({ key: "project", node: <Capsule label={doc.projectId} dot={false} /> })
  }
  if (properties.labels) {
    for (const label of doc.labels ?? []) {
      const custom = customLabels.find((entry) => entry.name === label)
      const color = custom === undefined ? undefined : labelColorHex(custom.color as never)
      tags.push({ key: `label:${label}`, node: <Capsule label={label} dotColor={color} /> })
    }
  }
  if (properties.updated) {
    tags.push({ key: "updated", node: <span className={css.stamp}>{formatStamp(doc.updatedAt)}</span> })
  }
  if (tags.length === 0) return undefined
  const shown = tags.slice(0, 4)
  const rest = tags.length - shown.length
  return (
    <span className={css.tags} data-doc-tags="">
      {shown.map((tag) => <span key={tag.key}>{tag.node}</span>)}
      {rest > 0 ? <span className={css.stamp} title={tags.slice(4).map((tag) => tag.key).join(", ")}>+{String(rest)}</span> : null}
    </span>
  )
}

/**
 * Render the document list page.
 * @param props - source, dictionary, open callback and refresh key.
 * @returns the document list element.
 */
export function DocumentsSection({ source, t, onOpenDocument, onCreateDocument, selectedDocumentId, refreshKey = 0 }: DocumentsSectionProps): ReactNode {
  const { labels: customLabels, setLabels } = useLabelCatalog(source)
  const [load, setLoad] = useState<Load>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const [viewState, setViewState] = useState<DocumentViewState>(() => loadDocumentViewState(t("docsViewAll")))
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [createParent, setCreateParent] = useState<string | null | undefined>(undefined)
  const [labelsTarget, setLabelsTarget] = useState<DocumentDto | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<DocumentDto | null>(null)
  const [contextMenu, setContextMenu] = useState<{ readonly doc: DocumentDto; readonly point: { readonly x: number; readonly y: number } } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const changeViewState = useCallback((updater: (current: DocumentViewState) => DocumentViewState): void => {
    setViewState((current) => {
      const next = updater(current)
      saveDocumentViewState(next)
      return next
    })
  }, [])

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset" || change.kind === "document") setReload((value) => value + 1)
    })
  }, [source])

  useEffect(() => {
    let alive = true
    const read = source.listDocuments
    if (read === undefined) {
      setLoad({ status: "loading" })
      return
    }
    setLoad({ status: "loading" })
    read.call(source).then((docs) => {
      if (alive) setLoad({ status: "ready", docs })
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, reload, refreshKey, t])

  const activeView: DocumentViewConfig = viewState.views.find((view) => view.id === viewState.activeId)
    ?? viewState.views[0]
    ?? defaultDocumentView(t("docsViewAll"))

  const docs = load.status === "ready" ? load.docs : []
  const docRows = useMemo(() => docs.filter((entry) => entry.kind === "doc"), [docs])
  const folders = useMemo(() => docs.filter((entry) => entry.kind === "folder"), [docs])
  const tiers = useMemo(() => [...new Set(docs.map((entry) => entry.docTier).filter((tier): tier is string => tier !== undefined))], [docs])
  const visible = useMemo(
    () => sortDocuments(filterDocuments(docRows, activeView), activeView),
    [docRows, activeView],
  )
  const totalDocs = docRows.length
  const noMatches = load.status === "ready" && totalDocs > 0 && visible.length === 0

  const patchActive = (update: Partial<Omit<DocumentViewConfig, "id" | "name" | "builtin">>): void => {
    changeViewState((current) => patchDocumentView(current, current.activeId, update))
  }

  const toggleGroup = (key: string): void => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const rowOf = (doc: DocumentDto): TemplateRow => {
    const children = activeView.showSubdocs ? childDocuments(docs, doc.id) : []
    const subtitle = doc.repoPath ?? (doc.docTier === undefined ? undefined : documentTierLabel(doc.docTier, t))
    return {
      key: doc.id,
      leading: (
        <span className={css.leading} data-source={doc.source} aria-hidden="true">
          <DocIcon />
        </span>
      ),
      title: (
        <span className={css.titleCell} data-doc-id={doc.id} data-doc-source={doc.source}>
          <span className={css.titleLine}>
            <span className={css.docTitle}>{doc.title}</span>
          </span>
          {subtitle === undefined ? null : <span className={css.docPath}>{subtitle}</span>}
          {children.length === 0
            ? null
            : (
              <span className={css.children} data-doc-children="">
                <span className={css.childrenLabel}>{t("docSubdocsCount", { count: children.length })}</span>
                {children.map((child) => (
                  <button
                    key={child.id}
                    type="button"
                    className={css.childLink}
                    title={t("docSubdocsOpen", { title: child.title })}
                    disabled={onOpenDocument === undefined}
                    onClick={(event) => {
                      event.stopPropagation()
                      onOpenDocument?.(child)
                    }}
                  >
                    <DocIcon />
                    <span className={css.childTitle}>{child.title}</span>
                  </button>
                ))}
              </span>
            )}
        </span>
      ),
      trailing: trailingOf(doc, activeView.properties, customLabels, t),
      selected: selectedDocumentId === doc.id,
      ...(children.length > 0 ? { hit: "none" as const } : {}),
      rowProps: { "data-doc-row": doc.id },
    }
  }

  const groups: readonly TemplateGroup[] | undefined = activeView.groupBy === "none"
    ? undefined
    : groupDocuments(visible, activeView, customLabels).map((group) => {
      const groupKey = `${activeView.groupBy}:${group.key}`
      return {
        key: groupKey,
        label: groupLabel(activeView.groupBy, group.key, t),
        count: group.docs.length,
        collapsed: collapsed.has(groupKey),
        onToggle: () => { toggleGroup(groupKey) },
        rows: group.docs.map(rowOf),
      }
    })

  const rows = activeView.groupBy === "none" ? visible.map(rowOf) : undefined
  const listState: TemplateListState = load.status === "loading"
    ? "loading"
    : load.status === "error"
      ? "error"
      : visible.length === 0
        ? "empty"
        : "ready"
  const canCreate = typeof source.createDocument === "function"
  const startCreate = (parentId: string | null): void => {
    if (onCreateDocument !== undefined) {
      onCreateDocument(parentId === null ? null : docs.find((entry) => entry.id === parentId) ?? null)
      return
    }
    setCreateParent(parentId)
  }
  const menuItems: readonly ContextMenuItem[] = contextMenu === null
    ? []
    : [
      ...(onOpenDocument === undefined
        ? []
        : [{
          id: "open",
          label: t("docOpen", { title: contextMenu.doc.title }),
          onSelect: () => { onOpenDocument(contextMenu.doc) },
        }]),
      { id: "copy-link", label: t("docCopyLink"), onSelect: () => { void copyText(documentLink(contextMenu.doc.id)) } },
      { id: "copy-id", label: t("detailCopyId"), onSelect: () => { void copyText(contextMenu.doc.id) } },
      { id: "copy-title", label: t("detailCopyTitle"), onSelect: () => { void copyText(contextMenu.doc.title) } },
      ...(contextMenu.doc.repoPath === undefined
        ? []
        : [{ id: "copy-path", label: t("docCopyPath"), onSelect: () => { void copyText(contextMenu.doc.repoPath ?? "") } }]),
      ...(source.updateDocument === undefined
        ? []
        : [{
          id: "edit-labels",
          label: t("docLabelsQuick"),
          separatorBefore: true,
          onSelect: () => { setLabelsTarget(contextMenu.doc) },
        }]),
      ...(source.deleteDocument === undefined || contextMenu.doc.source !== "matter"
        ? []
        : [{
          id: "delete",
          label: t("docDeleteAction"),
          danger: true,
          separatorBefore: true,
          onSelect: () => { setDeleteTarget(contextMenu.doc) },
        }]),
    ]

  const emptyNode = noMatches
    ? (
      <div className={css.emptyBox} data-matter-empty="docs-no-matches">
        <span>{t("noMatchesTitle")}</span>
        <span>{t("noMatchesBody")}</span>
        <button
          type="button"
          className={css.textBtn}
          onClick={() => { patchActive({ filter: { logic: "and", conditions: [] }, query: "" }) }}
        >
          {t("clearIssueFilters")}
        </button>
      </div>
    )
    : (
      <div className={css.emptyBox} data-matter-empty="docs">
        <span>{t("empty_docs_title")}</span>
        <span>{t("empty_docs_body")}</span>
        {canCreate
          ? <button type="button" className={css.textBtn} onClick={() => { startCreate(null) }}>{t("newDocument")}</button>
          : null}
      </div>
    )

  const toolbar = (
    <ListToolbar
      viewState={viewState}
      activeView={activeView}
      onChangeViewState={changeViewState}
      actions={{
        update: (state, viewId, update) => ({
          ...state,
          views: state.views.map((view) => (view.id === viewId ? update(view) : view)),
        }),
        rename: renameDocumentView,
        remove: deleteDocumentView,
        select: selectDocumentView,
        add: addDocumentView,
      }}
      count={load.status === "ready" ? visible.length : undefined}
      searchable={totalDocs > 0}
      searchLabel={t("searchDocsLabel")}
      searchPlaceholder={t("searchDocsPlaceholder")}
      viewsLabel={t("tab_docs")}
      filter={{
        count: activeView.filter.conditions.length,
        panel: (
          <DocumentFilterPanel
            filter={activeView.filter}
            customLabels={customLabels}
            tiers={tiers}
            onChange={(filter) => { patchActive({ filter }) }}
            t={t}
          />
        ),
      }}
      display={{
        changed: !isDocumentDisplayDefault(activeView),
        panel: (
          <DocumentDisplayPanel
            view={activeView}
            onPatch={patchActive}
            onReset={() => { changeViewState((current) => updateActiveDocumentView(current, resetDocumentDisplay)) }}
            t={t}
          />
        ),
      }}
      extraActions={(
        <Tooltip side="bottom" portal label={t("refresh")}>
          <button
            type="button"
            className={toolbarCss.iconBtn}
            onClick={() => { setNotice(null); setReload((value) => value + 1) }}
            aria-label={t("refresh")}
            title={t("refresh")}
            data-matter-action="refresh-documents"
          >
            <RefreshIcon />
          </button>
        </Tooltip>
      )}
      create={canCreate
        ? {
          label: t("newDocument"),
          icon: <PlusIcon />,
          showLabel: true,
          attrs: { "data-matter-action": "create-document" },
          onClick: () => { startCreate(null) },
        }
        : undefined}
      t={t}
    />
  )

  return (
    <div className={workspaceCss.section} data-matter-section="docs">
      <div className={workspaceCss.issuesPane}>
        {notice === null ? null : <p className={css.notice} role="status">{notice}</p>}
        {toolbar}
        <ListTemplate
          state={listState}
          loading={<p className={css.notice} role="status">{t("loading")}</p>}
          empty={emptyNode}
          error={(
            <div className={css.emptyBox} role="alert">
              <span>{t("loadFailed")}：{load.status === "error" ? load.message : ""}</span>
              <button type="button" className={css.textBtn} onClick={() => { setReload((value) => value + 1) }}>{t("retry")}</button>
            </div>
          )}
          {...(groups === undefined ? {} : { groups })}
          {...(rows === undefined ? {} : { rows })}
          density={activeView.compact ? "compact" : "normal"}
          {...(onOpenDocument === undefined
            ? {}
            : {
              onRowClick: (key: string) => {
                const doc = docRows.find((entry) => entry.id === key)
                if (doc !== undefined) onOpenDocument(doc)
              },
            })}
          onRowContextMenu={(key, point) => {
            const doc = docRows.find((entry) => entry.id === key)
            if (doc !== undefined) setContextMenu({ doc, point })
          }}
          containerProps={{ "data-matter-list": "documents" }}
        />
      </div>
      <ContextMenu
        open={contextMenu !== null}
        point={contextMenu?.point ?? null}
        label={t("docContextMenu")}
        items={menuItems}
        onClose={() => { setContextMenu(null) }}
      />
      {createParent !== undefined
        ? (
          <DocumentCreateDialog
            source={source}
            t={t}
            folders={folders}
            defaultParentId={createParent}
            allowFolder={false}
            onClose={() => { setCreateParent(undefined) }}
            onCreated={(created) => {
              setNotice(t("docCreated", { title: created.title }))
              setCreateParent(undefined)
              setReload((value) => value + 1)
            }}
          />
        )
        : null}
      {labelsTarget === null
        ? null
        : (
          <DocumentLabelsDialog
            document={labelsTarget}
            source={source}
            customLabels={customLabels}
            onCustomLabelsChange={setLabels}
            t={t}
            onClose={() => { setLabelsTarget(null) }}
            onSaved={(updated) => {
              setNotice(t("docUpdated"))
              setLabelsTarget(null)
              setLoad((current) => current.status === "ready"
                ? { status: "ready", docs: current.docs.map((entry) => entry.id === updated.id ? updated : entry) }
                : current)
              setReload((value) => value + 1)
            }}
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
              if (remove === undefined) return
              await remove.call(source, { documentId: deleteTarget.id, mode: "cascade" })
              setNotice(t("docDeleted"))
              setDeleteTarget(null)
              setReload((value) => value + 1)
            }}
          />
        )}
    </div>
  )
}
