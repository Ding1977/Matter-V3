/**
 * Shared icon catalog picker used by work-item property rows (through
 * IconPickerButton) and the project identity header. It presents the same
 * searchable, grouped DSH/Lucide catalog, random choice and recent history so
 * both pickers stay one visual system.
 *
 * @module @matter/ui-matter/client/components/IconCatalogPicker
 */

import { useState, useSyncExternalStore, type ReactNode } from "react"
import { Search, Shuffle } from "lucide-react"
import type { Translate } from "../locale.ts"
import {
  getRecentIconSnapshot,
  pushRecentIcon,
  subscribePropertyIcons,
} from "../property-icon-store.ts"
import {
  PROPERTY_ICON_OPTIONS,
  renderPropertyIcon,
  type PropertyIconGroup,
} from "./PropertyIcon.tsx"
import css from "./icon-picker.module.css"

const GROUP_ORDER: readonly PropertyIconGroup[] = ["system", "objects", "people", "symbols"]

const GROUP_LABEL_KEYS: Readonly<Record<PropertyIconGroup, string>> = {
  system: "iconGroupSystem",
  objects: "iconGroupObjects",
  people: "iconGroupPeople",
  symbols: "iconGroupSymbols",
}

/** Props of the shared icon catalog picker panel. */
export interface IconCatalogPickerProps {
  /** Current stored icon id, when the caller has one in the shared catalog. */
  readonly current?: string
  /** Panel title. */
  readonly title: string
  /** Remove/reset action label. */
  readonly removeLabel: string
  /** Allow removing even when the current value is outside the shared catalog. */
  readonly canRemove?: boolean
  /** Dictionary lookup. */
  readonly t: Translate
  /** Pick one catalog icon id. */
  readonly onSelect: (icon: string) => void
  /** Clear the current icon. */
  readonly onRemove: () => void
  /** Optional content rendered between the icon grid and recent history. */
  readonly footer?: ReactNode
  /** Disable picking while a write is in flight. */
  readonly disabled?: boolean
}

/**
 * Render the shared icon catalog panel.
 * @param props - current icon, labels, dictionary and callbacks.
 * @returns the panel content.
 */
export function IconCatalogPicker(props: IconCatalogPickerProps): ReactNode {
  const { current, title, removeLabel, canRemove, t, onSelect, onRemove, footer, disabled = false } = props
  const [query, setQuery] = useState("")
  const recent = useSyncExternalStore(subscribePropertyIcons, getRecentIconSnapshot, getRecentIconSnapshot)
  const normalized = query.trim().toLowerCase()
  const visible = normalized === ""
    ? PROPERTY_ICON_OPTIONS
    : PROPERTY_ICON_OPTIONS.filter(option =>
      `${option.label} ${option.id} ${option.keywords}`.toLowerCase().includes(normalized))
  const choose = (icon: string): void => {
    if (disabled) return
    pushRecentIcon(icon)
    onSelect(icon)
  }
  const random = (): void => {
    if (disabled) return
    const pool = visible.length > 0 ? visible : PROPERTY_ICON_OPTIONS
    const pick = pool[Math.floor(Math.random() * pool.length)]
    if (pick !== undefined) choose(pick.id)
  }
  return (
    <div className={css.root} data-icon-catalog="">
      <div className={css.head}>
        <span className={css.title}>{title}</span>
        <button
          type="button"
          className={css.remove}
          disabled={disabled || !(canRemove ?? current !== undefined)}
          onClick={() => {
            if (!disabled) onRemove()
          }}
        >
          {removeLabel}
        </button>
      </div>
      <div className={css.searchRow}>
        <div className={css.searchBox}>
          <Search size={14} strokeWidth={1.5} aria-hidden="true" />
          <input
            className={css.searchInput}
            value={query}
            placeholder={t("iconPickerFilter")}
            aria-label={t("iconPickerFilter")}
            onChange={(event) => { setQuery(event.currentTarget.value) }}
            autoFocus
          />
        </div>
        <button
          type="button"
          className={css.random}
          aria-label={t("iconPickerRandom")}
          title={t("iconPickerRandom")}
          disabled={disabled}
          onClick={random}
        >
          <Shuffle size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
      <div className={css.scroll}>
        {visible.length === 0
          ? <p className={css.empty}>{t("noOptionsMatch")}</p>
          : GROUP_ORDER.map((group) => {
            const options = visible.filter(option => option.group === group)
            if (options.length === 0) return null
            return (
              <section key={group} className={css.section} data-icon-group={group}>
                <h3 className={css.groupTitle}>{t(GROUP_LABEL_KEYS[group])}</h3>
                <div className={css.grid}>
                  {options.map(option => (
                    <button
                      key={option.id}
                      type="button"
                      className={css.cell}
                      data-icon-option={option.id}
                      aria-label={option.label}
                      aria-pressed={option.id === current}
                      title={option.label}
                      disabled={disabled}
                      onClick={() => { choose(option.id) }}
                    >
                      {renderPropertyIcon(option.id, 16)}
                    </button>
                  ))}
                </div>
              </section>
            )
          })}
      </div>
      {footer === undefined ? null : <div className={css.footerSlot}>{footer}</div>}
      {recent.length === 0
        ? null
        : (
          <div className={css.recent}>
            <span className={css.recentLabel}>{t("iconPickerRecent")}</span>
            <div className={css.recentGrid}>
              {recent.map((id) => {
                const option = PROPERTY_ICON_OPTIONS.find(entry => entry.id === id)
                if (option === undefined) return null
                return (
                  <button
                    key={id}
                    type="button"
                    className={css.cell}
                    data-icon-option={id}
                    aria-label={option.label}
                    aria-pressed={id === current}
                    title={option.label}
                    disabled={disabled}
                    onClick={() => { choose(id) }}
                  >
                    {renderPropertyIcon(id, 16)}
                  </button>
                )
              })}
            </div>
          </div>
        )}
    </div>
  )
}
