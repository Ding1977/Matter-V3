import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { dictionaries, mailNamespace, mailTranslator, type MailLocale, type MailTranslator } from './locale.ts'

/** A locale service backed by the bundled dictionaries; used when no host locale is provided (tests/storybook). */
export function staticMailLocale(language: 'zh' | 'en' = 'zh'): MailLocale {
  const catalog = dictionaries[language] ?? dictionaries.zh ?? {}
  return {
    register: () => () => undefined,
    bind: () => (key: string) => catalog[key] ?? key,
    getSnapshot: () => ({ active: language, locale: language, revision: 0 }),
    subscribe: () => () => undefined,
  }
}

const fallbackLocale = staticMailLocale('zh')
export const MailLocaleContext = createContext<MailLocale | undefined>(fallbackLocale)

/** Provide the host locale service to every visible mail component. */
export function MailLocaleProvider({ locale, children }: { locale?: MailLocale | undefined; children: ReactNode }) {
  return <MailLocaleContext.Provider value={locale ?? fallbackLocale}>{children}</MailLocaleContext.Provider>
}

/** Current translator for the active host locale. */
export function useMailTranslator(): MailTranslator {
  const locale = useContext(MailLocaleContext)
  return useMemo(() => mailTranslator(locale), [locale])
}

export function useMailLocale(): MailLocale | undefined {
  return useContext(MailLocaleContext)
}

export { mailNamespace }
