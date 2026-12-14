/**
 * Issue detail tab body: loads one work item with its assignees and document
 * links, then renders fields, a simple Markdown projection and linked
 * deliverables through the detail template.
 *
 * The template owns the geometry; this view only supplies the values. Loading
 * and failure blocks are local because there is no record to frame yet.
 *
 * @module @matter/ui-matter/client/views/IssueDetailView
 */

import { useEffect, useState, type ReactNode } from "react"
import type { IssueDetailDto, MatterIssueSource, MatterNamedRef } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import {
  markdownBlocks,
  priorityLabelKey,
  statusLabelKey,
  typeLabelKey,
  type MarkdownBlock,
} from "../domain/index.ts"
import { IssueDetailTemplate, type TemplateField, type TemplateSection } from "../templates/index.ts"
import { StatusDot } from "./WorkspaceView.tsx"
import { IssueContentEditor, IssueFieldEditor } from "./IssueForms.tsx"
import { IssueLinksEditor } from "./IssueLinksEditor.tsx"
import { CloseGateDialog, StatusSelect, useIssueStatusMove } from "./IssueStatusControl.tsx"
import css from "./detail.module.css"

/** Props the detail tab body receives. */
export interface IssueDetailViewProps {
  /** Read source for work items. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Work item to show. */
  readonly issueId: string
  /** Notify the page shell that a write invalidated list and detail reads. */
  readonly onChanged?: () => void
}

/** Load state of one detail read. */
type DetailLoad =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly detail: IssueDetailDto }

/** Render one simple Markdown block. */
function Block({ block }: { readonly block: MarkdownBlock }): ReactNode {
  switch (block.kind) {
    case "heading":
      return block.level <= 2
        ? <h3 className={css.heading2}>{block.text}</h3>
        : <h4 className={css.heading3}>{block.text}</h4>
    case "paragraph":
      return <p className={css.paragraph}>{block.text}</p>
    case "list":
      return block.ordered
        ? <ol className={css.list}>{block.items.map((item, index) => <li key={index}>{item}</li>)}</ol>
        : <ul className={css.list}>{block.items.map((item, index) => <li key={index}>{item}</li>)}</ul>
    case "code":
      return <pre className={css.code}><code>{block.text}</code></pre>
    default:
      return null
  }
}

/** The description section built from the Markdown projection. */
function Description(props: {
  readonly md?: string
  readonly t: Translate
  readonly action?: ReactNode
}): ReactNode {
  const { md, t, action } = props
  const blocks = md === undefined || md.trim() === "" ? [] : markdownBlocks(md)
  return (
    <section data-matter-detail-section="description">
      <div className={css.sectionHead}>
        <h2 className={css.sectionTitle}>{t("descriptionTitle")}</h2>
        {action}
      </div>
      {blocks.length === 0
        ? <p className={css.muted}>{t("descriptionEmpty")}</p>
        : blocks.map((block, index) => <Block key={index} block={block} />)}
    </section>
  )
}

/** Centered loading block. */
function DetailState(props: { readonly t: Translate }): ReactNode {
  return <div className={css.state}><span>{props.t("loading")}</span></div>
}

/**
 * Render one work item's detail.
 * @param props - source, dictionary and the work-item id.
 * @returns the detail element.
 */
export function IssueDetailView(props: IssueDetailViewProps): ReactNode {
  const { source, t, issueId, onChanged } = props
  const [load, setLoad] = useState<DetailLoad>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const [editing, setEditing] = useState<"fields" | "content" | undefined>(undefined)
  const [projectRefs, setProjectRefs] = useState<readonly MatterNamedRef[]>([])
  const [documentRefs, setDocumentRefs] = useState<readonly MatterNamedRef[]>([])
  const statusMove = useIssueStatusMove(source, t, (detail) => {
    setLoad({ status: "ready", detail })
    onChanged?.()
  }, (issue) => {
    setLoad((current) => current.status === "ready"
      ? { status: "ready", detail: { ...current.detail, issue } }
      : current)
    onChanged?.()
  })

  useEffect(() => {
    let alive = true
    setLoad({ status: "loading" })
    source.get(issueId, reload > 0 ? { refresh: true } : undefined).then((detail) => {
      if (alive) setLoad({ status: "ready", detail })
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, issueId, reload])

  useEffect(() => { setEditing(undefined) }, [issueId])

  useEffect(() => {
    let alive = true
    const projects = source.projects?.()
    const documents = source.documents?.()
    projects?.then((refs) => {
      if (alive) setProjectRefs(refs)
    }).catch(() => {
      if (alive) setProjectRefs([])
    })
    documents?.then((refs) => {
      if (alive) setDocumentRefs(refs)
    }).catch(() => {
      if (alive) setDocumentRefs([])
    })
    return () => { alive = false }
  }, [source])

  if (load.status === "loading") {
    return <div className={css.root} data-matter-detail="loading"><DetailState t={t} /></div>
  }
  if (load.status === "error") {
    return (
      <div className={css.root} data-matter-detail="error">
        <div className={css.state}>
          <span>{t("loadFailed")}</span>
          <span className={css.muted}>{load.message}</span>
          <button type="button" className={css.retry} onClick={() => { setReload((value) => value + 1) }}>
            {t("retry")}
          </button>
        </div>
      </div>
    )
  }

  const { issue, assignees, links } = load.detail
  const saved = (updated: IssueDetailDto["issue"]): void => {
    setEditing(undefined)
    setLoad((current) => current.status === "ready"
      ? { status: "ready", detail: { ...current.detail, issue: updated } }
      : current)
    setReload((value) => value + 1)
    onChanged?.()
  }
  const closeEditor = (): void => {
    setEditing(undefined)
    setReload((value) => value + 1)
  }
  const priority = issue.priority === undefined ? t("noValue") : t(priorityLabelKey(issue.priority))
  const projectTitles = new Map(projectRefs.map((ref) => [ref.id, ref.title]))
  const canMove = source.setStatus !== undefined
  const statusValue = canMove
    ? (
      <span className={css.statusInline}>
        <StatusSelect
          label={t("changeStatus")}
          value={issue.status}
          t={t}
          busy={statusMove.busyIssue === issue.id}
          onChange={(target) => { void statusMove.move(issue, target) }}
        />
        {statusMove.error?.issueId === issue.id
          ? <span className={css.statusError}>{statusMove.error.message}</span>
          : null}
      </span>
    )
    : t(statusLabelKey(issue.status))
  const fields: readonly TemplateField[] = [
    { key: "status", label: t("field_status"), value: statusValue, interactive: canMove },
    { key: "priority", label: t("field_priority"), value: priority },
    { key: "type", label: t("field_type"), value: t(typeLabelKey(issue.issueType)) },
    {
      key: "assignees",
      label: t("field_assignees"),
      value: assignees.length === 0 ? t("unassigned") : assignees.join(", "),
    },
    { key: "due", label: t("field_due"), value: issue.dueDate ?? t("noValue") },
    {
      key: "project",
      label: t("field_project"),
      value: issue.projectId === undefined
        ? t("noValue")
        : projectTitles.get(issue.projectId) ?? issue.projectId,
    },
    { key: "milestone", label: t("field_milestone"), value: issue.milestone ?? t("noValue") },
    { key: "kind", label: t("field_kind"), value: issue.kind ?? t("noValue") },
    {
      key: "areas",
      label: t("field_areas"),
      value: issue.areas.length === 0 ? t("noValue") : issue.areas.join(", "),
    },
    {
      key: "labels",
      label: t("field_labels"),
      value: issue.labels.length === 0 ? t("noValue") : issue.labels.join(", "),
    },
  ]
  const aside: readonly TemplateSection[] = [{
    key: "links",
    title: t("linksTitle"),
    content: (
      <IssueLinksEditor
        source={source}
        issue={issue}
        links={links}
        documents={documentRefs}
        t={t}
        onRefreshed={(detail) => {
          setLoad({ status: "ready", detail })
          onChanged?.()
        }}
      />
    ),
  }]
  const canEditFields = source.updateFields !== undefined
  const canEditContent = source.getForEditor !== undefined && source.updateContent !== undefined
  const editFieldsButton = canEditFields
    ? (
      <button type="button" className={css.editButton} onClick={() => { setEditing("fields") }}>
        {t("editFields")}
      </button>
    )
    : undefined
  const editContentButton = canEditContent
    ? (
      <button type="button" className={css.editButton} onClick={() => { setEditing("content") }}>
        {t("editContent")}
      </button>
    )
    : undefined

  return (
    <div className={css.root} data-matter-detail={issue.id}>
      <div className={css.scroll}>
        <IssueDetailTemplate
          title={issue.title}
          leading={<StatusDot status={issue.status} />}
          meta={issue.id}
          actions={editFieldsButton}
          fields={fields}
          body={<Description md={issue.md} t={t} action={editContentButton} />}
          aside={aside}
          containerProps={{ "data-matter-detail": "issue" }}
        />
      </div>
      {editing === "fields" && canEditFields
        ? (
          <IssueFieldEditor
            source={source}
            issue={issue}
            projects={projectRefs}
            t={t}
            onClose={closeEditor}
            onSaved={saved}
            onLatest={(latest) => {
              setLoad({ status: "ready", detail: latest })
              onChanged?.()
            }}
          />
        )
        : null}
      {editing === "content" && canEditContent
        ? (
          <IssueContentEditor
            source={source}
            issueId={issue.id}
            t={t}
            onClose={closeEditor}
            onSaved={saved}
          />
        )
        : null}
      {statusMove.gateIssue === undefined
        ? null
        : (
          <CloseGateDialog
            source={source}
            issue={statusMove.gateIssue}
            t={t}
            onClose={statusMove.closeGate}
            onClosed={statusMove.onGateClosed}
          />
        )}
    </div>
  )
}
