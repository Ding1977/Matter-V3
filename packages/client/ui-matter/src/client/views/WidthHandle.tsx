/**
 * One edge of the detail column's drag handle. Two of these bound the centred
 * column; dragging either edge outward widens the column symmetrically, so the
 * edge tracks the pointer one to one while the column stays centred.
 *
 * Geometry and gesture follow the frame's column DragHandle (ui-layout
 * AppFrame): an 8px hit strip with `col-resize` and `touch-action: none`,
 * pointer capture, a rAF-throttled report of the pointer's travel from the
 * press, and no report for a press that never moved. The hover grip is the
 * dockkit divider's: a 1px line fading toward both ends. Keyboard semantics
 * follow the Files navigator's separator: a vertical `separator` with its
 * value range, arrows stepping and Home/End jumping; an arrow moves this edge,
 * so the same key widens from one side and narrows from the other.
 *
 * @module @matter/ui-matter/client/views/WidthHandle
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import css from "./detail.module.css"

/** One arrow-key step, in CSS pixels, as the Files navigator steps. */
export const WIDTH_STEP = 20

/** Which edge of the column this handle is. */
export type WidthHandleSide = "left" | "right"

/** Props the drag handle receives. */
export interface WidthHandleProps {
  /** Which edge this handle bounds. */
  readonly side: WidthHandleSide
  /** Narrowest width the owner accepts. */
  readonly min: number
  /** Widest width the owner accepts. */
  readonly max: number
  /** Width drawn now. */
  readonly value: number
  /** Accessible name. */
  readonly label: string
  /** Report a width; the owner clamps and stores it. */
  readonly onChange: (width: number) => void
}

/** One in-flight drag. */
interface Gesture {
  readonly pointerId: number
  /** `clientX` at the press. */
  readonly origin: number
  /** Width drawn at the press. */
  readonly start: number
  /** Latest `clientX`. */
  latest: number
  /** Whether the pointer left its origin; a still press reports nothing. */
  moved: boolean
}

/**
 * Render one edge handle.
 * @param props - side, bounds, current width, name and the change reporter.
 * @returns the separator element.
 */
export function WidthHandle(props: WidthHandleProps): ReactNode {
  const { side, min, max, value, label, onChange } = props
  const [dragging, setDragging] = useState(false)
  const element = useRef<HTMLDivElement | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const frame = useRef<number | null>(null)
  const clamp = (next: number): number => Math.min(Math.max(next, min), max)

  /** Width for a pointer position: this edge's travel outward doubles into the width. */
  const widthAt = (clientX: number, start: number, origin: number): number => {
    const outward = side === "right" ? clientX - origin : origin - clientX
    return clamp(start + 2 * outward)
  }

  const end = useCallback(() => {
    const active = gesture.current
    if (active === null) return
    gesture.current = null
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current)
      frame.current = null
    }
    if (element.current?.hasPointerCapture(active.pointerId)) element.current.releasePointerCapture(active.pointerId)
    setDragging(false)
  }, [])
  useEffect(() => end, [end])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || gesture.current !== null) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.current = { pointerId: event.pointerId, origin: event.clientX, start: value, latest: event.clientX, moved: false }
    setDragging(true)
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const active = gesture.current
    if (active === null || active.pointerId !== event.pointerId) return
    active.latest = event.clientX
    if (event.clientX !== active.origin) active.moved = true
    if (!active.moved) return
    frame.current ??= requestAnimationFrame(() => {
      frame.current = null
      const current = gesture.current
      if (current !== null) onChange(widthAt(current.latest, current.start, current.origin))
    })
  }
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const active = gesture.current
    if (active === null || active.pointerId !== event.pointerId) return
    if (active.moved || event.clientX !== active.origin) onChange(widthAt(event.clientX, active.start, active.origin))
    end()
  }
  const onPointerCancel = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (gesture.current?.pointerId === event.pointerId) end()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = side === "right" ? WIDTH_STEP : -WIDTH_STEP
    const next = event.key === "ArrowLeft" ? value - step
      : event.key === "ArrowRight" ? value + step
        : event.key === "Home" ? min
          : event.key === "End" ? max
            : undefined
    if (next === undefined) return
    event.preventDefault()
    onChange(clamp(next))
  }

  return (
    <div
      ref={element}
      className={side === "right" ? `${css.handle} ${css.handleRight}` : `${css.handle} ${css.handleLeft}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      tabIndex={0}
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
      onKeyDown={onKeyDown}
    />
  )
}
