/**
 * One dialog shell for the mail plugin.
 *
 * Every overlay in this plugin renders through this component, so the plugin has a
 * single Escape and Tab authority: `useModalLayer` gives those keys to the topmost
 * registered dialog only, and returns focus to the invoking control when that
 * dialog closes.
 *
 * Mark the control that should receive initial focus with `data-modal-autofocus`
 * rather than React's `autoFocus`, which runs before this layer can record the
 * element it should return to.
 */
import clsx from 'clsx'
import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useModalLayer } from './useModalLayer.ts'
import styles from './Overlay.module.css'

export interface OverlayProps {
  /** Whether the dialog is showing; closing unmounts it. */
  readonly open: boolean
  /** Called for Escape, a mask click, or the close control. The caller decides whether closing is allowed. */
  readonly onClose: () => void
  /** Accessible name of the dialog. */
  readonly label: string
  /** Portal target; without one the dialog renders where it is declared. */
  readonly target?: HTMLElement | null
  /** `dialog` is the compact confirmation card; `wide` hosts a scrollable settings panel. */
  readonly size?: 'dialog' | 'wide'
  /** Optional heading text; omit to render no header chrome. */
  readonly title?: string
  /** Accessible label of the close control; required when a close control renders. */
  readonly closeLabel?: string
  /** Render the built-in close control. */
  readonly withClose?: boolean
  /** Ignore Escape and mask clicks while an operation is pending. */
  readonly locked?: boolean
  readonly children: ReactNode
}

export function Overlay({ open, onClose, label, target, size = 'dialog', title, closeLabel, withClose = true, locked = false, children }: OverlayProps): ReactNode {
  const dialog = useRef<HTMLDivElement>(null)
  useModalLayer(dialog, open, () => { if (!locked) onClose() })

  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previous }
  }, [open])

  if (!open) return null
  const card = <div className={styles.root} role="presentation">
    <div className={styles.mask} aria-hidden="true" onClick={() => { if (!locked) onClose() }} />
    <div ref={dialog} className={clsx(styles.dialog, size === 'wide' && styles.wide)} role="dialog" aria-modal="true" aria-label={label}>
      {title !== undefined || withClose ? <div className={styles.header}>
        {title !== undefined ? <h2 className={styles.title}>{title}</h2> : <span />}
        {withClose && closeLabel !== undefined ? <button type="button" className={styles.close} aria-label={closeLabel} onClick={onClose} disabled={locked}>
          <X size={16} aria-hidden />
        </button> : null}
      </div> : null}
      {children}
    </div>
  </div>
  return target ? createPortal(card, target) : card
}

export function OverlayBody({ children, className }: { readonly children: ReactNode; readonly className?: string }): ReactNode {
  return <div className={clsx(styles.body, className)}>{children}</div>
}

export function OverlayScrollBody({ children, className }: { readonly children: ReactNode; readonly className?: string }): ReactNode {
  return <div className={clsx(styles.body, styles.scrollBody, className)}>{children}</div>
}

export function OverlayFooter({ children }: { readonly children: ReactNode }): ReactNode {
  return <div className={styles.footer}>{children}</div>
}
