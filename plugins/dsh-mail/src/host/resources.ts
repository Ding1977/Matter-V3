import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import { DEFAULT_AI_ENABLED, DEFAULT_MAX_ATTACHMENT_BYTES, DEFAULT_MAX_REQUEST_BYTES, DEFAULT_REMOTE_IMAGE_POLICY, DEFAULT_RETENTION_DAYS, MAX_REQUEST_BYTES, OWNER_ID_PATTERN, type Config } from './config.ts'
import { credentialAdapterFrom } from './credentials.ts'
import { MailError } from '../domain/errors.ts'
import type { Actor, DeliveryJob, DeliveryTransport, MailOperations } from '../domain/types.ts'
import type { CredentialStore } from '../runtime/credentials.ts'
import { ImapFlowAdapter } from '../protocol/imap.ts'
import { MailService } from '../service/mail-service.ts'
import type { MimeComposer } from '../domain/types.ts'
import { DraftMimeComposer } from '../protocol/mime.ts'
import { PrivateBlobStore, MailStore } from '../storage/sqlite.ts'
import type { CacheSettings } from '../storage/port.ts'
import { SmtpTransport } from '../protocol/smtp.ts'
import { UnavailableAiProvider, type AiProvider } from '../ai/provider.ts'
import { MailAiService } from '../service/ai-service.ts'
import { mailSettingsDomain, type MailSettingsDomain } from './settings-domain.ts'
import type { MailSettingsPort } from '../service/mail-service.ts'

export type HostConfig = Config

export interface HostResourceOverrides {
  credentials?: CredentialStore
  mime?: MimeComposer
  /** null disables server-backed mailbox operations. */
  operations?: MailOperations | null
  /** null disables SMTP delivery; confirmations still queue jobs. */
  transport?: DeliveryTransport | null
  /** AI provider seam; default is unavailable until the host supplies the DSH LLM bridge. */
  aiProvider?: AiProvider
  now?: () => string
}

export interface HostResourceInit {
  config?: Partial<Config> | undefined
  /** The actual host credential record service, if installed. Never a keychain object. */
  credentialsProvider?: unknown
  /** The host storageDomain facility, when the profile provides it. */
  storageDomain?: { open(spec: typeof mailSettingsDomain): Promise<MailSettingsDomain> } | null
  overrides?: HostResourceOverrides
}

interface DraftAttachmentRow {
  id: string
  draft_id: string
  filename: string
  content_type: string
  size: number
  storage_path: string
  sha256: string
}

type ResourcePhase = 'active' | 'closing' | 'closed'

/**
 * One mailbox authority per plugin instance. Owns the local database, private
 * blobs and the single MailService; HTTP and tools never construct their own.
 */
export class HostResources {
  readonly service: MailService
  readonly ai: MailAiService
  readonly config: Readonly<Required<Config>>
  private readonly store: MailStore
  private phase: ResourcePhase = 'active'
  private inflight = 0
  private readonly drained: Array<() => void> = []
  private readonly shutdown = new AbortController()
  private queueRun: Promise<DeliveryJob[]> | null = null
  private closePromise: Promise<void> | null = null
  private ready: Promise<void> = Promise.resolve()
  private settingsDomain: MailSettingsDomain | null = null

  constructor(init: HostResourceInit = {}) {
    const raw = init.config ?? {}
    const dataDir = raw.dataDir === undefined ? dshPath({ category: 'data' }, 'dsh-mail') : raw.dataDir
    if (typeof dataDir !== 'string' || dataDir.length === 0 || dataDir.length > 4096 || /\0/.test(dataDir)) throw new MailError('invalid_request', 'Host mail configuration is invalid.')
    const ownerId = raw.ownerId === undefined ? 'dsh-owner' : raw.ownerId
    if (typeof ownerId !== 'string' || !OWNER_ID_PATTERN.test(ownerId)) throw new MailError('invalid_request', 'Host mail configuration is invalid.')
    const maxRequestBytes = raw.maxRequestBytes === undefined ? DEFAULT_MAX_REQUEST_BYTES : raw.maxRequestBytes
    if (typeof maxRequestBytes !== 'number' || !Number.isSafeInteger(maxRequestBytes) || maxRequestBytes < 1024 || maxRequestBytes > MAX_REQUEST_BYTES) throw new MailError('invalid_request', 'Host mail configuration is invalid.')
    const retentionDays = raw.retentionDays === undefined ? DEFAULT_RETENTION_DAYS : raw.retentionDays
    if (typeof retentionDays !== 'number' || !Number.isInteger(retentionDays) || retentionDays < 0 || retentionDays > 3650) throw new MailError('invalid_request', 'Host mail configuration is invalid.')
    const maxAttachmentBytes = raw.maxAttachmentBytes === undefined ? DEFAULT_MAX_ATTACHMENT_BYTES : raw.maxAttachmentBytes
    if (typeof maxAttachmentBytes !== 'number' || !Number.isInteger(maxAttachmentBytes) || maxAttachmentBytes < 1024 || maxAttachmentBytes > DEFAULT_MAX_ATTACHMENT_BYTES) throw new MailError('invalid_request', 'Host mail configuration is invalid.')
    const remoteImagePolicy = raw.remoteImagePolicy === undefined ? DEFAULT_REMOTE_IMAGE_POLICY : raw.remoteImagePolicy
    if (remoteImagePolicy !== 'block' && remoteImagePolicy !== 'allow') throw new MailError('invalid_request', 'Host mail configuration is invalid.')
    const aiEnabled = raw.aiEnabled === undefined ? DEFAULT_AI_ENABLED : raw.aiEnabled
    if (typeof aiEnabled !== 'boolean') throw new MailError('invalid_request', 'Host mail configuration is invalid.')
    this.config = Object.freeze({ dataDir, ownerId, maxRequestBytes, retentionDays, maxAttachmentBytes, remoteImagePolicy, aiEnabled })
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    try { chmodSync(dataDir, 0o700) } catch { /* an existing directory may belong to a different policy */ }
    let store: MailStore | null = null
    try {
      store = new MailStore(join(dataDir, 'mail.sqlite'))
      this.store = store
      const blobs = new PrivateBlobStore(join(dataDir, 'blobs'))
      const overrides = init.overrides ?? {}
      const credentials = overrides.credentials ?? credentialAdapterFrom(init.credentialsProvider)
      const mime = overrides.mime ?? new DraftMimeComposer(snapshot => this.readAttachmentBytes(snapshot, blobs))
      const operations = overrides.operations === undefined ? new ImapFlowAdapter() : overrides.operations
      const transport = overrides.transport === undefined ? new SmtpTransport() : overrides.transport
      this.service = new MailService({
        store, blobs, credentials, mime,
        maxRequestBytes,
        ...(operations === null ? {} : { operations }),
        ...(transport === null ? {} : { transport }),
        ...(overrides.now === undefined ? {} : { now: overrides.now }),
      })
      this.ai = new MailAiService({ mail: this.service, provider: overrides.aiProvider ?? new UnavailableAiProvider() })
      // Seed tunable defaults from Config on first activation; stored user choices win afterwards.
      try {
        const stored = this.store.get<{ value: string }>("SELECT value FROM settings WHERE key = 'cache'")?.value
        if (stored === undefined && (raw.retentionDays !== undefined || raw.maxAttachmentBytes !== undefined || raw.remoteImagePolicy !== undefined || raw.aiEnabled !== undefined)) {
          this.store.withTransaction(() => { this.store.writeSettings({ retentionDays, maxBodyChars: 2_000_000, maxAttachmentBytes, remoteImagePolicy, aiEnabled }, this.ownerActor(), this.nowIso()) })
        }
      } catch { /* seeding defaults must not block activation */ }
      try { this.service.pruneBodies() } catch { /* cache retention maintenance must not block activation */ }
      try { this.store.pruneLedger() } catch { /* audit retention maintenance must not block activation */ }
      this.ready = this.attachStorageDomain(init.storageDomain ?? null, this.store)
    } catch (error) {
      try { store?.close() } catch { /* construction failed; do not mask the safe failure */ }
      throw error instanceof MailError ? error : new MailError('unavailable', 'Mail storage could not be initialized.')
    }
  }

  /** The only actor accepted from HTTP. It is chosen by host configuration, never from a request. */
  ownerActor(): Actor { return { kind: 'user', id: this.config.ownerId } }

  private readAttachmentBytes(snapshot: { id: string; filename: string; contentType: string; size: number }, blobs: PrivateBlobStore): Buffer {
    const row = this.store.get<DraftAttachmentRow>('SELECT * FROM draft_attachments WHERE id = ?', snapshot.id)
    if (!row || row.filename !== snapshot.filename || row.content_type !== snapshot.contentType || row.size !== snapshot.size) {
      throw new MailError('unavailable', 'An attachment changed before sending.')
    }
    let bytes: Buffer
    try { bytes = blobs.read(row.storage_path) } catch { throw new MailError('unavailable', 'An attachment changed before sending.') }
    if (bytes.length !== row.size || createHash('sha256').update(bytes).digest('hex') !== row.sha256) throw new MailError('unavailable', 'An attachment changed before sending.')
    return bytes
  }

  private nowIso(): string { return new Date().toISOString() }

  /**
   * When the host provides `ctx.storageDomain`, keep the small settings record
   * there (schema-validated KV domain). First open migrates the existing SQLite
   * settings value once; mail bodies, attachments and the audit ledger stay in
   * SQLite for transactional/relational reasons documented in the README.
   */
  private async attachStorageDomain(facility: HostResourceInit['storageDomain'], store: MailStore): Promise<void> {
    if (!facility || typeof facility.open !== 'function') return
    try {
      const domain = await facility.open(mailSettingsDomain)
      this.settingsDomain = domain
      const table = domain.table('settings')
      let record = table.get('cache')
      if (record === undefined) {
        const current = store.settings()
        record = { retentionDays: current.retentionDays, maxAttachmentBytes: current.maxAttachmentBytes, remoteImagePolicy: current.remoteImagePolicy, aiEnabled: current.aiEnabled }
        await table.put('cache', record)
      }
      let current: CacheSettings = { retentionDays: record.retentionDays, maxBodyChars: 2_000_000, maxAttachmentBytes: record.maxAttachmentBytes, remoteImagePolicy: record.remoteImagePolicy, aiEnabled: record.aiEnabled }
      const port: MailSettingsPort = {
        read: () => current,
        write: async (value, actor, at) => {
          const nextRecord = { retentionDays: value.retentionDays, maxAttachmentBytes: value.maxAttachmentBytes, remoteImagePolicy: value.remoteImagePolicy, aiEnabled: value.aiEnabled }
          await table.put('cache', nextRecord)
          current = { ...value }
          void actor; void at
        },
      }
      this.service.attachSettingsPort(port)
    } catch {
      // A missing/unavailable storage backend falls back to the local SQLite
      // settings row; malformed records never silently discard data.
      this.service.attachSettingsPort(null)
      this.settingsDomain = null
    }
  }

  /** Guard every host-originated service call so closing cannot race a newly started operation. */
  async invoke<T>(work: (service: MailService, signal: AbortSignal) => Promise<T>): Promise<T> {
    await this.ready
    if (this.phase !== 'active') return Promise.reject(new MailError('unavailable', 'Mail is shutting down.'))
    this.inflight += 1
    let result: Promise<T>
    try { result = work(this.service, this.shutdown.signal) } catch (error) { result = Promise.reject(error) }
    return result.finally(() => {
      this.inflight -= 1
      if (this.phase !== 'active' && this.inflight === 0) {
        for (const resolve of this.drained.splice(0)) resolve()
      }
    })
  }

  /**
   * Explicit owner-requested delivery of queued jobs only. One pump per
   * resources; concurrent requests share it instead of claiming twice.
   * Never called by confirmSend or on a timer.
   */
  runDeliveryQueue(limit = 5): Promise<DeliveryJob[]> {
    if (this.queueRun) return this.queueRun
    const run = this.invoke(service => service.deliverQueue(this.ownerActor(), limit)).finally(() => {
      if (this.queueRun === run) this.queueRun = null
    })
    this.queueRun = run
    return run
  }

  /** Stop accepting work, wait for started calls to settle, then close the database once. Never deletes mail data. */
  dispose(): Promise<void> {
    if (this.closePromise) return this.closePromise
    if (this.phase === 'active') this.phase = 'closing'
    if (!this.shutdown.signal.aborted) this.shutdown.abort()
    this.closePromise = (async () => {
      if (this.inflight > 0) await new Promise<void>(resolve => { this.drained.push(resolve) })
      await this.ready
      if (this.settingsDomain) {
        try { await this.settingsDomain.close() } catch { /* the facility also closes domains on unmount */ }
        this.settingsDomain = null
      }
      if (this.phase !== 'closed') {
        this.phase = 'closed'
        try { this.store.close() } catch { /* closing an already closed database is harmless */ }
      }
    })()
    return this.closePromise
  }
}

export function createHostResources(init: HostResourceInit = {}): HostResources {
  return new HostResources(init)
}
