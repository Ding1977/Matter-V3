/**
 * Detail display controller: one page container whose tab bar lists the built-in
 * default view and custom views. Each view carries its displayed block set and
 * order; blocks (properties, body, links, review, timeline, plugin blocks) are
 * assembled in the page. It persists view state and owns the display panel.
 *
 * @module @matter/ui-matter/client/detail/DetailDisplayController
 */

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import type { Translate } from "../locale.ts"
import type { ResolvedDetailBlock } from "./contract.ts"
import {
  addDetailView,
  hasCustomPropertyLayout,
  moveDetailViewBlock,
  moveDetailViewProperty,
  orderedDetailViewBlocks,
  patchDetailView,
  readDetailViewsState,
  removeDetailView,
  renameDetailView,
  reorderDetailViewBlock,
  reorderDetailViewProperty,
  resetDetailViewProperties,
  toggleDetailViewBlock,
  toggleDetailViewProperty,
  visibleDetailViewBlocks,
  writeDetailViewsState,
  type DetailViewConfig,
  type PropertyDropPosition,
} from "./layout.ts"
import { DetailPropertyLayoutProvider } from "./property-layout.tsx"
import {
  DetailPropertiesDisplayProvider,
  usePropertiesDisplayMode,
} from "./property-display.tsx"
import { DetailPropertiesDisplaySetting } from "./DetailPropertiesDisplaySetting.tsx"
import { DetailWidthSetting } from "./DetailWidthSetting.tsx"
import { Popover } from "../views/Popover.tsx"
import { ChevronIcon, CloseIcon, PlusIcon, SlidersIcon } from "../views/icons.tsx"
import css from "./detail-display.module.css"

/** Props the detail display controller receives. */
export interface DetailDisplayControllerProps {
  /** Resolved issue detail blocks. */
  readonly blocks: readonly ResolvedDetailBlock[]
  /** Dictionary lookup. */
  readonly t: Translate
  /** Optional namespaced store; issue details keep the default key. */
  readonly storageKey?: string
  /** Optional leading control replacing the block-view tabs (for example page tabs). */
  readonly viewBarLeading?: ReactNode
}

interface ActiveDisplayDrag {
  readonly pointerId: number
  readonly startX: number
  readonly startY: number
  readonly sourceId: string
  active: boolean
  targetId: string | null
  cleanup: () => void
}

/** Resolve the display-panel block row under one pointer Y coordinate. */
function displayDropTargetAt(clientY: number, sourceId: string): string | null {
  let best: { readonly id: string; readonly distance: number } | null = null
  for (const row of document.querySelectorAll<HTMLElement>("[data-detail-block-row]")) {
    const id = row.getAttribute("data-detail-block-row")
    if (id === null || id === sourceId) continue
    const rect = row.getBoundingClientRect()
    if (rect.height <= 0) continue
    if (clientY >= rect.top && clientY <= rect.bottom) return id
    const distance = Math.abs(clientY - (rect.top + rect.height / 2))
    if (distance <= rect.height / 2 + 8 && (best === null || distance < best.distance)) best = { id, distance }
  }
  return best?.id ?? null
}

/** Localized display name for a view. */
function viewName(view: DetailViewConfig, t: Translate): string {
  if (view.name !== "") return view.name
  return view.builtin ? t("defaultDetailView") : t("customDetailView")
}

/**
 * Render one block section with its title, collapse toggle or body divider.
 * @param block - resolved block.
 * @param collapse - collapse state and toggle for the properties block.
 * @param t - dictionary lookup.
 * @returns block wrapper.
 */
function renderBlock(
  block: ResolvedDetailBlock,
  collapse: { readonly collapsed: boolean; readonly toggle: () => void } | undefined,
  t: Translate,
): ReactNode {
  if (block.id === "body" || block.headless === true) {
    return (
      <div className={css.block} key={block.id} data-detail-block={block.id} {...(block.attrs ?? {})}>
        <hr className={css.bodyDivider} data-detail-block-divider={block.id} />
        <div className={css.blockContent} data-detail-block-content={block.id}>{block.content}</div>
      </div>
    )
  }
  return (
    <div
      className={css.block}
      key={block.id}
      data-detail-block={block.id}
      {...(collapse === undefined ? {} : { "data-collapsed": collapse.collapsed ? "true" : "false" })}
      {...(block.attrs ?? {})}
    >
      <div className={css.blockHead} data-detail-block-head={block.id}>
        {collapse === undefined
          ? (
            <>
              {block.icon === undefined ? null : <span className={css.blockIcon}>{block.icon}</span>}
              <h2 className={css.blockTitle}>{block.title}</h2>
            </>
          )
          : (
            <button
              type="button"
              className={css.blockToggle}
              aria-expanded={!collapse.collapsed}
              aria-label={t(collapse.collapsed ? "detailBlockExpand" : "detailBlockCollapse", { block: block.title })}
              data-detail-block-toggle={block.id}
              onClick={collapse.toggle}
            >
              <ChevronIcon className={css.blockChevron} expanded={!collapse.collapsed} />
              {block.icon === undefined ? null : <span className={css.blockIcon}>{block.icon}</span>}
              <span className={css.blockTitle}>{block.title}</span>
            </button>
          )}
      </div>
      {block.action === undefined ? null : <div className={css.blockAction}>{block.action}</div>}
      <div className={css.blockContent} data-detail-block-content={block.id} hidden={collapse?.collapsed === true}>{block.content}</div>
    </div>
  )
}

/**
 * Render the detail page container.
 * @param props - blocks and dictionary.
 * @returns controller element.
 */
export function DetailDisplayController(props: DetailDisplayControllerProps): ReactNode {
  const { blocks, t, storageKey } = props
  const propertiesDisplay = usePropertiesDisplayMode()
  const [viewsState, setViewsState] = useState(() => readDetailViewsState(undefined, storageKey))
  const [menuOpen, setMenuOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState("")
  const [collapsedBlocks, setCollapsedBlocks] = useState<ReadonlySet<string>>(() => new Set())
  const renameOriginalRef = useRef("")
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const pointerDragRef = useRef<ActiveDisplayDrag | null>(null)
  const renameRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    return () => {
      const drag = pointerDragRef.current
      if (drag === null) return
      pointerDragRef.current = null
      drag.cleanup()
    }
  }, [])

  const activeView: DetailViewConfig = viewsState.views.find((view) => view.id === viewsState.activeViewId)
    ?? viewsState.views[0]
    ?? { id: "default", name: "", builtin: true, order: [], hidden: [] }
  const orderedBlocks = orderedDetailViewBlocks(blocks, activeView)
  const visibleBlocks = visibleDetailViewBlocks(blocks, activeView)

  useEffect(() => { writeDetailViewsState(viewsState, undefined, storageKey) }, [viewsState, storageKey])

  useEffect(() => {
    if (editingId === null) return
    const input = renameRef.current
    if (input === null) return
    input.focus()
    input.select()
  }, [editingId])

  const startRename = (view: DetailViewConfig): void => {
    setEditingId(view.id)
    const currentName = viewName(view, t)
    setRenameDraft(currentName)
    renameOriginalRef.current = currentName
  }

  const commitRename = (): void => {
    if (editingId === null) return
    const name = renameDraft.trim()
    if (name !== "" && name !== renameOriginalRef.current) setViewsState((current) => renameDetailView(current, editingId, name))
    setEditingId(null)
  }

  const switchView = (viewId: string): void => {
    setEditingId(null)
    setViewsState((current) => ({ ...current, activeViewId: viewId }))
    setMenuOpen(false)
  }

  const nextDefaultViewName = (): string => {
    let index = viewsState.views.filter((view) => !view.builtin).length + 1
    const names = new Set(viewsState.views.map((view) => viewName(view, t)))
    while (names.has(t("viewNamePattern", { n: index }))) index += 1
    return t("viewNamePattern", { n: index })
  }

  const createView = (): void => {
    const next = addDetailView(viewsState, nextDefaultViewName(), activeView)
    setViewsState(next)
    const created = next.views.find((view) => view.id === next.activeViewId)
    if (created !== undefined) {
      setEditingId(created.id)
      setRenameDraft(created.name)
      renameOriginalRef.current = created.name
    }
    setMenuOpen(false)
  }

  const removeView = (viewId: string): void => {
    setViewsState((current) => removeDetailView(current, viewId))
    setEditingId((current) => current === viewId ? null : current)
  }

  const toggleBlock = (blockId: string): void => {
    setViewsState((current) => {
      const view = current.views.find((entry) => entry.id === current.activeViewId) ?? current.views[0]
      return view === undefined ? current : patchDetailView(current, view.id, toggleDetailViewBlock(view, blockId))
    })
  }

  const toggleBlockCollapsed = (blockId: string): void => {
    setCollapsedBlocks((current) => {
      const next = new Set(current)
      if (next.has(blockId)) next.delete(blockId)
      else next.add(blockId)
      return next
    })
  }

  const moveBlock = (blockId: string, delta: -1 | 1): void => {
    setViewsState((current) => {
      const view = current.views.find((entry) => entry.id === current.activeViewId) ?? current.views[0]
      return view === undefined ? current : patchDetailView(current, view.id, moveDetailViewBlock(blocks, view, blockId, delta))
    })
  }

  const reorderBlock = (sourceId: string, targetId: string): void => {
    if (sourceId === targetId) return
    setViewsState((current) => {
      const view = current.views.find((entry) => entry.id === current.activeViewId) ?? current.views[0]
      return view === undefined ? current : patchDetailView(current, view.id, reorderDetailViewBlock(blocks, view, sourceId, targetId))
    })
  }

  const finishDisplayDrag = (drag: ActiveDisplayDrag, commit: boolean): void => {
    if (pointerDragRef.current !== drag) return
    pointerDragRef.current = null
    drag.cleanup()
    setDragId(null)
    setDropTargetId(null)
    if (commit && drag.active && drag.targetId !== null && drag.targetId !== drag.sourceId) {
      reorderBlock(drag.sourceId, drag.targetId)
    }
  }

  const startDisplayDrag = (event: ReactPointerEvent<HTMLButtonElement>, sourceId: string): void => {
    if (event.button !== 0 || pointerDragRef.current !== null) return
    event.preventDefault()
    event.stopPropagation()
    const pointerId = event.pointerId
    const startX = event.clientX
    const startY = event.clientY
    const drag: ActiveDisplayDrag = {
      pointerId,
      startX,
      startY,
      sourceId,
      active: false,
      targetId: null,
      cleanup: () => undefined,
    }
    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== pointerId) return
      if (!drag.active) {
        if (Math.hypot(move.clientX - startX, move.clientY - startY) < 5) return
        drag.active = true
        setDragId(sourceId)
        setDropTargetId(null)
      }
      move.preventDefault()
      const next = displayDropTargetAt(move.clientY, sourceId)
      if (next !== drag.targetId) {
        drag.targetId = next
        setDropTargetId(next)
      }
    }
    const onUp = (up: PointerEvent): void => {
      if (up.pointerId !== pointerId) return
      const moved = drag.active
      if (moved) up.preventDefault()
      finishDisplayDrag(drag, moved)
    }
    const onCancel = (cancel: PointerEvent): void => {
      if (cancel.pointerId !== pointerId) return
      finishDisplayDrag(drag, false)
    }
    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
    window.addEventListener("pointercancel", onCancel, true)
    drag.cleanup = () => {
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
      window.removeEventListener("pointercancel", onCancel, true)
    }
    pointerDragRef.current = drag
  }

  const updateActiveProperties = (transform: (view: DetailViewConfig) => DetailViewConfig): void => {
    setViewsState((current) => {
      const view = current.views.find((entry) => entry.id === current.activeViewId) ?? current.views[0]
      if (view === undefined) return current
      return { ...current, views: current.views.map((entry) => entry.id === view.id ? transform(entry) : entry) }
    })
  }

  const propertyLayout = {
    properties: activeView.properties,
    hasCustom: hasCustomPropertyLayout(activeView),
    move: (key: string, delta: -1 | 1, allKeys: readonly string[]): void => {
      updateActiveProperties((view) => moveDetailViewProperty(view, allKeys, key, delta))
    },
    reorder: (
      sourceKey: string,
      targetKey: string,
      allKeys: readonly string[],
      position?: PropertyDropPosition,
    ): void => {
      updateActiveProperties((view) => reorderDetailViewProperty(view, allKeys, sourceKey, targetKey, position))
    },
    toggle: (key: string): void => {
      updateActiveProperties((view) => toggleDetailViewProperty(view, key))
    },
    reset: (): void => {
      updateActiveProperties((view) => resetDetailViewProperties(view))
    },
    openLayoutPanel: (): void => {
      setEditingId(null)
      setMenuOpen(true)
    },
  }

  return (
    <div className={css.root} data-detail-view={activeView.id} data-properties-display={propertiesDisplay.mode}>
      <div className={css.viewBar}>
        {props.viewBarLeading !== undefined ? props.viewBarLeading : (
          <>
            <div className={css.viewTabs} role="tablist" aria-label={t("detailViewsLabel")}>
          {viewsState.views.map((view) => {
            const selected = view.id === activeView.id
            if (editingId === view.id) {
              return (
                <input
                  key={view.id}
                  ref={renameRef}
                  className={css.viewNameInput}
                  value={renameDraft}
                  aria-label={t("renameViewLabel")}
                  onChange={(event) => { setRenameDraft(event.currentTarget.value) }}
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
              <div key={view.id} className={css.viewTabWrap} data-active={selected ? "true" : "false"}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  className={css.viewTab}
                  title={t("viewRenameHint")}
                  onClick={() => { switchView(view.id) }}
                  onDoubleClick={() => { startRename(view) }}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return
                    event.preventDefault()
                    const currentIndex = viewsState.views.findIndex((entry) => entry.id === view.id)
                    const delta = event.key === "ArrowRight" ? 1 : -1
                    const next = viewsState.views[(currentIndex + delta + viewsState.views.length) % viewsState.views.length]
                    if (next !== undefined) switchView(next.id)
                  }}
                >
                  {viewName(view, t)}
                </button>
                {view.builtin
                  ? null
                  : (
                    <button
                      type="button"
                      className={css.viewRemove}
                      aria-label={t("deleteView", { name: viewName(view, t) })}
                      title={t("deleteView", { name: viewName(view, t) })}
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
          </>
        )}
        <div className={css.viewRight}>
          <Popover
            open={menuOpen}
            onOpenChange={(next) => {
              setMenuOpen(next)
              if (next) setEditingId(null)
            }}
            label={t("detailDisplay")}
            width={252}
            align="end"
            trigger={(toggle) => (
              <button
                type="button"
                className={css.displayBtn}
                aria-haspopup="dialog"
                aria-expanded={menuOpen}
                onClick={toggle}
              >
                <SlidersIcon />
                {t("detailDisplay")}
              </button>
            )}
          >
            <div className={css.menu} role="dialog" aria-label={t("detailDisplay")}>
              <section className={css.menuSection}>
                <h3 className={css.menuHeading}>{t("detailDisplayBlocks")}</h3>
                <div className={css.blockList}>
                  {orderedBlocks.map((block) => {
                    const visible = !activeView.hidden.includes(block.id)
                    return (
                      <div
                        key={block.id}
                        className={css.blockRow}
                        data-visible={visible ? "true" : "false"}
                        data-detail-block-row={block.id}
                        data-dragging={dragId === block.id ? "true" : "false"}
                        data-drop-target={dropTargetId === block.id && dragId !== block.id ? "true" : "false"}
                      >
                        <button
                          type="button"
                          className={css.dragHandle}
                          aria-label={t("detailBlockReorder", { block: block.title })}
                          title={t("detailBlockReorder", { block: block.title })}
                          onPointerDown={(event) => { startDisplayDrag(event, block.id) }}
                          onKeyDown={(event) => {
                            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
                            event.preventDefault()
                            moveBlock(block.id, event.key === "ArrowUp" ? -1 : 1)
                          }}
                        >
                          <svg width="12" height="14" viewBox="0 0 12 14" aria-hidden="true" focusable="false" fill="currentColor">
                            <circle cx="3" cy="3" r="1.2" />
                            <circle cx="9" cy="3" r="1.2" />
                            <circle cx="3" cy="7" r="1.2" />
                            <circle cx="9" cy="7" r="1.2" />
                            <circle cx="3" cy="11" r="1.2" />
                            <circle cx="9" cy="11" r="1.2" />
                          </svg>
                        </button>
                        <span className={css.blockName}>{block.title}</span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={visible}
                          aria-label={t("detailBlockVisibility", { block: block.title })}
                          className={css.switch}
                          onClick={() => { toggleBlock(block.id) }}
                        >
                          <span className={css.switchThumb} aria-hidden="true" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              </section>
              <DetailWidthSetting t={t} />
              <DetailPropertiesDisplaySetting t={t} />
            </div>
          </Popover>
        </div>
      </div>
      <DetailPropertiesDisplayProvider mode={propertiesDisplay.mode}>
        <DetailPropertyLayoutProvider value={propertyLayout}>
          {visibleBlocks.length === 0
            ? <p className={css.emptyBlocks} role="status">{t("detailNoVisibleBlocks")}</p>
            : (
              <div className={css.pageBlocks}>
                {visibleBlocks.map((block) => renderBlock(
                  block,
                  block.id === "body"
                    ? undefined
                    : { collapsed: collapsedBlocks.has(block.id), toggle: () => { toggleBlockCollapsed(block.id) } },
                  t,
                ))}
              </div>
            )}
        </DetailPropertyLayoutProvider>
      </DetailPropertiesDisplayProvider>
    </div>
  )
}
