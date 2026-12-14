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
  roleLabelKey,
  statusLabelKey,
  typeLabelKey,
  type MarkdownBlock,
} from "../domain/index.ts"
import { IssueDetailTemplate, type TemplateField, type TemplateSection } from "../templates/index.ts"
import { StatusDot } from "./WorkspaceView.tsx"
import css from "./detail.module.css"

/** Props the detail tab body receives. */
export interface IssueDetailViewProps {
  /** Read source for work items. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Work item to show. */
  readonly issueId: string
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
function Description({ md, t }: { readonly md?: string; readonly t: Translate }): ReactNode {
  const blocks = md === undefined || md.trim() === "" ? [] : markdownBlocks(md)
  return (
    <section data-matter-detail-section="description">
      <h2 className={css.sectionTitle}>{t("descriptionTitle")}</h2>
      {blocks.length === 0
        ? <p className={css.muted}>{t("descriptionEmpty")}</p>
        : blocks.map((block, index) => <Block key={index} block={block} />)}
    </section>
  )
}

/** Linked documents as id plus role chip. */
function Links(props: {
  readonly links: IssueDetailDto["links"]
  readonly documentTitles: ReadonlyMap<string, string>
  readonly t: Translate
}): ReactNode {
  const { links, documentTitles, t } = props
  if (links.length === 0) return <p className={css.muted}>{t("linksEmpty")}</p>
  return (
    <ul className={css.links}>
      {links.map((link) => {
        const title = documentTitles.get(link.documentId)
        return (
          <li key={`${link.documentId}:${link.role}`} className={css.linkRow}>
            {title === undefined
              ? <span className={css.linkId}>{link.documentId}</span>
              : (
                <>
                  <span className={css.linkTitle}>{title}</span>
                  <span className={css.linkIdMuted}>{link.documentId}</span>
                </>
              )}
            <span className={css.roleChip}>{t(roleLabelKey(link.role))}</span>
          </li>
        )
      })}
    </ul>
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
  const { source, t, issueId } = props
  const [load, setLoad] = useState<DetailLoad>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const [projectRefs, setProjectRefs] = useState<readonly MatterNamedRef[]>([])
  const [documentRefs, setDocumentRefs] = useState<readonly MatterNamedRef[]>([])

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
  const priority = issue.priority === undefined ? t("noValue") : t(priorityLabelKey(issue.priority))
  const projectTitles = new Map(projectRefs.map((ref) => [ref.id, ref.title]))
  const documentTitles = new Map(documentRefs.map((ref) => [ref.id, ref.title]))
  const fields: readonly TemplateField[] = [
    { key: "status", label: t("field_status"), value: t(statusLabelKey(issue.status)) },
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
  ]
  const aside: readonly TemplateSection[] = [{
    key: "links",
    title: t("linksTitle"),
    content: <Links links={links} documentTitles={documentTitles} t={t} />,
  }]

  return (
    <div className={css.root} data-matter-detail={issue.id}>
      <div className={css.scroll}>
        <IssueDetailTemplate
          title={issue.title}
          leading={<StatusDot status={issue.status} />}
          meta={issue.id}
          fields={fields}
          body={<Description md={issue.md} t={t} />}
          aside={aside}
          containerProps={{ "data-matter-detail": "issue" }}
        />
      </div>
    </div>
  )
}
