import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { AnnotationDrawingTool } from '../models/annotations.ts'
import { IconAnnotate, IconArrow, IconCheck, IconClose, IconCopy, IconCrosshair, IconGrip, IconPen, IconSend, IconSquare, IconTrash, IconUndo } from './Icons.tsx'

export interface AnnotationToolbarProps {
  readonly picking: boolean
  readonly canPick: boolean
  readonly notesOpen: boolean
  readonly noteCount: number
  readonly drafting: boolean
  readonly unsentCount: number
  readonly busy: boolean
  readonly drawMode: boolean
  readonly canDraw: boolean
  readonly drawTool: AnnotationDrawingTool
  readonly drawingCount: number
  readonly onTogglePick: () => void
  readonly onToggleNotes: () => void
  readonly onToggleDraw: () => void
  readonly onDrawToolChange: (tool: AnnotationDrawingTool) => void
  readonly onUndoDrawing: () => void
  readonly onClearDrawings: () => void
  readonly onCopyAnnotations: () => Promise<void>
  readonly onSendAnnotations: () => Promise<void>
  readonly onSendDrawing: () => Promise<void>
  readonly onExit: () => void
  readonly t: (key: string, fallback?: string) => string
}

interface DragState {
  readonly pointerId: number
  readonly startX: number
  readonly startY: number
  readonly originX: number
  readonly originY: number
  readonly width: number
  readonly height: number
  readonly parentWidth: number
  readonly parentHeight: number
}

/** Draggable Codex-style floating annotation bar: status, picker/draw tools and annotation actions live here. */
export function AnnotationToolbar(props: AnnotationToolbarProps) {
  const { t } = props
  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const [position, setPosition] = useState<{ readonly x: number; readonly y: number } | null>(null)
  const [copied, setCopied] = useState(false)
  const [sent, setSent] = useState(false)

  const onGripDown = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    const element = toolbarRef.current
    const parent = element?.parentElement
    if (element === null || parent === undefined || parent === null) return
    const rect = element.getBoundingClientRect()
    const parentRect = parent.getBoundingClientRect()
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: rect.left - parentRect.left,
      originY: rect.top - parentRect.top,
      width: rect.width,
      height: rect.height,
      parentWidth: parentRect.width,
      parentHeight: parentRect.height,
    }
    setPosition({ x: rect.left - parentRect.left, y: rect.top - parentRect.top })
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* synthetic pointer */ }
    event.preventDefault()
  }

  const onGripMove = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    const edge = 8
    const x = Math.min(Math.max(edge, drag.originX + event.clientX - drag.startX), Math.max(edge, drag.parentWidth - drag.width - edge))
    const y = Math.min(Math.max(edge, drag.originY + event.clientY - drag.startY), Math.max(edge, drag.parentHeight - drag.height - edge))
    setPosition({ x, y })
  }

  const onGripUp = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    try { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* ended */ }
  }

  const copyAnnotations = (): void => {
    if (props.noteCount === 0) return
    void props.onCopyAnnotations().then(() => {
      setCopied(true)
      window.setTimeout(() => { setCopied(false) }, 1500)
    }).catch(() => undefined)
  }

  const canSend = props.busy ? false : props.drawMode ? props.drawingCount > 0 : props.unsentCount > 0
  const sendLabel = props.drawMode ? t('sendDrawing', '发送截图到会话框') : t('sendToSession', '发送到会话框')
  const sendCurrent = (): void => {
    if (!canSend) return
    void (props.drawMode ? props.onSendDrawing() : props.onSendAnnotations()).then(() => {
      setSent(true)
      window.setTimeout(() => { setSent(false) }, 1500)
    }).catch(() => undefined)
  }

  const style = position === null ? undefined : { left: position.x, top: position.y, bottom: 'auto', transform: 'none' }

  return (
    <div ref={toolbarRef} className={cssToolbar()} data-browser-annotation-toolbar="" style={style}>
      {props.picking && (
        <div className={cssHint()} role="status" data-browser-pick-hint="">
          {t('annotationToolbarHint', '点击页面元素进行批注 · Esc 取消')}
        </div>
      )}
      {props.drawMode && (
        <div className={cssHint()} role="status" data-browser-draw-hint="">
          {t('drawingHint', '在页面上绘制 · 完成后点击发送截图到会话框 · Esc 退出')}
        </div>
      )}
      <div className={cssSurface()} role="toolbar" aria-label={t('annotationToolbarLabel', '批注工具栏')}>
        <span
          className={cssGrip()}
          data-annotation-toolbar-grip=""
          role="presentation"
          title={t('annotationToolbarDrag', '拖动工具栏')}
          onPointerDown={onGripDown}
          onPointerMove={onGripMove}
          onPointerUp={onGripUp}
          onPointerCancel={onGripUp}
        >
          <IconGrip size={14} />
        </span>
        <button
          type="button"
          className={cssStatus()}
          data-browser-notes-toggle=""
          data-open={props.notesOpen ? 'true' : undefined}
          aria-pressed={props.notesOpen}
          aria-label={`${t('annotationInProgress', '正在批注')} · ${String(props.noteCount + (props.drafting ? 1 : 0))}`}
          title={t('notesShort', '批注')}
          onClick={props.onToggleNotes}
        >
          <span className={cssStatusIcon()}>
            <IconAnnotate size={14} />
            <span className={cssStatusBadge()}>{props.noteCount + (props.drafting ? 1 : 0)}</span>
          </span>
          <span className={cssStatusLabel()}>{t('annotationInProgress', '正在批注')}</span>
        </button>
        <span className={cssDivider()} aria-hidden="true" />
        <button
          type="button"
          className={cssTool()}
          data-pick-mode={props.picking ? 'active' : 'idle'}
          data-active={props.picking ? 'true' : undefined}
          aria-pressed={props.picking}
          disabled={!props.canPick}
          aria-label={props.picking ? t('stopSelecting', '停止选择') : t('selectElement', '选择页面元素')}
          title={props.picking ? t('stopSelecting', '停止选择') : t('selectElement', '选择页面元素')}
          onClick={props.onTogglePick}
        >
          <IconCrosshair size={14} />
        </button>
        <button
          type="button"
          className={cssTool()}
          data-browser-draw-toggle=""
          data-active={props.drawMode ? 'true' : undefined}
          aria-pressed={props.drawMode}
          disabled={!props.canDraw}
          aria-label={t('drawOnScreenshot', '在截图上绘制')}
          title={props.canDraw ? t('drawOnScreenshot', '在截图上绘制') : t('drawUnavailable', '先选择页面元素并生成截图')}
          onClick={props.onToggleDraw}
        >
          <IconPen size={14} />
        </button>
        {props.drawMode && (
          <>
            {([
              { tool: 'rect' as const, icon: <IconSquare size={14} />, label: t('drawRect', '框选') },
              { tool: 'arrow' as const, icon: <IconArrow size={14} />, label: t('drawArrow', '箭头') },
              { tool: 'pen' as const, icon: <IconPen size={14} />, label: t('drawPen', '涂画') },
            ]).map(candidate => (
              <button
                type="button"
                key={candidate.tool}
                className={cssTool()}
                data-draw-tool={candidate.tool}
                data-active={props.drawTool === candidate.tool ? 'true' : undefined}
                aria-pressed={props.drawTool === candidate.tool}
                aria-label={candidate.label}
                title={candidate.label}
                onClick={() => { props.onDrawToolChange(candidate.tool) }}
              >
                {candidate.icon}
              </button>
            ))}
            <button type="button" className={cssTool()} data-draw-undo="" aria-label={t('undoDrawing', '撤销')} title={t('undoDrawing', '撤销')} disabled={props.drawingCount === 0} onClick={props.onUndoDrawing}>
              <IconUndo size={14} />
            </button>
            <button type="button" className={cssTool()} data-draw-clear="" aria-label={t('clearDrawings', '清除绘制')} title={t('clearDrawings', '清除绘制')} disabled={props.drawingCount === 0} onClick={props.onClearDrawings}>
              <IconTrash size={14} />
            </button>
          </>
        )}
        <span className={cssDivider()} aria-hidden="true" />
        <button
          type="button"
          className={cssTool()}
          data-browser-annotation-copy-all=""
          disabled={props.noteCount === 0}
          aria-label={t('copyAnnotations', '复制批注')}
          title={copied ? t('annotationCopied', '已复制') : t('copyAnnotations', '复制批注')}
          onClick={copyAnnotations}
        >
          {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
        </button>
        <button
          type="button"
          className={cssSend()}
          data-browser-annotation-send-all=""
          disabled={!canSend}
          title={sent ? t('annotationSentShort', '已发送') : sendLabel}
          aria-label={sent ? t('annotationSentShort', '已发送') : sendLabel}
          onClick={sendCurrent}
        >
          {sent ? <IconCheck size={14} /> : <IconSend size={14} />}
        </button>
        <button type="button" className={cssTool()} data-browser-annotation-exit="" aria-label={t('close', '关闭')} title={t('close', '关闭')} onClick={props.onExit}>
          <IconClose size={14} />
        </button>
      </div>
    </div>
  )
}

let css: Record<string, string | undefined> = {}
export function bindAnnotationToolbarCss(module: Record<string, string | undefined>): void { css = module }
const cssToolbar = () => css.annotationToolbar ?? ''
const cssSurface = () => css.annotationToolbarSurface ?? ''
const cssHint = () => css.annotationToolbarHint ?? ''
const cssGrip = () => css.annotationToolbarGrip ?? ''
const cssStatus = () => css.annotationStatus ?? ''
const cssStatusLabel = () => css.annotationStatusLabel ?? ''
const cssStatusIcon = () => css.annotationStatusIcon ?? ''
const cssStatusBadge = () => css.annotationStatusBadge ?? ''
const cssTool = () => css.annotationToolButton ?? ''
const cssDivider = () => css.annotationToolbarDivider ?? ''
const cssSend = () => css.annotationSendButton ?? ''
