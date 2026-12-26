/**
 * The mail plugin's settings page.
 *
 * Account setup, assistant permissions and local cache limits are configuration, so
 * they live in the settings surface instead of the mailbox. The mailbox page keeps
 * only reading and writing mail.
 */
import { useRef } from 'react'
import type { MailLocale } from '../domain/locale.ts'
import { MailLocaleProvider, useMailTranslator } from '../domain/i18n.tsx'
import { createApi, type MailApi } from '../contract/api.ts'
import { Accounts } from './Accounts.tsx'
import { Activity } from './Activity.tsx'
import styles from './MailSettings.module.css'

export type MailSettingsProps = { api?: MailApi; locale?: MailLocale; embedded?: boolean; onAccountsChanged?: () => void }

/** Render the settings surface with accounts and local limits in one column. */
export function MailSettings({ api: injected, locale, embedded = false, onAccountsChanged }: MailSettingsProps): React.ReactNode {
  const fallback = useRef<MailApi | null>(null)
  if (fallback.current === null) fallback.current = createApi()
  const api = injected ?? fallback.current
  return <MailLocaleProvider locale={locale}>
    <MailSettingsContent api={api} embedded={embedded} onAccountsChanged={onAccountsChanged} />
  </MailLocaleProvider>
}

function MailSettingsContent({ api, embedded, onAccountsChanged }: { api: MailApi; embedded: boolean; onAccountsChanged?: () => void }) {
  const tr = useMailTranslator()
  return <div className={embedded ? `${styles.page} ${styles.embedded}` : styles.page} data-mail-settings>
    {embedded ? null : <header className={styles.head}>
      <h2 className={styles.title}>{tr('settings.title')}</h2>
      <p className={styles.note}>{tr('settings.note')}</p>
    </header>}
    <section className={styles.block} aria-label={tr('settings.accounts')}>
      <Accounts api={api} active onMutate={onAccountsChanged} />
    </section>
    <section className={styles.block} aria-label={tr('settings.local')}>
      <Activity api={api} />
    </section>
  </div>
}
