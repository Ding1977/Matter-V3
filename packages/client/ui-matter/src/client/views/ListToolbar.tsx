/**
 * Shared list toolbar: saved views on the left; search, filter, display and
 * optional record actions on the right. Issues and projects both render this
 * component; each record domain supplies its own view store operations and
 * panel content, while tabs, inline search, anchored popovers and action
 * geometry stay in one place.
 *
 * @module @matter/ui-matter/client/views/ListToolbar
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import type { Translate } from "../locale.ts"
import { Tooltip } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { Popover } from "./Popover.tsx"
import { CloseIcon, ComposeIcon, FilterIcon, PlusIcon, SearchIcon, SlidersIcon } from "./icons.tsx"
import css from "./toolbar.module.css"

/** Minimal saved-view shape owned by a list toolbar. */
export interface ToolbarView {
  readonly id: string
  readonly name: string
  readonly builtin?: boolean
  readonly query: string
}

/** Saved views plus the active view id. */
export interface ToolbarViewState<TView extends ToolbarView> {
  readonly views: readonly TView[]
  readonly activeId: string
}

/** Pure view-store operations injected by the owning record domain. */
export interface ToolbarViewActions<TView extends ToolbarView, TState extends ToolbarViewState<TView>> {
  /** Replace one view through an updater. */
  readonly update: (state: TState, viewId: string, update: (view: TView) => TView) => TState
  /** Rename one view; blank names are rejected by the owner. */
  readonly rename: (state: TState, viewId: string, name: string) => TState
  /** Delete one user view; built-in views are protected by the owner. */
  readonly remove: (state: TState, viewId: string) => TState
  /** Select an existing view. */
  readonly select: (state: TState, viewId: string) => TState
  /** Clone a view, activate it and return it so the toolbar can start inline naming. */
  readonly add: (state: TState, from: TView, format: (index: number) => string) => { readonly state: TState; readonly view: TView }
}

/** Filter button and panel content supplied by the record domain. */
export interface ListToolbarFilter {
  /** Number of active conditions shown in the trigger label and indicator. */
  readonly count: number
  /** Inputs for the shared filter popover. */
  readonly panel: ReactNode
  /** Accessible trigger label; defaults to the shared dictionary. */
  readonly label?: string
  /** Popover width. */
  readonly width?: number
}

/** Display button and panel content supplied by the record domain. */
export interface ListToolbarDisplay {
  /** Whether any display setting differs from the domain default. */
  readonly changed: boolean
  /** Inputs for the shared display popover. */
  readonly panel: ReactNode
  /** Accessible trigger label. */
  readonly label?: string
  /** Popover width. */
  readonly width?: number
}

/** Primary create action at the end of the toolbar. */
export interface ListToolbarCreate {
  /** Visible label and accessible name. */
  readonly label: string
  /** Optional icon. */
  readonly icon?: ReactNode
  /** Render the label beside the icon; false keeps an icon-only button. */
  readonly showLabel?: boolean
  /** Extra DOM anchors for the button. */
  readonly attrs?: Readonly<Record<string, string>>
  readonly onClick: () => void
}

/** One icon-only toolbar action rendered before the create button. */
export interface ListToolbarIconAction {
  /** Stable action id. */
  readonly id: string
  /** Accessible name and tooltip label. */
  readonly label: string
  /** Optional icon; defaults to no glyph. */
  readonly icon?: ReactNode
  /** Extra DOM anchors for the button. */
  readonly attrs?: Readonly<Record<string, string>>
  /** Disable the button while keeping its tooltip. */
  readonly disabled?: boolean
  readonly onClick: () => void
}

/** Props of the shared list toolbar. */
export interface ListToolbarProps<
  TView extends ToolbarView = ToolbarView,
  TState extends ToolbarViewState<TView> = ToolbarViewState<TView>,
> {
  /** Saved views and the active view id. */
  readonly viewState: TState
  /** Active view derived from {@link viewState}. */
  readonly activeView: TView
  /** Update the saved-view store. */
  readonly onChangeViewState: (updater: (current: TState) => TState) => void
  /** Domain-owned view store operations. */
  readonly actions: ToolbarViewActions<TView, TState>
  /** Visible record count; hidden while loading. */
  readonly count?: number
  /** Whether the current data can be searched. */
  readonly searchable: boolean
  /** Override search trigger/input labels for another record domain. */
  readonly searchLabel?: string
  /** Override search placeholder. */
  readonly searchPlaceholder?: string
  /** Override clear-search label. */
  readonly clearSearchLabel?: string
  /** Optional input name for stable domain anchors. */
  readonly searchInputName?: string
  /** Accessible name of the view tab list. */
  readonly viewsLabel?: string
  /** Hide view creation, renaming and deletion (for archived records). */
  readonly viewsReadOnly?: boolean
  /** Optional display-name override for one saved view, such as a timeline-context built-in label. */
  readonly viewNameOverride?: (view: TView) => string
  /** Render the saved-view tab strip; false keeps only the action group. */
  readonly showViews?: boolean
  /** Leading content shown on the same row when saved-view tabs are hidden. */
  readonly leading?: ReactNode
  /** Extra class on the toolbar row. */
  readonly className?: string
  /** Optional filter configuration; omitted hides the filter button. */
  readonly filter?: ListToolbarFilter
  /** Optional display configuration; omitted hides the display button. */
  readonly display?: ListToolbarDisplay
  /** Optional record-specific actions placed before the create button. */
  readonly extraActions?: ReactNode
  /** Extra icon-only actions placed before the create button. */
  readonly secondaryActions?: readonly ListToolbarIconAction[]
  /** Primary create action; omitted hides the create button. */
  readonly create?: ListToolbarCreate
  /** Dictionary lookup. */
  readonly t: Translate
}

/** Default icon-only create action used by the work-item list. */
const DEFAULT_CREATE_ICON = <ComposeIcon />

/**
 * Render the shared list toolbar with view tabs and anchored panels.
 * @param props - view store, domain actions, slots and dictionary.
 * @returns the toolbar element.
 */
export function ListToolbar<
  TView extends ToolbarView,
  TState extends ToolbarViewState<TView> = ToolbarViewState<TView>,
>(props: ListToolbarProps<TView, TState>): ReactNode {
  const {
    viewState, activeView, onChangeViewState, actions, count, searchable, t, filter, display,
    extraActions, secondaryActions, create, showViews = true, leading,
    viewsReadOnly = false, viewNameOverride,
  } = props
  const searchLabel = props.searchLabel ?? t("searchLabel")
  const searchPlaceholder = props.searchPlaceholder ?? t("searchPlaceholder")
  const clearSearchLabel = props.clearSearchLabel ?? t("clearSearch")
  const viewsLabel = props.viewsLabel ?? t("viewsLabel")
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

  const patchActive = (update: (view: TView) => TView): void => {
    onChangeViewState((current) => actions.update(current, current.activeId, update))
  }
  const startRename = (view: TView): void => {
    if (viewsReadOnly) return
    setEditingId(view.id)
    setDraft(view.name)
  }
  const commitRename = (): void => {
    if (editingId === null) return
    const name = draft.trim()
    if (name !== "") onChangeViewState((current) => actions.rename(current, editingId, name))
    setEditingId(null)
  }
  const createView = (): void => {
    if (viewsReadOnly) return
    const next = actions.add(viewState, activeView, (index) => t("viewNamePattern", { n: index }))
    onChangeViewState(() => next.state)
    setEditingId(next.view.id)
    setDraft(next.view.name)
  }
  const removeView = (id: string): void => {
    if (viewsReadOnly) return
    setEditingId((current) => (current === id ? null : current))
    onChangeViewState((current) => actions.remove(current, id))
  }
  const chooseView = (id: string): void => {
    setEditingId(null)
    setFilterOpen(false)
    setDisplayOpen(false)
    setSearchExpanded(false)
    onChangeViewState((current) => actions.select(current, id))
  }
  const closeSearch = (): void => {
    setSearchExpanded(false)
    if (activeView.query !== "") patchActive((view) => ({ ...view, query: "" }))
  }

  const filterCount = filter?.count ?? 0
  const filterLabel = filter?.label ?? (filterCount > 0 ? t("filterActive", { count: filterCount }) : t("filterLabel"))
  const displayChanged = display?.changed === true
  const displayLabel = display?.label ?? t("displayLabel")
  const className = [searchOpen ? `${css.toolbar} ${css.toolbarSearching}` : css.toolbar, props.className ?? ""]
    .filter((part) => part !== "")
    .join(" ")

  return (
    <div className={className}>
      {showViews
        ? (
          <div className={css.viewBar}>
        <div className={css.viewTabs} role="tablist" aria-label={viewsLabel}>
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
                  <span>{viewNameOverride === undefined ? view.name : viewNameOverride(view)}</span>
                  {active && count !== undefined
                    ? (
                      <>
                        {" "}
                        <span className={css.viewTabCount} data-view-count="">
                          {count}
                        </span>
                      </>
                    )
                    : null}
                </button>
                {view.builtin === true || viewsReadOnly
                  ? null
                  : (
                    <Tooltip side="bottom" portal label={t("deleteView", { name: view.name })}>
                      <button
                        type="button"
                        className={css.viewRemove}
                        aria-label={t("deleteView", { name: view.name })}
                        onClick={() => { removeView(view.id) }}
                      >
                        <CloseIcon />
                      </button>
                    </Tooltip>
                  )}
              </div>
            )
          })}
        </div>
        {viewsReadOnly
          ? null
          : (
            <Tooltip side="bottom" portal label={t("newViewHint")}>
              <button
                type="button"
                className={css.viewAdd}
                aria-label={t("newView")}
                onClick={createView}
              >
                <PlusIcon />
              </button>
            </Tooltip>
          )}
          </div>
        )
        : leading === undefined
          ? null
          : <div className={css.viewBar}>{leading}</div>}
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
                    name={props.searchInputName}
                    className={css.searchInput}
                    value={activeView.query}
                    placeholder={searchPlaceholder}
                    aria-label={searchPlaceholder}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => { patchActive((view) => ({ ...view, query: event.target.value })) }}
                    onKeyDown={(event) => { if (event.key === "Escape") closeSearch() }}
                  />
                </div>
                <Tooltip side="bottom" portal label={clearSearchLabel}>
                  <button
                    type="button"
                    className={css.iconBtn}
                    aria-label={clearSearchLabel}
                    onClick={closeSearch}
                  >
                    <CloseIcon />
                  </button>
                </Tooltip>
              </div>
            )
            : (
              <Tooltip side="bottom" portal label={searchLabel}>
                <button
                  ref={searchButtonRef}
                  type="button"
                  className={searchOpen ? `${css.iconBtn} ${css.iconBtnActive}` : css.iconBtn}
                  aria-label={searchLabel}
                  onClick={() => { setSearchExpanded(true) }}
                >
                  <SearchIcon />
                </button>
              </Tooltip>
            )
          : null}
        {filter === undefined
          ? null
          : (
            <Popover
              open={filterOpen}
              onOpenChange={(open) => { setFilterOpen(open); if (open) setDisplayOpen(false) }}
              label={filterLabel}
              width={filter.width ?? 344}
              trigger={(toggle) => (
                <Tooltip side="bottom" portal label={filterLabel}>
                  <button
                    type="button"
                    className={filterCount > 0 ? `${css.iconBtn} ${css.iconBtnActive}` : css.iconBtn}
                    aria-label={filterLabel}
                    aria-haspopup="dialog"
                    aria-expanded={filterOpen}
                    onClick={toggle}
                  >
                    <FilterIcon />
                    {filterCount > 0 ? <span className={css.activeDot} aria-hidden="true" /> : null}
                  </button>
                </Tooltip>
              )}
            >
              {filter.panel}
            </Popover>
          )}
        {display === undefined
          ? null
          : (
            <Popover
              open={displayOpen}
              onOpenChange={(open) => { setDisplayOpen(open); if (open) setFilterOpen(false) }}
              label={displayLabel}
              width={display.width ?? 344}
              trigger={(toggle) => (
                <Tooltip side="bottom" portal label={displayLabel}>
                  <button
                    type="button"
                    className={displayChanged ? `${css.iconBtn} ${css.iconBtnActive}` : css.iconBtn}
                    aria-label={displayLabel}
                    aria-haspopup="dialog"
                    aria-expanded={displayOpen}
                    onClick={toggle}
                  >
                    <SlidersIcon />
                    {displayChanged ? <span className={css.activeDot} aria-hidden="true" /> : null}
                  </button>
                </Tooltip>
              )}
            >
              {display.panel}
            </Popover>
          )}
        {extraActions}
        {secondaryActions?.map((action) => {
          const button = (
            <button
              key={action.id}
              type="button"
              className={css.iconBtn}
              aria-label={action.label}
              disabled={action.disabled === true}
              onClick={action.onClick}
              {...(action.attrs ?? {})}
            >
              {action.icon}
            </button>
          )
          return (
            <Tooltip key={action.id} side="bottom" portal label={action.label}>
              {button}
            </Tooltip>
          )
        })}
        {create === undefined
          ? null
          : (() => {
            const button = (
              <button
                type="button"
                className={create.showLabel === true ? `${css.iconBtn} ${css.iconBtnLabeled}` : css.iconBtn}
                aria-label={create.label}
                onClick={create.onClick}
                {...(create.attrs ?? {})}
              >
                {create.icon ?? DEFAULT_CREATE_ICON}
                {create.showLabel === true ? <span>{create.label}</span> : null}
              </button>
            )
            return create.showLabel === true ? button : <Tooltip side="bottom" portal label={create.label}>{button}</Tooltip>
          })()}
      </div>
    </div>
  )
}
