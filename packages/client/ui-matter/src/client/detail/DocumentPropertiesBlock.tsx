/**
 * Document properties detail block (v2 row order): tags (editable user labels
 * plus read-only repository system tags), author, category (tier), status
 * (four-state lifecycle), created time, updated time (system read-only) and
 * optional related references. Values save under the document revision without
 * advancing contentRev.
 *
 * @module @matter/ui-matter/client/detail/DocumentPropertiesBlock
 */

import { useEffect, useState, type ReactNode } from "react"
import type {
  DocumentDto,
  DocumentRelationsDto,
  MatterIssueSource,
  MemberDto,
} from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { DetailFields, type TemplateField } from "../templates/detail-template.tsx"
import { Capsule, CapsuleList, PersonCapsule } from "../components/Capsule.tsx"
import { useLabelCatalog } from "../components/useLabelCatalog.ts"
import { labelColorHex } from "../domain/labels.ts"
import {
  DOCUMENT_TIER_META,
  documentTierLabel,
  documentTierMeta,
  systemTagsOf,
} from "../domain/document-labels.ts"
import { documentUpdatedAt, formatDocumentTime } from "../domain/document-relations.ts"
import { LabelsField } from "./IssuePropertiesBlock.tsx"
import { DocumentStatusField } from "./DocumentStatusField.tsx"
import { DocumentRelationsDialog } from "../views/DocumentRelationsDialog.tsx"
import { visiblePropertyKeys } from "./layout.ts"
import { PropertyRowMenu } from "./property-menu.tsx"
import { useDetailPropertyLayout } from "./property-layout.tsx"
import { useDetailPropertiesDisplayMode } from "./property-display.tsx"
import type { PropertyFieldKind, PropertyInfo, PropertyOption } from "./property-info.tsx"
import propertyCss from "./property-editor.module.css"

/** Props of the document properties block. */
export interface DocumentPropertiesBlockProps {
  /** Read/write source for document metadata and the label catalog. */
  readonly source: MatterIssueSource
  /** Current document summary. */
  readonly document: DocumentDto
  /** Workspace documents used to resolve related document navigation. */
  readonly documents: readonly DocumentDto[]
  /** Dictionary lookup. */
  readonly t: Translate
  /** Propagate a saved metadata write back to the detail view. */
  readonly onDocumentUpdated: (document: DocumentDto) => void
  /** Open a related document when it is listed. */
  readonly onOpenDocument?: (document: DocumentDto) => void
  /** Open the owning project when the host exposes project navigation. */
  readonly onOpenProject?: (projectId: string) => void
}

/**
 * Render document properties rows.
 * @param props - source, document, documents, dictionary and callbacks.
 * @returns the fields element.
 */
export function DocumentPropertiesBlock(props: DocumentPropertiesBlockProps): ReactNode {
  const {
    source, document: doc, documents, t, onDocumentUpdated, onOpenDocument, onOpenProject,
  } = props
  const labelCatalog = useLabelCatalog(source)
  const propertyLayout = useDetailPropertyLayout()
  const display = useDetailPropertiesDisplayMode()
  const labels = doc.labels ?? []
  const canEditLabels = source.updateDocument !== undefined
  const [members, setMembers] = useState<readonly MemberDto[]>([])
  const [relations, setRelations] = useState<DocumentRelationsDto | undefined>(undefined)
  const [relationsReload, setRelationsReload] = useState(0)
  const [relationsOpen, setRelationsOpen] = useState(false)

  useEffect(() => {
    if (doc.authorName !== undefined || source.listMembers === undefined) return
    let alive = true
    source.listMembers.call(source).then((rows) => {
      if (alive) setMembers(rows)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [source, doc.authorName])

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset" || change.kind === "document" || change.kind === "issue") {
        setRelationsReload(value => value + 1)
      }
    })
  }, [source])

  useEffect(() => {
    if (source.listDocumentRelations === undefined) {
      setRelations(undefined)
      return
    }
    let alive = true
    source.listDocumentRelations.call(source, doc.id).then((loaded) => {
      if (alive) setRelations(loaded)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [source, doc.id, relationsReload])

  const saveLabels = async (next: readonly string[]): Promise<void> => {
    const updateDocument = source.updateDocument
    if (updateDocument === undefined) throw new Error(t("docUpdateUnavailable"))
    const updated = await updateDocument.call(source, { documentId: doc.id, baseRev: doc.rev, patch: { labels: next } })
    onDocumentUpdated(updated)
  }

  const saveStatus = async (status: string): Promise<void> => {
    const updateDocument = source.updateDocument
    if (updateDocument === undefined) throw new Error(t("docUpdateUnavailable"))
    const updated = await updateDocument.call(source, {
      documentId: doc.id,
      baseRev: doc.rev,
      patch: { status: status as DocumentDto["status"] },
    })
    onDocumentUpdated(updated)
  }

  const reload = async (): Promise<void> => {
    const getDocument = source.getDocument
    if (getDocument !== undefined) {
      onDocumentUpdated(await getDocument.call(source, doc.id))
      return
    }
    const listDocuments = source.listDocuments
    if (listDocuments === undefined) throw new Error(t("docReloadUnavailable"))
    const found = (await listDocuments.call(source)).find((entry) => entry.id === doc.id)
    if (found === undefined) throw new Error(t("loadFailed"))
    onDocumentUpdated(found)
  }

  const systemTags = systemTagsOf(doc, t)
  const labelsValue = (
    <CapsuleList>
      {systemTags.map(tag => (
        <Capsule
          key={`${tag.kind}:${tag.value}`}
          label={tag.label}
          dotColor={labelColorHex(tag.color)}
          title={t("docSystemTagReadonlyHint")}
        />
      ))}
      {labels.map((label) => {
        const custom = labelCatalog.labels.find((entry) => entry.name === label)
        const color = custom === undefined ? undefined : labelColorHex(custom.color as never)
        return <Capsule key={`label:${label}`} label={label} {...(color === undefined ? {} : { dotColor: color })} />
      })}
      {systemTags.length === 0 && labels.length === 0
        ? <Capsule label={t("docAddLabel")} empty dot={false} />
        : <Capsule label="+" dot={false} />}
    </CapsuleList>
  )

  const authorId = doc.createdBy
  const authorName = doc.authorName
    ?? (authorId === undefined ? undefined : members.find(entry => entry.userId === authorId)?.name)
  const authorValue = authorName === undefined
    ? <Capsule label={t("docAuthorUnknown")} empty dot={false} />
    : <PersonCapsule label={authorName} />

  const tierValue = doc.docTier === undefined
    ? <Capsule label={t("noValue")} empty dot={false} />
    : (
      <Capsule
        label={documentTierLabel(doc.docTier, t)}
        dotColor={labelColorHex(documentTierMeta(doc.docTier)?.color ?? "gray")}
      />
    )

  const statusEditable = doc.source === "matter" && source.updateDocument !== undefined
  const statusValue = (
    <DocumentStatusField
      status={doc.status}
      editable={statusEditable}
      t={t}
      onSave={saveStatus}
      onReload={reload}
    />
  )

  const createdAtValue = (
    <span data-doc-created-at="">{formatDocumentTime(doc.createdAt)}</span>
  )
  const repoUpdated = doc.repoModifiedAt !== undefined
  const updatedAtValue = (
    <span
      data-doc-updated-at=""
      {...(repoUpdated
        ? {
          title: t("docRepoSyncedAtHint", { time: formatDocumentTime(doc.updatedAt, { seconds: true }) }),
        }
        : {})}
    >
      {formatDocumentTime(documentUpdatedAt(doc), { seconds: repoUpdated })}
    </span>
  )

  const relationCount = relations?.documents.length ?? 0
  const workItemCount = relations?.workItems.length ?? 0
  const relationSummary = relationCount === 0 && workItemCount === 0
    ? t("docAddRelation")
    : t("docRelationsSummary", { docs: relationCount, issues: workItemCount })
  const relationsValue = (
    <button
      type="button"
      className={propertyCss.relationSummary}
      data-doc-relations-summary=""
      disabled={typeof source.listDocumentRelations !== "function" && typeof source.addDocumentRelation !== "function"}
      onClick={() => { setRelationsOpen(true) }}
    >
      <Capsule label={relationSummary} dot={false} empty={relationCount === 0 && workItemCount === 0} />
    </button>
  )

  const fields: TemplateField[] = [
    {
      key: "labels",
      label: t("field_labels"),
      value: canEditLabels
        ? (
          <LabelsField
            label={t("field_labels")}
            trigger={labelsValue}
            current={labels}
            source={source}
            customLabels={labelCatalog.labels}
            onCustomLabelsChange={labelCatalog.setLabels}
            t={t}
            onReload={reload}
            onSave={saveLabels}
          />
        )
        : labelsValue,
    },
    { key: "author", label: t("docAuthor"), value: authorValue },
    { key: "tier", label: t("docCategoryLabel"), value: tierValue },
    { key: "status", label: t("docStatusLabel"), value: statusValue },
    { key: "createdAt", label: t("docCreatedAtLabel"), value: createdAtValue },
    { key: "updatedAt", label: t("docUpdatedAtLabel"), value: updatedAtValue },
    { key: "relations", label: t("docRelationsLabel"), value: relationsValue },
  ]

  const defaultKeys = fields.map((field) => field.key)
  const kindByKey: Readonly<Record<string, PropertyFieldKind>> = {
    labels: "multi",
    author: "person",
    tier: "select",
    status: "status",
    createdAt: "date",
    updatedAt: "date",
    relations: "relation",
  }
  const optionsByKey: Readonly<Record<string, readonly PropertyOption[] | undefined>> = {
    tier: Object.keys(DOCUMENT_TIER_META).map((value) => ({
      id: value,
      label: documentTierLabel(value, t),
    })),
  }
  const infos: readonly PropertyInfo[] = fields.map((field) => {
    const name = typeof field.label === "string" ? field.label : field.key
    const options = optionsByKey[field.key]
    return {
      key: field.key,
      name,
      kind: kindByKey[field.key] ?? "text",
      ...(options === undefined ? {} : { options }),
    }
  })
  const infoByKey = new Map(infos.map((info) => [info.key, info]))
  const fieldByKey = new Map(fields.map((field) => [field.key, field]))
  const visibleFields: TemplateField[] = []
  for (const key of visiblePropertyKeys(defaultKeys, propertyLayout?.properties)) {
    const field = fieldByKey.get(key)
    const info = infoByKey.get(key)
    if (field === undefined || info === undefined) continue
    visibleFields.push({
      ...field,
      label: <PropertyRowMenu info={info} infos={infos} t={t} />,
      rowMenu: true,
    })
  }
  if (fields.length > 0 && visibleFields.length === 0) {
    return (
      <div className={propertyCss.allHidden} data-property-all-hidden="">
        <span>{t("propertyAllHidden")}</span>
        <button type="button" className={propertyCss.resetLayoutBtn} onClick={() => { propertyLayout?.reset() }}>
          {t("propertyResetLayout")}
        </button>
      </div>
    )
  }
  return (
    <>
      <DetailFields fields={visibleFields} display={display} />
      {relationsOpen
        ? (
          <DocumentRelationsDialog
            source={source}
            document={doc}
            t={t}
            onClose={() => { setRelationsOpen(false) }}
            onChanged={() => { setRelationsReload(value => value + 1) }}
            {...(onOpenDocument === undefined ? {} : { onOpenDocument })}
            {...(onOpenProject === undefined ? {} : { onOpenProject })}
          />
        )
        : null}
    </>
  )
}
