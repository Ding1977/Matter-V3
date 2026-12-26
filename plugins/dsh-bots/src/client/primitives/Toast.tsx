/** Small fixed toast for version-copy and action feedback. */
import { useEffect, useRef } from 'react'

export interface ToastProps {
  /** Increasing sequence key so repeated messages restart the timer. */
  readonly seq: number
  readonly tone?: 'success' | 'warning' | 'error'
  readonly text: string
  readonly onDone: () => void
  readonly durationMs?: number
}

/** Render one transient toast and call `onDone` after its lifetime. */
export function Toast({ seq, tone = 'success', text, onDone, durationMs = 3200 }: ToastProps) {
  const doneRef = useRef(onDone)
  doneRef.current = onDone
  useEffect(() => {
    const timer = setTimeout(() => { doneRef.current() }, durationMs)
    return () => { clearTimeout(timer) }
  }, [seq, durationMs])
  return (
    <div
      className={`dsh-bots-toast dsh-bots-toast-${tone}`}
      role={tone === 'error' ? 'alert' : 'status'}
      aria-live={tone === 'error' ? 'assertive' : 'polite'}
      data-toast-seq={seq}
    >
      {text}
    </div>
  )
}
