import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'
import { renderEmailHtml } from '../vendor/blocks/render-html.ts'
import type { Account, SendSnapshot } from '../domain/types.ts'
import { plainTextToBlocks } from '../domain/plain-blocks.ts'
import { MailError } from '../domain/errors.ts'
import type { MimeComposer } from '../domain/types.ts'

/**
 * Turn a frozen draft snapshot into immutable RFC 5322 bytes.
 * Files are bytes already validated by MailService; no filesystem or URL access is enabled.
 */
export class DraftMimeComposer implements MimeComposer {
  constructor(private readonly readAttachment: (attachment: { id: string; filename: string; size: number; contentType: string }) => Buffer) {}

  async compose(snapshot: SendSnapshot, _account: Account, domain: string): Promise<{ rfcMessageId: string; raw: Buffer }> {
    const rfcMessageId = `<${randomUUID()}@${domain.replace(/[^a-z0-9.-]/gi, '') || 'localhost'}>`
    const text = snapshot.body
    if (typeof text !== 'string' || text.length > 500_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) {
      throw new MailError('invalid_request', 'Draft text cannot be sent.')
    }
    // Nodemailer's MailComposer only exposes header-safe addresses; re-check to prevent CR/LF header injection.
    const clean = (address: { name: string; address: string }): { name: string; address: string } => {
      if (/[\r\n\u0000]/.test(address.address) || /[\r\n]/.test(address.name) || !/^[^\s@<>]+@[^\s@<>]+$/.test(address.address)) throw new MailError('invalid_request', 'An email address is not valid.')
      return { name: address.name, address: address.address }
    }
    const from = clean(snapshot.from)
    const to = snapshot.to.map(clean); const cc = snapshot.cc.map(clean); const bcc = snapshot.bcc.map(clean)
    if (to.length + cc.length + bcc.length === 0) throw new MailError('invalid_request', 'At least one recipient is required.')
    const attachments = snapshot.attachments.map(a => {
      const content = this.readAttachment(a)
      if (content.length !== a.size) throw new MailError('unavailable', 'An attachment changed before sending.')
      return { filename: basename(a.filename).replace(/[\r\n]/g, '_'), contentType: a.contentType, content }
    })
    // A snapshot frozen before block trees existed derives paragraphs from its text body.
    const frozen = Array.isArray(snapshot.blocks) ? snapshot.blocks : []
    const blocks = frozen.length > 0 || text.trim() === '' ? frozen : plainTextToBlocks(text)
    const html = renderEmailHtml(blocks, { title: (snapshot.subject ?? '').replace(/[\r\n]/g, ' ') })
    // Never copy arbitrary snapshot properties into headers. Reply headers are message ids only.
    const id = (value: string | null | undefined): string | undefined => value && /^<[^\r\n<>]+>$/.test(value) ? value : undefined
    const mail = {
      from, to, cc, bcc, subject: snapshot.subject.replace(/[\r\n^]/g, ' ') ?? '',
      text,
      html,
      ...(attachments.length > 0 ? { attachments } : {}),
      messageId: rfcMessageId,
      ...(id(snapshot.inReplyTo) ? { inReplyTo: id(snapshot.inReplyTo) } : {}),
      ...(snapshot.references.length > 0 ? { references: snapshot.references.filter((r): r is string => Boolean(id(r))).join(' ') } : {}),
      disableFileAccess: true, disableUrlAccess: true, xMailer: false as const,
    }
    const raw = await new MailComposer(mail).compile().build()
    return { rfcMessageId, raw }
  }
}
