import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { AnnotationDrawing, AnnotationDrawingTool } from '../models/annotations.ts'

export interface AnnotationDrawOverlayProps {
  readonly tool: AnnotationDrawingTool
  readonly drawings: readonly AnnotationDrawing[]
  readonly onAdd: (drawing: AnnotationDrawing) => void
}

type Point = { readonly x: number; readonly y: number }

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function normRect(start: Point, end: Point): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  }
}

function drawColor(): string {
  return 'var(--dsw-alias-state-error-primary)'
}

function DrawingShape({ drawing, draft = false }: { readonly drawing: AnnotationDrawing; readonly draft?: boolean }) {
  const common = { fill: 'none', stroke: drawing.color, strokeWidth: 1.6, vectorEffect: 'non-scaling-stroke' as const, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, opacity: draft ? 0.75 : 1 }
  if (drawing.tool === 'rect') {
    return <rect x={drawing.x} y={drawing.y} width={drawing.width} height={drawing.height} {...common} />
  }
  if (drawing.tool === 'arrow') {
    const dx = drawing.x2 - drawing.x1
    const dy = drawing.y2 - drawing.y1
    const length = Math.hypot(dx, dy)
    const head = 0.022
    const ux = length > 0 ? dx / length : 1
    const uy = length > 0 ? dy / length : 0
    const left = { x: drawing.x2 - ux * head - uy * head * 0.55, y: drawing.y2 - uy * head + ux * head * 0.55 }
    const right = { x: drawing.x2 - ux * head + uy * head * 0.55, y: drawing.y2 - uy * head - ux * head * 0.55 }
    return (
      <>
        <line x1={drawing.x1} y1={drawing.y1} x2={drawing.x2} y2={drawing.y2} {...common} />
        <polygon points={`${drawing.x2},${drawing.y2} ${left.x},${left.y} ${right.x},${right.y}`} fill={drawing.color} opacity={draft ? 0.75 : 1} />
      </>
    )
  }
  if (drawing.points.length === 1) {
    const point = drawing.points[0]
    return <circle cx={point?.x ?? 0} cy={point?.y ?? 0} r={0.004} fill={drawing.color} opacity={draft ? 0.75 : 1} />
  }
  return <polyline points={drawing.points.map(point => `${point.x},${point.y}`).join(' ')} {...common} />
}

/** Full-viewport page drawing layer; the interaction blocker prevents the page from receiving these pointers. */
export function AnnotationDrawOverlay(props: AnnotationDrawOverlayProps) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const draftRef = useRef<AnnotationDrawing | null>(null)
  const startRef = useRef<Point | null>(null)
  const [draft, setDraft] = useState<AnnotationDrawing | null>(null)
  const tool = props.tool

  const updateDraft = (next: AnnotationDrawing | null): void => {
    draftRef.current = next
    setDraft(next)
  }

  const pointOf = (event: ReactPointerEvent<SVGSVGElement>): Point | null => {
    const box = svgRef.current?.getBoundingClientRect()
    if (box === undefined || box.width <= 0 || box.height <= 0) return null
    return { x: clamp01((event.clientX - box.left) / box.width), y: clamp01((event.clientY - box.top) / box.height) }
  }

  const pointerDown = (event: ReactPointerEvent<SVGSVGElement>): void => {
    if (event.button !== 0) return
    const point = pointOf(event)
    if (point === null) return
    event.preventDefault()
    event.stopPropagation()
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* synthetic pointer */ }
    startRef.current = point
    if (tool === 'rect') updateDraft({ tool: 'rect', x: point.x, y: point.y, width: 0, height: 0, color: drawColor() })
    else if (tool === 'arrow') updateDraft({ tool: 'arrow', x1: point.x, y1: point.y, x2: point.x, y2: point.y, color: drawColor() })
    else updateDraft({ tool: 'pen', points: [point], color: drawColor() })
  }

  const pointerMove = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const current = draftRef.current
    if (current === null) return
    const point = pointOf(event)
    if (point === null) return
    if (current.tool === 'rect') {
      const start = startRef.current ?? { x: current.x, y: current.y }
      updateDraft({ tool: 'rect', ...normRect(start, point), color: current.color })
    } else if (current.tool === 'arrow') {
      updateDraft({ ...current, x2: point.x, y2: point.y })
    } else {
      const last = current.points[current.points.length - 1]
      if (last !== undefined && Math.hypot(point.x - last.x, point.y - last.y) < 0.004) return
      if (current.points.length >= 300) return
      updateDraft({ ...current, points: [...current.points, point] })
    }
  }

  const pointerUp = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const current = draftRef.current
    try { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* ended */ }
    updateDraft(null)
    startRef.current = null
    if (current === null) return
    if (current.tool === 'rect' && (current.width < 0.005 || current.height < 0.005)) return
    if (current.tool === 'arrow' && Math.hypot(current.x2 - current.x1, current.y2 - current.y1) < 0.005) return
    if (current.tool === 'pen' && current.points.length < 2) return
    props.onAdd(current)
  }

  const pointerCancel = (event: ReactPointerEvent<SVGSVGElement>): void => {
    try { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* ended */ }
    updateDraft(null)
    startRef.current = null
  }

  return (
    <div className={cssRoot()} data-browser-annotation-draw="">
      <svg
        ref={svgRef}
        className={cssSvg()}
        data-browser-draw-layer=""
        viewBox="0 0 1 1"
        preserveAspectRatio="none"
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={pointerCancel}
        onContextMenu={event => { event.preventDefault() }}
      >
        {props.drawings.map((drawing, index) => <DrawingShape key={index} drawing={drawing} />)}
        {draft !== null && <DrawingShape drawing={draft} draft />}
      </svg>
    </div>
  )
}

let css: Record<string, string | undefined> = {}
export function bindAnnotationDrawCss(module: Record<string, string | undefined>): void { css = module }
const cssRoot = () => css.annotationDrawOverlay ?? ''
const cssSvg = () => css.annotationDrawSvg ?? ''
