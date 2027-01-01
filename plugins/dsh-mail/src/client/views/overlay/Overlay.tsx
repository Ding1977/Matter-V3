/**
 * One dialog shell for the mail plugin.
 *
 * Every overlay renders through the official Modal primitive, which owns the
 * portaled mask/card, focus trap, Escape and focus restoration via
 * `useModalLayer`. This component only adds the plugin's wide settings card
 * geometry, its title row and its body/footer slots.
 *
 * Mark the control that should receive initial focus with `data-modal-autofocus`
 * rather than React's `autoFocus`, which runs before the layer can record the
 * element it should return to.
 */
import clsx from 'clsx'
import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import styles from './Overlay.module.css'

export interface OverlayProps {
  /** Whether the dialog is showing; closing unmounts it. */
  readonly open: boolean
  /** Called for Escape, a mask click, or the close control. The caller decides whether closing is allowed. */
  readonly onClose: () => void
  /** Accessible name of the dialog. */
  readonly label: string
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

export function Overlay({ open, onClose, label, size = 'dialog', title, closeLabel, withClose = true, locked = false, children }: OverlayProps): ReactNode {
  if (!open) return null
  return <Modal
    open={open}
    onClose={() => { if (!locked) onClose() }}
    title={label}
    headless
    className={size === 'wide' ? styles.wide : undefined}
  >
    {title !== undefined || withClose ? <div className={styles.header}>
      {title !== undefined ? <h2 className={styles.title}>{title}</h2> : <span />}
      {withClose && closeLabel !== undefined
        ? <Button
          variant="ghost"
          size="sm"
          icon={<X size={16} aria-hidden />}
          className={styles.close}
          aria-label={closeLabel}
          onClick={onClose}
          disabled={locked}
        />
        : null}
    </div> : null}
    {children}
  </Modal>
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
