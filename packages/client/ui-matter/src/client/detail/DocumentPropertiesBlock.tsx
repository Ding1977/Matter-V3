/**
 * Document properties detail block. Renders document metadata through the
 * shared detail property rows (`DetailFields` + `PropertyRowMenu` + per-view
 * property layout) and the shared capsule/label value components used by the
 * issue and project property blocks. Labels save under the document revision
 * without advancing contentRev.
 *
 * @module @matter/ui-matter/client/detail/DocumentPropertiesBlock
 */

import type { ReactNode } from "react"
import type { DocumentDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { DetailFields, type TemplateField } from "../templates/detail-template.tsx"
import {
  Capsule,
  CapsuleLink,
  CapsuleList,
  PersonCapsule,
} from "../components/Capsule.tsx"
import { useLabelCatalog } from "../components/useLabelCatalog.ts"
import { labelColorHex } from "../domain/labels.ts"
import {
  DOCUMENT_LIFECYCLE_META,
  DOCUMENT_SOURCE_META,
  DOCUMENT_TIER_META,
  documentLifecycleLabel,
  documentLifecycleMeta,
  documentSourceLabel,
  documentSourceMeta,
  documentTierLabel,
  documentTierMeta,
} from "../domain/document-labels.ts"
import { LabelsField, TagCapsules } from "./IssuePropertiesBlock.tsx"
import { visiblePropertyKeys } from "./layout.ts"
import { PropertyRowMenu } from "./property-menu.tsx"
import { useDetailPropertyLayout } from "./property-layout.tsx"
import type { PropertyFieldKind, PropertyInfo, PropertyOption } from "./property-info.tsx"
import propertyCss from "./property-editor.module.css"

/** Props of the document properties block. */
export interface DocumentPropertiesBlockProps {
  /** Read/write source for document metadata and the label catalog. */
  readonly source: MatterIssueSource
  /** Current document summary. */
  readonly document: DocumentDto
  /** Workspace documents used to resolve the parent document title. */
  readonly documents: readonly DocumentDto[]
  /** Dictionary lookup. */
  readonly t: Translate
  /** Propagate a saved metadata write back to the detail view. */
  readonly onDocumentUpdated: (document: DocumentDto) => void
  /** Open the parent document when it is listed. */
  readonly onOpenDocument?: (document: DocumentDto) => void
  /** Open the owning project when the host exposes project navigation. */
  readonly onOpenProject?: (projectId: string) => void
}

/** Format an epoch-millisecond timestamp as the shared date-only capsule label. */
function dateLabel(at: number): string {
  return new Date(at).toISOString().slice(0, 10)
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
  const labels = doc.labels ?? []
  const canEditLabels = source.updateDocument !== undefined
  const parent = doc.parentId === undefined ? undefined : documents.find((entry) => entry.id === doc.parentId)

  const saveLabels = async (next: readonly string[]): Promise<void> => {
    const updateDocument = source.updateDocument
    if (updateDocument === undefined) throw new Error(t("docUpdateUnavailable"))
    const updated = await updateDocument.call(source, { documentId: doc.id, baseRev: doc.rev, patch: { labels: next } })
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

  const labelsValue = (
    <TagCapsules
      tags={labels}
      t={t}
      kind="label"
      emptyLabel={t("docNoLabel")}
      {...(canEditLabels ? { addLabel: t("docLabelsAdd") } : {})}
    />
  )
  const sourceMeta = documentSourceMeta(doc.source)
  const sourceValue = (
    <CapsuleList>
      <Capsule label={documentSourceLabel(doc.source, t)} dotColor={labelColorHex(sourceMeta.color)} />
      {doc.source === "repo" && doc.repoPath !== undefined
        ? <span className={propertyCss.propertyNote}>{doc.repoPath}</span>
        : null}
    </CapsuleList>
  )
  const tierMeta = doc.docTier === undefined ? undefined : documentTierMeta(doc.docTier)
  const tierValue = (
    <Capsule
      label={documentTierLabel(doc.docTier, t)}
      dotColor={labelColorHex(tierMeta?.color ?? "gray")}
    />
  )
  const lifecycleMeta = doc.lifecycle === undefined ? undefined : documentLifecycleMeta(doc.lifecycle)
  const lifecycleValue = (
    <Capsule
      label={documentLifecycleLabel(doc.lifecycle, t)}
      dotColor={labelColorHex(lifecycleMeta?.color ?? "gray")}
    />
  )
  const projectId = doc.projectId
  const projectValue = projectId === undefined
    ? undefined
    : onOpenProject === undefined
      ? <Capsule label={projectId} dot={false} />
      : (
        <CapsuleLink
          label={projectId}
          dot={false}
          ariaLabel={t("docOpenProject", { id: projectId })}
          onClick={() => { onOpenProject(projectId) }}
        />
      )
  const parentValue = parent === undefined
    ? <Capsule label={t("docParentNone")} dot={false} />
    : onOpenDocument === undefined
      ? <Capsule label={parent.title} dot={false} />
      : (
        <CapsuleLink
          label={parent.title}
          dot={false}
          ariaLabel={t("docOpen", { title: parent.title })}
          onClick={() => { onOpenDocument(parent) }}
        />
      )
  const createdByValue = doc.createdBy === undefined || doc.createdBy === ""
    ? <Capsule label={t("noValue")} empty dot={false} />
    : <PersonCapsule label={doc.createdBy} />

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
    { key: "source", label: t("docSourceLabel"), value: sourceValue },
    ...(doc.docTier === undefined
      ? []
      : [{ key: "tier", label: t("docTierLabel"), value: tierValue }]),
    ...(doc.lifecycle === undefined
      ? []
      : [{ key: "lifecycle", label: t("docLifecycleLabel"), value: lifecycleValue }]),
    ...(projectId === undefined
      ? []
      : [{ key: "project", label: t("docProjectLabel"), value: projectValue }]),
    {
      key: "visibility",
      label: t("docVisibilityLabel"),
      value: <Capsule label={t(`docVisibility_${doc.visibility}`)} dot={false} />,
    },
    { key: "parent", label: t("docParentDoc"), value: parentValue },
    { key: "createdBy", label: t("docCreatedBy"), value: createdByValue },
    { key: "createdAt", label: t("docCreatedAt"), value: <Capsule label={dateLabel(doc.createdAt)} dot={false} /> },
    { key: "updatedAt", label: t("docUpdatedAt"), value: <Capsule label={dateLabel(doc.updatedAt)} dot={false} /> },
  ]

  const defaultKeys = fields.map((field) => field.key)
  const kindByKey: Readonly<Record<string, PropertyFieldKind>> = {
    labels: "multi",
    source: "select",
    tier: "select",
    lifecycle: "select",
    project: "relation",
    visibility: "select",
    parent: "relation",
    createdBy: "person",
    createdAt: "date",
    updatedAt: "date",
  }
  const optionsByKey: Readonly<Record<string, readonly PropertyOption[] | undefined>> = {
    source: Object.keys(DOCUMENT_SOURCE_META).map((value) => ({
      id: value,
      label: documentSourceLabel(value, t),
    })),
    tier: Object.keys(DOCUMENT_TIER_META).map((value) => ({
      id: value,
      label: documentTierLabel(value, t),
    })),
    lifecycle: Object.keys(DOCUMENT_LIFECYCLE_META).map((value) => ({
      id: value,
      label: documentLifecycleLabel(value, t),
    })),
    visibility: ["inherit", "workspace", "private"].map((value) => ({
      id: value,
      label: t(`docVisibility_${value}`),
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
  return <DetailFields fields={visibleFields} />
}
