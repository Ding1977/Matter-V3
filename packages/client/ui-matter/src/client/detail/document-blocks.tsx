/**
 * Built-in document detail blocks: properties, body, related references,
 * activity and references. Subdocuments and work-item links are merged into the
 * unified related-references block.
 *
 * @module @matter/ui-matter/client/detail/document-blocks
 */

import type { DocumentDetailBlockContribution } from "./contract.ts"
import { DocumentBodyBlock } from "./DocumentBodyBlock.tsx"
import { DocumentPropertiesBlock } from "./DocumentPropertiesBlock.tsx"
import { DocumentRelationsBlock } from "./DocumentRelationsBlock.tsx"
import { IssueActivityBlock } from "./IssueActivityBlock.tsx"
import { IssueReferencesBlock } from "./IssueReferencesBlock.tsx"

/** Document detail blocks owned by the shell. */
export const documentDetailBuiltinBlocks: readonly DocumentDetailBlockContribution[] = [
  {
    id: "properties",
    scope: "document",
    order: 10,
    title: (t) => t("detailTabProperties"),
    group: (t) => t("detailGroupOverview"),
    render: ({ detail, source, t, onDocumentUpdated, onOpenDocument, onOpenProject }) => (
      <DocumentPropertiesBlock
        source={source}
        document={detail.document}
        documents={detail.documents}
        t={t}
        onDocumentUpdated={onDocumentUpdated}
        {...(onOpenDocument === undefined ? {} : { onOpenDocument })}
        {...(onOpenProject === undefined ? {} : { onOpenProject })}
      />
    ),
  },
  {
    id: "body",
    scope: "document",
    order: 20,
    title: (t) => t("detailTabBody"),
    group: (t) => t("detailGroupContent"),
    defaultActive: true,
    render: ({ detail, source, t, onDocumentUpdated }) => (
      <DocumentBodyBlock
        key={detail.document.id}
        source={source}
        document={detail.document}
        t={t}
        onDocumentUpdated={onDocumentUpdated}
      />
    ),
  },
  {
    id: "relations",
    scope: "document",
    order: 30,
    title: (t) => t("docRelationsTitle"),
    group: (t) => t("detailGroupContent"),
    render: ({ detail, source, t, onOpenDocument, onOpenProject }) => (
      <DocumentRelationsBlock
        key={detail.document.id}
        source={source}
        document={detail.document}
        documents={detail.documents}
        t={t}
        {...(onOpenDocument === undefined ? {} : { onOpenDocument })}
        {...(onOpenProject === undefined ? {} : { onOpenProject })}
      />
    ),
  },
  {
    id: "references",
    scope: "document",
    order: 60,
    title: (t) => t("detailTabReferences"),
    group: (t) => t("detailGroupContent"),
    available: ({ source }) => typeof source.getDocumentReferences === "function",
    render: ({ detail, source, t }) => (
      <IssueReferencesBlock key={detail.document.id} source={source} documentId={detail.document.id} t={t} />
    ),
  },
  {
    id: "activity",
    scope: "document",
    order: 45,
    title: (t) => t("detailTabActivity"),
    group: (t) => t("detailGroupCollaboration"),
    available: ({ source }) => typeof source.getDocumentActivity === "function",
    render: ({ detail, source, t }) => (
      <IssueActivityBlock
        key={detail.document.id}
        source={source}
        documentId={detail.document.id}
        document={detail.document}
        t={t}
      />
    ),
  },
]
