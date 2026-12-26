import { createHash } from 'node:crypto'
import type { Block } from '../vendor/blocks/index.ts'
import type { SendSnapshot } from '../domain/types.ts'

/** The exact reviewed content that the owner confirms. Headers are transport-owned. */
export function contentDigest(snapshot: Pick<SendSnapshot, 'from' | 'to' | 'cc' | 'bcc' | 'subject' | 'body' | 'attachments'> & { readonly blocks?: Block[] }): string {
  const canonical = {
    from: snapshot.from,
    to: snapshot.to,
    cc: snapshot.cc,
    bcc: snapshot.bcc,
    subject: snapshot.subject,
    body: snapshot.body,
    attachments: [...snapshot.attachments].sort((a, b) => a.id.localeCompare(b.id)).map(a => ({ id: a.id, filename: a.filename, contentType: a.contentType, size: a.size, sha256: a.sha256 })),
    // Snapshots frozen before block trees existed keep their original digest input.
    ...(Array.isArray(snapshot.blocks) ? { blocks: snapshot.blocks } : {}),
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}
