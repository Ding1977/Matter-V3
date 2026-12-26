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

export type MailTranslator = (key: string, fallback?: string, params?: Record<string, string | number>) => string
export const mailNamespace = 'mail'

/**
 * DSH locales are dictionaries keyed by semantic names; translate() uses the key to
 * choose a value, it does not accept an ID as an alias for the Chinese source.
 * Only the keys in the catalog are promised by this module. Other screens still
 * contain literal Chinese and are not a complete bilingual interface.
 */
function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole)
}

export function mailTranslator(locale?: MailLocale): MailTranslator {
  if (!locale) return (key, fallback, params) => interpolate(fallback ?? key, params)
  const translate = locale.bind(mailNamespace)
  return (key, fallback, params) => {
    const result = translate(key)
    return interpolate(result && result !== key ? result : (fallback ?? key), params)
  }
}

/** Disposal is returned by the official runtime, so unloading or a duplicate registration remains observable. */
export function attachLocale(locale: MailLocale): () => void {
  return locale.register(mailNamespace, dictionaries)
}
