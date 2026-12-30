export type Tone = 'primary' | 'secondary' | 'tertiary' | 'brand' | 'danger' | 'success' | 'warn' | 'done' | 'neutral' | 'oncolor'
export type Translate = (key: string, fallback?: string, params?: Record<string, string | number>) => string

const tones: Record<string, Tone> = { sent: 'success', partial: 'warn', confirmed: 'brand', sending: 'brand', queued: 'brand', pending: 'warn', unknown: 'warn', failed: 'danger', declined: 'neutral', superseded: 'neutral', cancelled: 'neutral', open: 'neutral' }
const stateKeys = new Set(['open', 'sent', 'partial', 'pending', 'confirmed', 'sending', 'queued', 'unknown', 'failed', 'declined', 'superseded', 'cancelled'])

export function copy(v: unknown): string {
  if (typeof v === 'string') return v
  if (v === null || v === undefined) return ''
  try { return JSON.stringify(v) ?? '' } catch { return '' }
}
export function lines(v: unknown): string[] { return copy(v).split(/[\s,;]+/).map(x => x.trim()).filter(Boolean) }
function mailbox(name: unknown, address: unknown): string {
  const text = copy(name)
  if (!text) return copy(address)
  // Keep the same display text when the draft list is edited and saved again.
  const safe = /[\u0000-\u001f\u007f"\\,;<>]/.test(text) ? `"${text.replace(/[\\"]/g, '\\$&')}"` : text
  return `${safe} <${copy(address)}>`
}
export function addresses(list: unknown): string {
  if (!Array.isArray(list)) return ''
  return list.map(v => {
    if (typeof v === 'string') return v
    if (!v || typeof v !== 'object') return ''
    const { name, address } = v as { name?: unknown; address?: unknown }
    return mailbox(name, address)
  }).join(', ')
}
export function who(actor: unknown): string {
  if (!actor || typeof actor !== 'object') return ''
  const { name, address } = actor as { name?: unknown; address?: unknown }
  return mailbox(name, address)
}
export function bytes(v: unknown): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return ''
  return v >= 1048576 ? `${(v / 1048576).toFixed(1)} MB` : `${Math.ceil(v / 1024)} KB`
}
export function stamp(v: unknown): string { return v ? String(v).replace('T', ' ').slice(0, 19) : '—' }
/** Compact time for list rows: clock today, yesterday label, else month-day. */
export function shortStamp(v: unknown, tr?: Translate): string {
  if (!v) return ''
  const raw = String(v).replace('T', ' ')
  const day = raw.slice(0, 10)
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  if (day === today) return raw.slice(11, 16)
  const yesterday = new Date(now.getTime() - 86_400_000)
  const ymd = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
  if (day === ymd) return tr ? tr('time.yesterday') : 'Yesterday'
  return raw.slice(5, 10)
}
export const rid = () => globalThis.crypto?.randomUUID?.() ?? `ui-${Date.now()}-${Math.random().toString(36).slice(2)}`
export function stateLabel(s: unknown, tr?: Translate): string {
  const key = copy(s)
  if (stateKeys.has(key)) return tr ? tr(`state.${key}`) : key
  return key || (tr ? tr('state.unknown') : 'unknown')
}
export function stateTone(s: unknown): Tone { return tones[copy(s)] || 'neutral' }

export async function fileToBase64(file: Blob): Promise<string> {
  const data = await file.arrayBuffer()
  const view = new Uint8Array(data)
  let binary = ''
  for (let i = 0; i < view.length; i += 32768) binary += String.fromCharCode(...view.subarray(i, i + 32768))
  return btoa(binary)
}
export function decodePreview(b64: unknown): { ok: true; text: string } | { ok: false } {
  try {
    if (typeof b64 !== 'string') throw new Error('preview')
    const bin = atob(b64)
    const arr = Uint8Array.from(bin, c => c.charCodeAt(0))
    return { ok: true, text: new TextDecoder('utf-8', { fatal: false }).decode(arr) }
  } catch { return { ok: false } }
}

/** Turn a host base64 payload into a local Blob without any remote URL. */
export function base64ToBlob(b64: string, contentType: string): Blob {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: contentType || 'application/octet-stream' })
}

/** Prevent path separators or control characters from becoming a download path hint. */
export function safeFileName(raw: string): string {
  const name = raw.replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '_').replace(/^\.+/, '_').trim().slice(0, 240)
  return name || 'attachment'
}
/** Split a mailbox list on separators outside quoted names and angle brackets.
 * A display-name fragment stays one recipient; malformed input is preserved for the host to validate and report. */
export function splitAddressList(value: string): string[] {
  const text = copy(value)
  const items: string[] = []
  let start = 0, quoted = false, bracketed = false, escaped = false
  const push = (end: number) => { const item = text.slice(start, end).trim(); if (item) items.push(item) }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (escaped) { escaped = false; continue }
    if (quoted && c === '\\') { escaped = true; continue }
    if (c === '"' && !bracketed) { quoted = !quoted; continue }
    if (quoted) continue
    if (c === '<' && !bracketed) { bracketed = true; continue }
    if (c === '>' && bracketed) { bracketed = false; continue }
    if (!bracketed && (c === ',' || c === ';' || c === '\n' || c === '\r')) { push(i); start = i + 1 }
  }
  push(text.length)
  // Older input also accepted space-separated bare addresses. Never split a named mailbox on its spaces.
  return items.flatMap(item => item.includes('<') || item.startsWith('"') ? [item] : item.split(/[\t ]+/).filter(Boolean))
}

/** Stable field-level validation detail returned by the host for `invalid_request`. */
export interface FieldErrorDetail {
  readonly field: string
  readonly reason: string
}

/** Read a field-level validation detail without assuming any particular host error class. */
export function fieldErrorDetail(e: unknown): FieldErrorDetail | null {
  if (!e || typeof e !== 'object') return null
  const record = e as { code?: unknown; detail?: unknown }
  if (record.code !== 'invalid_request') return null
  const detail = record.detail
  if (!detail || typeof detail !== 'object') return null
  const field = (detail as { field?: unknown }).field
  if (typeof field !== 'string' || field === '') return null
  const reason = (detail as { reason?: unknown }).reason
  return { field, reason: typeof reason === 'string' && reason !== '' ? reason : 'invalid' }
}

/**
 * Localize known host error codes; a stable `detail.field`/`reason` refines field
 * validation failures, and other `detail.reason` values (AI model missing, AI
 * disabled, content too long, pending delivery) give an actionable next step
 * instead of a generic invalid-request line.
 */
export function errorText(e: unknown, tr?: Translate): string {
  const code = e && typeof e === 'object' ? (e as { code?: unknown }).code : undefined
  const message = e instanceof Error ? e.message : copy(e)
  const detail = (e as { detail?: unknown } | null)?.detail
  const record = detail && typeof detail === 'object' ? detail as { serverCode?: unknown; reason?: unknown; field?: unknown } : undefined
  const server = record?.serverCode
  const reason = typeof record?.reason === 'string' ? record.reason : ''
  const field = typeof record?.field === 'string' ? record.field : ''
  if (tr) {
    if (field !== '') {
      const specificKey = `error.field.${field}.${reason === '' ? 'invalid' : reason}`
      const specific = tr(specificKey, '')
      if (specific && specific !== specificKey) return specific
      const fallbackKey = `error.field.${field}.invalid`
      const fallback = tr(fallbackKey, '')
      if (fallback && fallback !== fallbackKey) return fallback
      const generic = tr('error.field.invalid', '')
      if (generic && generic !== 'error.field.invalid') return generic
    }
    const reasonKey = reason === 'no_model' ? 'ai.error.noModel'
      : reason === 'ai_disabled' ? 'ai.error.disabled'
        : reason === 'too_long' && field === '' ? 'ai.error.tooLong'
          : reason === 'pending_delivery' ? 'accounts.error.pendingDelivery'
            : ''
    if (reasonKey !== '') {
      const refined = tr(reasonKey, '')
      if (refined && refined !== reasonKey) return refined
    }
    if (typeof code === 'string' && code !== '') {
      const localized = tr(`error.code.${code}`, '')
      if (localized && localized !== `error.code.${code}`) return localized
    }
  }
  return typeof server === 'string' && server !== '' ? `${message} (${server})` : message
}
export function isConflict(e: unknown): boolean { return !!e && typeof e === 'object' && (e as { code?: unknown }).code === 'revision_conflict' }

/** Subject prefixes that already mark a reply/forward; used to avoid stacking `回复：Re:`. */
const REPLY_SUBJECT_PREFIXES = [/^re\s*[:：]/i, /^\u56de\u590d\s*[:：]/, /^re:/i]
const FORWARD_SUBJECT_PREFIXES = [/^fwd?\s*[:：]/i, /^\u8f6c\u53d1\s*[:：]/]

/**
 * Prefix a reply/forward subject once; an already-prefixed subject keeps its original text.
 * @param kind - reply/reply_all/forward.
 * @param subject - original message subject.
 * @param replyPrefix - localized reply prefix (`回复：`, `Re: `).
 * @param forwardPrefix - localized forward prefix (`转发：`, `Fwd: `).
 */
export function prefixedSubject(kind: 'reply' | 'reply_all' | 'forward', subject: unknown, replyPrefix: string, forwardPrefix: string): string {
  const original = copy(subject).trim()
  if (kind === 'forward') {
    if (FORWARD_SUBJECT_PREFIXES.some(pattern => pattern.test(original))) return original
    return `${forwardPrefix}${original}`
  }
  if (REPLY_SUBJECT_PREFIXES.some(pattern => pattern.test(original))) return original
  return `${replyPrefix}${original}`
}
