import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { BrowserHoverElement } from '../contract.ts'
import { hoverBrowserElement } from '../preload.ts'

export interface AnnotationBlockerProps {
  readonly picking: boolean
  readonly pickOpen: boolean
  readonly lease: string | null
  readonly onPick: (x: number, y: number) => void
  readonly onDismiss: () => void
}

const HOVER_INTERVAL_MS = 55

function sameHover(a: BrowserHoverElement | null, b: BrowserHoverElement | null): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && a.tag === b.tag
}

/** Transparent full-viewport interaction blocker; owns the hover outline without re-rendering the browser chrome. */
export function AnnotationBlocker(props: AnnotationBlockerProps) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [hovered, setHovered] = useState<BrowserHoverElement | null>(null)
  const pendingRef = useRef<{ readonly lease: string; readonly x: number; readonly y: number } | null>(null)
  const inFlightRef = useRef(false)
  const seqRef = useRef(0)
  const lastAtRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      pendingRef.current = null
      seqRef.current += 1
    }
  }, [])

  useEffect(() => {
    if (!props.picking || props.pickOpen) {
      pendingRef.current = null
      seqRef.current += 1
      setHovered(null)
    }
  }, [props.picking, props.pickOpen])

  useEffect(() => {
    if (!props.pickOpen) rootRef.current?.focus({ preventScroll: true })
  }, [props.pickOpen])

  const drain = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    try {
      while (pendingRef.current !== null) {
        const wait = HOVER_INTERVAL_MS - (performance.now() - lastAtRef.current)
        if (wait > 0) await new Promise<void>(resolve => { window.setTimeout(resolve, wait) })
        const next = pendingRef.current
        if (next === null) break
        pendingRef.current = null
        lastAtRef.current = performance.now()
        const seq = ++seqRef.current
        let found: BrowserHoverElement | null = null
        try { found = await hoverBrowserElement(next.lease, next.x, next.y) } catch { found = null }
        if (!mountedRef.current || seq !== seqRef.current) continue
        setHovered(current => sameHover(current, found) ? current : found)
      }
    } finally {
      inFlightRef.current = false
    }
  }, [])

  const clearHover = useCallback((): void => {
    pendingRef.current = null
    seqRef.current += 1
    setHovered(current => current === null ? current : null)
  }, [])

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!props.picking || props.pickOpen || props.lease === null) return
    const root = rootRef.current
    if (root === null) return
    const rect = root.getBoundingClientRect()
    if (!(rect.width > 0 && rect.height > 0)) return
    const x = Math.max(0, Math.min(Math.round(rect.width - 1), Math.round(event.clientX - rect.left)))
    const y = Math.max(0, Math.min(Math.round(rect.height - 1), Math.round(event.clientY - rect.top)))
    pendingRef.current = { lease: props.lease, x, y }
    void drain()
  }

  const onClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    const root = rootRef.current
    if (root === null) return
    clearHover()
    if (props.pickOpen) {
      props.onDismiss()
      return
    }
    if (!props.picking) return
    const rect = root.getBoundingClientRect()
    if (!(rect.width > 0 && rect.height > 0)) return
    const x = Math.max(0, Math.min(Math.round(rect.width - 1), Math.round(event.clientX - rect.left)))
    const y = Math.max(0, Math.min(Math.round(rect.height - 1), Math.round(event.clientY - rect.top)))
    props.onPick(x, y)
  }

  return (
    <div
      ref={rootRef}
      className={cssRoot()}
      data-browser-annotation-blocker=""
      data-picking={props.picking && !props.pickOpen ? 'true' : undefined}
      tabIndex={-1}
      onPointerMove={onPointerMove}
      onPointerLeave={clearHover}
      onClick={onClick}
      onContextMenu={event => { event.preventDefault() }}
    >
      {hovered !== null && !props.pickOpen && props.picking && (
        <div
          className={cssHoverBox()}
          data-browser-annotation-hover=""
          aria-hidden="true"
          style={{ left: hovered.x, top: hovered.y, width: hovered.width, height: hovered.height }}
        />
      )}
    </div>
  )
}

let css: Record<string, string | undefined> = {}
export function bindAnnotationBlockerCss(module: Record<string, string | undefined>): void { css = module }
const cssRoot = () => css.annotationBlocker ?? ''
const cssHoverBox = () => css.annotationHoverBox ?? ''
