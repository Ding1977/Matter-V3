import { simpleParser } from 'mailparser'
import type { AddressObject, ParsedMail } from 'mailparser'
import { htmlToText } from 'html-to-text'
import type { EmailAddress, HydratedBody, ParsedAttachment } from '../domain/types.ts'
import { MailError } from '../domain/errors.ts'
import { sanitizeMailHtml } from './sanitize.ts'

const MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024
const MAX_TOTAL_ATTACHMENT_BYTES = 64 * 1024 * 1024
const MAX_RAW_BYTES = 64 * 1024 * 1024
const MAX_BODY_TEXT = 500_000

function addresses(value: AddressObject | AddressObject[] | undefined): EmailAddress[] {
  if (!value) return []
  const groups = Array.isArray(value) ? value : [value]
  return groups.flatMap(g => g.value).filter(a => typeof a.address === 'string' && a.address.trim() !== '').map(a => ({ name: (a.name ?? '').slice(0, 120), address: (a.address ?? '').trim().toLowerCase().slice(0, 320) }))
}
function oneId(value: string | undefined): string | null {
  if (!value) return null
  const first = value.trim().split(/\s+/)[0]
  return first && first.length <= 500 ? first : null
}
function normalizeText(text: string): string { return text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').slice(0, MAX_BODY_TEXT) }
function contentId(value: string | undefined): string | null {
  if (!value) return null
  return value.trim().replace(/^<|>$/g, '').slice(0, 500) || null
}
function isInlineImage(att: NonNullable<ParsedMail['attachments']>[number]): boolean {
  const ct = (att.contentType ?? '').toLowerCase()
  return ct.startsWith('image/') && att.contentDisposition === 'inline'
}

/**
 * Parse one raw RFC 822 message without following cid: into inline data URLs or executing HTML.
 * Throws safe MailError codes; parser messages are not passed through because they may quote content.
 */
export async function parseRawMessage(raw: Buffer, maxAttachmentBytes = MAX_ATTACHMENT_BYTES): Promise<HydratedBody> {
  if (raw.length > MAX_RAW_BYTES) throw new MailError('invalid_request', 'This message is too large to open safely.')
  let parsed: ParsedMail
  try {
    parsed = await simpleParser(raw, {
      skipTextToHtml: true, skipTextLinks: true, skipHtmlToText: true,
      maxHtmlLengthToParse: 2 * 1024 * 1024, maxHeadSize: 1024 * 1024, maxChildNodes: 256,
      keepCidLinks: true,
    })
  } catch {
    throw new MailError('invalid_request', 'This message could not be parsed.')
  }
  const htmlRaw = typeof parsed.html === 'string' ? parsed.html : ''
  const plainRaw = typeof parsed.text === 'string' ? parsed.text : ''
  let html: string | null = null
  let remoteImagesBlocked = 0
  if (htmlRaw) {
    const sanitized = sanitizeMailHtml(htmlRaw)
    html = sanitized.html; remoteImagesBlocked = sanitized.remoteImagesBlocked
  }
  let bodyText = normalizeText(plainRaw || (htmlRaw ? htmlToText(htmlRaw, { wordwrap: false, limits: { maxDepth: 100 } }) : ''))
  if (!bodyText.trim() && !htmlRaw && !plainRaw) bodyText = ''
  const attachments: ParsedAttachment[] = []
  let total = 0
  for (const a of parsed.attachments ?? []) {
    const bytes = Buffer.isBuffer(a.content) ? a.content : Buffer.alloc(0)
    total += bytes.length
    if (bytes.length > maxAttachmentBytes || total > MAX_TOTAL_ATTACHMENT_BYTES) throw new MailError('invalid_request', 'Message attachments exceed the allowed size.')
    const ctype = (a.contentType ?? 'application/octet-stream').toLowerCase().slice(0, 200)
    const disposition = a.contentDisposition === 'inline' ? 'inline' : 'attachment'
    attachments.push({ filename: (a.filename ?? 'attachment').slice(0, 500), contentType: ctype, contentDisposition: disposition, contentId: contentId(a.cid), size: bytes.length, bytes, isImage: isInlineImage(a) || (disposition === 'inline' && ctype.startsWith('image/')) })
  }
  const subject = parsed.subject ?? null
  const date = parsed.date && !Number.isNaN(parsed.date.getTime()) ? parsed.date.toISOString() : null
  return {
    subject, from: addresses(parsed.from), to: addresses(parsed.to), cc: addresses(parsed.cc), bcc: addresses(parsed.bcc), replyTo: addresses(parsed.replyTo),
    rfcMessageId: oneId(parsed.messageId), inReplyTo: oneId(parsed.inReplyTo), references: Array.isArray(parsed.references) ? parsed.references.filter((r): r is string => typeof r === 'string' && r.length > 0).slice(0, 50).map(r => r.slice(0, 500)) : [],
    date, bodyText: bodyText.slice(0, MAX_BODY_TEXT), bodyHtml: html, remoteImagesBlocked, attachments,
  }
}
