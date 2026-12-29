import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react'
import type { BrowserAnnotationPick } from '../contract.ts'
import { canSubmitAnnotationNote } from '../models/annotations.ts'
import { IconArrowUp, IconGripHorizontal, IconSliders, IconTrash } from './Icons.tsx'

export interface AnnotationPickerProps {
  readonly pick: BrowserAnnotationPick
  readonly note: string
  readonly number: number
  readonly busy: boolean
  readonly error: string | null
  readonly canUse: boolean
  readonly includeDetails: boolean
  readonly onNoteChange: (value: string) => void
  readonly onAdd: () => void
  readonly onClearPick: () => void
  readonly onIncludeDetailsChange: (value: boolean) => void
  readonly t: (key: string, fallback?: string) => string
}

const SAFE_COLOR = /^(#[0-9a-f]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\)|oklch\([^)]*\)|transparent)$/i

interface PickerDragState {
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

function elementDisplayName(pick: BrowserAnnotationPick): string {
  const tag = /^\s*<([a-zA-Z][\w:-]*)/.exec(pick.html)?.[1]
  if (tag !== undefined) return `<${tag.toLowerCase()}>`
  const role = pick.anchor.role.trim()
  if (role.length > 0) return role
  const selector = pick.anchor.selector.trim()
  return selector.length > 0 ? selector : 'element'
}

function computedValue(style: Readonly<Record<string, string>>, key: string): string {
  const direct = style[key]
  if (typeof direct === 'string') return direct
  const kebab = key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
  const value = style[kebab]
  return typeof value === 'string' ? value : ''
}

function boxNumber(box: Readonly<Record<string, unknown>>, key: string): string {
  const value = box[key]
  return typeof value === 'number' && Number.isFinite(value) ? `${String(Math.round(value))}px` : ''
}

function boxQuad(box: Readonly<Record<string, unknown>>, prefix: 'padding' | 'margin' | 'border'): string {
  const keys = prefix === 'border'
    ? ['borderTop', 'borderRight', 'borderBottom', 'borderLeft']
    : [`${prefix}Top`, `${prefix}Right`, `${prefix}Bottom`, `${prefix}Left`]
  const values = keys.map(key => boxNumber(box, key))
  return values.every(value => value.length > 0) ? values.join(' ') : ''
}

function ColorSwatch({ value }: { readonly value: string }): ReactElement | null {
  const trimmed = value.trim()
  if (!SAFE_COLOR.test(trimmed)) return null
  return <span className={cssSwatch()} style={{ backgroundColor: trimmed }} aria-hidden="true" />
}

/** Codex-style one-line element commenter anchored near the picked element; settings expand on demand. */
export function AnnotationPicker(props: AnnotationPickerProps) {
  const { t, pick } = props
  const layerRef = useRef<HTMLDivElement | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<PickerDragState | null>(null)
  const [bounds, setBounds] = useState({ width: 600, height: 600 })
  const [wrapHeight, setWrapHeight] = useState(44)
  const [dragPosition, setDragPosition] = useState<{ readonly x: number; readonly y: number } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const canSubmit = props.canUse && !props.busy && canSubmitAnnotationNote(props.note)

  useLayoutEffect(() => {
    const parent = layerRef.current?.parentElement
    if (parent === null || parent === undefined) return undefined
    const update = (): void => { setBounds({ width: parent.clientWidth, height: parent.clientHeight }) }
    update()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    observer?.observe(parent)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [])

  useEffect(() => {
    setDragPosition(null)
  }, [pick])

  useEffect(() => {
    if (!settingsOpen) setDragPosition(null)
  }, [settingsOpen])

  useLayoutEffect(() => {
    const element = wrapRef.current
    if (element === null) return undefined
    const measure = (): void => {
      const height = element.getBoundingClientRect().height
      setWrapHeight(current => Math.abs(current - height) < 0.5 ? current : height)
    }
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(element)
    return () => { observer?.disconnect() }
  }, [props.error, pick, settingsOpen])

  const rect = pick.viewportRect ?? pick.anchor.rect
  const highlightLeft = Math.max(0, Math.min(rect.x, bounds.width))
  const highlightTop = Math.max(0, Math.min(rect.y, bounds.height))
  const highlightRight = Math.max(highlightLeft, Math.min(rect.x + rect.width, bounds.width))
  const highlightBottom = Math.max(highlightTop, Math.min(rect.y + rect.height, bounds.height))
  const highlightStyle = {
    left: highlightLeft,
    top: highlightTop,
    width: highlightRight - highlightLeft,
    height: highlightBottom - highlightTop,
  }
  const markerSize = 26
  const markerLeft = Math.min(Math.max(4, highlightRight - markerSize + 8), Math.max(4, bounds.width - markerSize - 4))
  const markerTop = Math.min(Math.max(4, highlightTop - 14), Math.max(4, bounds.height - markerSize - 4))
  const gap = 10
  const edge = 8
  const pillWidth = Math.min(360, Math.max(220, bounds.width - 24))
  const half = pillWidth / 2
  const centerX = Math.min(Math.max(12 + half, rect.x + rect.width / 2), Math.max(12 + half, bounds.width - 12 - half))
  const fitsBelow = rect.y + rect.height + gap + wrapHeight <= bounds.height - edge
  const fitsAbove = rect.y - gap - wrapHeight >= edge
  const computedTop = fitsBelow
    ? rect.y + rect.height + gap
    : fitsAbove
      ? rect.y - gap - wrapHeight
      : Math.max(edge, bounds.height - wrapHeight - edge)
  const wrapStyle: CSSProperties = dragPosition !== null
    ? { left: dragPosition.x, top: dragPosition.y, width: pillWidth, transform: 'none' }
    : { left: centerX, top: computedTop, width: pillWidth, transform: 'translateX(-50%)' }
  const elementName = elementDisplayName(pick)

  const computedRows: Array<{ readonly label: string; readonly value: string; readonly color?: boolean }> = []
  const boxRows: Array<{ readonly label: string; readonly value: string }> = []
  const style = pick.computedStyle
  const candidates: Array<{ readonly label: string; readonly value: string; readonly color?: boolean }> = [
    { label: t('styleTextColor', '文本颜色'), value: computedValue(style, 'color'), color: true },
    { label: t('styleBackground', '背景'), value: computedValue(style, 'backgroundColor'), color: true },
    { label: t('styleOpacity', '不透明度'), value: computedValue(style, 'opacity') },
    { label: t('styleFontFamily', '字体'), value: computedValue(style, 'fontFamily') },
    { label: t('styleFontSize', '字号'), value: computedValue(style, 'fontSize') },
    { label: t('styleFontWeight', '字重'), value: computedValue(style, 'fontWeight') },
  ]
  for (const row of candidates) if (row.value.length > 0) computedRows.push(row)
  const border = boxQuad(pick.boxModel, 'border')
  const padding = boxQuad(pick.boxModel, 'padding')
  const margin = boxQuad(pick.boxModel, 'margin')
  const widthValue = boxNumber(pick.boxModel, 'width')
  const heightValue = boxNumber(pick.boxModel, 'height')
  if (border.length > 0) boxRows.push({ label: t('styleBorderWidth', '边框宽度'), value: border })
  if (widthValue.length > 0) boxRows.push({ label: t('styleWidth', '宽度'), value: widthValue })
  if (heightValue.length > 0) boxRows.push({ label: t('styleHeight', '高度'), value: heightValue })
  if (padding.length > 0) boxRows.push({ label: t('stylePadding', '内边距'), value: padding })
  if (margin.length > 0) boxRows.push({ label: t('styleMargin', '外边距'), value: margin })

  const onDragDown = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    const element = wrapRef.current
    const parent = layerRef.current
    if (element === null || parent === null) return
    const rect = element.getBoundingClientRect()
    const parentRect = parent.getBoundingClientRect()
    const originX = rect.left - parentRect.left
    const originY = rect.top - parentRect.top
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX,
      originY,
      width: rect.width,
      height: rect.height,
      parentWidth: parentRect.width,
      parentHeight: parentRect.height,
    }
    setDragPosition({ x: originX, y: originY })
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* synthetic pointer */ }
    event.preventDefault()
    event.stopPropagation()
  }

  const onDragMove = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    const edge = 8
    const x = Math.min(Math.max(edge, drag.originX + event.clientX - drag.startX), Math.max(edge, drag.parentWidth - drag.width - edge))
    const y = Math.min(Math.max(edge, drag.originY + event.clientY - drag.startY), Math.max(edge, drag.parentHeight - drag.height - edge))
    setDragPosition({ x, y })
    event.preventDefault()
  }

  const onDragUp = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    try { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* ended */ }
  }

  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey) return
    const native = event.nativeEvent as KeyboardEvent & { readonly isComposing?: boolean }
    if (native.isComposing === true || event.keyCode === 229) return
    event.preventDefault()
    if (canSubmit) props.onAdd()
  }

  return (
    <div ref={layerRef} className={cssLayer()} data-browser-annotation-picker="">
      {highlightStyle.width > 0 && highlightStyle.height > 0 && (
        <>
          <div className={cssHighlight()} data-browser-annotation-highlight="" style={highlightStyle} aria-hidden="true" />
          <span className={cssMarker()} data-browser-annotation-marker="" style={{ left: markerLeft, top: markerTop }} aria-hidden="true">{String(props.number)}</span>
        </>
      )}
      <div ref={wrapRef} className={cssPillWrap()} style={wrapStyle} data-expanded={settingsOpen ? 'true' : undefined}>
        <div className={cssPill()}>
          <button
            type="button"
            className={`${cssIconButton()} ${cssSettingsButton()}`}
            data-picker-settings-toggle=""
            aria-expanded={settingsOpen}
            aria-label={t('displaySettings', '显示设置')}
            title={t('displaySettings', '显示设置')}
            onClick={() => { setSettingsOpen(open => !open) }}
          >
            <IconSliders size={14} />
          </button>
          <input
            className={cssInput()}
            data-browser-annotation-note=""
            value={props.note}
            placeholder={t('annotationPillPlaceholder', '描述这些改动…')}
            aria-label={t('annotationPillPlaceholder', '描述这些改动…')}
            onChange={event => { props.onNoteChange(event.currentTarget.value) }}
            onKeyDown={onInputKeyDown}
          />
          <button
            type="button"
            className={cssSend()}
            data-browser-annotation-add=""
            disabled={!canSubmit}
            aria-label={t('annotationAdd', '添加批注')}
            title={t('annotationAdd', '添加批注')}
            onClick={props.onAdd}
          >
            <IconArrowUp size={14} />
          </button>
        </div>
        {settingsOpen && (
          <div className={cssSettings()} data-browser-picker-settings="">
            <div className={cssElementHeader()} data-picker-element-header="">
              <span className={cssElementTag()} data-picker-element-tag="" title={pick.anchor.selector}>{elementName}</span>
              <span
                className={cssDragGrip()}
                data-picker-drag-grip=""
                role="presentation"
                title={t('annotationPickerDrag', '拖动设置面板')}
                onPointerDown={onDragDown}
                onPointerMove={onDragMove}
                onPointerUp={onDragUp}
                onPointerCancel={onDragUp}
              >
                <IconGripHorizontal size={14} />
              </span>
            </div>
            <div className={cssSettingsBody()}>
              <div className={cssProps()}>
                {computedRows.map(row => (
                  <div className={cssPropRow()} key={row.label}>
                    <span className={cssPropLabel()}>{row.label}</span>
                    <span className={cssPropValue()} title={row.value}>
                      {row.color === true && <ColorSwatch value={row.value} />}
                      <span>{row.value}</span>
                    </span>
                  </div>
                ))}
                {boxRows.length > 0 && <div className={cssPropsDivider()} />}
                {boxRows.map(row => (
                  <div className={cssPropRow()} key={row.label}>
                    <span className={cssPropLabel()}>{row.label}</span>
                    <span className={cssPropValue()} title={row.value}>{row.value}</span>
                  </div>
                ))}
              </div>
              <label className={cssPickCheck()}>
                <input
                  type="checkbox"
                  data-include-details=""
                  checked={props.includeDetails}
                  onChange={event => { props.onIncludeDetailsChange(event.currentTarget.checked) }}
                />
                <span>{t('includePageDetails', 'Include page details (HTML and styles)')}</span>
              </label>
              <details className={cssPickDetails()}>
                <summary>{t('elementDetails', '元素详情')}</summary>
                <div>{t('htmlSnippet', 'HTML snippet')}</div>
                <pre data-pick-html="">{pick.html}</pre>
                <div>{t('boxModel', 'Box model')}</div>
                <pre data-pick-box="">{JSON.stringify(pick.boxModel, null, 2)}</pre>
                <div>{t('computedStyles', 'Computed styles')}</div>
                <pre data-pick-computed="">{JSON.stringify(pick.computedStyle, null, 2)}</pre>
                <div>{t('matchedStyles', 'Matched CSS rules')}</div>
                <pre data-pick-matched="">{JSON.stringify(pick.matchedStyles, null, 2)}</pre>
              </details>
            </div>
            <div className={cssSettingsFooter()}>
              <button type="button" className={cssTextButton()} data-clear-pick="" onClick={props.onClearPick}><IconTrash size={14} /><span>{t('clearPick', 'Clear picked element')}</span></button>
            </div>
          </div>
        )}
        {props.error !== null && <div className={cssError()} role="alert">{props.error}</div>}
      </div>
    </div>
  )
}

let css: Record<string, string | undefined> = {}
export function bindAnnotationPickerCss(module: Record<string, string | undefined>): void { css = module }
const cssLayer = () => css.pickerLayer ?? ''
const cssHighlight = () => css.annotationHighlight ?? ''
const cssMarker = () => css.annotationMarker ?? ''
const cssPillWrap = () => css.pickerPillWrap ?? ''
const cssPill = () => css.pickerPill ?? ''
const cssIconButton = () => css.iconButton ?? ''
const cssSettingsButton = () => css.pickerSettingsButton ?? ''
const cssInput = () => css.pickerInput ?? ''
const cssSend = () => css.pickerSend ?? ''
const cssSettings = () => css.pickerSettings ?? ''
const cssElementHeader = () => css.pickerElementHeader ?? ''
const cssElementTag = () => css.pickerElementTag ?? ''
const cssDragGrip = () => css.pickerDragGrip ?? ''
const cssSettingsBody = () => css.pickerSettingsBody ?? ''
const cssProps = () => css.codexProps ?? ''
const cssPropsDivider = () => css.codexPropsDivider ?? ''
const cssPropRow = () => css.codexPropRow ?? ''
const cssPropLabel = () => css.codexPropLabel ?? ''
const cssPropValue = () => css.codexPropValue ?? ''
const cssSwatch = () => css.codexSwatch ?? ''
const cssPickCheck = () => css.pickCheck ?? ''
const cssPickDetails = () => css.pickDetails ?? ''
const cssSettingsFooter = () => css.pickerSettingsFooter ?? ''
const cssTextButton = () => css.textButton ?? ''
const cssError = () => css.pickerError ?? ''
