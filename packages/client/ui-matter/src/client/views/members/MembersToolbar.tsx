/**
 * Members toolbar: segmented category filter with counts, instant search box
 * (`/` focuses, Escape clears) and the add-member menu (invite / add Agent).
 *
 * @module @matter/ui-matter/client/views/members/MembersToolbar
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import type { Translate } from "../../locale.ts"
import type { DirectoryCounts, MembersFilter } from "./members-view-model.ts"
import css from "../members.module.css"

/** Props of the members toolbar. */
export interface MembersToolbarProps {
  /** Dictionary lookup. */
  readonly t: Translate
  /** Selected category. */
  readonly filter: MembersFilter
  /** Pre-search counts per category. */
  readonly counts: DirectoryCounts
  /** Whether the Bot projection port exists. */
  readonly showBots: boolean
  /** Current search query. */
  readonly query: string
  /** Change the category. */
  readonly onFilterChange: (filter: MembersFilter) => void
  /** Change the search query. */
  readonly onQueryChange: (query: string) => void
  /** Caller may invite members. */
  readonly canInvite: boolean
  /** Caller may add Agent accounts. */
  readonly canAddAgent: boolean
  /** Open the invite dialog. */
  readonly onInvite: () => void
  /** Open the add-Agent dialog. */
  readonly onAddAgent: () => void
}

const CATEGORY_ORDER: readonly MembersFilter[] = ["all", "human", "bot", "agent"]

/**
 * Render the segmented filter, search box and add-member menu.
 * @param props - counts, query state and action callbacks.
 * @returns the toolbar element.
 */
export function MembersToolbar(props: MembersToolbarProps): ReactNode {
  const {
    t, filter, counts, showBots, query, onFilterChange, onQueryChange,
    canInvite, canAddAgent, onInvite, onAddAgent,
  } = props
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const categories = CATEGORY_ORDER.filter(entry => entry !== "bot" || showBots)
  const canAdd = canInvite || canAddAgent

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target
      const typing = target instanceof HTMLElement
        && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
      if (typing) return
      if (document.querySelector('[role="dialog"]') !== null) return
      event.preventDefault()
      inputRef.current?.focus()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (menuRef.current?.contains(target) === true) return
      setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setMenuOpen(false)
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [menuOpen])

  return (
    <div className={css.toolbar}>
      <div className={css.segments} role="tablist" aria-label={t("membersFilterLabel")}>
        {categories.map((entry) => {
          const selected = filter === entry
          return (
            <button
              key={entry}
              type="button"
              role="tab"
              aria-selected={selected}
              data-members-filter={entry}
              className={selected ? `${css.segment} ${css.segmentActive}` : css.segment}
              onClick={() => { onFilterChange(entry) }}
            >
              {t(`membersCategory_${entry}`)}
              {" "}
              <span className={css.segmentCount}>{counts[entry]}</span>
            </button>
          )
        })}
      </div>
      <div className={css.searchWrap}>
        <input
          ref={inputRef}
          type="search"
          className={css.searchInput}
          data-members-search=""
          aria-label={t("membersSearchLabel")}
          placeholder={t("membersSearchPlaceholder")}
          value={query}
          onChange={(event) => { onQueryChange(event.target.value) }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query !== "") {
              event.stopPropagation()
              onQueryChange("")
            }
          }}
        />
        {query === ""
          ? null
          : (
            <button
              type="button"
              className={css.searchClear}
              aria-label={t("membersClearFilter")}
              title={t("membersClearFilter")}
              onClick={() => { onQueryChange("") }}
            >
              ×
            </button>
          )}
      </div>
      <div ref={menuRef} className={css.addWrap}>
        <button
          type="button"
          className={css.addButton}
          data-add-member-menu=""
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          disabled={!canAdd}
          title={canAdd ? undefined : t("membersAddReadOnly")}
          onClick={() => { setMenuOpen(value => !value) }}
        >
          {t("membersAddMenu")} ▾
        </button>
        {menuOpen && canAdd
          ? (
            <div className={css.menu} role="menu">
              {canInvite
                ? (
                  <button
                    type="button"
                    role="menuitem"
                    className={css.menuItem}
                    onClick={() => { setMenuOpen(false); onInvite() }}
                  >
                    {t("membersAddInvite")}
                  </button>
                )
                : null}
              {canAddAgent
                ? (
                  <button
                    type="button"
                    role="menuitem"
                    className={css.menuItem}
                    onClick={() => { setMenuOpen(false); onAddAgent() }}
                  >
                    {t("membersAddAgent")}
                  </button>
                )
                : null}
            </div>
          )
          : null}
      </div>
    </div>
  )
}
