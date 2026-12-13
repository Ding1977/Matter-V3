/**
 * Appearance theme row registered into `settings.general.item`. The row owns
 * only the picker interaction; the Host settings form owns the durable value.
 *
 * @module @dsh/ui-appearance/client/ThemeRow
 */

import { createElement as h, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import type { ThemeFamily } from "../types.ts"
import type { AppearanceStore } from "./store.ts"
import type { Translate } from "./locales.ts"

/** Props supplied by the client plugin. */
export interface ThemeRowProps {
  /** External selection store. */
  readonly store: AppearanceStore
  /** Selectable families. */
  readonly families: readonly ThemeFamily[]
  /** Persist and apply one family id. */
  readonly setTheme: (themeId: string) => void
  /** Row copy. */
  readonly t: Translate
}

const css = `
.dsh-appearance{position:relative;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);font:var(--dsw-font-s-14)}
.dsh-appearance-text{min-width:0;display:flex;flex-direction:column;gap:2px}
.dsh-appearance-title{font:var(--dsw-font-s-strong-14)}
.dsh-appearance-desc{font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-secondary)}
.dsh-appearance-control{display:flex;align-items:center;gap:10px;min-width:0;max-width:100%;padding:6px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;cursor:pointer}
.dsh-appearance-control:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-appearance-control:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dsh-appearance-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:180px}
.dsh-appearance-swatches{display:inline-flex;gap:2px;flex:none}
.dsh-appearance-swatch{width:10px;height:10px;border-radius:999px;corner-shape:round;border:.5px solid color-mix(in srgb,var(--dsw-alias-label-primary) 22%,transparent)}
.dsh-appearance-menu{position:absolute;z-index:30;right:0;top:calc(100% - 4px);width:min(300px,100%);max-height:340px;overflow:auto;padding:8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-overlay);box-shadow:0 12px 36px rgba(0,0,0,.18)}
.dsh-appearance-search{width:100%;padding:6px 8px;margin-bottom:6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:inherit;font:inherit}
.dsh-appearance-search:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dsh-appearance-group{margin:6px 0 2px;padding:2px 6px;font:var(--dsw-font-xxs-strong-12);color:var(--dsw-alias-label-tertiary);text-transform:uppercase;letter-spacing:.04em}
.dsh-appearance-option{display:flex;align-items:center;gap:8px;width:100%;padding:7px 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dsh-appearance-option:hover,.dsh-appearance-option[aria-selected="true"]{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-appearance-option:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.dsh-appearance-option-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-appearance-empty{padding:10px 8px;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xs-13)}
@media (max-width:767px){.dsh-appearance{align-items:stretch;flex-direction:column}.dsh-appearance-control{justify-content:space-between;max-width:none}.dsh-appearance-menu{left:0;right:auto;width:100%}}
`

/** Filter by display name or id. */
export function filterFamilies(families: readonly ThemeFamily[], query: string): readonly ThemeFamily[] {
  const normalized = query.trim().toLowerCase()
  if (normalized.length === 0) return families
  return families.filter((family) => family.name.toLowerCase().includes(normalized) || family.id.toLowerCase().includes(normalized))
}

/** Three-color preview with explicit light/dark values. */
function familySwatches(family: ThemeFamily): ReactNode {
  return h("span", { className: "dsh-appearance-swatches", "aria-hidden": "true" },
    ...family.swatches.light.map((color, index) => h("span", {
      key: index,
      className: "dsh-appearance-swatch",
      style: { background: `light-dark(${color}, ${family.swatches.dark[index]})` },
    })),
  )
}

/** Render the theme row and its searchable picker. */
export function ThemeRow({ store, families, setTheme, t }: ThemeRowProps): ReactNode {
  const themeId = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [activeIndex, setActiveIndex] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const selected = families.find((family) => family.id === themeId)
  const visible = useMemo(() => filterFamilies(families, query), [families, query])
  const groups: readonly ["dsh" | "opencode", readonly ThemeFamily[]][] = [
    ["dsh", visible.filter((family) => family.collection === "dsh")],
    ["opencode", visible.filter((family) => family.collection === "opencode")],
  ]

  useEffect(() => {
    if (!open) return
    const current = visible.findIndex((family) => family.id === themeId)
    setActiveIndex(current < 0 ? 0 : current)
  }, [open, visible, themeId])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (rootRef.current?.contains(event.target as Node) !== true) setOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown)
    return () => { document.removeEventListener("pointerdown", onPointerDown) }
  }, [open])

  const choose = (id: string): void => {
    setTheme(id)
    setOpen(false)
    setQuery("")
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") { setOpen(false); return }
    if (!open) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const delta = event.key === "ArrowDown" ? 1 : -1
      setActiveIndex((index) => {
        if (visible.length === 0) return 0
        return (index + delta + visible.length) % visible.length
      })
      return
    }
    if (event.key === "Enter") {
      const family = visible[activeIndex]
      if (family !== undefined) {
        event.preventDefault()
        choose(family.id)
      }
    }
  }

  const optionId = (family: ThemeFamily): string => `${menuId}-${family.id}`
  const active = visible[activeIndex]

  return h("div", { ref: rootRef, className: "dsh-appearance", onKeyDown },
    h("style", { key: "css" }, css),
    h("div", { className: "dsh-appearance-text" },
      h("div", { className: "dsh-appearance-title" }, t("title")),
      h("div", { className: "dsh-appearance-desc" }, t("description")),
    ),
    h("div", { className: "dsh-appearance-control-wrap", style: { position: "relative", minWidth: 0 } },
      h("button", {
        type: "button",
        className: "dsh-appearance-control",
        "aria-haspopup": "listbox",
        "aria-expanded": open,
        "aria-label": `${t("open")}: ${selected?.name ?? t("unavailable")}`,
        onClick: () => { setOpen((value) => !value) },
      },
      selected === undefined ? null : familySwatches(selected),
      h("span", { className: "dsh-appearance-name" }, selected?.name ?? t("unavailable")),
      h("span", { "aria-hidden": "true" }, "⌄"),
      ),
      open ? h("div", {
        className: "dsh-appearance-menu",
        role: "listbox",
        id: menuId,
        "aria-label": t("title"),
        "aria-activedescendant": active === undefined ? undefined : optionId(active),
      },
        h("input", {
          className: "dsh-appearance-search",
          value: query,
          placeholder: t("search"),
          autoFocus: true,
          onChange: (event: ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value) },
        }),
        visible.length === 0
          ? h("div", { className: "dsh-appearance-empty" }, t("empty"))
          : groups.flatMap(([collection, list]) => list.length === 0 ? [] : [
            h("div", { key: `${collection}-label`, className: "dsh-appearance-group" }, t(collection === "dsh" ? "collectionDsh" : "collectionOpencode")),
            ...list.map((family) => h("button", {
              key: family.id,
              id: optionId(family),
              type: "button",
              role: "option",
              "aria-selected": family.id === themeId,
              className: "dsh-appearance-option",
              tabIndex: -1,
              onMouseEnter: () => { setActiveIndex(visible.findIndex((candidate) => candidate.id === family.id)) },
              onClick: () => { choose(family.id) },
            }, familySwatches(family), h("span", { className: "dsh-appearance-option-name" }, family.name))),
          ]),
      ) : null,
    ),
  )
}
