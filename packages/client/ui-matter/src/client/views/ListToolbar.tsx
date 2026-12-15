/**
 * List toolbar: saved custom views on the left; search, filter and display
 * actions on the right. The list/board shape switch lives in the display
 * panel, while filter and display open anchored panels with their full
 * settings. View tabs support select, double-click rename, hover delete and
 * clone-as-new-view.
 *
 * @module @matter/ui-matter/client/views/ListToolbar
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import type { Translate } from "../locale.ts"
import {
  addView,
  deleteView,
  isDisplayDefault,
  patchView,
  renameView,
  resetDisplay,
  selectView,
  updateActiveView,
  type IssueFilter,
  type IssueViewConfig,
  type IssueViewState,
} from "../views.ts"
import { DisplayPanel } from "./DisplayPanel.tsx"
import { FilterPanel } from "./FilterPanel.tsx"
import { Popover } from "./Popover.tsx"
import { CloseIcon, ComposeIcon, FilterIcon, PlusIcon, SearchIcon, SlidersIcon } from "./icons.tsx"
import css from "./toolbar.module.css"

/** Props the list toolbar receives. */
export interface ListToolbarProps {
  /** Saved views and the active view id. */
  readonly viewState: IssueViewState
  /** Active view derived from {@link viewState}. */
  readonly activeView: IssueViewConfig
  /** Update the saved-view store. */
  readonly onChangeViewState: (updater: (current: IssueViewState) => IssueViewState) => void
  /** Visible work-item count; hidden while loading. */
  readonly count?: number
  /** Whether the current data can be searched. */
  readonly searchable: boolean
  /** Open the create-work-item dialog. */
  readonly onCreate?: () => void
  /** Dictionary lookup. */
  readonly t: Translate
}

/**
 * Render the list toolbar with view tabs and the three right-side actions.
 * @param props - view store, active view, count and dictionary.
 * @returns the toolbar element.
 */
export function ListToolbar(props: ListToolbarProps): ReactNode {
  const { viewState, activeView, onChangeViewState, count, searchable, onCreate, t } = props
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState("")
  const [searchExpanded, setSearchExpanded] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [displayOpen, setDisplayOpen] = useState(false)
  const renameRef = useRef<HTMLInputElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const searchButtonRef = useRef<HTMLButtonElement>(null)
  const wasSearchOpen = useRef(false)
  const searchOpen = searchExpanded || activeView.query !== ""
  const showSearch = searchable || activeView.query !== ""

  useEffect(() => {
    if (editingId === null) return
    const input = renameRef.current
    if (input === null) return
    input.focus()
    input.select()
    input.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  }, [editingId])

  useEffect(() => {
    if (searchOpen) searchRef.current?.focus()
    else if (wasSearchOpen.current) searchButtonRef.current?.focus()
    wasSearchOpen.current = searchOpen
  }, [searchOpen])

  const patch = (next: Partial<Omit<IssueViewConfig, "id" | "name" | "builtin">>): void => {
    onChangeViewState((current) => patchView(current, current.activeId, next))
  }
  const startRename = (view: IssueViewConfig): void => {
    setEditingId(view.id)
    setDraft(view.name)
  }
  const commitRename = (): void => {
    if (editingId === null) return
    const name = draft.trim()
    if (name !== "") onChangeViewState((current) => renameView(current, editingId, name))
    setEditingId(null)
  }
  const createView = (): void => {
    const next = addView(viewState, activeView, (index) => t("viewNamePattern", { n: index }))
    onChangeViewState(() => next.state)
    setEditingId(next.view.id)
    setDraft(next.view.name)
  }
  const removeView = (id: string): void => {
    setEditingId((current) => (current === id ? null : current))
    onChangeViewState((current) => deleteView(current, id))
  }
  const chooseView = (id: string): void => {
    setEditingId(null)
    setFilterOpen(false)
    setDisplayOpen(false)
    setSearchExpanded(false)
    onChangeViewState((current) => selectView(current, id))
  }
  const closeSearch = (): void => {
    setSearchExpanded(false)
    if (activeView.query !== "") patch({ query: "" })
  }

  const filterCount = activeView.filter.conditions.length
  const filterLabel = filterCount > 0 ? t("filterActive", { count: filterCount }) : t("filterLabel")
  const displayChanged = !isDisplayDefault(activeView)
  const className = searchOpen ? `${css.toolbar} ${css.toolbarSearching}` : css.toolbar

  return (
    <div className={className}>
      <div className={css.viewBar}>
        <div className={css.viewTabs} role="tablist" aria-label={t("viewsLabel")}>
          {viewState.views.map((view) => {
            const active = view.id === viewState.activeId
            if (editingId === view.id) {
              return (
                <input
                  key={view.id}
                  ref={renameRef}
                  className={css.viewNameInput}
                  value={draft}
                  aria-label={t("renameViewLabel")}
                  onChange={(event) => { setDraft(event.target.value) }}
                  onBlur={commitRename}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault()
                      commitRename()
                    } else if (event.key === "Escape") {
                      event.preventDefault()
                      setEditingId(null)
                    }
                  }}
                />
              )
            }
            return (
              <div key={view.id} className={css.viewTabWrap} data-active={active ? "true" : "false"}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={css.viewTab}
                  title={t("viewRenameHint")}
                  onClick={() => { chooseView(view.id) }}
                  onDoubleClick={() => { startRename(view) }}
                >
                  {view.name}
                </button>
                {view.builtin === true
                  ? null
                  : (
                    <button
                      type="button"
                      className={css.viewRemove}
                      aria-label={t("deleteView", { name: view.name })}
                      title={t("deleteView", { name: view.name })}
                      onClick={() => { removeView(view.id) }}
                    >
                      <CloseIcon />
                    </button>
                  )}
              </div>
            )
          })}
        </div>
        <button
          type="button"
          className={css.viewAdd}
          aria-label={t("newView")}
          title={t("newViewHint")}
          onClick={createView}
        >
          <PlusIcon />
        </button>
      </div>
      {count === undefined ? null : <span className={css.count}>{t("countIssues", { count })}</span>}
      <div className={css.actions}>
        {showSearch
          ? searchOpen
            ? (
              <div className={css.searchInline} role="search">
                <div className={css.searchField}>
                  <SearchIcon className={css.searchIcon} />
                  <input
                    ref={searchRef}
                    type="search"
                    className={css.searchInput}
                    value={activeView.query}
                    placeholder={t("searchPlaceholder")}
                    aria-label={t("searchPlaceholder")}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => { patch({ query: event.target.value }) }}
                    onKeyDown={(event) => { if (event.key === "Escape") closeSearch() }}
                  />
                </div>
                <button
                  type="button"
                  className={css.iconBtn}
                  aria-label={t("clearSearch")}
                  title={t("clearSearch")}
                  onClick={closeSearch}
                >
                  <CloseIcon />
                </button>
              </div>
            )
            : (
              <button
                ref={searchButtonRef}
                type="button"
                className={css.iconBtn}
                aria-label={t("searchLabel")}
                title={t("searchLabel")}
                onClick={() => { setSearchExpanded(true) }}
              >
                <SearchIcon />
              </button>
            )
          : null}
        <Popover
          open={filterOpen}
          onOpenChange={(open) => { setFilterOpen(open); if (open) setDisplayOpen(false) }}
          label={t("filterLabel")}
          width={344}
          trigger={(toggle) => (
            <button
              type="button"
              className={filterCount > 0 ? `${css.iconBtn} ${css.iconBtnActive}` : css.iconBtn}
              aria-label={filterLabel}
              title={filterLabel}
              aria-haspopup="dialog"
              aria-expanded={filterOpen}
              onClick={toggle}
            >
              <FilterIcon />
              {filterCount > 0 ? <span className={css.activeDot} aria-hidden="true" /> : null}
            </button>
          )}
        >
          <FilterPanel
            filter={activeView.filter}
            onChange={(filter: IssueFilter) => { patch({ filter }) }}
            t={t}
          />
        </Popover>
        <Popover
          open={displayOpen}
          onOpenChange={(open) => { setDisplayOpen(open); if (open) setFilterOpen(false) }}
          label={t("displayLabel")}
          width={344}
          trigger={(toggle) => (
            <button
              type="button"
              className={displayChanged ? `${css.iconBtn} ${css.iconBtnActive}` : css.iconBtn}
              aria-label={t("displayLabel")}
              title={t("displayLabel")}
              aria-haspopup="dialog"
              aria-expanded={displayOpen}
              onClick={toggle}
            >
              <SlidersIcon />
              {displayChanged ? <span className={css.activeDot} aria-hidden="true" /> : null}
            </button>
          )}
        >
          <DisplayPanel
            view={activeView}
            onPatch={patch}
            onReset={() => { onChangeViewState((current) => updateActiveView(current, resetDisplay)) }}
            t={t}
          />
        </Popover>
        {onCreate === undefined
          ? null
          : (
            <button
              type="button"
              className={css.iconBtn}
              aria-label={t("createIssue")}
              title={t("createIssue")}
              onClick={onCreate}
            >
              <ComposeIcon />
            </button>
          )}
      </div>
    </div>
  )
}
