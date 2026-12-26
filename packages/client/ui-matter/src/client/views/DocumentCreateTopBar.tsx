/**
 * Top bar for the full-page document create view: same geometry as the detail
 * top bar, with a back-to-list breadcrumb and the draft/created identity.
 *
 * @module @matter/ui-matter/client/views/DocumentCreateTopBar
 */

import type { ReactNode } from "react"
import { ChevronRight } from "lucide-react"
import type { DocumentDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import css from "./detail-topbar.module.css"

/** Props of the document create top bar. */
export interface DocumentCreateTopBarProps {
  /** Dictionary lookup. */
  readonly t: Translate
  /** Return to the document list. */
  readonly onBack: () => void
  /** Created document once the first save succeeded. */
  readonly document?: DocumentDto
  /** Current draft title shown in the breadcrumb. */
  readonly title?: string
}

/**
 * Render the create-page top bar.
 * @param props - dictionary, back callback and draft identity.
 * @returns the top bar element.
 */
export function DocumentCreateTopBar({ t, onBack, document: doc, title }: DocumentCreateTopBarProps): ReactNode {
  const displayTitle = (doc?.title ?? title ?? "").trim() || t("docUntitledTitle")
  return (
    <div className={css.root} data-matter-detail-topbar="" data-matter-create-topbar="" data-window-drag="true">
      <div className={css.left}>
        <nav className={css.breadcrumb} aria-label={t("detailBreadcrumbLabel")}>
          <button
            type="button"
            className={css.crumbRoot}
            aria-label={t("backToList")}
            title={t("backToList")}
            onClick={onBack}
          >
            {t("tab_docs")}
          </button>
          <ChevronRight className={css.separator} size={14} strokeWidth={1.5} aria-hidden="true" />
          <span className={css.current} title={displayTitle}>
            <span className={css.crumbId}>{doc?.id ?? t("newDocument")}</span>
            <span className={css.crumbTitle}>{displayTitle}</span>
          </span>
        </nav>
      </div>
    </div>
  )
}
