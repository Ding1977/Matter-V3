import clsx from 'clsx'
import {
  useCallback, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties,
  type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes,
} from 'react'
import { createPortal } from 'react-dom'
import { CircleAlert, CircleCheck, CircleX, X } from 'lucide-react'
import { copy, stateLabel, stateTone, type Tone } from '../domain/format.ts'
import { useMailTranslator } from '../domain/i18n.tsx'
import { Overlay, OverlayBody, OverlayFooter } from './overlay/Overlay.tsx'
import styles from './ui.module.css'

export type NotifyState = { error?: string; notice?: string }
export type ConfirmState = { title: string; body: string; label: string; danger?: boolean; run: () => Promise<void> } | null

/** A component reports only writes that cannot safely be abandoned. Unmounting withdraws its claim. */
export function useBusyReport(onBusy: ((busy: boolean) => void) | undefined, writing: boolean) {
  const report = useRef(onBusy)
  report.current = onBusy
  useEffect(() => { report.current?.(writing) }, [writing])
  useEffect(() => () => { report.current?.(false) }, [])
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerGhost'
type ButtonSize = 'sm' | 'md'

export function Button({
  variant = 'secondary', size = 'md', busy, icon, children, className, disabled, type = 'button', ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  variant?: ButtonVariant
  size?: ButtonSize
  busy?: boolean
  icon?: ReactNode
  children: ReactNode
}) {
  return <button
    {...rest}
    type={type}
    className={clsx(styles.button, styles[variant], styles[size], className)}
    disabled={disabled || busy}
    aria-busy={busy || undefined}
  >
    {busy ? <span className={clsx(styles.spinner, styles.sm)} aria-hidden /> : icon}
    {children}
  </button>
}

export function Submit({
  busy, icon, children, className, ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { busy?: boolean; icon?: ReactNode; children: ReactNode }) {
  return <Button {...rest} type="submit" variant="primary" busy={busy} icon={icon} className={className}>{children}</Button>
}

/**
 * Action tooltip for icon controls. The bubble portals to document.body as a
 * fixed layer so pane `overflow: hidden` cannot clip it, flips below when it
 * would cross the top edge, and clamps inside the viewport; touch-only devices
 * hide it through `@media (hover: none)`.
 */
export function Tooltip({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  const wrapRef = useRef<HTMLSpanElement>(null)
  const bubbleRef = useRef<HTMLSpanElement>(null)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const open = hovered || focused
  const place = useCallback(() => {
    const wrap = wrapRef.current
    const bubble = bubbleRef.current
    if (!wrap || !bubble) return
    const anchor = wrap.getBoundingClientRect()
    const rect = bubble.getBoundingClientRect()
    const margin = 8
    const maxLeft = Math.max(margin, window.innerWidth - margin - rect.width)
    const left = Math.min(Math.max(margin, anchor.left + anchor.width / 2 - rect.width / 2), maxLeft)
    let top = anchor.top - rect.height - 6
    let side = 'top'
    if (top < margin) { top = anchor.bottom + 6; side = 'bottom' }
    bubble.style.left = `${Math.round(left)}px`
    bubble.style.top = `${Math.round(top)}px`
    bubble.dataset.side = side
    bubble.style.visibility = 'visible'
  }, [])
  useLayoutEffect(() => {
    if (!open) return
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, place, label])
  return <span
    ref={wrapRef}
    className={clsx(styles.tooltipWrap, className)}
    onMouseEnter={() => setHovered(true)}
    onMouseLeave={() => setHovered(false)}
    onFocus={() => setFocused(true)}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false) }}
  >
    {children}
    {open && typeof document !== 'undefined'
      ? createPortal(<span ref={bubbleRef} role="tooltip" className={styles.tooltipBubble} data-tooltip-portal="">{label}</span>, document.body)
      : null}
  </span>
}

export function IconButton({
  label, busy, variant = 'ghost', size = 'md', className, children, disabled, type = 'button', ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'title'> & {
  label: string
  busy?: boolean
  variant?: 'ghost' | 'primary' | 'danger'
  size?: 'sm' | 'md'
  children: ReactNode
}) {
  const button = <button
    {...rest}
    type={type}
    className={clsx(styles.iconButton, styles[variant], size === 'sm' && styles.sm)}
    aria-label={label}
    disabled={disabled || busy}
    aria-busy={busy || undefined}
  >
    {busy ? <span className={clsx(styles.spinner, styles.sm)} aria-hidden /> : children}
  </button>
  return <Tooltip label={label} className={className}>{button}</Tooltip>
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={clsx(styles.input, className)} />
}

export function TextArea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={clsx(styles.textarea, className)} />
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...rest} className={clsx(styles.select, className)}>{children}</select>
}

export function Checkbox({ label, className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: ReactNode }) {
  return <label className={clsx(styles.checkbox, className)}>
    <input {...rest} type="checkbox" />
    <span>{label}</span>
  </label>
}

/** Switch control with `role="switch"` and `aria-checked`, matching DSH host controls. */
export function Switch({ label, checked, onChange, disabled, className, hideLabel }: {
  label: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
  hideLabel?: boolean
}) {
  return <label className={clsx(styles.switchRow, className)}>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={typeof label === 'string' ? label : undefined}
      className={clsx(styles.switch, checked && styles.switchOn)}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className={styles.switchThumb} aria-hidden />
    </button>
    {hideLabel ? null : <span className={styles.switchLabel}>{label}</span>}
  </label>
}

export function ProgressBar({ label, value, max = 100 }: { label: string; value?: number; max?: number }) {
  const determinate = typeof value === 'number' && Number.isFinite(value) && Number.isFinite(max) && max > 0
  const clamped = determinate ? Math.max(0, Math.min(max, value)) : undefined
  return <div className={styles.progressBlock}>
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={determinate ? 0 : undefined}
      aria-valuemax={determinate ? max : undefined}
      aria-valuenow={determinate ? clamped : undefined}
      aria-valuetext={determinate ? undefined : label}
      className={clsx(styles.progressTrack, !determinate && styles.progressIndeterminate)}
    >
      <span className={styles.progressFill} style={determinate ? { width: `${((clamped ?? 0) / max) * 100}%` } : undefined} />
    </div>
    <span className={styles.progressLabel}>{label}</span>
  </div>
}

export function Field({ label, hint, children, className }: { label?: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return <label className={clsx(styles.field, className)}>
    {label ? <span className={styles.fieldLabel}>{label}</span> : null}
    {children}
    {hint ? <small className={styles.fieldHint}>{hint}</small> : null}
  </label>
}

export function Notify({ error, notice, onClose }: NotifyState & { onClose: () => void }) {
  const tr = useMailTranslator()
  if (!error && !notice) return null
  const failed = Boolean(error)
  return <div role={failed ? 'alert' : 'status'} className={clsx(styles.notify, failed ? styles.notifyError : styles.notifySuccess)}>
    {failed
      ? <CircleAlert size={16} aria-hidden className={styles.notifyIcon} />
      : <CircleCheck size={16} aria-hidden className={styles.notifyIcon} />}
    <div className={styles.notifyText}>{error || notice}</div>
    <IconButton label={tr('common.closeMessage')} className={styles.notifyClose} size="sm" onClick={onClose}><X size={14} aria-hidden /></IconButton>
  </div>
}

export function State({ status }: { status?: unknown }) {
  const tr = useMailTranslator()
  const tone = stateTone(status)
  const classes: Record<Tone, string | undefined> = {
    primary: undefined, secondary: undefined, tertiary: undefined, neutral: undefined,
    brand: styles.stateBrand, danger: styles.stateDanger, success: styles.stateSuccess,
    warn: styles.stateWarn, done: styles.stateDone, oncolor: undefined,
  }
  return <span className={clsx(styles.state, classes[tone])}>{stateLabel(status, tr)}</span>
}

export function Spinner({ label }: { label?: string }) {
  const tr = useMailTranslator()
  const text = label ?? tr('common.working')
  return <span role="status" className={styles.actions}>
    <span className={styles.spinner} aria-hidden />
    {text ? <span className={styles.muted}>{text}</span> : null}
  </span>
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className={styles.empty}>{children}</p>
}

/** Shared centered empty state for list, folder, draft and reading surfaces. */
export function EmptyState({ icon, title, description, action, className }: {
  icon?: ReactNode
  title?: ReactNode
  description?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return <div className={clsx(styles.emptyCenter, className)} data-empty-state="">
    {icon ? <span className={styles.emptyIcon} aria-hidden>{icon}</span> : null}
    {title ? <h3 className={styles.emptyTitle}>{title}</h3> : null}
    {description ? <p className={styles.emptyDescription}>{description}</p> : null}
    {action ? <div className={styles.emptyAction}>{action}</div> : null}
  </div>
}

/** Shared unread/count pill so rail and mailbox folder trees match. */
export function CountBadge({ count, unread, label, className }: {
  count: number
  unread?: boolean
  label?: string
  className?: string
}) {
  return <span
    className={clsx(styles.countBadge, unread && styles.countBadgeUnread, className)}
    aria-label={label}
  >{count}</span>
}

export function InlineNote({ children, tone = 'warning' }: { children: ReactNode; tone?: 'warning' | 'error' | 'info' | 'success' }) {
  const Icon = tone === 'error' ? CircleX : tone === 'success' ? CircleCheck : CircleAlert
  return <div className={clsx(
    styles.inlineNote,
    tone === 'warning' && styles.inlineWarning,
    tone === 'error' && styles.inlineError,
    tone === 'success' && styles.inlineSuccess,
  )}>
    <Icon size={16} aria-hidden />
    <div className={styles.inlineNoteBody}>{children}</div>
  </div>
}

export function Panel({ title, children, aside, id, className }: { title: string; children: ReactNode; aside?: ReactNode; id?: string; className?: string }) {
  return <section className={clsx(styles.card, className)} aria-labelledby={id || undefined}>
    {title ? <div className={styles.cardHead}>
      <h2 id={id} className={styles.cardTitle}>{title}</h2>
      {aside}
    </div> : null}
    {children}
  </section>
}

export function ConfirmDialog({ state, busy, onCancel, onConfirm }: { state: ConfirmState; busy?: boolean; onCancel: () => void; onConfirm?: () => () => void }) {
  const tr = useMailTranslator()
  const opened = !!state
  return <Overlay open={opened} onClose={onCancel} label={state?.title ?? tr('common.confirm')} title={state?.title} closeLabel={tr('common.close')} withClose={!busy} locked={!!busy}>
    {state ? <OverlayBody>
      <p className={styles.notifyText}>{state.body}</p>
      <OverlayFooter>
        <Button variant="secondary" onClick={onCancel} disabled={!!busy}>{tr('common.cancel')}</Button>
        <Button
          variant={state.danger ? 'danger' : 'primary'}
          busy={!!busy}
          data-modal-autofocus
          onClick={() => {
            if (busy) return
            const done = onConfirm?.()
            void Promise.resolve().then(() => state.run()).finally(() => { done?.() })
          }}
        >{state.label}</Button>
      </OverlayFooter>
    </OverlayBody> : null}
  </Overlay>
}

export function RawText({ children, className, style }: { children: string; className?: string; style?: CSSProperties }) {
  return <pre className={clsx(styles.mono, styles.wrap, className)} style={style}>{children}</pre>
}

export function asMessage(error: unknown): string { return copy(error) }
