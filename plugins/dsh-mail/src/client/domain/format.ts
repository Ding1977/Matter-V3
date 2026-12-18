export type Tone = 'primary' | 'secondary' | 'tertiary' | 'brand' | 'danger' | 'success' | 'warn' | 'done' | 'neutral' | 'oncolor'

const labels: Record<string,string> = {
  open:'草稿',sent:'已记录送达',partial:'部分已记录',pending:'待审核',confirmed:'已确认，待投递',sending:'投递中',queued:'排队中',unknown:'结果不明，需核对',failed:'未送达',declined:'已拒绝',superseded:'已过期',cancelled:'已取消',
}
const tones: Record<string,Tone> = {sent:'success',partial:'warn',confirmed:'brand',sending:'brand',queued:'brand',pending:'warn',unknown:'warn',failed:'danger',declined:'neutral',superseded:'neutral',cancelled:'neutral',open:'neutral'}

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
    const { name, address } = v as {name?:unknown;address?:unknown}
    return mailbox(name, address)
  }).join(', ')
}
export function who(actor: unknown): string {
  if (!actor || typeof actor !== 'object') return ''
  const { name, address } = actor as {name?:unknown;address?:unknown}
  return mailbox(name, address)
}
export function bytes(v: unknown): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return ''
  return v >= 1048576 ? `${(v / 1048576).toFixed(1)} MB` : `${Math.ceil(v / 1024)} KB`
}
export function stamp(v: unknown): string { return v ? String(v).replace('T', ' ').slice(0, 19) : '—' }
/** Compact time for list rows: clock today, `昨天`, else month-day. */
export function shortStamp(v: unknown): string {
  if (!v) return ''
  const raw = String(v).replace('T', ' ')
  const day = raw.slice(0, 10)
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  if (day === today) return raw.slice(11, 16)
  const yesterday = new Date(now.getTime() - 86_400_000)
  const ymd = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
  if (day === ymd) return '昨天'
  return raw.slice(5, 10)
}
export const rid = () => globalThis.crypto?.randomUUID?.() ?? `ui-${Date.now()}-${Math.random().toString(36).slice(2)}`
export function stateLabel(s: unknown): string { return labels[copy(s)] || (copy(s) || '未知') }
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
 * A display-name fragment such as 林知秋 <lin@example.test> stays one recipient;
 * malformed input is preserved for the host to validate and report. */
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
export function errorText(e: unknown): string {
  const message = e instanceof Error ? e.message : copy(e)
  // A server status line explains a failure the generic message cannot; show it as a suffix.
  const detail = (e as { detail?: unknown } | null)?.detail
  const server = detail && typeof detail === 'object' ? (detail as { serverCode?: unknown }).serverCode : undefined
  return typeof server === 'string' && server !== '' ? `${message}（${server}）` : message
}
export function isConflict(e: unknown): boolean { return !!e && typeof e === 'object' && (e as {code?:unknown}).code === 'revision_conflict' }
