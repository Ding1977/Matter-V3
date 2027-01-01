import { MailError } from './errors.ts'
import type { Anchor, DraftKind, EmailAddress, FolderRole, Grant, ImapConfig, SmtpConfig } from './types.ts'

export const LIMITS = {
  displayName: 120,
  email: 320,
  subject: 998,
  body: 500_000,
  draftBody: 500_000,
  annotation: 8_000,
  requestId: 128,
  recipients: 100,
  pageSize: 50,
  attachmentBytes: 32 * 1024 * 1024,
  attachmentsPerDraft: 10,
  annotationQuote: 2_000,
  listLimit: 100,
} as const

export function invalid(message: string, detail?: unknown): never {
  throw new MailError('invalid_request', message, detail)
}

export function requireText(value: unknown, field: string, max: number, required = false): string {
  if (typeof value !== 'string') invalid(`${field} must be a string`)
  // No control characters except newlines and tabs, which long-form bodies need.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) invalid(`${field} contains control characters`)
  if (value.length > max) invalid(`${field} is too long`)
  if (required && value.trim().length === 0) invalid(`${field} is required`)
  return value
}

export function requireId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)) invalid(`${field} is invalid`)
  return value
}

export function requireInteger(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) invalid(`${field} is out of range`)
  return value
}

export function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') invalid(`${field} must be a boolean`)
  return value
}

const ADDRESS = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/

function quotedName(text: string): string {
  let name = ''
  for (let i = 1; i < text.length; i++) {
    const c = text[i]!
    if (c === '"') {
      if (i !== text.length - 1) invalid('email address is invalid')
      return name
    }
    if (c === '\\') {
      if (i + 1 >= text.length - 1) invalid('email address is invalid')
      name += text[++i]!
    } else name += c
  }
  invalid('email address is invalid')
}

export function parseAddress(value: unknown): EmailAddress {
  if (typeof value === 'string') {
    const text = value.trim()
    // Quoted-pair escapes can take two characters for one display-name character.
    if (text.length > LIMITS.email + 2 * LIMITS.displayName + 5) invalid('email address is too long')
    // Accept a single mailbox in either `addr@example.com` or `Name <addr@example.com>` form.
    if (text.startsWith('"')) {
      const close = text.lastIndexOf('"')
      if (close < 0) invalid('email address is invalid')
      const name = requireText(quotedName(text.slice(0, close + 1)), 'name', LIMITS.displayName).trim()
      const tail = text.slice(close + 1).trim()
      if (!tail.startsWith('<') || !tail.endsWith('>')) invalid('email address is invalid')
      return { name, address: parseAddress(tail.slice(1, -1).trim()).address }
    }
    const named = /^([^<>]*)<([^<>]+)>$/.exec(text)
    if (named) return { name: requireText(named[1]!.trim(), 'name', LIMITS.displayName).trim(), address: parseAddress(named[2]!.trim()).address }
    if (/[<>]/.test(text)) invalid('email address is invalid')
    if (text.length > LIMITS.email) invalid('email address is too long')
    if (!ADDRESS.test(text)) invalid('email address is invalid')
    return { name: '', address: text.toLowerCase() }
  }
  if (!value || typeof value !== 'object') invalid('email address is invalid')
  const a = value as Record<string, unknown>
  const address = requireText(a.address, 'address', LIMITS.email).trim().toLowerCase()
  if (!ADDRESS.test(address)) invalid('email address is invalid')
  return { name: requireText(a.name ?? '', 'name', LIMITS.displayName).trim(), address }
}

export function parseSubject(value: unknown): string {
  if (typeof value !== 'string') invalid('subject must be a string', { field: 'subject', reason: 'format' })
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) invalid('subject contains control characters', { field: 'subject', reason: 'format' })
  if (value.length > LIMITS.subject) invalid('subject is too long', { field: 'subject', reason: 'too_long' })
  return value
}

export function parseAddresses(value: unknown, field: string): EmailAddress[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > LIMITS.recipients) invalid(`${field} must be a list of addresses`, { field, reason: 'format' })
  return value.map(item => {
    try {
      return parseAddress(item)
    } catch (error) {
      if (error instanceof MailError && error.code === 'invalid_request') {
        const reason = /too long/i.test(error.message) ? 'too_long' : 'format'
        throw new MailError('invalid_request', error.message, { field, reason })
      }
      throw error
    }
  })
}

export function parseHost(value: unknown, field: string): string {
  const host = requireText(value, field, 253, true).trim()
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(host)) invalid(`${field} is not a valid hostname`)
  return host
}

export function parsePort(value: unknown, field: string): number {
  return requireInteger(value, field, 1, 65535)
}

export function parseImap(input: Pick<ImapConfig, 'host' | 'port' | 'secure' | 'username' | 'password'>): ImapConfig {
  return {
    host: parseHost(input.host, 'imapHost'), port: parsePort(input.port, 'imapPort'),
    secure: requireBoolean(input.secure, 'imapSecure'),
    username: requireText(input.username, 'imapUsername', 320, true), password: requireText(input.password, 'imapPassword', 2048, true),
  }
}

export function parseSmtp(input: SmtpConfig): SmtpConfig {
  return {
    host: parseHost(input.host, 'smtpHost'), port: parsePort(input.port, 'smtpPort'),
    secure: requireBoolean(input.secure, 'smtpSecure'),
    username: requireText(input.username, 'smtpUsername', 320, true), password: requireText(input.password, 'smtpPassword', 2048, true),
  }
}

export function parseAnchor(value: unknown, body?: string): Anchor {
  if (!value || typeof value !== 'object') invalid('anchor is invalid')
  const a = value as Record<string, unknown>
  if (a.type === 'message') return { type: 'message' }
  if (a.type !== 'selection') invalid('anchor is invalid')
  const start = requireInteger(a.start, 'anchor.start', 0, LIMITS.body)
  const end = requireInteger(a.end, 'anchor.end', 0, LIMITS.body)
  if (end <= start) invalid('anchor selection is empty')
  const quote = requireText(a.quote, 'anchor.quote', LIMITS.annotationQuote, true)
  if (quote.length > end - start || (body !== undefined && body.slice(start, end) !== quote)) invalid('anchor quote does not match the selected text')
  return { type: 'selection', start, end, quote }
}

export function parseGrant(value: unknown): Pick<Grant, 'read' | 'draft' | 'organize' | 'trash'> {
  if (!value || typeof value !== 'object') invalid('grant is invalid')
  const g = value as Record<string, unknown>
  return {
    read: requireBoolean(g.read, 'read'), draft: requireBoolean(g.draft, 'draft'),
    organize: requireBoolean(g.organize, 'organize'), trash: requireBoolean(g.trash, 'trash'),
  }
}

export function isDraftKind(value: unknown): value is DraftKind {
  return value === 'new' || value === 'reply' || value === 'reply_all' || value === 'forward'
}

/** Folder role inferred from IMAP special-use flags, then from the path leaf. */
export function inferRole(path: string, specialUse?: string | null): FolderRole {
  const s = (specialUse ?? '').toLowerCase()
  if (s === '\\inbox') return 'inbox'
  if (s === '\\sent') return 'sent'
  if (s === '\\drafts') return 'drafts'
  if (s === '\\trash') return 'trash'
  if (s === '\\archive' || s === '\\all') return 'archive'
  if (s === '\\junk') return 'junk'
  const leaf = path.split(/[\\/.]/).pop()?.toLowerCase() ?? ''
  if (path.toLowerCase() === 'inbox' || leaf === '收件箱') return 'inbox'
  if (['sent', 'sent items', 'sent messages', '已发送', '已发送邮件'].includes(leaf)) return 'sent'
  if (['drafts', 'draft', '草稿', '草稿箱'].includes(leaf)) return 'drafts'
  if (['trash', 'deleted', 'deleted items', 'deleted messages', 'bin', '废纸篓', '已删除', '垃圾箱'].includes(leaf)) return 'trash'
  if (['archive', 'archives', '归档', '存档'].includes(leaf)) return 'archive'
  if (['junk', 'junk email', 'spam', '垃圾邮件'].includes(leaf)) return 'junk'
  return 'custom'
}
