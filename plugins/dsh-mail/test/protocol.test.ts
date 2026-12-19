import test from 'node:test'
import assert from 'node:assert/strict'
import { DraftMimeComposer } from '../src/protocol/mime.ts'
import { simpleParser } from 'mailparser'
import type { SendSnapshot, Account } from '../src/domain/types.ts'

const account = { id: 'a1', email: 'dylan@example.com', displayName: 'Dylan', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true, createdAt: '2026-12-16T00:00:00.000Z' } as Account
function snapshot(extra: Partial<SendSnapshot> = {}): SendSnapshot {
  return { draftId: 'd1', revision: 2, accountId: account.id, from: { name: 'Dylan', address: 'dylan@example.com' }, to: [{ name: 'Bob', address: 'bob@example.net' }], cc: [{ name: '', address: 'carol@example.net' }], bcc: [{ name: '', address: 'hidden@example.net' }], subject: 'Q4 报价', body: 'Hello Bob,\n这是正文。\n.on its own line', blocks: [], inReplyTo: '<parent@example.net>', references: ['<root@example.net>', '<parent@example.net>'], attachments: [], ...extra }
}

test('MIME composition produces valid multipart text/attachments, keeps Bcc out of headers, and can be parsed back', async () => {
  const files = new Map([['at1', Buffer.from('报告正文')], ['at2', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])]])
  const composer = new DraftMimeComposer(a => files.get(a.id) as Buffer)
  const snap = snapshot({ attachments: [{ id: 'at1', filename: '季度报告.txt', contentType: 'text/plain', size: Buffer.byteLength('报告正文') }, { id: 'at2', filename: 'logo.png', contentType: 'image/png', size: 6 }].map(a => ({ ...a, sha256: '', downloaded: true })) })
  const { rfcMessageId, raw } = await composer.compose(snap, account, 'example.com')
  assert.match(rfcMessageId, /^<[a-f0-9-]+@example\.com>$/i)
  const text = raw.toString('utf8')
  const headerEnd = text.indexOf('\r\n\r\n'); const headers = text.slice(0, headerEnd)
  assert.ok(headers.includes('Message-ID: ' + rfcMessageId))
  assert.ok(headers.includes('In-Reply-To: <parent@example.net>'))
  assert.ok(/^References: .*<root@example\.net>.*<parent@example\.net>/m.test(headers))
  assert.equal(/\r?\nBcc:/i.test(headers), false, 'Bcc recipients must not appear in transmitted headers')
  assert.equal(/\r?\nX-Mailer:/i.test(headers), false)
  assert.equal(text.includes('hidden@example.net'), false)
  const parsed = await simpleParser(raw)
  assert.equal(parsed.subject, snap.subject)
  assert.equal((parsed.from as { value: Array<{ address?: string }> }).value[0]?.address, 'dylan@example.com')
  const addr = (v: unknown) => (Array.isArray(v) ? v : [v]).flatMap((x: { value?: Array<{ address?: string }> }) => (x.value ?? []).map(y => y.address))
  assert.deepEqual(addr(parsed.to), ['bob@example.net'])
  assert.deepEqual(addr(parsed.cc), ['carol@example.net'])
  assert.equal(parsed.text?.replace(/\r\n/g, '\n'), snap.body)
  assert.equal(parsed.attachments.length, 2)
  const names = parsed.attachments.map(a => a.filename).sort()
  assert.deepEqual(names, ['logo.png', '季度报告.txt'])
  const report = parsed.attachments.find(a => a.filename === '季度报告.txt')
  assert.equal(report?.content.toString('utf8'), '报告正文')
  assert.deepEqual([...(report?.content ?? [])].length, Buffer.byteLength('报告正文'))
  // Same snapshot produces the same message bytes apart from freshly generated Message-ID; no timestamps wander into attachments.
  const again = await composer.compose(snap, account, 'example.com')
  assert.equal(again.rfcMessageId === rfcMessageId, false)
  const parsedAgain = await simpleParser(again.raw)
  assert.equal(parsedAgain.attachments.find(a => a.filename === 'logo.png')?.content.toString('base64'), parsed.attachments.find(a => a.filename === 'logo.png')?.content.toString('base64'))
})

test('MIME composer rejects header injection, control characters and changed attachment bytes', async () => {
  const composer = new DraftMimeComposer(() => Buffer.from('x'))
  await assert.rejects(composer.compose(snapshot({ to: [{ name: '', address: 'bob@example.net\r\nBcc: evil@example.net' }] }), account, 'example.com'))
  await assert.rejects(composer.compose(snapshot({ from: { name: 'Dylan\r\nTo: evil@example.net', address: 'dylan@example.com' } }), account, 'example.com'))
  const folded = await composer.compose(snapshot({ subject: 'a\r\nBcc: evil@example.net' }), account, 'example.com')
  const headerBlock = folded.raw.toString().split('\r\n\r\n')[0] as string
  assert.equal(/^Bcc: evil/m.test(headerBlock), false, 'subject newlines must be folded rather than injecting a header')
  await assert.rejects(composer.compose(snapshot({ body: 'bad\u0000body' }), account, 'example.com'))
  await assert.rejects(composer.compose(snapshot({ attachments: [{ id: 'a', filename: 'x.txt', contentType: 'text/plain', size: 99, sha256: '0'.repeat(64), downloaded: true }] }), account, 'example.com'))
  await assert.rejects(composer.compose(snapshot({ to: [], cc: [], bcc: [] }), account, 'example.com'))
})
