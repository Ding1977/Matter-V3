import zh from '../catalog/zh.json' with { type: 'json' }
import en from '../catalog/en.json' with { type: 'json' }
import { createApi } from '../contract/api.ts'

export type Catalog = Record<string, string>
export const dictionaries: Record<string, Catalog> = { zh, en }
export type MailLocale = {
  register(ns: string, dictionaries: Record<string, Catalog>): () => void
  bind(ns: string): (key: string, params?: Record<string, string | number>) => string
  getSnapshot?(): { active?: string; locale?: string; locales?: { id?: string }[] | string[]; revision?: number }
  subscribe?(fn: () => void): () => void
}

export type MailSlotProps = { api?: ReturnType<typeof createApi>; locale?: MailLocale }

export type MailTranslator = (key: string, fallback: string) => string
export const mailNamespace = 'mail'

/**
 * DSH locales are dictionaries keyed by semantic names; translate() uses the key to
 * choose a value, it does not accept an ID as an alias for the Chinese source.
 * Only the keys in the catalog are promised by this module. Other screens still
 * contain literal Chinese and are not a complete bilingual interface.
 */
export function mailTranslator(locale?: MailLocale): MailTranslator {
  if (!locale) return (_key, fallback) => fallback
  const translate = locale.bind(mailNamespace)
  return (key, fallback) => {
    const result = translate(key)
    return result && result !== key ? result : fallback
  }
}

/** Disposal is returned by the official runtime, so unloading or a duplicate registration remains observable. */
export function attachLocale(locale: MailLocale): () => void {
  return locale.register(mailNamespace, dictionaries)
}
