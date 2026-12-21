/**
 * Property icon picker: the edit-property panel icon opens a searchable,
 * grouped grid of DSH system icons and Lucide icons, with random choice,
 * recent history and a remove action that restores the default type glyph.
 *
 * @module @matter/ui-matter/client/components/IconPicker
 */

import { useState, useSyncExternalStore, type ReactNode } from "react"
import { Search, Shuffle } from "lucide-react"
import type { Translate } from "../locale.ts"
import type { PropertyFieldKind } from "../detail/property-info.tsx"
import { Popover } from "../views/Popover.tsx"
import {
  getRecentIconSnapshot,
  pushRecentIcon,
  setPropertyIcon,
  subscribePropertyIcons,
} from "../property-icon-store.ts"
import {
  PROPERTY_ICON_OPTIONS,
  PropertyIcon,
  renderPropertyIcon,
  usePropertyIcon,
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

/** Props of the property icon picker trigger. */
export interface IconPickerButtonProps {
  /** Property key whose icon override is edited. */
  readonly propertyKey: string
  /** Fallback semantic kind when no override exists. */
  readonly kind: PropertyFieldKind
  /** Dictionary lookup. */
  readonly t: Translate
}

/**
 * Render the clickable property icon and its picker popover.
 * @param props - property key, fallback kind and dictionary.
 * @returns icon trigger and portaled picker.
 */
export function IconPickerButton(props: IconPickerButtonProps): ReactNode {
  const { propertyKey, kind, t } = props
  const current = usePropertyIcon(propertyKey)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const recent = useSyncExternalStore(subscribePropertyIcons, getRecentIconSnapshot, getRecentIconSnapshot)
  const normalized = query.trim().toLowerCase()
  const visible = normalized === ""
    ? PROPERTY_ICON_OPTIONS
    : PROPERTY_ICON_OPTIONS.filter(option =>
      `${option.label} ${option.id} ${option.keywords}`.toLowerCase().includes(normalized))
  const choose = (icon: string): void => {
    setPropertyIcon(propertyKey, icon)
    pushRecentIcon(icon)
    setOpen(false)
    setQuery("")
  }
  const random = (): void => {
    const pool = visible.length > 0 ? visible : PROPERTY_ICON_OPTIONS
    const pick = pool[Math.floor(Math.random() * pool.length)]
    if (pick !== undefined) choose(pick.id)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery("")
      }}
      label={t("iconPickerTitle")}
      width={312}
      align="start"
      zIndex={1500}
      panelAttrs={{ "data-property-icon-picker": "" }}
      trigger={(toggle) => (
        <button
          type="button"
          className={css.trigger}
          aria-label={t("propertyIconChange")}
          title={t("propertyIconChange")}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={toggle}
        >
          <PropertyIcon propertyKey={propertyKey} kind={kind} />
        </button>
      )}
    >
      <div className={css.root}>
        <div className={css.head}>
          <span className={css.title}>{t("iconPickerTitle")}</span>
          <button
            type="button"
            className={css.remove}
            disabled={current === undefined}
            onClick={() => {
              setPropertyIcon(propertyKey, undefined)
              setOpen(false)
              setQuery("")
            }}
          >
            {t("iconPickerRemove")}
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
                    {options.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        className={css.cell}
                        data-icon-option={option.id}
                        aria-label={option.label}
                        aria-pressed={option.id === current}
                        title={option.label}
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
    </Popover>
  )
}
