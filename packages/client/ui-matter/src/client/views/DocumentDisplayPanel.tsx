/**
 * Document display settings panel: grouping, sorting, list options (including
 * the "show subdocuments" switch), visible properties and reset. Uses the same
 * DSH primitives and panel geometry as the work-item display panel.
 *
 * @module @matter/ui-matter/client/views/DocumentDisplayPanel
 */

import type { ReactNode } from "react"
import { Button, Pill, Switch, Tooltip } from "@deepseek-ai/dsh-client-ui-primitives/client"
import type { Translate } from "../locale.ts"
import {
  type DocumentDisplayProperties,
  type DocumentGroupBy,
  type DocumentSort,
  type DocumentViewConfig,
} from "../doc-views.ts"
import { ArrowDownIcon, ArrowUpIcon } from "./icons.tsx"
import { SelectMenu } from "../components/SelectMenu.tsx"
import css from "./panels.module.css"

/** Props of the document display panel. */
export interface DocumentDisplayPanelProps {
  /** Active document view configuration. */
  readonly view: DocumentViewConfig
  /** Patch display settings on the active view. */
  readonly onPatch: (patch: Partial<Omit<DocumentViewConfig, "id" | "name" | "builtin">>) => void
  /** Reset display settings to defaults. */
  readonly onReset: () => void
  /** Dictionary lookup. */
  readonly t: Translate
}

const PROPERTIES: readonly { readonly id: keyof DocumentDisplayProperties; readonly labelKey: string }[] = [
  { id: "labels", labelKey: "docProperty_labels" },
  { id: "tier", labelKey: "docProperty_tier" },
  { id: "source", labelKey: "docProperty_source" },
  { id: "lifecycle", labelKey: "docProperty_lifecycle" },
  { id: "project", labelKey: "docProperty_project" },
  { id: "updated", labelKey: "docProperty_updated" },
]

const SORT_OPTIONS: readonly { readonly value: DocumentSort; readonly labelKey: string }[] = [
  { value: "manual", labelKey: "displaySortDefault" },
  { value: "title", labelKey: "field_title" },
  { value: "tier", labelKey: "docSort_tier" },
  { value: "created", labelKey: "sortFieldCreated" },
  { value: "updated", labelKey: "sortFieldUpdated" },
]

/**
 * Render the document display panel content.
 * @param props - active view, patch/reset callbacks and dictionary.
 * @returns the panel content.
 */
export function DocumentDisplayPanel({ view, onPatch, onReset, t }: DocumentDisplayPanelProps): ReactNode {
  const sortDirLabel = view.sortDir === "desc" ? t("sortDescending") : t("sortAscending")
  return (
    <div className={css.panel} data-document-display-panel="">
      <div className={css.section}>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("displayGroupBy")}</span>
          <SelectMenu
            label={t("displayGroupBy")}
            name="doc-display-group"
            value={view.groupBy}
            options={[
              { value: "none", label: t("displayNoGroup") },
              { value: "labels", label: t("docGroup_labels") },
              { value: "tier", label: t("docGroup_tier") },
              { value: "source", label: t("docGroup_source") },
              { value: "lifecycle", label: t("docGroup_lifecycle") },
            ]}
            onChange={(value) => { onPatch({ groupBy: value as DocumentGroupBy }) }}
            className={css.rowSelect}
          />
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("displaySortBy")}</span>
          <div className={css.range}>
            <Tooltip side="bottom" portal label={sortDirLabel}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={css.dirBtn}
                disabled={view.sort === "manual"}
                aria-label={sortDirLabel}
                icon={view.sortDir === "desc" ? <ArrowDownIcon /> : <ArrowUpIcon />}
                onClick={() => { onPatch({ sortDir: view.sortDir === "asc" ? "desc" : "asc" }) }}
              />
            </Tooltip>
            <SelectMenu
              label={t("displaySortBy")}
              name="doc-display-sort"
              value={view.sort}
              options={SORT_OPTIONS.map((option) => ({ value: option.value, label: t(option.labelKey) }))}
              onChange={(value) => {
                const sort = value as DocumentSort
                onPatch({ sort, sortDir: sort === "updated" || sort === "created" ? "desc" : "asc" })
              }}
              className={css.sortSelect}
            />
          </div>
        </div>
      </div>
      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t("displayListOptions")}</h3>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("displayCompact")}</span>
          <Switch checked={view.compact} label={t("displayCompact")} onChange={(next) => { onPatch({ compact: next }) }} />
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("docShowSubdocs")}</span>
          <Switch
            checked={view.showSubdocs}
            label={t("docShowSubdocs")}
            onChange={(next) => { onPatch({ showSubdocs: next }) }}
          />
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("displayShowEmptyGroups")}</span>
          <Switch
            checked={view.showEmptyGroups}
            label={t("displayShowEmptyGroups")}
            onChange={(next) => { onPatch({ showEmptyGroups: next }) }}
          />
        </div>
      </div>
      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t("docDisplayProperties")}</h3>
        <div className={css.chips}>
          {PROPERTIES.map((property) => (
            <Pill
              key={property.id}
              active={view.properties[property.id]}
              aria-pressed={view.properties[property.id]}
              onClick={() => {
                onPatch({ properties: { ...view.properties, [property.id]: !view.properties[property.id] } })
              }}
            >
              {t(property.labelKey)}
            </Pill>
          ))}
        </div>
      </div>
      <div className={css.panelFooter}>
        <Button type="button" variant="ghost" size="sm" className={css.resetBtn} onClick={onReset}>
          {t("displayReset")}
        </Button>
      </div>
    </div>
  )
}
