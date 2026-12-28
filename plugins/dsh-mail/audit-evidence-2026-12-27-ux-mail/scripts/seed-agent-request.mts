/**
 * Seed an agent-authored draft + pending send request directly into the
 * isolated DSH data dir so the Review dialog can be checked for the
 * "Assistant request" label and owner-confirm button (previous P1 fix).
 * Uses MemoryCredentialStore (credentials are not needed for review/confirm;
 * confirm only freezes MIME). Never touches ~/.dsh.
 *
 * Usage: node --import tsx scripts/seed-agent-request.mts  (env: SEED_DATA_DIR, SEED_OUT)
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const mailDir = join(here, '..', '..')
const dataDir = process.env.SEED_DATA_DIR
if (!dataDir) throw new Error('SEED_DATA_DIR missing')
mkdirSync(dataDir, { recursive: true })
const { createHostResources } = await import(join(mailDir, 'src/host/resources.ts'))
const { MemoryCredentialStore } = await import(join(mailDir, 'src/runtime/credentials.ts'))
const { createMailTools } = await import(join(mailDir, 'src/tools/index.ts'))
const res = createHostResources({ config: { dataDir }, overrides: { credentials: new MemoryCredentialStore(), operations: null, transport: null } })
const owner = { kind: 'user', id: 'dsh-owner' }
const acc = await res.invoke(async s => s.addAccount(owner, {
  email: 'owner@example.test', displayName: 'Owner Tester', imapHost: '127.0.0.1', imapPort: 993, imapSecure: true,
  smtpHost: '127.0.0.1', smtpPort: 465, smtpSecure: true,
  imapUsername: 'owner@example.test', imapPassword: 'fake-mock-pass', smtpUsername: 'owner@example.test', smtpPassword: 'fake-mock-pass',
}))
await res.invoke(s => s.setGrant(owner, acc.id, { read: true, draft: true, organize: false, trash: false }))
const tools = createMailTools(res.service)
const call = (name: string, args: any) => tools.find(t => t.name === name)!.execute(args, { agent: { id: 'agent-review-1' }, signal: new AbortController().signal } as any)
const draft: any = await call('mail_create_draft', { accountId: acc.id, kind: 'new', to: ['bob@example.net'], subject: 'Assistant draft for review', body: 'This draft was written by the assistant and awaits owner confirmation.', requestId: 'agent-seed-1' })
const req: any = await call('mail_request_send', { draftId: draft.draft.id, expectedRevision: draft.draft.revision, requestId: 'agent-seed-send-1' })
const out = process.env.SEED_OUT
const info = { accountId: acc.id, draftId: draft.draft.id, requestId: req.sendRequest.id, requestedBy: req.sendRequest.requestedBy, status: req.sendRequest.status }
if (out) writeFileSync(out, JSON.stringify(info, null, 1))
console.log(JSON.stringify(info))
await res.dispose()
