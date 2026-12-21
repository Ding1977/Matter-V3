/**
 * Document properties detail block: read-only system tags (source, tier,
 * lifecycle), editable workspace user labels, and identity/scope/visibility
 * rows. Reuses the shared capsule and label picker components; labels save
 * under the document revision without advancing contentRev.
 *
 * @module @matter/ui-matter/client/detail/DocumentPropertiesBlock
 */

import { useState, type ReactNode } from "react"
import type { DocumentDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { DetailFields, type TemplateField } from "../templates/detail-template.tsx"
import css from "./document-detail.module.css"
import { Capsule, CapsuleList } from "../components/Capsule.tsx"
import { LabelsPicker } from "../components/LabelsPicker.tsx"
import { useLabelCatalog } from "../components/useLabelCatalog.ts"
import { LABEL_COLOR_HEX, labelColorHex } from "../domain/labels.ts"
import {
  documentLifecycleLabel,
  documentLifecycleMeta,
  documentSourceLabel,
  documentSourceMeta,
  documentTierLabel,
  documentTierMeta,
} from "../domain/document-labels.ts"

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
}

/** Palette hex for a system tag color key. */
function paletteHex(color: string): string {
  return LABEL_COLOR_HEX[color as keyof typeof LABEL_COLOR_HEX] ?? LABEL_COLOR_HEX.gray
}

/** Message for an unknown failure. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Render document properties rows.
 * @param props - source, document, documents, dictionary and callbacks.
 * @returns the fields element.
 */
export function DocumentPropertiesBlock(props: DocumentPropertiesBlockProps): ReactNode {
  const { source, document: doc, documents, t, onDocumentUpdated, onOpenDocument } = props
  const catalog = useLabelCatalog(source)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const labels = doc.labels ?? []
  const canEditLabels = source.updateDocument !== undefined
  const parent = doc.parentId === undefined ? undefined : documents.find((entry) => entry.id === doc.parentId)

  const saveLabels = (next: readonly string[]): void => {
    if (busy || !canEditLabels || source.updateDocument === undefined) return
    setBusy(true)
    setError(null)
    source.updateDocument.call(source, { documentId: doc.id, baseRev: doc.rev, patch: { labels: next } }).then((updated) => {
      setBusy(false)
      onDocumentUpdated(updated)
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(messageOf(caught))
    })
  }

  const labelValue = (
    <span className={css.labelRow} data-doc-labels="">
      <CapsuleList>
        {labels.length === 0
          ? <Capsule label={t("docNoLabel")} empty dot={false} />
          : labels.map((label) => {
            const custom = catalog.labels.find((entry) => entry.name === label)
            return (
              <Capsule
                key={label}
                label={label}
                dotColor={custom === undefined ? undefined : labelColorHex(custom.color as never)}
              />
            )
          })}
      </CapsuleList>
      {canEditLabels
        ? (
          <LabelsPicker
            source={source}
            value={labels}
            onChange={saveLabels}
            customLabels={catalog.labels}
            onCustomLabelsChange={catalog.setLabels}
            t={t}
            open={open}
            onOpenChange={setOpen}
            disabled={busy}
            triggerVariant="ghost"
            placeholder={t("docLabelsAdd")}
            triggerLabel={t("docLabelsQuick")}
            optionsDisabled={busy}
          />
        )
        : null}
      {error === null ? null : <span role="alert">{t("editorSaveFailed")}: {error}</span>}
    </span>
  )

  const sourceMeta = documentSourceMeta(doc.source)
  const tierMeta = doc.docTier === undefined ? undefined : documentTierMeta(doc.docTier)
  const lifecycleMeta = doc.lifecycle === undefined ? undefined : documentLifecycleMeta(doc.lifecycle)
  const fields: TemplateField[] = [
    { key: "labels", label: t("field_labels"), value: labelValue, interactive: canEditLabels },
    {
      key: "source",
      label: t("docSourceLabel"),
      value: (
        <CapsuleList>
          <Capsule label={documentSourceLabel(doc.source, t)} dotColor={paletteHex(sourceMeta.color)} />
          {doc.source === "repo" && doc.repoPath !== undefined
            ? <span className={css.repoPath}>{doc.repoPath}</span>
            : null}
        </CapsuleList>
      ),
    },
    ...(doc.docTier === undefined
      ? []
      : [{
        key: "tier",
        label: t("docTierLabel"),
        value: (
          <Capsule
            label={documentTierLabel(doc.docTier, t)}
            dotColor={tierMeta === undefined ? undefined : paletteHex(tierMeta.color)}
          />
        ),
      }]),
    ...(doc.lifecycle === undefined
      ? []
      : [{
        key: "lifecycle",
        label: t("docLifecycleLabel"),
        value: (
          <Capsule
            label={documentLifecycleLabel(doc.lifecycle, t)}
            dotColor={lifecycleMeta === undefined ? undefined : paletteHex(lifecycleMeta.color)}
          />
        ),
      }]),
    ...(doc.projectId === undefined
      ? []
      : [{ key: "project", label: t("docProjectLabel"), value: <Capsule label={doc.projectId} dot={false} /> }]),
    {
      key: "visibility",
      label: t("docVisibilityLabel"),
      value: <Capsule label={t(`docVisibility_${doc.visibility}`)} dot={false} />,
    },
    {
      key: "parent",
      label: t("docParentDoc"),
      value: parent === undefined
        ? <span>{t("docParentNone")}</span>
        : (
          <button
            type="button"
            className={css.parentLink}
            onClick={() => { onOpenDocument?.(parent) }}
            disabled={onOpenDocument === undefined}
          >
            {parent.title}
          </button>
        ),
    },
    { key: "createdBy", label: t("docCreatedBy"), value: <span>{doc.createdBy ?? "—"}</span> },
    { key: "createdAt", label: t("docCreatedAt"), value: <span>{new Date(doc.createdAt).toISOString().slice(0, 10)}</span> },
    { key: "updatedAt", label: t("docUpdatedAt"), value: <span>{new Date(doc.updatedAt).toISOString().slice(0, 10)}</span> },
  ]

  return <DetailFields fields={fields} />
}
