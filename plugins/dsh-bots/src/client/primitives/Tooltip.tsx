/**
 * Hover/focus tooltip with platform-formatted shortcut keycaps.
 *
 * Self-contained equivalent of the official Tooltip primitive: clones one
 * anchor child, delays hover/focus presentation, positions a fixed bubble
 * inside the viewport, and optionally portals it to document.body to escape
 * clipped sidebar containers.
 */
import {
  cloneElement, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState,
} from 'react'
import type { FocusEvent, KeyboardEvent, PointerEvent, ReactElement, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ShortcutKeys } from './ShortcutKeys.tsx'

type TooltipSide = 'top' | 'right' | 'bottom' | 'left'

interface AnchorHandlers {
  readonly onPointerEnter?: (event: PointerEvent<HTMLElement>) => void
  readonly onPointerLeave?: (event: PointerEvent<HTMLElement>) => void
  readonly onPointerDown?: (event: PointerEvent<HTMLElement>) => void
  readonly onFocus?: (event: FocusEvent<HTMLElement>) => void
  readonly onBlur?: (event: FocusEvent<HTMLElement>) => void
  readonly onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void
  readonly 'aria-describedby'?: string
}

export interface TooltipProps {
  readonly label: string
  readonly shortcutKeys?: readonly string[] | undefined
  readonly side?: TooltipSide
  readonly align?: 'center' | 'end'
  readonly delayMs?: number
  readonly portal?: boolean
  readonly disabled?: boolean
  readonly children: ReactElement
}

interface Placement {
  readonly left: number
  readonly top: number
  readonly side: TooltipSide
}

const GAP = 8
const VIEWPORT_MARGIN = 8

function computePlacement(anchor: DOMRect, bubbleWidth: number, bubbleHeight: number, preferred: TooltipSide, align: 'center' | 'end'): Placement {
  const viewportWidth = Math.max(320, window.innerWidth || 1024)
  const viewportHeight = Math.max(240, window.innerHeight || 768)
  const fits = (side: TooltipSide): boolean => {
    if (side === 'right') return anchor.right + GAP + bubbleWidth <= viewportWidth - VIEWPORT_MARGIN
    if (side === 'left') return anchor.left - GAP - bubbleWidth >= VIEWPORT_MARGIN
    if (side === 'bottom') return anchor.bottom + GAP + bubbleHeight <= viewportHeight - VIEWPORT_MARGIN
    return anchor.top - GAP - bubbleHeight >= VIEWPORT_MARGIN
  }
  const order: TooltipSide[] = [preferred, preferred === 'right' ? 'left' : preferred === 'left' ? 'right' : preferred === 'bottom' ? 'top' : 'bottom', 'bottom', 'top']
  const side = order.find(fits) ?? preferred
  let left: number
  let top: number
  if (side === 'right' || side === 'left') {
    left = side === 'right' ? anchor.right + GAP : anchor.left - GAP - bubbleWidth
    top = anchor.top + anchor.height / 2 - bubbleHeight / 2
  } else {
    left = align === 'end'
      ? anchor.right - bubbleWidth
      : anchor.left + anchor.width / 2 - bubbleWidth / 2
    top = side === 'bottom' ? anchor.bottom + GAP : anchor.top - GAP - bubbleHeight
  }
  left = Math.min(Math.max(VIEWPORT_MARGIN, left), Math.max(VIEWPORT_MARGIN, viewportWidth - bubbleWidth - VIEWPORT_MARGIN))
  top = Math.min(Math.max(VIEWPORT_MARGIN, top), Math.max(VIEWPORT_MARGIN, viewportHeight - bubbleHeight - VIEWPORT_MARGIN))
  return { left, top, side }
}

/**
 * Attach a hover/focus tooltip to one anchor element.
 * @param props.label - bubble text; empty string shows only shortcut keycaps.
 * @param props.shortcutKeys - effective platform key labels rendered as keycaps.
 * @param props.side - preferred placement.
 * @param props.align - horizontal anchor alignment for top/bottom bubbles.
 * @param props.delayMs - hover/focus show delay in milliseconds.
 * @param props.portal - render the bubble under document.body.
 * @param props.disabled - suppress the bubble; the anchor stays mounted identically.
 * @param props.children - single anchor element.
 */
export function Tooltip({
  label, shortcutKeys, side = 'right', align = 'center', delayMs = 0, portal = false, disabled = false, children,
}: TooltipProps) {
  const id = useId()
  const anchorRef = useRef<HTMLElement | null>(null)
  const bubbleRef = useRef<HTMLSpanElement | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [visible, setVisible] = useState(false)
  const [placement, setPlacement] = useState<Placement | null>(null)

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const hide = useCallback(() => {
    clearTimer()
    setVisible(false)
    setPlacement(null)
  }, [clearTimer])

  const show = useCallback(() => {
    if (disabled) return
    setVisible(true)
  }, [disabled])

  const scheduleShow = useCallback((delay: number) => {
    clearTimer()
    if (disabled) return
    if (delay <= 0) {
      show()
      return
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      show()
    }, delay)
  }, [clearTimer, disabled, show])

  useEffect(() => {
    if (disabled) hide()
    return clearTimer
  }, [clearTimer, disabled, hide])

  const keysSignature = shortcutKeys?.join('\u0000') ?? ''

  useLayoutEffect(() => {
    if (!visible) return
    const measure = (): void => {
      const anchor = anchorRef.current
      const bubble = bubbleRef.current
      if (anchor === null || bubble === null) return
      const anchorRect = anchor.getBoundingClientRect()
      const bubbleRect = bubble.getBoundingClientRect()
      setPlacement(computePlacement(
        anchorRect,
        bubbleRect.width || (typeof label === 'string' ? Math.min(240, label.length * 7 + 16) : 16),
        bubbleRect.height || (shortcutKeys?.length ? 26 : 24),
        side,
        align,
      ))
    }
    measure()
    window.addEventListener('resize', measure)
    return () => { window.removeEventListener('resize', measure) }
  }, [align, keysSignature, label, shortcutKeys?.length, side, visible])

  if (!isValidElement(children)) return <>{children}</>

  const original = (children.props ?? {}) as AnchorHandlers
  const anchorProps: Record<string, unknown> = {
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      original.onPointerEnter?.(event)
      anchorRef.current = event.currentTarget
      scheduleShow(delayMs)
    },
    onPointerLeave: (event: PointerEvent<HTMLElement>) => {
      original.onPointerLeave?.(event)
      hide()
    },
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      original.onPointerDown?.(event)
      hide()
    },
    onFocus: (event: FocusEvent<HTMLElement>) => {
      original.onFocus?.(event)
      anchorRef.current = event.currentTarget
      scheduleShow(delayMs)
    },
    onBlur: (event: FocusEvent<HTMLElement>) => {
      original.onBlur?.(event)
      hide()
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      original.onKeyDown?.(event)
      if (event.key === 'Escape') hide()
    },
  }
  if (visible) {
    const existing = original['aria-describedby']
    anchorProps['aria-describedby'] = existing === undefined || existing === '' ? id : `${existing} ${id}`
  }

  const anchor = cloneElement(children as ReactElement<Record<string, unknown>>, anchorProps)
  let bubble: ReactNode = null
  if (visible) {
    bubble = (
      <span
        ref={bubbleRef}
        id={id}
        role="tooltip"
        className="dsh-bots-tooltip"
        data-side={placement?.side ?? side}
        style={{
          left: placement?.left ?? 0,
          top: placement?.top ?? 0,
          visibility: placement === null ? 'hidden' : 'visible',
        }}
      >
        {label !== '' && <span className="dsh-bots-tooltip-label">{label}</span>}
        {shortcutKeys !== undefined && shortcutKeys.length > 0 && (
          <ShortcutKeys keys={shortcutKeys} variant="tooltip" />
        )}
      </span>
    )
  }
  return (
    <>
      {anchor}
      {bubble !== null && (portal && typeof document !== 'undefined' ? createPortal(bubble, document.body) : bubble)}
    </>
  )
}
