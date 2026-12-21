/**
 * Property row label and its two-layer management control.
 *
 * The drag handle reorders rows (drag onto another row, or ArrowUp/ArrowDown
 * while focused); the label (type glyph + name) opens a first-layer menu
 * anchored to the row; 「编辑属性」 and 「属性是否可见」 open the second-layer
 * cascade panel on the right (stacked below when the viewport has no side
 * room). The active detail view owns property order and visibility; no rename,
 * type change, duplicate or delete actions exist for fixed business fields.
 *
 * @module @matter/ui-matter/client/detail/property-menu
 */

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react"
import { createPortal } from "react-dom"
import { Switch } from "@deepseek-ai/dsh-client-ui-primitives/client"
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  GripVertical,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from "lucide-react"
import { ISSUE_PROPERTY_TYPES } from "@matter/vocab"
import type { CreateIssuePropertyRequest, IssuePropertyType, UpdateIssuePropertyRequest } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { SelectMenu } from "../components/SelectMenu.tsx"
import { SlidersIcon } from "../views/icons.tsx"
import { PropertyIcon } from "../components/PropertyIcon.tsx"
import { IconPickerButton } from "../components/IconPicker.tsx"
import { visiblePropertyKeys, type PropertyDropPosition } from "./layout.ts"
import {
  animatePropertyRowReorder,
  capturePropertyRowTops,
  createPropertyDragGhost,
} from "./property-drag-motion.ts"
import { PropertyTypeIcon, propertyTypeLabel, type PropertyInfo } from "./property-info.tsx"
import { useDetailPropertyLayout, type DetailPropertyLayoutValue } from "./property-layout.tsx"
import editorCss from "./property-editor.module.css"
import css from "./property-menu.module.css"

/** Props of one property row label with menu management. */
export interface PropertyRowMenuProps {
  /** Metadata and options for this row's field. */
  readonly info: PropertyInfo
  /** All fields of the properties block in registration order. */
  readonly infos: readonly PropertyInfo[]
  /** Dictionary lookup. */
  readonly t: Translate
  /** Create a workspace custom property; enables the 新建属性 menu item. */
  readonly onCreateProperty?: (request: CreateIssuePropertyRequest) => Promise<void>
  /** Update this custom property's type and options; enables editing on custom rows. */
  readonly onUpdateProperty?: (request: UpdateIssuePropertyRequest) => Promise<void>
  /** Delete this custom property; enables the 删除属性 menu item on custom rows. */
  readonly onDeleteProperty?: () => Promise<void>
}

type CascadeSection = "edit" | "visibility" | "create" | "delete"

/** Readable failure message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface CascadePanelGeometry {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly side: "right" | "left" | "below"
}

interface MenuGeometry {
  readonly menu: { readonly left: number; readonly top: number }
  readonly panel?: CascadePanelGeometry
}

const MENU_WIDTH = 204
const EDIT_PANEL_WIDTH = 288
const VISIBILITY_PANEL_WIDTH = 252
const VIEWPORT_MARGIN = 8
const CASCADE_GAP = 8
const ESTIMATED_MENU_HEIGHT = 236

/** Clamp a coordinate to the viewport margin range. */
function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

interface ActivePropertyDrag {
  readonly pointerId: number
  readonly startX: number
  readonly startY: number
  active: boolean
  ghost: HTMLElement | null
  targetKey: string | null
  position: PropertyDropPosition | null
  cleanup: () => void
}

/** Remove insertion-line markers from every rendered property row. */
function clearPropertyDropMarkers(): void {
  for (const row of document.querySelectorAll<HTMLElement>("[data-property-row-label]")) {
    row.removeAttribute("data-property-drop-target")
    row.removeAttribute("data-property-drop-position")
  }
}

/** Resolve the drop target row and half under one pointer Y coordinate. */
function propertyDropTargetAt(
  clientY: number,
  sourceKey: string,
  allKeys: readonly string[],
): { readonly key: string; readonly position: PropertyDropPosition } | null {
  let best: { readonly key: string; readonly position: PropertyDropPosition; readonly distance: number } | null = null
  for (const row of document.querySelectorAll<HTMLElement>("[data-property-row-label]")) {
    const key = row.getAttribute("data-property-row-label")
    if (key === null || key === sourceKey || !allKeys.includes(key)) continue
    const rect = row.getBoundingClientRect()
    if (rect.height <= 0) continue
    const mid = rect.top + rect.height / 2
    if (clientY >= rect.top && clientY <= rect.bottom) {
      return { key, position: clientY < mid ? "before" : "after" }
    }
    const distance = Math.abs(clientY - mid)
    if (distance <= rect.height / 2 + 6 && (best === null || distance < best.distance)) {
      best = { key, position: clientY < mid ? "before" : "after", distance }
    }
  }
  return best === null ? null : { key: best.key, position: best.position }
}

/**
 * Property row label. Without a detail display controller it renders a plain
 * non-interactive label so standalone properties blocks stay read-only chrome.
 * @param props - row metadata, all field metadata and dictionary.
 * @returns label element.
 */
export function PropertyRowMenu(props: PropertyRowMenuProps): ReactNode {
  const layout = useDetailPropertyLayout()
  if (layout === null) return <StaticPropertyLabel info={props.info} />
  return <PropertyMenu {...props} layout={layout} />
}

/** Static type-glyph + name label used outside the detail display controller. */
function StaticPropertyLabel(props: { readonly info: PropertyInfo }): ReactNode {
  const { info } = props
  return (
    <span className={css.staticLabel}>
      <span className={css.staticIcon} aria-hidden="true"><PropertyIcon propertyKey={info.key} kind={info.kind} /></span>
      <span className={css.staticName}>{info.name}</span>
    </span>
  )
}

/** Interactive row label with menu trigger, cascade menu and panels. */
function PropertyMenu(props: PropertyRowMenuProps & {
  readonly layout: DetailPropertyLayoutValue
}): ReactNode {
  const { info, infos, t, layout, onCreateProperty, onUpdateProperty, onDeleteProperty } = props
  const allKeys = infos.map((entry) => entry.key)
  const visibleKeys = visiblePropertyKeys(allKeys, layout.properties)
  const hiddenKeys = new Set(layout.properties?.hidden ?? [])
  const visibleIndex = visibleKeys.indexOf(info.key)
  const canMoveUp = visibleIndex > 0
  const canMoveDown = visibleIndex >= 0 && visibleIndex < visibleKeys.length - 1

  const [open, setOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [section, setSection] = useState<CascadeSection | null>(null)
  const [panelFocusTick, setPanelFocusTick] = useState(0)
  const [geometry, setGeometry] = useState<MenuGeometry | null>(null)
  const labelRef = useRef<HTMLSpanElement>(null)
  const pointerDragRef = useRef<ActivePropertyDrag | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const editItemRef = useRef<HTMLButtonElement>(null)
  const visibilityItemRef = useRef<HTMLButtonElement>(null)
  const createItemRef = useRef<HTMLButtonElement>(null)
  const deleteItemRef = useRef<HTMLButtonElement>(null)
  const itemRefOf = (key: CascadeSection): RefObject<HTMLButtonElement | null> => {
    switch (key) {
      case "edit": return editItemRef
      case "visibility": return visibilityItemRef
      case "create": return createItemRef
      case "delete": return deleteItemRef
    }
  }
  const focusPanelRequest = useRef(false)
  const restoreFocusRef = useRef<CascadeSection | null>(null)
  const menuId = useId()

  const close = (restoreFocus: boolean): void => {
    focusPanelRequest.current = false
    restoreFocusRef.current = null
    setSection(null)
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }

  const showSection = (next: CascadeSection, focusPanel: boolean): void => {
    focusPanelRequest.current = focusPanel
    setSection(next)
    if (focusPanel) setPanelFocusTick((value) => value + 1)
  }

  const hideSection = (from: CascadeSection): void => {
    restoreFocusRef.current = from
    focusPanelRequest.current = false
    setSection(null)
  }

  useLayoutEffect(() => {
    if (!open) {
      setGeometry(null)
      return
    }
    const update = (): void => {
      const trigger = triggerRef.current
      if (trigger === null) return
      const rect = trigger.getBoundingClientRect()
      const viewportWidth = window.innerWidth
      const viewportHeight = window.innerHeight
      const measured = menuRef.current?.getBoundingClientRect()
      const menuHeight = measured !== undefined && measured.height > 0 ? measured.height : ESTIMATED_MENU_HEIGHT
      const left = clamp(rect.left, VIEWPORT_MARGIN, viewportWidth - MENU_WIDTH - VIEWPORT_MARGIN)
      const spaceBelow = viewportHeight - rect.bottom - 4 - VIEWPORT_MARGIN
      const spaceAbove = rect.top - 4 - VIEWPORT_MARGIN
      const openBelow = spaceBelow >= menuHeight || spaceBelow >= spaceAbove
      const top = openBelow
        ? Math.max(VIEWPORT_MARGIN, Math.min(rect.bottom + 4, viewportHeight - menuHeight - VIEWPORT_MARGIN))
        : Math.max(VIEWPORT_MARGIN, rect.top - 4 - menuHeight)
      let panel: CascadePanelGeometry | undefined
      if (section !== null) {
        const width = Math.min(
          section === "edit" || section === "create" || section === "delete"
            ? EDIT_PANEL_WIDTH
            : VISIBILITY_PANEL_WIDTH,
          viewportWidth - VIEWPORT_MARGIN * 2,
        )
        const rightSpace = viewportWidth - (left + MENU_WIDTH) - CASCADE_GAP - VIEWPORT_MARGIN
        const leftSpace = left - CASCADE_GAP - VIEWPORT_MARGIN
        const panelTop = Math.max(VIEWPORT_MARGIN, Math.min(top, viewportHeight - 140))
        if (rightSpace >= width) {
          panel = { left: left + MENU_WIDTH + CASCADE_GAP, top: panelTop, width, side: "right" }
        } else if (leftSpace >= width) {
          panel = { left: left - CASCADE_GAP - width, top: panelTop, width, side: "left" }
        } else {
          panel = {
            left: VIEWPORT_MARGIN,
            top: Math.max(VIEWPORT_MARGIN, Math.min(top + menuHeight + 6, viewportHeight - 140)),
            width: viewportWidth - VIEWPORT_MARGIN * 2,
            side: "below",
          }
        }
      }
      setGeometry(panel === undefined ? { menu: { left, top } } : { menu: { left, top }, panel })
    }
    update()
    const timer = window.setTimeout(update, 0)
    window.addEventListener("resize", update)
    window.addEventListener("scroll", update, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener("resize", update)
      window.removeEventListener("scroll", update, true)
    }
  }, [open, section])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (triggerRef.current?.contains(target) === true) return
      if (menuRef.current?.contains(target) === true) return
      if (panelRef.current?.contains(target) === true) return
      // Nested pickers rendered through a body portal (for example the
      // property-type SelectMenu) belong to the open cascade panel.
      if (target instanceof Element) {
        if (target.closest('[data-property-icon-picker]') !== null) return
        const nestedMenu = target.closest('[role="menu"]')
        if (nestedMenu !== null && nestedMenu.hasAttribute("data-property-menu") === false) return
      }
      close(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return
      if (document.querySelector('[data-property-icon-picker]') !== null) return
      event.preventDefault()
      event.stopPropagation()
      if (section !== null) {
        restoreFocusRef.current = section
        focusPanelRequest.current = false
        setSection(null)
        return
      }
      close(true)
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open, section])

  useEffect(() => {
    if (!open || geometry === null) return
    const menu = menuRef.current
    if (menu === null) return
    if (menu.contains(document.activeElement)) return
    if (panelRef.current?.contains(document.activeElement) === true) return
    menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true })
  }, [open, geometry])

  useEffect(() => {
    if (!open || section === null || !focusPanelRequest.current) return
    focusPanelRequest.current = false
    const panel = panelRef.current
    if (panel === null) return
    const target = panel.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]')
    ;(target ?? panel).focus({ preventScroll: true })
  }, [open, section, panelFocusTick])

  useEffect(() => {
    if (!open || section !== null) return
    const target = restoreFocusRef.current
    if (target === null) return
    restoreFocusRef.current = null
    itemRefOf(target).current?.focus({ preventScroll: true })
  }, [open, section, geometry])

  useEffect(() => {
    return () => {
      const drag = pointerDragRef.current
      if (drag === null) return
      pointerDragRef.current = null
      drag.cleanup()
      drag.ghost?.remove()
      clearPropertyDropMarkers()
      document.body.style.removeProperty("user-select")
    }
  }, [])

  const moveProperty = (delta: -1 | 1): void => {
    const before = capturePropertyRowTops()
    layout.move(info.key, delta, allKeys)
    animatePropertyRowReorder(before)
  }

  const finishPropertyDrag = (drag: ActivePropertyDrag, commit: boolean): void => {
    if (pointerDragRef.current !== drag) return
    pointerDragRef.current = null
    drag.cleanup()
    drag.ghost?.remove()
    clearPropertyDropMarkers()
    document.body.style.removeProperty("user-select")
    setDragging(false)
    const targetKey = drag.targetKey
    const position = drag.position
    if (commit && drag.active && targetKey !== null && targetKey !== info.key && allKeys.includes(info.key)) {
      const before = capturePropertyRowTops()
      layout.reorder(info.key, targetKey, allKeys, position ?? undefined)
      animatePropertyRowReorder(before)
      close(false)
    }
  }

  const startPropertyDrag = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0 || pointerDragRef.current !== null) return
    event.preventDefault()
    event.stopPropagation()
    const pointerId = event.pointerId
    const startX = event.clientX
    const startY = event.clientY
    const drag: ActivePropertyDrag = {
      pointerId,
      startX,
      startY,
      active: false,
      ghost: null,
      targetKey: null,
      position: null,
      cleanup: () => undefined,
    }
    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== pointerId) return
      if (!drag.active) {
        if (Math.hypot(move.clientX - startX, move.clientY - startY) < 5) return
        drag.active = true
        setDragging(true)
        if (open) close(false)
        document.body.style.userSelect = "none"
        const labelElement = labelRef.current
        if (labelElement !== null) {
          drag.ghost = createPropertyDragGhost(labelElement)
          drag.ghost.style.left = `${String(move.clientX + 12)}px`
          drag.ghost.style.top = `${String(move.clientY - 14)}px`
        }
      }
      move.preventDefault()
      if (drag.ghost !== null) {
        drag.ghost.style.left = `${String(move.clientX + 12)}px`
        drag.ghost.style.top = `${String(move.clientY - 14)}px`
      }
      const next = propertyDropTargetAt(move.clientY, info.key, allKeys)
      if (next?.key !== drag.targetKey || next?.position !== drag.position) {
        clearPropertyDropMarkers()
        drag.targetKey = next?.key ?? null
        drag.position = next?.position ?? null
        if (next !== null) {
          for (const row of document.querySelectorAll<HTMLElement>("[data-property-row-label]")) {
            if (row.getAttribute("data-property-row-label") !== next.key) continue
            row.setAttribute("data-property-drop-target", "true")
            row.setAttribute("data-property-drop-position", next.position)
            break
          }
        }
      }
    }
    const onUp = (up: PointerEvent): void => {
      if (up.pointerId !== pointerId) return
      const moved = drag.active
      if (moved) up.preventDefault()
      finishPropertyDrag(drag, moved)
    }
    const onCancel = (cancel: PointerEvent): void => {
      if (cancel.pointerId !== pointerId) return
      finishPropertyDrag(drag, false)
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

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])
      if (items.length === 0) return
      event.preventDefault()
      const current = items.findIndex((item) => item === document.activeElement)
      const step = event.key === "ArrowDown" ? 1 : -1
      const start = current < 0 ? (step > 0 ? -1 : 0) : current
      items[(start + step + items.length) % items.length]?.focus({ preventScroll: true })
      return
    }
    if (event.key !== "ArrowRight") return
    const active = document.activeElement
    if (active === editItemRef.current) {
      event.preventDefault()
      showSection("edit", true)
    } else if (active === visibilityItemRef.current) {
      event.preventDefault()
      showSection("visibility", true)
    }
  }

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "ArrowLeft") return
    event.preventDefault()
    const current = section
    if (current === null) return
    restoreFocusRef.current = current
    focusPanelRequest.current = false
    setSection(null)
  }

  const label = t("propertyActions", { field: info.name })
  const panelTitle = section === "edit"
    ? info.name
    : section === "visibility"
      ? t("propertyVisibility")
      : section === "create"
        ? t("propertyCreate")
        : t("propertyDelete")
  const toggleMenu = (): void => {
    if (open) close(false)
    else {
      setSection(null)
      setOpen(true)
    }
  }
  return (
    <>
      <span
        ref={labelRef}
        className={css.labelRoot}
        data-property-row-label={info.key}
        data-property-dragging={dragging ? "true" : undefined}
      >
        <button
          type="button"
          className={css.handleButton}
          data-property-drag-handle={info.key}
          aria-label={t("propertyDragHandle", { field: info.name })}
          title={t("propertyDragHandle", { field: info.name })}
          onPointerDown={startPropertyDrag}
          onKeyDown={(event) => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
            event.preventDefault()
            moveProperty(event.key === "ArrowUp" ? -1 : 1)
          }}
        >
          <GripVertical size={12} strokeWidth={1.5} aria-hidden="true" />
        </button>
        <button
          ref={triggerRef}
          type="button"
          className={css.trigger}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          data-property-menu-trigger={info.key}
          onClick={toggleMenu}
        >
          <span className={css.typeIcon} aria-hidden="true"><PropertyIcon propertyKey={info.key} kind={info.kind} /></span>
          <span className={css.triggerName}>{info.name}</span>
        </button>
      </span>
      {open && geometry !== null
        ? createPortal(
          <>
            <div
              ref={menuRef}
              id={menuId}
              role="menu"
              aria-label={label}
              className={css.menu}
              data-property-menu={info.key}
              style={{ left: geometry.menu.left, top: geometry.menu.top, width: MENU_WIDTH }}
              onKeyDown={onMenuKeyDown}
            >
              <button
                ref={editItemRef}
                type="button"
                role="menuitem"
                className={css.item}
                aria-haspopup="dialog"
                aria-expanded={section === "edit"}
                data-property-item="edit"
                onMouseEnter={() => { if (section !== "edit") showSection("edit", false) }}
                onClick={() => { showSection("edit", true) }}
              >
                <span className={css.itemIcon} aria-hidden="true"><SlidersHorizontal size={14} strokeWidth={1.5} /></span>
                <span className={css.itemLabel}>{t("propertyEdit")}</span>
                <ChevronRight size={13} strokeWidth={1.5} className={css.chevron} aria-hidden="true" />
              </button>
              <button
                ref={visibilityItemRef}
                type="button"
                role="menuitem"
                className={css.item}
                aria-haspopup="dialog"
                aria-expanded={section === "visibility"}
                data-property-item="visibility"
                onMouseEnter={() => { if (section !== "visibility") showSection("visibility", false) }}
                onClick={() => { showSection("visibility", true) }}
              >
                <span className={css.itemIcon} aria-hidden="true"><Eye size={14} strokeWidth={1.5} /></span>
                <span className={css.itemLabel}>{t("propertyVisibility")}</span>
                <ChevronRight size={13} strokeWidth={1.5} className={css.chevron} aria-hidden="true" />
              </button>
              {onCreateProperty === undefined
                ? null
                : (
                  <button
                    ref={createItemRef}
                    type="button"
                    role="menuitem"
                    className={css.item}
                    aria-haspopup="dialog"
                    aria-expanded={section === "create"}
                    data-property-item="create"
                    onMouseEnter={() => { if (section !== "create") showSection("create", false) }}
                    onClick={() => { showSection("create", true) }}
                  >
                    <span className={css.itemIcon} aria-hidden="true"><Plus size={14} strokeWidth={1.5} /></span>
                    <span className={css.itemLabel}>{t("propertyCreate")}</span>
                    <ChevronRight size={13} strokeWidth={1.5} className={css.chevron} aria-hidden="true" />
                  </button>
                )}
              <div role="separator" className={css.divider} />
              <button
                type="button"
                role="menuitem"
                className={css.item}
                disabled={!canMoveUp}
                data-property-item="move-up"
                onClick={() => {
                  moveProperty(-1)
                  close(true)
                }}
              >
                <span className={css.itemIcon} aria-hidden="true"><ArrowUp size={14} strokeWidth={1.5} /></span>
                <span className={css.itemLabel}>{t("propertyMoveUp")}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className={css.item}
                disabled={!canMoveDown}
                data-property-item="move-down"
                onClick={() => {
                  moveProperty(1)
                  close(true)
                }}
              >
                <span className={css.itemIcon} aria-hidden="true"><ArrowDown size={14} strokeWidth={1.5} /></span>
                <span className={css.itemLabel}>{t("propertyMoveDown")}</span>
              </button>
              {layout.hasCustom
                ? (
                  <button
                    type="button"
                    role="menuitem"
                    className={css.item}
                    data-property-item="reset"
                    onClick={() => {
                      layout.reset()
                      close(true)
                    }}
                  >
                    <span className={css.itemIcon} aria-hidden="true"><RotateCcw size={14} strokeWidth={1.5} /></span>
                    <span className={css.itemLabel}>{t("propertyResetLayout")}</span>
                  </button>
                )
                : null}
              {onDeleteProperty === undefined
                ? null
                : (
                  <>
                    <div role="separator" className={css.divider} />
                    <button
                      ref={deleteItemRef}
                      type="button"
                      role="menuitem"
                      className={`${css.item} ${css.itemDanger}`}
                      aria-haspopup="dialog"
                      aria-expanded={section === "delete"}
                      data-property-item="delete"
                      onMouseEnter={() => { if (section !== "delete") showSection("delete", false) }}
                      onClick={() => { showSection("delete", true) }}
                    >
                      <span className={css.itemIcon} aria-hidden="true"><Trash2 size={14} strokeWidth={1.5} /></span>
                      <span className={css.itemLabel}>{t("propertyDelete")}</span>
                      <ChevronRight size={13} strokeWidth={1.5} className={css.chevron} aria-hidden="true" />
                    </button>
                  </>
                )}
              <div role="separator" className={css.divider} />
              <button
                type="button"
                role="menuitem"
                className={css.item}
                data-property-item="custom-layout"
                onClick={() => {
                  close(false)
                  layout.openLayoutPanel()
                }}
              >
                <span className={css.itemIcon} aria-hidden="true"><SlidersIcon /></span>
                <span className={css.itemLabel}>{t("propertyCustomLayout")}</span>
              </button>
            </div>
            {section !== null && geometry.panel !== undefined
              ? (
                <div
                  ref={panelRef}
                  role="dialog"
                  aria-label={panelTitle}
                  tabIndex={-1}
                  className={css.panel}
                  data-property-cascade={section}
                  data-cascade-side={geometry.panel.side}
                  style={{ left: geometry.panel.left, top: geometry.panel.top, width: geometry.panel.width }}
                  onKeyDown={onPanelKeyDown}
                >
                  {section === "edit"
                    ? (
                      <EditPropertyPanel
                        info={info}
                        t={t}
                        onCancel={() => { hideSection("edit") }}
                        {...(onUpdateProperty === undefined
                          ? {}
                          : {
                            onUpdateProperty: async (request) => {
                              await onUpdateProperty(request)
                              close(false)
                            },
                          })}
                      />
                    )
                    : section === "visibility"
                      ? (
                        <VisibilityPanel
                          infos={infos}
                          hiddenKeys={hiddenKeys}
                          layout={layout}
                          t={t}
                        />
                      )
                      : section === "create" && onCreateProperty !== undefined
                        ? (
                          <CreatePropertyPanel
                            t={t}
                            onCancel={() => { hideSection("create") }}
                            onSubmit={async (request) => {
                              await onCreateProperty(request)
                              close(false)
                            }}
                          />
                        )
                        : section === "delete" && onDeleteProperty !== undefined
                          ? (
                            <DeletePropertyPanel
                              name={info.name}
                              t={t}
                              onCancel={() => { hideSection("delete") }}
                              onConfirm={async () => {
                                await onDeleteProperty()
                                close(false)
                              }}
                            />
                          )
                          : null}
                </div>
              )
              : null}
          </>,
          document.body,
        )
        : null}
    </>
  )
}

/** Second-layer field definition panel; custom properties can edit type and options. */
function EditPropertyPanel(props: {
  readonly info: PropertyInfo
  readonly t: Translate
  readonly onCancel?: () => void
  readonly onUpdateProperty?: (request: UpdateIssuePropertyRequest) => Promise<void>
}): ReactNode {
  const { info, t, onCancel, onUpdateProperty } = props
  const editable = info.custom === true && onUpdateProperty !== undefined
  const [draftType, setDraftType] = useState<IssuePropertyType>(info.kind === "status" ? "select" : info.kind)
  const [draftOptions, setDraftOptions] = useState((info.options ?? []).map((option) => option.label).join(", "))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setDraftType(info.kind === "status" ? "select" : info.kind)
    setDraftOptions((info.options ?? []).map((option) => option.label).join(", "))
    setBusy(false)
    setError(null)
  }, [info.key])
  const options = info.options ?? []
  if (!editable || onUpdateProperty === undefined) {
    return (
      <>
        <div className={css.panelHead}>
          <IconPickerButton propertyKey={info.key} kind={info.kind} t={t} />
          <span className={css.panelTitle}>{info.name}</span>
        </div>
        <div className={css.metaRow} data-property-type-row="">
          <span className={css.metaLabel}>{t("propertyType")}</span>
          <span className={css.metaValue}>
            <span className={css.metaIcon} aria-hidden="true"><PropertyTypeIcon kind={info.kind} /></span>
            {propertyTypeLabel(info.kind, t)}
          </span>
        </div>
        <section className={css.section}>
          <h3 className={css.sectionTitle}>{t("propertyOptions")}</h3>
          {options.length === 0
            ? <p className={css.note} data-property-no-options="">{t("propertyNoOptions")}</p>
            : (
              <ul className={css.optionList}>
                {options.map((option) => (
                  <li key={option.id} className={css.optionRow} data-property-option={option.id}>
                    {option.icon === undefined ? null : <span className={css.optionIcon} aria-hidden="true">{option.icon}</span>}
                    <span className={css.optionLabel}>{option.label}</span>
                  </li>
                ))}
              </ul>
            )}
        </section>
        <p className={css.fixedNote}>{info.custom === true ? t("propertyCustomNote") : t("propertyTypeFixed")}</p>
      </>
    )
  }
  const needsOptions = draftType === "select" || draftType === "multi"
  const submit = (): void => {
    if (busy) return
    const nextOptions = [...new Set(draftOptions.split(/[,，\n]/u).map((part) => part.trim()).filter((part) => part !== ""))]
    if (needsOptions && nextOptions.length === 0) {
      setError(t("propertyOptionsRequired"))
      return
    }
    setBusy(true)
    setError(null)
    onUpdateProperty({
      propertyId: info.key,
      type: draftType,
      ...(needsOptions ? { options: nextOptions } : {}),
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(messageOf(caught))
    })
  }
  return (
    <form
      className={css.createForm}
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <div className={css.panelHead}>
        <IconPickerButton propertyKey={info.key} kind={draftType} t={t} />
        <span className={css.panelTitle}>{info.name}</span>
      </div>
      <div className={css.metaRow} data-property-type-row="">
        <span className={css.metaLabel}>{t("propertyType")}</span>
        <SelectMenu
          label={t("propertyType")}
          triggerLabel={t("propertyType")}
          value={draftType}
          options={(ISSUE_PROPERTY_TYPES as readonly IssuePropertyType[]).map((candidate) => ({
            value: candidate,
            label: propertyTypeLabel(candidate, t),
            icon: <PropertyTypeIcon kind={candidate} />,
          }))}
          onChange={(value) => {
            setDraftType(value as IssuePropertyType)
            setError(null)
          }}
          trigger={(
            <span className={css.typeTriggerContent}>
              <span className={css.metaIcon} aria-hidden="true"><PropertyTypeIcon kind={draftType} /></span>
              <span>{propertyTypeLabel(draftType, t)}</span>
              <ChevronDown size={12} strokeWidth={1.5} aria-hidden="true" />
            </span>
          )}
          triggerClassName={css.typeTrigger}
          listClassName={css.typeMenu}
        />
      </div>
      <section className={css.section}>
        <h3 className={css.sectionTitle}>{t("propertyOptions")}</h3>
        {needsOptions
          ? (
            <input
              className={editorCss.input}
              value={draftOptions}
              placeholder={t("propertyCreateOptionsPlaceholder")}
              aria-label={t("propertyOptions")}
              data-property-edit-options=""
              disabled={busy}
              onChange={(event) => { setDraftOptions(event.currentTarget.value); setError(null) }}
            />
          )
          : <p className={css.note} data-property-no-options="">{t("propertyNoOptions")}</p>}
      </section>
      <p className={css.note}>{t("propertyEditHint")}</p>
      {error === null ? null : <p className={css.formError} role="alert">{t("propertyUpdateFailed")}: {error}</p>}
      <div className={css.formActions}>
        <button type="button" className={editorCss.secondaryBtn} disabled={busy} onClick={onCancel}>
          {t("cancel")}
        </button>
        <button type="submit" className={editorCss.primaryBtn} disabled={busy} data-property-update-submit="">
          {busy ? t("saving") : t("save")}
        </button>
      </div>
      <p className={css.fixedNote}>{t("propertyCustomNote")}</p>
    </form>
  )
}

/** Second-layer visibility panel listing every field in the properties block. */
function VisibilityPanel(props: {
  readonly infos: readonly PropertyInfo[]
  readonly hiddenKeys: ReadonlySet<string>
  readonly layout: DetailPropertyLayoutValue
  readonly t: Translate
}): ReactNode {
  const { infos, hiddenKeys, layout, t } = props
  return (
    <>
      <div className={css.panelHead}>
        <span className={css.panelIcon} aria-hidden="true"><Eye size={14} strokeWidth={1.5} /></span>
        <span className={css.panelTitle}>{t("propertyVisibility")}</span>
      </div>
      <div className={css.visibilityList}>
        {infos.map((entry) => {
          const visible = !hiddenKeys.has(entry.key)
          return (
            <div key={entry.key} className={css.visibilityRow} data-property-visibility={entry.key}>
              <span className={css.visibilityName}>
                <span className={css.metaIcon} aria-hidden="true"><PropertyIcon propertyKey={entry.key} kind={entry.kind} /></span>
                <span className={css.visibilityLabel}>{entry.name}</span>
              </span>
              <Switch
                checked={visible}
                label={t("propertyVisibilitySwitch", { field: entry.name })}
                onChange={() => { layout.toggle(entry.key) }}
              />
            </div>
          )
        })}
      </div>
      <p className={css.fixedNote}>{t("propertyVisibilityHint")}</p>
    </>
  )
}

/** Second-layer form creating one workspace custom property. */
function CreatePropertyPanel(props: {
  readonly t: Translate
  readonly onCancel: () => void
  readonly onSubmit: (request: CreateIssuePropertyRequest) => Promise<void>
}): ReactNode {
  const { t, onCancel, onSubmit } = props
  const [name, setName] = useState("")
  const [type, setType] = useState<IssuePropertyType>("text")
  const [optionsText, setOptionsText] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const needsOptions = type === "select" || type === "multi"
  const submit = (): void => {
    if (busy) return
    const trimmed = name.trim()
    if (trimmed === "") return
    const options = [...new Set(optionsText.split(/[,，\n]/u).map((part) => part.trim()).filter((part) => part !== ""))]
    if (needsOptions && options.length === 0) {
      setError(t("propertyOptionsRequired"))
      return
    }
    setBusy(true)
    setError(null)
    onSubmit({
      name: trimmed,
      type,
      ...(needsOptions ? { options } : {}),
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(messageOf(caught))
    })
  }
  return (
    <form
      className={css.createForm}
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <div className={css.createHead}>
        <span className={css.panelIcon} aria-hidden="true"><PropertyTypeIcon kind={type} /></span>
        <input
          className={editorCss.input}
          value={name}
          placeholder={t("propertyCreateName")}
          aria-label={t("propertyCreateName")}
          data-property-create-name=""
          disabled={busy}
          autoFocus
          onChange={(event) => { setName(event.currentTarget.value); setError(null) }}
        />
      </div>
      <section className={css.section}>
        <h3 className={css.sectionTitle}>{t("propertyCreateType")}</h3>
        <div className={css.typeList} role="radiogroup" aria-label={t("propertyCreateType")}>
          {(ISSUE_PROPERTY_TYPES as readonly IssuePropertyType[]).map((candidate) => {
            const selected = candidate === type
            return (
              <button
                key={candidate}
                type="button"
                role="radio"
                aria-checked={selected}
                className={selected ? `${css.typeOption} ${css.typeOptionSelected}` : css.typeOption}
                data-property-create-type={candidate}
                disabled={busy}
                onClick={() => { setType(candidate); setError(null) }}
              >
                <span className={css.optionIcon} aria-hidden="true"><PropertyTypeIcon kind={candidate} /></span>
                <span className={css.typeOptionLabel}>{propertyTypeLabel(candidate, t)}</span>
                {selected ? <Check size={14} strokeWidth={1.8} className={css.typeCheck} aria-hidden="true" /> : null}
              </button>
            )
          })}
        </div>
      </section>
      {needsOptions
        ? (
          <section className={css.section}>
            <h3 className={css.sectionTitle}>{t("propertyCreateOptions")}</h3>
            <input
              className={editorCss.input}
              value={optionsText}
              placeholder={t("propertyCreateOptionsPlaceholder")}
              aria-label={t("propertyCreateOptions")}
              data-property-create-options=""
              disabled={busy}
              onChange={(event) => { setOptionsText(event.currentTarget.value); setError(null) }}
            />
          </section>
        )
        : null}
      {error === null ? null : <p className={css.formError} role="alert">{t("propertyCreateFailed")}: {error}</p>}
      <div className={css.formActions}>
        <button type="button" className={editorCss.secondaryBtn} disabled={busy} onClick={onCancel}>
          {t("cancel")}
        </button>
        <button type="submit" className={editorCss.primaryBtn} disabled={busy || name.trim() === ""} data-property-create-submit="">
          {busy ? t("propertyCreating") : t("propertyCreateSubmit")}
        </button>
      </div>
    </form>
  )
}

/** Second-layer confirmation for deleting one custom property. */
function DeletePropertyPanel(props: {
  readonly name: string
  readonly t: Translate
  readonly onCancel: () => void
  readonly onConfirm: () => Promise<void>
}): ReactNode {
  const { name, t, onCancel, onConfirm } = props
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const confirm = (): void => {
    if (busy) return
    setBusy(true)
    setError(null)
    onConfirm().catch((caught: unknown) => {
      setBusy(false)
      setError(messageOf(caught))
    })
  }
  return (
    <div className={css.deletePanel}>
      <p className={css.deleteHint}>{t("propertyDeleteHint", { name })}</p>
      {error === null ? null : <p className={css.formError} role="alert">{t("propertyDeleteFailed")}: {error}</p>}
      <div className={css.formActions}>
        <button type="button" className={editorCss.secondaryBtn} disabled={busy} onClick={onCancel}>
          {t("cancel")}
        </button>
        <button type="button" className={css.dangerBtn} disabled={busy} onClick={confirm} data-property-delete-confirm="">
          {busy ? t("propertyDeleting") : t("propertyDeleteConfirm")}
        </button>
      </div>
    </div>
  )
}
