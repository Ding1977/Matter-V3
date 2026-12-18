/**
 * The mail plugin's settings page.
 *
 * Account setup, assistant permissions and local cache limits are configuration, so
 * they live in the settings surface instead of the mailbox. The mailbox page keeps
 * only reading and writing mail.
 */
import { useRef } from 'react'
import { mailTranslator, type MailLocale } from '../domain/locale.ts'
import { createApi, type MailApi } from '../contract/api.ts'
import { Accounts } from './Accounts.tsx'
import { Activity } from './Activity.tsx'
import styles from './MailSettings.module.css'

export type MailSettingsProps = { api?: MailApi; locale?: MailLocale; embedded?: boolean; onAccountsChanged?: () => void }

/** Render the settings surface with accounts and local limits in one column. */
export function MailSettings({ api: injected, locale, embedded = false, onAccountsChanged }: MailSettingsProps): React.ReactNode {
  const tr = mailTranslator(locale)
  const fallback = useRef<MailApi | null>(null)
  if (fallback.current === null) fallback.current = createApi()
  const api = injected ?? fallback.current
  return <div className={embedded ? `${styles.page} ${styles.embedded}` : styles.page} data-mail-settings>
    {embedded ? null : <header className={styles.head}>
      <h2 className={styles.title}>{tr('settings.title', '邮件设置')}</h2>
      <p className={styles.note}>{tr('settings.note', '账户、助手权限、本地缓存上限、远程图片策略与 AI 辅助。邮件正文在「邮件」页查看。')}</p>
    </header>}
    <section className={styles.block} aria-label={tr('settings.accounts', '邮箱账户')}>
      <Accounts api={api} active onMutate={onAccountsChanged} />
    </section>
    <section className={styles.block} aria-label={tr('settings.local', '本地设置')}>
      <Activity api={api} />
    </section>
  </div>
}
