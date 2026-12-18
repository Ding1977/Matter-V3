import { useState, type ReactNode } from 'react'
import { MailModalTarget } from '../contract/theme.ts'
import styles from './theme.module.css'

export { useMailModalTarget } from '../contract/theme.ts'

/**
 * The plugin's single themed presentation root.
 *
 * Colours and typography come from the host's DSH tokens; no local colour
 * scheme, component-library provider or document attribute write belongs here.
 */
export function MailTheme({ children, layout = 'fill' }: { children: ReactNode; layout?: 'fill' | 'auto' }) {
  const auto = layout === 'auto'
  const [modalTarget, setModalTarget] = useState<HTMLDivElement | null>(null)
  return <div className={auto ? `${styles.scope} ${styles.autoScope}` : styles.scope}>
    <div className={auto ? `${styles.surface} ${styles.autoSurface}` : styles.surface}>
      <MailModalTarget value={modalTarget}>{children}</MailModalTarget>
      <div className={styles.modalLayer} ref={setModalTarget} />
    </div>
  </div>
}
