/**
 * Drag feedback helpers for detail property rows. Pointer Events own the drag
 * loop (so embedded web views work without HTML5 drag-and-drop), and the UI
 * supplies the visible process: a floating row ghost, whole-row dimming and
 * insertion line (CSS), and a FLIP slide for rows that change position after a
 * drop or keyboard move.
 *
 * @module @matter/ui-matter/client/detail/property-drag-motion
 */

/** Row top offsets captured before a reorder, keyed by property key. */
export type PropertyRowTops = ReadonlyMap<string, number>

/** Measure the current top offset of every rendered property row. */
export function capturePropertyRowTops(root: ParentNode = document): PropertyRowTops {
  const tops = new Map<string, number>()
  for (const row of root.querySelectorAll<HTMLElement>('[data-property-row="true"]')) {
    const key = row.getAttribute("data-prop")
    if (key !== null) tops.set(key, row.getBoundingClientRect().top)
  }
  return tops
}

/**
 * Slide rows from their captured positions to the committed layout. Runs in
 * the next frame, after React commits the new order; skips animation when the
 * user prefers reduced motion or the environment lacks WAAPI.
 */
export function animatePropertyRowReorder(before: PropertyRowTops): void {
  if (before.size === 0) return
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true) return
  window.requestAnimationFrame(() => {
    for (const row of document.querySelectorAll<HTMLElement>('[data-property-row="true"]')) {
      const key = row.getAttribute("data-prop")
      const previous = key === null ? undefined : before.get(key)
      if (previous === undefined) continue
      const delta = previous - row.getBoundingClientRect().top
      if (Math.abs(delta) < 0.5) continue
      if (typeof row.animate !== "function") continue
      row.animate(
        [{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }],
        { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      )
    }
  })
}

/**
 * Clone a property row label into a floating drag ghost showing the handle and
 * name as one card; the caller passes it to `dataTransfer.setDragImage` and
 * removes it after the drag ends.
 */
export function createPropertyDragGhost(label: HTMLElement): HTMLElement {
  const ghost = label.cloneNode(true) as HTMLElement
  ghost.removeAttribute("data-property-row-label")
  ghost.removeAttribute("data-property-dragging")
  ghost.removeAttribute("data-property-drop-target")
  ghost.removeAttribute("data-property-drop-position")
  ghost.setAttribute("aria-hidden", "true")
  ghost.setAttribute("data-property-drag-ghost", "")
  ghost.style.cssText = [
    "position:fixed",
    "top:-1000px",
    "left:-1000px",
    "width:auto",
    "max-width:240px",
    "height:28px",
    "box-sizing:border-box",
    "padding-right:6px",
    "opacity:1",
    "pointer-events:none",
    "background:var(--dsw-alias-bg-layer-2)",
    "border:0.5px solid var(--dsw-alias-border-l2)",
    "border-radius:var(--dsw-radius-md)",
    "box-shadow:var(--dsw-elevation-prominent)",
  ].join(";")
  const handle = ghost.querySelector<HTMLElement>("[data-property-drag-handle]")
  if (handle !== null) {
    handle.style.opacity = "1"
    handle.style.pointerEvents = "none"
  }
  const typeIcon = ghost.querySelector<HTMLElement>('[data-property-menu-trigger] > span:first-child')
  if (typeIcon !== null) typeIcon.style.opacity = "0"
  document.body.appendChild(ghost)
  return ghost
}
