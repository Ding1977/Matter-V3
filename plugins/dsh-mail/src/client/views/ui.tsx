import clsx from 'clsx'
import {
  forwardRef, useEffect, useRef, type ButtonHTMLAttributes, type CSSProperties, type InputHTMLAttributes,
  type ReactElement, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes,
} from 'react'
import {
  Button as OfficialButton, Checkbox as OfficialCheckbox, Input as OfficialInput, Switch as OfficialSwitch,
  Tag, Tooltip as OfficialTooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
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

/** Official Button has no danger family; keep its base geometry and overlay the error tokens. */
export const Button = forwardRef<HTMLButtonElement, Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  variant?: ButtonVariant
  size?: ButtonSize
  busy?: boolean
  icon?: ReactNode
  children: ReactNode
}>(function Button({
  variant = 'secondary', size = 'md', busy, icon, children, className, disabled, type = 'button', ...rest
}, ref) {
  const officialVariant = variant === 'primary' ? 'primary' : variant === 'secondary' ? 'outline' : 'ghost'
  const dangerClass = variant === 'danger' ? styles.danger : variant === 'dangerGhost' ? styles.dangerGhost : undefined
  return <OfficialButton
    {...rest}
    ref={ref}
    type={type}
    variant={officialVariant}
    size={size}
    icon={busy ? <span className={clsx(styles.spinner, styles.sm)} aria-hidden /> : icon}
    className={clsx(dangerClass, className)}
    disabled={disabled || busy}
    aria-busy={busy || undefined}
  >{children}</OfficialButton>
})

export function Submit({
  busy, icon, children, className, ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { busy?: boolean; icon?: ReactNode; children: ReactNode }) {
  return <Button {...rest} type="submit" variant="primary" busy={busy} icon={icon} className={className}>{children}</Button>
}

/**
 * Action tooltip for icon controls. Delegates to the official Tooltip: its
 * body portal escapes pane clipping, placement is viewport-bounded and wraps
 * long labels, and touch pointers never raise a hover bubble.
 */
export function Tooltip({ label, children, className }: { label: string; children: ReactElement<any>; className?: string }) {
  return <span className={clsx(styles.tooltipWrap, className)}>
    <OfficialTooltip label={label} portal side="top" maxWidth={220}>{children}</OfficialTooltip>
  </span>
}

export const IconButton = forwardRef<HTMLButtonElement, Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'title'> & {
  label: string
  busy?: boolean
  variant?: 'ghost' | 'primary' | 'danger'
  size?: 'sm' | 'md'
  children: ReactNode
}>(function IconButton({
  label, busy, variant = 'ghost', size = 'md', className, children, disabled, type = 'button', ...rest
}, ref) {
  const button = <OfficialButton
    {...rest}
    ref={ref}
    type={type}
    variant="ghost"
    size={size}
    aria-label={label}
    className={clsx(styles.iconButton, size === 'sm' && styles.iconButtonSm, variant === 'primary' && styles.iconButtonPrimary, variant === 'danger' && styles.iconButtonDanger, className)}
    disabled={disabled || busy}
    aria-busy={busy || undefined}
  >{busy ? <span className={clsx(styles.spinner, styles.sm)} aria-hidden /> : children}</OfficialButton>
  return <Tooltip label={label}>{button}</Tooltip>
})

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode }>(function Input({ className, icon, ...rest }, ref) {
  return <OfficialInput ref={ref} {...rest} icon={icon} className={clsx(styles.input, className)} />
})

export function TextArea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={clsx(styles.textarea, className)} />
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...rest} className={clsx(styles.select, className)}>{children}</select>
}

export function Checkbox({ label, checked, onChange, disabled, className }: {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
}) {
  return <OfficialCheckbox checked={checked} onChange={onChange} label={label} disabled={disabled} className={className} />
}

/** Switch wrapper: official switch owns the control; the visible label stays beside it unless hidden. */
export function Switch({ label, checked, onChange, disabled, className, hideLabel }: {
  label: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
  hideLabel?: boolean
}) {
  const accessibleLabel = typeof label === 'string' ? label : ''
  return <label className={clsx(styles.switchRow, className)}>
    <OfficialSwitch checked={checked} onChange={onChange} label={accessibleLabel} disabled={disabled} />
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
  const tag = <Tag tone={unread ? 'info' : 'neutral'} className={clsx(styles.countBadge, className)}>{count}</Tag>
  return label === undefined ? tag : <span className={styles.countBadgeWrap} aria-label={label}>{tag}</span>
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
