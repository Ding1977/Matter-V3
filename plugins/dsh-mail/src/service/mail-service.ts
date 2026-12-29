import { createHash, randomBytes } from 'node:crypto'
import type { Block } from '../vendor/blocks/index.ts'
import { MailError } from '../domain/errors.ts'
import { blocksToBody, preserveQuotedBlocks, resolveDraftBlocks, validateDraftBlocks } from '../domain/blocks.ts'
import { draftBodyPreview } from '../domain/preview.ts'
import { appendPlainTextBlocks } from '../domain/plain-blocks.ts'
import {
  LIMITS, inferRole, invalid, isDraftKind, parseAddresses, parseAnchor, parseGrant, parseHost, parsePort, requireInteger as parseIntegerRule, requireBoolean, requireText as requireTextRule,
} from '../domain/validate.ts'
import type {
  Account, AccountInput, AccountSecrets, AccountView, Actor, Annotation, AnnotationInput, AttachmentMeta, Change, DeliveryJob,
  DeliveryJobInternal, DeliveryRecipient, DeliveryTransport, Draft, DraftCreateInput, DraftKind, DraftSummary, DraftUpdateInput, Folder, Grant, HydratedBody,
  IncomingMessage, MailOperations, MessageDetail, MessageListQuery, MessageOpenResult, MessageSummary, Operation, OperationPage,
  MimeComposer, Page, Permission, SearchQuery, SendRequestView, SendSnapshot, SyncFolder,
} from '../domain/types.ts'
import type { CredentialStore } from '../runtime/credentials.ts'
import type { BlobStore, CacheSettings, MailRepository } from '../storage/port.ts'
import type { AnnotationRow, AttachmentRow, DeliveryJobRow, DraftAttachmentRow, DraftRow, FolderRow, MessageRow, SendRequestRow } from '../storage/port.ts'
// OperationRow now stays inside the repository } from '../storage/port.ts'
import { contentDigest } from '../protocol/content-digest.ts'
import { DeliveryConnectionError, DeliveryUncertainError } from '../protocol/delivery-errors.ts'
import { outcomeFromError, outcomeFromReceipt, retryableDeliveryCode, validatedStoredEvidence, type DeliveryOutcome } from '../protocol/delivery-outcome.ts'
import { SAFE_REMOTE_IMAGE_TYPE, blockedImageSources, secureFetchRemoteImage, type RemoteImageResult } from '../protocol/remote-image.ts'

/** MIME is produced by the host delivery runtime, never by HTTP or the model. */

export type RemoteImageFetcher = (url: string, signal?: AbortSignal) => Promise<RemoteImageResult>

export interface MailSettingsPort {
  read(): CacheSettings
  write(value: CacheSettings, actor: Actor, at: string): Promise<void>
}

export interface SettingsView extends CacheSettings {
  /** Effective owner request body limit (host Config.maxRequestBytes), read-only in the UI. */
  maxRequestBytes: number
}

export interface MailServiceDependencies {
  store: MailRepository
  credentials: CredentialStore
  blobs: BlobStore
  operations?: MailOperations | null
  transport?: DeliveryTransport | null
  mime: MimeComposer
  now?: () => string
  /** Override for protocol tests; production uses the guarded in-memory fetcher. */
  remoteImageFetcher?: RemoteImageFetcher
  /** When the host provides storageDomain, the settings record lives there instead of SQLite. */
  settingsPort?: MailSettingsPort
  /** Effective host request body limit reported in owner settings. */
  maxRequestBytes?: number
}

/**
 * The single authority over mail state. HTTP handlers and agent tools only
 * translate inputs and outputs. Every method takes a host-attested Actor.
 */
export class MailService {
  private readonly store: MailRepository
  private readonly credentials: CredentialStore
  private readonly blobs: BlobStore
  private operations: MailOperations | null
  private transport: DeliveryTransport | null
  private readonly mime: MimeComposer
  private readonly now: () => string
  private readonly remoteImageFetcher: RemoteImageFetcher
  private settingsPort: MailSettingsPort | null
  private readonly maxRequestBytes: number
  /** A claim older than this is surfaced as uncertain by other callers; it is never reassigned for another send. */
  private readonly deliveryLeaseMs: number

  constructor(deps: MailServiceDependencies & { deliveryLeaseMs?: number }) {
    this.store = deps.store
    this.credentials = deps.credentials
    this.blobs = deps.blobs
    this.operations = deps.operations ?? null
    this.transport = deps.transport ?? null
    this.mime = deps.mime
    this.now = deps.now ?? (() => new Date().toISOString())
    this.remoteImageFetcher = deps.remoteImageFetcher ?? ((url, signal) => secureFetchRemoteImage(url, signal ? { signal } : {}))
    this.settingsPort = deps.settingsPort ?? null
    this.maxRequestBytes = typeof deps.maxRequestBytes === 'number' && Number.isFinite(deps.maxRequestBytes) && deps.maxRequestBytes > 0 ? deps.maxRequestBytes : 48 * 1024 * 1024
    this.deliveryLeaseMs = typeof deps.deliveryLeaseMs === 'number' && Number.isFinite(deps.deliveryLeaseMs) && deps.deliveryLeaseMs > 0 ? deps.deliveryLeaseMs : 120_000
  }

  /** Swap the settings source once the host storage domain has opened. */
  attachSettingsPort(port: MailSettingsPort | null): void { this.settingsPort = port }

  settingsValue(): CacheSettings { return this.settingsPort ? this.settingsPort.read() : this.store.settings() }

  attachOperations(operations: MailOperations | null): void { this.operations = operations }
  attachTransport(transport: DeliveryTransport | null): void { this.transport = transport }

  // ── accounts and grants ──────────────────────────────────────────────
  async addAccount(caller: Actor, input: AccountInput): Promise<AccountView> {
    this.requireUser(caller, 'Only the mailbox owner can add accounts.')
    if (!input || typeof input !== 'object') invalid('account is invalid')
    const email = requireText(input.email, 'email', LIMITS.email, true).trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid('email address is invalid')
    const account: Account = {
      id: randomBytes(16).toString('hex'), email, displayName: requireText(input.displayName, 'displayName', LIMITS.displayName).trim(),
      imapHost: parseHost(input.imapHost, 'imapHost'), imapPort: parsePort(input.imapPort, 'imapPort'), imapSecure: requireBoolean(input.imapSecure, 'imapSecure'),
      smtpHost: parseHost(input.smtpHost, 'smtpHost'), smtpPort: parsePort(input.smtpPort, 'smtpPort'), smtpSecure: requireBoolean(input.smtpSecure, 'smtpSecure'),
      createdAt: this.now(),
    }
    const secrets: AccountSecrets = {
      imapUsername: requireText(input.imapUsername, 'imapUsername', 320, true), imapPassword: requireText(input.imapPassword, 'imapPassword', 2048, true),
      smtpUsername: requireText(input.smtpUsername, 'smtpUsername', 320, true), smtpPassword: requireText(input.smtpPassword, 'smtpPassword', 2048, true),
    }
    // The external credential is stored first; if the local transaction fails the credential is removed.
    await this.credentials.set(account.id, secrets)
    try {
      this.store.withTransaction(() => {
        this.store.insertAccount({
          id: account.id, email: account.email, display_name: account.displayName,
          imap_host: account.imapHost, imap_port: account.imapPort, imap_secure: +account.imapSecure,
          smtp_host: account.smtpHost, smtp_port: account.smtpPort, smtp_secure: +account.smtpSecure,
          created_at: account.createdAt,
        })
        this.store.insertGrant(account.id)
        this.store.record(caller, 'account.add', 'account', account.id, 'Added mail account', account.id, account.createdAt)
      })
    } catch (error) {
      await this.credentials.delete(account.id).catch(() => undefined)
      throw error
    }
    return this.accountView(account, caller)
  }

  async listAccounts(caller: Actor, opts?: { readableOnly?: boolean }): Promise<AccountView[]> {
    const rows = this.store.listAccounts()
    const views = rows.map(row => this.accountView(toAccount(row), caller))
    // An assistant never learns the existence, address or grant of accounts it cannot read.
    const readableOnly = opts?.readableOnly === true || caller.kind === 'agent'
    return readableOnly ? views.filter(view => view.allowed) : views
  }

  async getGrant(caller: Actor, accountId: string): Promise<Grant> {
    this.requireUser(caller, 'Only the mailbox owner can inspect assistant grants.')
    await this.requireAccount(accountId)
    return this.grant(accountId)
  }

  /**
   * Change an account's connection settings and credentials.
   *
   * A wrong authorisation code leaves the account unusable, so the owner must be able
   * to correct it without deleting the mailbox and losing its cache. Secrets are
   * replaced in the credential store; the row keeps its id, grants and cached mail.
   */
  async updateAccount(caller: Actor, accountId: string, input: AccountInput): Promise<AccountView> {
    this.requireUser(caller, 'Only the mailbox owner can change accounts.')
    const current = await this.account(requireText(accountId, 'accountId', 80, true))
    if (!input || typeof input !== 'object') invalid('account is invalid')
    const email = requireText(input.email, 'email', LIMITS.email, true).trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid('email address is invalid')
    const next: Account = {
      ...current, email, displayName: requireText(input.displayName, 'displayName', LIMITS.displayName).trim(),
      imapHost: parseHost(input.imapHost, 'imapHost'), imapPort: parsePort(input.imapPort, 'imapPort'), imapSecure: requireBoolean(input.imapSecure, 'imapSecure'),
      smtpHost: parseHost(input.smtpHost, 'smtpHost'), smtpPort: parsePort(input.smtpPort, 'smtpPort'), smtpSecure: requireBoolean(input.smtpSecure, 'smtpSecure'),
    }
    const secrets: AccountSecrets = {
      imapUsername: requireText(input.imapUsername, 'imapUsername', 320, true), imapPassword: requireText(input.imapPassword, 'imapPassword', 2048, true),
      smtpUsername: requireText(input.smtpUsername, 'smtpUsername', 320, true), smtpPassword: requireText(input.smtpPassword, 'smtpPassword', 2048, true),
    }
    await this.credentials.set(current.id, secrets)
    try {
      this.store.withTransaction(() => {
        this.store.updateAccount({
          id: current.id, email: next.email, display_name: next.displayName,
          imap_host: next.imapHost, imap_port: next.imapPort, imap_secure: +next.imapSecure,
          smtp_host: next.smtpHost, smtp_port: next.smtpPort, smtp_secure: +next.smtpSecure,
          created_at: current.createdAt,
        })
        this.store.record(caller, 'account.update', 'account', current.id, 'Updated mail account settings', current.id, this.now())
      })
    } catch (error) {
      // Keep the previous credentials usable if the row could not be updated.
      await this.credentials.set(current.id, await this.credentials.get(current.id).catch(() => secrets)).catch(() => undefined)
      throw error
    }
    return this.accountView(next, caller)
  }

  async setGrant(caller: Actor, accountId: string, input: Omit<Grant, 'accountId'>): Promise<Grant> {
    this.requireUser(caller, 'Only the mailbox owner can change assistant permissions.')
    await this.requireAccount(accountId)
    const parsed = parseGrant(input)
    // organize/trash are meaningful only on accounts the assistant may read.
    if ((parsed.organize || parsed.trash) && !parsed.read) invalid('Assistant organize and trash permissions require read permission')
    this.store.withTransaction(() => {
      this.store.updateGrant(accountId, { read: +parsed.read, draft: +parsed.draft, organize: +parsed.organize, trash: +parsed.trash })
      this.store.record(caller, 'grant.update', 'grant', accountId, 'Updated assistant permissions', accountId, this.now(), 'account', 'grant.updated')
    })
    return { accountId, ...parsed }
  }

  async testAccount(caller: Actor, accountId: string): Promise<{ imap: boolean; smtp: boolean }> {
    this.requireUser(caller, 'Only the mailbox owner can test connections.')
    const account = await this.account(accountId)
    const ops = this.requireOperations()
    const transport = this.transport
    const secrets = await this.credentials.get(accountId)
    // Both protocols are real checks. Report both outcomes only when both succeeded.
    if (typeof transport?.verify !== 'function') throw new MailError('capability_unavailable', 'A real SMTP verification is not available.')
    const verify = transport.verify.bind(transport)
    // Settle both checks even when the other fails; never treat an unchecked protocol as passing.
    const results = await Promise.allSettled([Promise.resolve().then(() => ops.test(account, secrets)), Promise.resolve().then(() => verify(account, secrets))])
    if (results[0]?.status === 'rejected') throw safeTestFailure(results[0].reason)
    if (results[1]?.status === 'rejected') throw safeTestFailure(results[1].reason)
    if (results[1]?.status === 'fulfilled' && (results[1].value as unknown) === false) throw new MailError('unavailable', 'The SMTP connection could not be verified.')
    const imap = results[0]?.value
    if (!imap || typeof imap !== 'object' || imap.imap !== true) throw new MailError('unavailable', 'The mail connection could not be verified.')
    return { imap: true, smtp: true }
  }

  /** Removes the account, its cache, drafts, annotations, jobs, and credential. */
  async removeAccount(caller: Actor, accountId: string, confirmed: boolean): Promise<{ removed: string }> {
    this.requireUser(caller, 'Only the mailbox owner can remove an account.')
    if (confirmed !== true) throw new MailError('needs_user_confirmation', 'Removing an account requires explicit confirmation.')
    await this.requireAccount(accountId)
    const attachments = this.store.attachmentPathsForAccount(accountId)
    const drafts = this.store.draftAttachmentPathsForAccount(accountId)
    const pendingCount = this.store.pendingDeliveryCount(accountId)
    if (pendingCount > 0) throw new MailError('needs_user_confirmation', 'A delivery is queued, still in progress, or its result is uncertain. Check Sent before removing this account.', { reason: 'pending_delivery', count: pendingCount })
    // Delete the external credential first: if it fails, local records stay intact so removal can be retried.
    await this.credentials.delete(accountId)
    this.store.withTransaction(() => {
      this.store.deleteAccount(accountId)
      this.store.record(caller, 'account.remove', 'account', accountId, 'Removed mail account and local data', null, this.now())
    })
    for (const p of [...attachments.map(a => a.storage_path), ...drafts.map(d => d.storage_path)]) {
      if (p) try { this.blobs.remove(p) } catch { /* record was authoritative; stale blob is already gone */ }
    }
    return { removed: accountId }
  }

  // ── folders and synchronization ─────────────────────────────────────
  /**
   * Refresh folders and the newest page of one folder from the mail server.
   *
   * The UI has no other way to obtain messages: nothing syncs in the background, so
   * this runs when the owner opens the mailbox. Only header summaries are fetched;
   * a body is cached separately by `cacheBody` when the owner opens one message.
   */
  async syncMailbox(caller: Actor, accountId: string, folderPath?: string): Promise<{ folders: number; stored: number; folderPath: string }> {
    await this.authorize(caller, accountId, 'read')
    const account = await this.account(accountId)
    const ops = this.requireOperations()
    const secrets = await this.credentials.get(accountId)
    const folders = await ops.listFolders(account, secrets)
    this.replaceFolders(accountId, folders)
    const target = folderPath ?? folders.find(f => f.role === 'inbox')?.path ?? folders.find(f => f.selectable !== false)?.path
    if (!target) return { folders: folders.length, stored: 0, folderPath: '' }
    const folder = this.store.folderByPath(accountId, target)
    if (!folder) return { folders: folders.length, stored: 0, folderPath: target }
    // UIDVALIDITY from the server's folder listing is authoritative: a first sync
    // (no stored value) and a server UIDVALIDITY change both use the fresh value,
    // never a fabricated '1'. applySyncPage archives the old index on a change.
    const listed = folders.find(f => f.path === target)?.uidValidity ?? null
    const expectedValidity = listed ?? folder.uid_validity
    if (expectedValidity === null) throw new MailError('unavailable', 'The mail server did not provide a folder validity value.')
    const page = await ops.readSyncPage(account, secrets, target, expectedValidity, 1)
    const result = this.applySyncPage(accountId, target, page.uidValidity, page.messages, { replace: true })
    try { this.pruneBodies() } catch { /* retention maintenance must not fail a completed sync */ }
    try { this.store.pruneLedger() } catch { /* audit retention maintenance must not fail a completed sync */ }
    return { folders: folders.length, stored: result.stored, folderPath: target }
  }

  /** Cache one message body so the reader can show it without another sync. */
  async cacheBody(caller: Actor, accountId: string, messageId: string): Promise<void> {
    await this.authorize(caller, accountId, 'read')
    const account = await this.account(accountId)
    const row = this.messageRow(messageId)
    if (row.body_state === 'hydrated') return
    const ops = this.requireOperations()
    const secrets = await this.credentials.get(accountId)
    const body = await ops.hydrate(account, secrets, toMessageSummary(row))
    this.storeHydratedBody(messageId, body)
  }

  async listFolders(caller: Actor, accountId: string): Promise<Folder[]> {
    await this.authorize(caller, accountId, 'read')
    return this.store.selectableFolders(accountId).map(toFolder)
  }

  /** Called by protocol sync, not by HTTP or tool callers. */
  replaceFolders(accountId: string, folders: SyncFolder[]): void {
    if (!this.store.accountExists(accountId)) throw new MailError('not_found', 'Account was not found.')
    this.store.withTransaction(() => {
      const seen = new Set<string>()
      for (const f of folders) {
        const input = parseFolder(f)
        if (seen.has(input.path)) continue
        seen.add(input.path)
        const existing = this.store.folderByPath(accountId, input.path)
        if (existing) {
          this.store.updateFolder({
            ...existing, name: input.name, delimiter: input.delimiter, role: input.role,
            selectable: +input.selectable, total: input.total, unseen: input.unseen, special_use: input.specialUse,
            uid_validity: input.uidValidity ?? existing.uid_validity,
          })
        } else {
          this.store.insertFolder({
            id: randomBytes(16).toString('hex'), account_id: accountId, path: input.path, name: input.name,
            delimiter: input.delimiter, role: input.role, selectable: +input.selectable, total: input.total,
            unseen: input.unseen, special_use: input.specialUse, uid_validity: input.uidValidity,
          })
        }
      }
      // Folders removed on the server stop being selectable; local drafts and annotations survive.
      for (const old of this.store.listFolderPaths(accountId)) {
        if (!seen.has(old.path)) this.store.markFolderUnselectable(old.id)
      }
    })
  }

  /**
   * Store one page of messages for a folder. A UIDVALIDITY change archives the
   * previous live index for this folder and reindexes it under the new validity.
   */
  applySyncPage(accountId: string, folderPath: string, uidValidity: string, messages: IncomingMessage[], opts: { replace?: boolean } = {}): { folderId: string; reset: boolean; stored: number } {
    requireText(uidValidity, 'uidValidity', 64, true)
    if (!this.store.accountExists(accountId)) throw new MailError('not_found', 'Account was not found.')
    if (!Array.isArray(messages) || messages.length > 500) invalid('sync page is too large')
    return this.store.withTransaction(() => {
      const folder = this.store.folderByPath(accountId, folderPath)
      if (!folder) throw new MailError('not_found', 'Folder was not found.')
      let reset = false
      if (folder.uid_validity !== null && folder.uid_validity !== uidValidity) {
        // Old rows are archived (present = 0), so their identifiers can never alias new UIDs.
        this.store.archiveFolderMessages(folder.id)
        reset = true
      }
      this.store.setFolderUidValidity(folder.id, uidValidity)
      const now = this.now()
      let stored = 0
      const keep = new Set<number>()
      for (const m of messages) {
        if (!Number.isSafeInteger(m.uid) || m.uid <= 0 || m.uid > 4_294_967_295) invalid('sync message uid is invalid')
        if (keep.has(m.uid)) continue
        keep.add(m.uid)
        const fields = normalizeIncoming(m)
        const threadId = threadKey(fields)
        const existingId = this.store.messageByUid(folder.id, uidValidity, m.uid)
        const existingRow = existingId === undefined ? undefined : this.store.messageById(existingId.id)
        if (existingRow) {
          // Server flags are authoritative for messages that remain in this folder.
          this.store.updateMessageAfterSync({
            ...existingRow, present: 1, thread_id: threadId, subject: fields.subject,
            from_json: JSON.stringify(fields.from), to_json: JSON.stringify(fields.to),
            cc_json: JSON.stringify(fields.cc), bcc_json: JSON.stringify(fields.bcc),
            reply_to_json: JSON.stringify(fields.replyTo), rfc_message_id: fields.rfcMessageId,
            in_reply_to: fields.inReplyTo, references_json: JSON.stringify(fields.references),
            preview: fields.preview, date: fields.date, internal_date: fields.internalDate,
            seen: +fields.seen, flagged: +fields.flagged, has_attachments: +fields.hasAttachments,
            size: fields.size, updated_at: now,
          })
        } else {
          this.store.insertMessage({
            id: randomBytes(16).toString('hex'), account_id: accountId, folder_id: folder.id, uid: m.uid,
            uid_validity: uidValidity, present: 1, thread_id: threadId, subject: fields.subject,
            from_json: JSON.stringify(fields.from), to_json: JSON.stringify(fields.to),
            cc_json: JSON.stringify(fields.cc), bcc_json: JSON.stringify(fields.bcc),
            reply_to_json: JSON.stringify(fields.replyTo), rfc_message_id: fields.rfcMessageId,
            in_reply_to: fields.inReplyTo, references_json: JSON.stringify(fields.references),
            preview: fields.preview, date: fields.date, internal_date: fields.internalDate,
            seen: +fields.seen, flagged: +fields.flagged, has_attachments: +fields.hasAttachments,
            size: fields.size, body_state: 'summary', created_at: now, updated_at: now,
          })
        }
        stored += 1
      }
      if (opts.replace) {
        for (const row of this.store.presentMessagesInFolder(folder.id, uidValidity)) {
          if (!keep.has(row.uid)) this.store.archiveMessage(row.id)
        }
      }
      this.store.setFolderTotal(folder.id, stored)
      this.store.recountFolderUnseen(folder.id)
      this.store.record({ kind: 'sync', id: accountId }, 'sync.messages', 'folder', folder.id, `Synced ${stored} message summaries`, accountId, now, 'messages', reset ? 'folder.reset' : 'messages.synced', folder.id)
      return { folderId: folder.id, reset, stored }
    })
  }

  /** Cache eviction: removes hydrated bodies older than retention; never removes drafts or annotations. */
  pruneBodies(): number {
    const { retentionDays } = this.settingsValue()
    const cutoff = new Date(Date.parse(this.now()) - retentionDays * 86_400_000).toISOString()
    return this.store.withTransaction(() => {
      const rows = this.store.expiredBodyIdsByTime(cutoff)
      for (const row of rows) {
        this.store.deleteBody(row.message_id)
        for (const att of this.store.attachmentsForMessage(row.message_id)) {
          if (att.storage_path) try { this.blobs.remove(att.storage_path) } catch { /* already absent */ }
          this.store.deleteAttachment(att.id)
        }
        this.store.setMessageBodyState(row.message_id, 'summary', this.now())
      }
      return rows.length
    })
  }

  async clearCache(caller: Actor, accountId: string): Promise<{ bodies: number; attachments: number }> {
    this.requireUser(caller, 'Only the mailbox owner can clear local cache.')
    await this.requireAccount(accountId)
    return this.store.withTransaction(() => {
      const bodies = this.store.bodyIdsForAccount(accountId)
      const attached = this.store.attachmentsForAccount(accountId)
      for (const att of attached) {
        if (att.storage_path) try { this.blobs.remove(att.storage_path) } catch { /* already absent */ }
      }
      const count = attached.length
      this.store.deleteBodiesForAccount(accountId)
      this.store.deleteAttachmentsForAccount(accountId)
      this.store.resetAccountBodyStates(accountId, this.now())
      this.store.record(caller, 'cache.clear', 'account', accountId, 'Cleared local message body cache', accountId, this.now(), 'account', 'cache.cleared')
      return { bodies: bodies.length, attachments: count }
    })
  }

  /** A counter-based limit for expensive live operations, enforced per service instance. */
  private readonly live = new Map<string, number>()
  private async withLiveSlot<T>(accountId: string, work: () => Promise<T>): Promise<T> {
    const current = this.live.get(accountId) ?? 0
    if (current >= 3) throw new MailError('rate_limited', 'Too many live requests for this account are in flight. Try again shortly.')
    this.live.set(accountId, current + 1)
    try { return await work() } finally {
      const left = (this.live.get(accountId) ?? 1) - 1
      if (left <= 0) this.live.delete(accountId); else this.live.set(accountId, left)
    }
  }

  // ── reading and search ─────────────────────────────────────────────
  async searchMessages(caller: Actor, query: SearchQuery): Promise<Page<MessageSummary>> {
    const q = query && typeof query === 'object' ? query : {}
    if (q.accountId !== undefined) await this.authorize(caller, requireText(q.accountId, 'accountId', 80, true), 'read')
    if (q.folderId !== undefined) {
      const folder = this.store.folderById(requireText(q.folderId, 'folderId', 80, true))
      if (!folder) throw new MailError('not_found', 'Folder was not found.')
      if (q.accountId !== undefined && folder.account_id !== q.accountId) invalid('folderId does not belong to accountId')
      await this.authorize(caller, folder.account_id, 'read')
    }
    if (caller.kind === 'agent' && q.accountId === undefined && q.folderId === undefined) {
      invalid('accountId or folderId is required for assistant message searches')
    }
    const limit = parseInteger(q.limit ?? 30, 'limit', 1, LIMITS.pageSize)
    const cursor = decodeCursor(q.cursor)
    if (q.cursor !== undefined && q.cursor !== null && q.cursor !== '' && !cursor) invalid('cursor is invalid')
    if (q.folderPath && !q.accountId) invalid('accountId is required with folderPath')
    // Each free-text term is lower-cased here; the repository owns how a term is matched.
    const term = (value: string | undefined, key: string): string | undefined => {
      if (value === undefined) return undefined
      const text = requireText(value, key, 200).trim().toLowerCase()
      return text === '' ? undefined : text
    }
    const text = term(q.text, 'text'), from = term(q.from, 'from'), to = term(q.to, 'to'), subject = term(q.subject, 'subject')
    const rows = this.store.searchMessageRows({
      ...(q.accountId ? { accountId: q.accountId } : {}),
      ...(q.folderId ? { folderId: q.folderId } : {}),
      ...(q.folderPath ? { folderPath: q.folderPath } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
      ...(subject !== undefined ? { subject } : {}),
      ...(q.unread !== undefined ? { unread: q.unread } : {}),
      ...(q.flagged !== undefined ? { flagged: q.flagged } : {}),
      ...(q.hasAttachments !== undefined ? { hasAttachments: q.hasAttachments } : {}),
      ...(q.after !== undefined ? { after: isoDate(q.after, 'after') } : {}),
      ...(q.before !== undefined ? { before: isoDate(q.before, 'before') } : {}),
      ...(cursor ? { cursor } : {}),
      limit,
    })
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return { items: page.map(toMessageSummary), nextCursor: rows.length > limit && last ? encodeCursor({ date: coalesceDate(last), id: last.id }) : null }
  }

  async listMessages(caller: Actor, query: MessageListQuery): Promise<Page<MessageSummary>> {
    if (!query || typeof query !== 'object') invalid('query is required')
    if (query.folderId || query.folderPath) return this.searchMessages(caller, query)
    if (!query.accountId) invalid('accountId, folderId or folderPath is required')
    await this.authorize(caller, query.accountId, 'read')
    // The inbox is the default list; an account without a known inbox yields an empty page.
    const inbox = this.store.folderByRole(query.accountId, 'inbox')
    if (!inbox) return { items: [], nextCursor: null }
    return this.searchMessages(caller, { ...query, folderId: inbox.id })
  }

  async getMessage(caller: Actor, messageId: string): Promise<MessageOpenResult> {
    let row = this.liveMessage(messageId)
    await this.authorize(caller, row.account_id, 'read')
    // The list carries summaries only. Fetch the body the first time it is opened,
    // and fall back to the cached summary when the server cannot be reached.
    if (row.body_state !== 'hydrated' && this.operations) {
      try { await this.cacheBody(caller, row.account_id, messageId); row = this.liveMessage(messageId) }
      catch { /* reading a cached summary still works */ }
    }
    return { message: this.messageDetail(row), thread: this.threadView(row, caller) }
  }

  /** Read only the local cache for an opened message; never triggers a server hydration. */
  async getCachedMessage(caller: Actor, messageId: string): Promise<MessageOpenResult> {
    const row = this.liveMessage(messageId)
    await this.authorize(caller, row.account_id, 'read')
    return { message: this.messageDetail(row) }
  }

  async getThread(caller: Actor, messageId: string, limit = 30): Promise<{ id: string; messages: MessageSummary[]; truncated: boolean }> {
    const row = this.liveMessage(messageId)
    await this.authorize(caller, row.account_id, 'read')
    return this.threadView(row, caller, parseInteger(limit, 'limit', 1, 100))
  }

  private threadView(row: MessageRow, _caller: Actor, limit: number = LIMITS.pageSize): { id: string; messages: MessageSummary[]; truncated: boolean } {
    const rows = this.store.threadMessageRows(row.thread_id, row.account_id)
    return { id: row.thread_id, messages: rows.slice(0, limit).map(toMessageSummary), truncated: rows.length > limit }
  }

  async readAttachment(caller: Actor, attachmentId: string): Promise<{ filename: string; contentType: string; bytes: Buffer; truncated: boolean }> {
    const att = this.store.attachmentById(attachmentId)
    if (!att) throw new MailError('not_found', 'Attachment was not found.')
    const message = this.liveMessage(att.message_id)
    await this.authorize(caller, message.account_id, 'read')
    if (!att.storage_path || !att.downloaded) throw new MailError('unavailable', 'This attachment is not downloaded yet.')
    const bytes = this.blobs.read(att.storage_path)
    // Reading arbitrary attachments is only a textual preview; binaries return a statement, not bytes.
    const limit = 200_000
    const truncated = bytes.length > limit
    if (att.readable === 0) return { filename: att.filename, contentType: att.content_type, bytes: Buffer.alloc(0), truncated: false }
    return { filename: att.filename, contentType: att.content_type, bytes: bytes.subarray(0, limit), truncated }
  }

  /** Owner-facing download of a cached attachment file, bounded by the configured cache limit. */
  async readAttachmentFile(caller: Actor, attachmentId: string): Promise<{ filename: string; contentType: string; size: number; bytes: Buffer }> {
    const att = this.store.attachmentById(attachmentId)
    if (!att) throw new MailError('not_found', 'Attachment was not found.')
    const message = this.liveMessage(att.message_id)
    await this.authorize(caller, message.account_id, 'read')
    if (!att.storage_path || !att.downloaded) throw new MailError('unavailable', 'This attachment is not downloaded yet.')
    const bytes = this.blobs.read(att.storage_path)
    if (bytes.length !== att.size) throw new MailError('unavailable', 'The cached attachment does not match its recorded size.')
    const limit = this.settingsValue().maxAttachmentBytes
    if (bytes.length > limit) throw new MailError('invalid_request', 'This attachment exceeds the configured cache limit.')
    return { filename: att.filename, contentType: att.content_type, size: att.size, bytes }
  }

  /** Local inline images for a hydrated message. Remote image URLs are never resolved here. */
  async readInlineImages(caller: Actor, messageId: string): Promise<{ images: Array<{ contentId: string; filename: string; contentType: string; size: number; dataBase64: string }> }> {
    const row = this.liveMessage(messageId)
    await this.authorize(caller, row.account_id, 'read')
    const safeRaster = /^image\/(?:png|jpe?g|gif|webp|bmp|avif)$/i
    const perImageLimit = 8 * 1024 * 1024
    const totalLimit = 16 * 1024 * 1024
    const images: Array<{ contentId: string; filename: string; contentType: string; size: number; dataBase64: string }> = []
    let total = 0
    for (const att of this.store.attachmentsForMessage(messageId)) {
      if (att.disposition !== 'inline' || !att.content_id || !att.storage_path || !att.downloaded) continue
      if (!safeRaster.test(att.content_type)) continue
      if (att.size > perImageLimit || total + att.size > totalLimit) continue
      let bytes: Buffer
      try { bytes = this.blobs.read(att.storage_path) } catch { continue }
      if (bytes.length !== att.size) continue
      total += bytes.length
      images.push({ contentId: att.content_id, filename: att.filename, contentType: att.content_type, size: att.size, dataBase64: bytes.toString('base64') })
    }
    return { images }
  }

  /** Fetch one remote image referenced by a cached message into memory only. */
  async fetchRemoteImage(caller: Actor, messageId: string, rawUrl: string, signal?: AbortSignal): Promise<{ contentType: string; size: number; bytes: Buffer }> {
    const row = this.liveMessage(requireText(messageId, 'messageId', 80, true))
    await this.authorize(caller, row.account_id, 'read')
    const settings = this.settingsValue()
    if (settings.remoteImagePolicy === 'block') throw new MailError('forbidden', 'Remote images are blocked by settings.')
    if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048) throw new MailError('invalid_request', 'Remote image URL is invalid.')
    const body = this.store.bodyForMessage(row.id)
    if (!body?.body_html) throw new MailError('not_found', 'Message body is not cached.')
    // Never expose an open proxy: only URLs the sanitizer preserved in this message body may be fetched.
    if (!blockedImageSources(body.body_html).includes(rawUrl)) throw new MailError('invalid_request', 'Remote image is not referenced by this cached message.')
    const fetched = await this.remoteImageFetcher(rawUrl, signal)
    if (!fetched || !Buffer.isBuffer(fetched.bytes) || fetched.bytes.length === 0 || fetched.bytes.length > 2 * 1024 * 1024) throw new MailError('invalid_request', 'Remote image exceeds the size limit.')
    if (typeof fetched.contentType !== 'string' || !SAFE_REMOTE_IMAGE_TYPE.test(fetched.contentType)) throw new MailError('invalid_request', 'Remote response is not a supported image.')
    return { contentType: fetched.contentType, size: fetched.bytes.length, bytes: fetched.bytes }
  }

  /** Sync side only: store a hydrated body and its attachment metadata/cache. */
  storeHydratedBody(messageId: string, body: HydratedBody): MessageDetail {
    const maxAtt = this.settingsValue().maxAttachmentBytes
    const total = body.attachments.reduce((n, a) => n + a.bytes.length, 0)
    if (body.bodyText.length > this.settingsValue().maxBodyChars || total > maxAtt) throw new MailError('invalid_request', 'Message exceeds the local cache size limit.')
    return this.store.withTransaction(() => {
      const row = this.liveMessage(messageId)
      const now = this.now()
      this.store.replaceBody(messageId, body.bodyText, body.bodyHtml, body.remoteImagesBlocked)
      const preview = messagePreview(row.preview, body.bodyText)
      this.store.updateMessageFromBody(messageId, {
        subject: body.subject ?? row.subject,
        preview,
        from_json: JSON.stringify(body.from.length ? body.from : parseJson(row.from_json, [])),
        to_json: JSON.stringify(body.to.length ? body.to : parseJson(row.to_json, [])),
        cc_json: JSON.stringify(body.cc), bcc_json: JSON.stringify(body.bcc),
        reply_to_json: JSON.stringify(body.replyTo.length ? body.replyTo : parseJson(row.reply_to_json, [])),
        rfc_message_id: body.rfcMessageId ?? row.rfc_message_id,
        in_reply_to: body.inReplyTo ?? row.in_reply_to,
        references_json: JSON.stringify(body.references.length ? body.references : parseJson(row.references_json, [])),
        date: body.date ?? row.date,
        has_attachments: +(body.attachments.length > 0),
        updated_at: now,
      })
      for (const att of body.attachments) {
        const existing = this.store.attachmentByShape( messageId, att.filename, att.bytes.length, att.contentType)
        if (existing) continue
        const id = randomBytes(16).toString('hex')
        let path: string | null = null
        try { path = this.blobs.write(id, att.bytes) } catch { path = null }
        this.store.insertAttachment({
          id, message_id: messageId, filename: att.filename, content_type: att.contentType, size: att.bytes.length,
          disposition: att.contentDisposition, content_id: att.contentId, storage_path: path ?? '',
          downloaded: path ? 1 : 0, readable: +isReadableText(att.contentType, att.filename),
        })
      }
      this.store.record({ kind: 'sync', id: 'imap' }, 'message.hydrate', 'message', messageId, 'Cached message body', row.account_id, now, 'message', 'message.updated', messageId)
      return this.getMessageRowDetail(messageId)
    })
  }

  // ── server-backed flags and move ────────────────────────────────────
  async updateMessages(caller: Actor, input: { messageIds: string[]; seen?: boolean; flagged?: boolean; moveToFolderId?: string }, requestId?: string): Promise<{ messages: MessageSummary[] }> {
    return this.changeMessages(caller, input, requestId, 'organize')
  }

  private persistFlags(caller: Actor, row: MessageRow, accountId: string, input: { seen?: boolean; flagged?: boolean }, applied: string[]): void {
    this.store.withTransaction(() => {
      const current = this.messageRow(row.id)
      const seen = applied.includes('seen') && input.seen !== undefined ? input.seen : current.seen === 1
      const flagged = applied.includes('flagged') && input.flagged !== undefined ? input.flagged : current.flagged === 1
      this.store.setMessageFlags(row.id, seen, flagged, this.now())
      this.store.recountFolderUnseen(current.folder_id)
      this.store.record(caller, 'message.update', 'message', row.id, 'Updated flags confirmed by server', accountId, this.now(), 'message', 'message.updated', row.id)
    })
  }

  private async changeMessages(caller: Actor, input: { messageIds: string[]; seen?: boolean; flagged?: boolean; moveToFolderId?: string }, requestId: string | undefined, need: Permission): Promise<{ messages: MessageSummary[] }> {
    if (!input || !Array.isArray(input.messageIds) || input.messageIds.length === 0 || input.messageIds.length > 50) invalid('messageIds must contain 1–50 ids')
    if (input.seen !== undefined) requireBoolean(input.seen, 'seen')
    if (input.flagged !== undefined) requireBoolean(input.flagged, 'flagged')
    if (input.moveToFolderId !== undefined) requireText(input.moveToFolderId, 'moveToFolderId', 80, true)
    const wantsFlags = input.seen !== undefined || input.flagged !== undefined
    const wantsMove = input.moveToFolderId !== undefined
    if (!wantsFlags && !wantsMove) invalid('nothing to change')
    const rid = requestId === undefined ? undefined : requireText(requestId, 'requestId', LIMITS.requestId, true)
    const replayAction = `message.change:${need}`
    const replayPayload = {
      messageIds: [...input.messageIds],
      ...(input.seen === undefined ? {} : { seen: input.seen }),
      ...(input.flagged === undefined ? {} : { flagged: input.flagged }),
      ...(input.moveToFolderId === undefined ? {} : { moveToFolderId: input.moveToFolderId }),
    }
    if (rid !== undefined) {
      const prior = this.replay(caller, replayAction, rid, replayPayload)
      if (prior) return JSON.parse(prior) as { messages: MessageSummary[] }
    }
    const rows = input.messageIds.map(id => this.liveMessage(id))
    const accountId = rows[0]?.account_id as string
    if (rows.some(r => r.account_id !== accountId)) invalid('messages must belong to one account')
    await this.authorize(caller, accountId, need)
    let destination: FolderRow | undefined
    if (wantsMove) {
      destination = this.store.selectableFolder(input.moveToFolderId as string, accountId)
      if (!destination) throw new MailError('not_found', 'Destination folder was not found.')
      if (need === 'organize' && destination.role === 'trash' && caller.kind === 'agent' && rows.some(r => r.folder_id !== destination?.id)) {
        throw new MailError('forbidden', 'Use mail_trash_messages to move messages to Trash.')
      }
    }
    const account = await this.account(accountId)
    const secrets = await this.credentials.get(accountId)
    return this.withLiveSlot(accountId, async () => {
      const ops = this.requireOperations()
      const results: MessageSummary[] = []
      for (const row of rows) {
        const detail = this.messageDetail(row)
        if (wantsFlags) {
          const applied: string[] = []
          try {
            const confirmed = await ops.updateFlags(account, secrets, detail, { ...(input.seen !== undefined ? { seen: input.seen } : {}), ...(input.flagged !== undefined ? { flagged: input.flagged } : {}) })
            if (confirmed !== true) throw new MailError('unavailable', 'The mail server did not confirm the requested message change.')
          } catch (error) {
            // A protocol may report flags that were applied before a later flag failed.
            const partial = error instanceof MailError && error.detail && typeof error.detail === 'object' ? (error.detail as { applied?: unknown }).applied : undefined
            if (Array.isArray(partial)) for (const key of partial) if (key === 'seen' || key === 'flagged') applied.push(key)
            if (applied.length > 0) this.persistFlags(caller, row, accountId, input, applied)
            throw error
          }
          this.persistFlags(caller, row, accountId, input, ['seen', 'flagged'])
        }
        if (wantsMove && destination) {
          const moved = await ops.moveMessage(account, secrets, detail, destination.path)
          if (!moved || typeof moved !== 'object' || !Number.isSafeInteger(moved.uid) || (moved.uid as number) < 1 || typeof moved.uidValidity !== 'string' || !/^[1-9][0-9]{0,15}$/.test(moved.uidValidity)) {
            throw new MailError('unavailable', 'The server did not confirm the move or the new message identifier. Refresh before trying again.', { uncertain: 'move', messageId: row.id })
          }
          this.store.withTransaction(() => {
            const now = this.now()
            const uid = moved.uid as number
            const uidValidity = moved.uidValidity as string
            const destId = destination!.id
            const clash = this.store.messageUidClash(destId, uidValidity, uid, row.id)
            if (clash) throw new MailError('unavailable', 'The moved message conflicts with a cached identifier; refresh the destination folder.')
            this.store.moveMessage(row.id, destId, uid, uidValidity, now)
            this.store.record(caller, 'message.move', 'message', row.id, 'Moved message to another folder', accountId, now, 'message', 'message.updated', row.id)
            this.store.recountFolderTotal(destId)
            this.store.recountFolderUnseen(destId)
            this.store.recountFolderTotal(row.folder_id)
            this.store.recountFolderUnseen(row.folder_id)
          })
        }
        results.push(toMessageSummary(this.messageRow(row.id)))
      }
      if (rid !== undefined) {
        return this.store.withTransaction(() => {
          const prior = this.replay(caller, replayAction, rid, replayPayload)
          if (prior) return JSON.parse(prior) as { messages: MessageSummary[] }
          this.saveReplay(caller, replayAction, rid, replayPayload, { messages: results }, this.now())
          return { messages: results }
        })
      }
      return { messages: results }
    })
  }

  async trashMessages(caller: Actor, input: { messageIds: string[]; requestId?: string }): Promise<{ messages: MessageSummary[] }> {
    if (!input || !Array.isArray(input.messageIds) || input.messageIds.length === 0 || input.messageIds.length > 50) invalid('messageIds must contain 1–50 ids')
    if (input.requestId !== undefined) requireText(input.requestId, 'requestId', LIMITS.requestId, true)
    const rows = input.messageIds.map(id => this.liveMessage(id))
    const accountId = rows[0]?.account_id as string
    if (rows.some(r => r.account_id !== accountId)) invalid('messages must belong to one account')
    await this.authorize(caller, accountId, 'trash')
    const trash = this.store.folderRowByRole(accountId, 'trash')
    if (!trash) throw new MailError('capability_unavailable', 'The account has no Trash folder.')
    const target = rows.filter(r => r.folder_id !== trash.id)
    if (target.length === 0) return { messages: rows.map(r => toMessageSummary(r)) }
    return this.changeMessages(caller, { messageIds: target.map(r => r.id), moveToFolderId: trash.id }, input.requestId, 'trash')
  }

  // ── annotations ─────────────────────────────────────────────────────
  async addAnnotation(caller: Actor, input: AnnotationInput, requestId?: string): Promise<Annotation> {
    if (!input || typeof input !== 'object') invalid('annotation is required')
    const rid = requestId === undefined ? undefined : requireText(requestId, 'requestId', LIMITS.requestId, true)
    const message = this.liveMessage(requireText(input.messageId, 'messageId', 80, true))
    await this.authorize(caller, message.account_id, 'read')
    const kind = input.kind
    if (kind !== 'summary' && kind !== 'todo' && kind !== 'question' && kind !== 'note') invalid('kind is invalid')
    const body = requireText(input.body, 'body', LIMITS.annotation, true)
    const anchor = parseAnchor(input.anchor)
    if (anchor.type === 'selection') {
      if (message.body_state !== 'hydrated') throw new MailError('unavailable', 'The full message must be loaded before anchoring a selection.')
      const text = this.store.bodyTextForMessage(message.id) ?? ''
      if (anchor.end > text.length || text.slice(anchor.start, anchor.end) !== anchor.quote) {
        throw new MailError('revision_conflict', 'The anchor quote no longer matches the original message text.')
      }
    }
    const id = randomBytes(16).toString('hex')
    const now = this.now()
    return this.store.withTransaction(() => {
      const prior = rid === undefined ? undefined : this.replay(caller, 'annotation.add', rid, { messageId: input.messageId, kind, body, anchor })
      if (prior) return this.annotation((JSON.parse(prior) as { id: string }).id)
      this.insertAnnotation(id, caller, message, kind, body, anchor, now, rid)
      return this.annotation(id)
    })
  }

  private insertAnnotation(id: string, caller: Actor, message: MessageRow, kind: Annotation['kind'], body: string, anchor: Annotation['anchor'], now: string, rid?: string): void {
    this.store.insertAnnotation({
      id, message_id: message.id, actor_kind: caller.kind, actor_id: caller.id, kind,
      body, anchor_json: JSON.stringify(anchor), status: 'open', created_at: now, updated_at: now,
    })
    if (rid !== undefined) this.saveReplay(caller, 'annotation.add', rid, { messageId: message.id, kind, body, anchor }, { id }, now)
    this.store.record(caller, 'annotation.add', 'annotation', id, `Added ${kind} annotation (${caller.kind})`, message.account_id, now, 'message', 'annotation.added', message.id)
  }

  async listAnnotations(caller: Actor, messageId: string): Promise<Annotation[]> {
    const row = this.messageRow(requireText(messageId, 'messageId', 80, true))
    await this.authorize(caller, row.account_id, 'read')
    return this.store.annotationsForMessage(messageId).map(toAnnotation)
  }

  /** Local annotation status only; both actors may update their own annotations, never another actor's or the source body. */
  async setAnnotationStatus(caller: Actor, annotationId: string, status: 'open' | 'resolved'): Promise<Annotation> {
    if (status !== 'open' && status !== 'resolved') invalid('status is invalid')
    const current = this.annotation(requireText(annotationId, 'annotationId', 80, true))
    const message = this.messageRow(current.messageId)
    await this.authorize(caller, message.account_id, 'read')
    if (current.actorKind !== caller.kind || current.actorId !== caller.id) throw new MailError('forbidden', 'Only the annotation author can resolve or reopen it.')
    this.store.withTransaction(() => {
      this.store.setAnnotationStatus(annotationId, status, this.now())
      this.store.record(caller, 'annotation.status', 'annotation', annotationId, `Marked annotation ${status}`, message.account_id, this.now(), 'message', 'annotation.updated', message.id)
    })
    return this.annotation(annotationId)
  }

  // ── drafts ──────────────────────────────────────────────────────────
  async createDraft(caller: Actor, input: DraftCreateInput): Promise<Draft> {
    if (!input || typeof input !== 'object') invalid('draft is required')
    const requestId = requireText(input.requestId, 'requestId', LIMITS.requestId, true)
    const accountId = requireText(input.accountId, 'accountId', 80, true)
    await this.authorize(caller, accountId, 'draft')
    if (!isDraftKind(input.kind)) invalid('kind is invalid')
    const kind: DraftKind = input.kind
    let to = parseAddresses(input.to, 'to')
    let cc = parseAddresses(input.cc, 'cc')
    let bcc = parseAddresses(input.bcc, 'bcc')
    let subject = input.subject === undefined ? undefined : requireText(input.subject, 'subject', LIMITS.subject)
    const inputBlocks = input.blocks === undefined ? undefined : validateDraftBlocks(input.blocks)
    let bodyPrefix = inputBlocks !== undefined
      ? blocksToBody(inputBlocks)
      : (input.body === undefined ? '' : requireText(input.body, 'body', LIMITS.draftBody))
    let composedBlocks: Block[] | undefined = inputBlocks
    let inReplyTo: string | null = null
    let references: string[] = []
    let sourceId: string | null = null
    if (kind !== 'new') {
      if (!input.sourceMessageId) invalid('sourceMessageId is required for replies and forwards')
      const source = this.liveMessage(input.sourceMessageId)
      if (source.account_id !== accountId) invalid('source message belongs to another account')
      sourceId = source.id
      const account = await this.account(accountId)
      const detail = this.messageDetail(source)
      // Replies require full headers before deriving recipients and threading fields.
      if (source.body_state !== 'hydrated') throw new MailError('unavailable', 'Load the original message before creating a reply or forward.')
      const self = account.email.toLowerCase()
      if (kind === 'reply' || kind === 'reply_all') {
        const replyTo = detail.replyTo.length ? detail.replyTo : detail.from
        const primary = kind === 'reply' ? replyTo[0] : (replyTo.find(a => a.address !== self) ?? replyTo[0])
        to = primary ? [primary] : []
        if (kind === 'reply_all') {
          const rest = [...detail.to, ...detail.cc].filter(a => a.address !== self && a.address !== primary?.address)
          cc = dedupeAddresses([...rest, ...cc])
          if (cc.length > LIMITS.recipients - 2) invalid('too many recipients')
        } else cc = []
        bcc = []
        if (to.length === 0) invalid('The original message has no reply address')
        if (to[0]?.address === self && replyTo.every(a => a.address === self)) throw new MailError('invalid_request', 'Replying to your own address requires a new draft.')
        inReplyTo = detail.rfcMessageId
        references = [...detail.references, ...(detail.rfcMessageId ? [detail.rfcMessageId] : [])].slice(-20)
      }
      const prefix = kind === 'forward' ? 'Fwd: ' : 'Re: '
      if (subject === undefined) subject = (detail.subject.startsWith(prefix) ? detail.subject : prefix + detail.subject).slice(0, LIMITS.subject)
      const original = this.bodyTextForQuote(source)
      const quote = quoteOriginal(detail, original)
      const omitted = kind === 'forward' && detail.attachments.length ? `\n[Original attachments not included: ${detail.attachments.map(a => safeFilename(a.filename)).join(', ')}]` : ''
      if (composedBlocks !== undefined) {
        composedBlocks = validateDraftBlocks(appendPlainTextBlocks(composedBlocks, quote + omitted, 'quote'))
        bodyPrefix = blocksToBody(composedBlocks)
      } else {
        if (bodyPrefix.length + quote.length + omitted.length > LIMITS.draftBody) invalid('The quoted original is too long for a draft')
        bodyPrefix = bodyPrefix + (bodyPrefix ? '\n' : '') + quote + omitted
      }
    }
    const id = randomBytes(16).toString('hex')
    const now = this.now()
    const payload = {
      accountId, kind, sourceId, to, cc, bcc, subject: subject ?? '', body: bodyPrefix, inReplyTo, references,
      ...(composedBlocks === undefined ? {} : { blocks: composedBlocks }),
    }
    return this.store.withTransaction(() => {
      const prior = this.replay(caller, 'draft.create', requestId, payload)
      if (prior) return this.draft((JSON.parse(prior) as { id: string }).id)
      const account = this.store.accountById(accountId)
      if (!account) throw new MailError('not_found', 'Account was not found.')
      this.store.insertDraft({
        id, account_id: accountId, kind, source_message_id: sourceId, from_name: account.display_name || account.email,
        from_address: account.email, to_json: JSON.stringify(to), cc_json: JSON.stringify(cc), bcc_json: JSON.stringify(bcc),
        subject: subject ?? '', body: bodyPrefix, blocks_json: composedBlocks === undefined ? '[]' : JSON.stringify(composedBlocks),
        in_reply_to: inReplyTo, references_json: JSON.stringify(references),
        created_by: caller.kind, created_by_id: caller.id, created_at: now, updated_at: now,
      })
      this.saveReplay(caller, 'draft.create', requestId, payload, { id }, now)
      this.store.record(caller, 'draft.create', 'draft', id, `Created ${kind} draft`, accountId, now, 'draft', 'draft.created')
      return this.draft(id)
    })
  }

  /**
   * Blocks that own the server-appended quote for a reply/forward draft.
   * Legacy body-only drafts have no quote-* block ids yet; their quoted tail is
   * recovered from the stored body so editing them with blocks keeps the quote.
   */
  private quoteSourceBlocks(row: DraftRow): Block[] {
    const legacy = row.blocks_json.trim() === '' || row.blocks_json.trim() === '[]'
    if (!legacy) return resolveDraftBlocks(row.blocks_json, row.body)
    const marker = /\n\nOn [^\n]{1,500} wrote:\n/g
    let start = -1
    let match: RegExpExecArray | null
    while ((match = marker.exec(row.body)) !== null) start = match.index + 2
    if (start < 0) return []
    return appendPlainTextBlocks([], row.body.slice(start).trimEnd(), 'quote')
  }

  private ownsDraft(row: DraftRow, caller: Actor): boolean {
    // The local owner may see and edit every draft in their mailboxes; the assistant only its own.
    return caller.kind === 'user' ? true : row.created_by === 'agent' && row.created_by_id === caller.id
  }

  async updateDraft(caller: Actor, input: DraftUpdateInput): Promise<Draft> {
    if (!input || typeof input !== 'object') invalid('draft update is required')
    const draftId = requireText(input.draftId, 'draftId', 80, true)
    const expected = parseInteger(input.expectedRevision, 'expectedRevision', 1, Number.MAX_SAFE_INTEGER)
    const currentRow = this.store.draftById(draftId)
    if (!currentRow) throw new MailError('not_found', 'Draft was not found.')
    await this.authorize(caller, currentRow.account_id, 'draft')
    if (!this.ownsDraft(currentRow, caller)) {
      if (caller.kind === 'agent') throw new MailError('forbidden', 'The assistant can only edit drafts it created.')
      throw new MailError('forbidden', 'This draft belongs to another user.')
    }
    if (currentRow.locked === 1 && caller.kind === 'user') throw new MailError('revision_conflict', 'The draft has a pending or uncertain delivery and cannot be edited.', this.draft(draftId))
    const requestId = input.requestId === undefined ? undefined : requireText(input.requestId, 'requestId', LIMITS.requestId, true)
    const patch: Partial<DraftRow> = {}
    if (input.to !== undefined) patch.to_json = JSON.stringify(parseAddresses(input.to, 'to'))
    if (input.cc !== undefined) patch.cc_json = JSON.stringify(parseAddresses(input.cc, 'cc'))
    if (input.bcc !== undefined) patch.bcc_json = JSON.stringify(parseAddresses(input.bcc, 'bcc'))
    if (input.subject !== undefined) patch.subject = requireText(input.subject, 'subject', LIMITS.subject)
    if (input.blocks !== undefined) {
      const incoming = validateDraftBlocks(input.blocks)
      const blocks = currentRow.kind === 'new'
        ? incoming
        : validateDraftBlocks(preserveQuotedBlocks(this.quoteSourceBlocks(currentRow), incoming))
      patch.blocks_json = JSON.stringify(blocks)
      patch.body = blocksToBody(blocks)
    } else if (input.body !== undefined) {
      patch.body = requireText(input.body, 'body', LIMITS.draftBody)
      patch.blocks_json = '[]'
    }
    // Editing the subject/body/recipients by a human makes this an owner-authored draft.
    if (caller.kind === 'user' && currentRow.created_by === 'agent') patch.created_by = 'user'
    if (Object.keys(patch).length === 0) invalid('nothing to change')
    const columns = Object.keys(patch)
    const now = this.now()
    const payload = { draftId, expected, patch }
    return this.store.withTransaction(() => {
      if (requestId !== undefined) {
        const prior = this.replay(caller, `draft.update:${draftId}`, requestId, payload)
        if (prior) return this.draft((JSON.parse(prior) as { id: string }).id)
      }
      const latest = this.store.draftById(draftId)
      if (!latest) throw new MailError('not_found', 'Draft was not found.')
      if (latest.revision !== expected) throw new MailError('revision_conflict', 'The draft has changed since it was loaded.', this.draft(draftId))
      if (latest.state !== 'open' || latest.locked === 1) throw new MailError('revision_conflict', 'The draft has a pending or uncertain delivery and cannot be edited.', this.draft(draftId))
      const patchColumns: Array<{ column: string; value: string | number }> = []
      for (const column of columns) patchColumns.push({ column, value: patch[column as keyof DraftRow] as string })
      if (patch.created_by === 'user') patchColumns.push({ column: 'created_by_id', value: caller.id })
      const changed = this.store.updateDraft({ draftId, columns: patchColumns, updatedAt: now, expectedRevision: expected })
      if (changed === 0) throw new MailError('revision_conflict', 'The draft has changed since it was loaded.', this.draft(draftId))
      // Any edit makes earlier pending requests stale. Replayed updates are handled above.
      this.store.supersedeStaleRequests(draftId, expected + 1, now)
      if (requestId !== undefined) this.saveReplay(caller, `draft.update:${draftId}`, requestId, payload, { id: draftId }, now)
      this.store.record(caller, 'draft.update', 'draft', draftId, `Updated fields: ${columns.join(', ')}`, currentRow.account_id, now, 'draft', 'draft.updated')
      return this.draft(draftId)
    })
  }

  /**
   * Creates an editable draft from a frozen review without changing its source.
   * Attachments get their own verified copies; no request, job, or annotation is reused.
   */
  async copyDraft(caller: Actor, draftId: string, requestId: string): Promise<Draft> {
    const sourceId = requireText(draftId, 'draftId', 80, true)
    const rid = requireText(requestId, 'requestId', LIMITS.requestId, true)
    const sourceRow = this.store.draftById(sourceId)
    if (!sourceRow) throw new MailError('not_found', 'Draft was not found.')
    await this.authorize(caller, sourceRow.account_id, 'draft')
    const ownerOnly = caller.kind === 'user'
    if (caller.kind !== 'user' && !(caller.kind === 'agent' && this.ownsDraft(sourceRow, caller))) {
      throw new MailError('forbidden', 'The assistant can only copy drafts it created.')
    }
    const payload = { draftId: sourceId }
    const action = `draft.copy:${caller.kind}:${caller.id}`
    const prior = this.replay(caller, action, rid, payload)
    if (prior) return this.draft((JSON.parse(prior) as { id: string }).id)
    // Everything below is synchronous: the source revision and its bytes belong to the same snapshot.
    const source = this.store.draftById(sourceId)
    if (!source) throw new MailError('not_found', 'Draft was not found.')
    const rows = this.store.draftAttachments(sourceId)
    if (rows.length > LIMITS.attachmentsPerDraft) throw new MailError('unavailable', 'The draft attachments could not be copied.')
    const copies: Array<{ id: string; path: string; row: DraftAttachmentRow; bytes: Buffer }> = []
    const id = randomBytes(16).toString('hex')
    const now = this.now()
    try {
      for (const row of rows) {
        if (!/^[0-9a-f]{64}$/.test(row.sha256) || !Number.isSafeInteger(row.size) || row.size <= 0 || row.size > LIMITS.attachmentBytes) {
          throw new MailError('unavailable', 'The draft attachments could not be copied.')
        }
        let bytes: Buffer
        try { bytes = this.blobs.read(row.storage_path) } catch { throw new MailError('unavailable', 'The draft attachments could not be copied.') }
        if (bytes.length !== row.size || createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
          throw new MailError('unavailable', 'The draft attachments could not be copied.')
        }
        const blobId = randomBytes(16).toString('hex')
        let path: string
        try { path = this.blobs.write(blobId, bytes) } catch { throw new MailError('unavailable', 'The draft attachments could not be copied.') }
        copies.push({ id: blobId, path, row, bytes })
      }
      return this.store.withTransaction(() => {
        const priorInside = this.replay(caller, action, rid, payload)
        if (priorInside) return this.draft((JSON.parse(priorInside) as { id: string }).id)
        const latest = this.store.draftById(sourceId)
        if (!latest || latest.account_id !== sourceRow.account_id || latest.revision !== source.revision || latest.updated_at !== source.updated_at) {
          throw new MailError('revision_conflict', 'The draft changed while it was being copied.')
        }
        // The owner may copy any visible draft, including a frozen one. An assistant's copy becomes its own new draft.
        this.store.insertDraft({
          id, account_id: source.account_id, kind: source.kind, source_message_id: source.source_message_id,
          from_name: source.from_name, from_address: source.from_address, to_json: source.to_json,
          cc_json: source.cc_json, bcc_json: source.bcc_json, subject: source.subject, body: source.body,
          blocks_json: source.blocks_json,
          in_reply_to: source.in_reply_to, references_json: source.references_json,
          created_by: caller.kind, created_by_id: caller.id, created_at: now, updated_at: now,
        })
        for (const copy of copies) {
          this.store.insertDraftAttachment({
            id: copy.id, draft_id: id, filename: copy.row.filename, content_type: copy.row.content_type,
            size: copy.row.size, storage_path: copy.path, sha256: copy.row.sha256, created_at: now,
          })
        }
        this.saveReplay(caller, action, rid, payload, { id }, now)
        this.store.record(caller, 'draft.copy', 'draft', id, ownerOnly ? 'Created an editable copy of a draft' : 'Created an editable copy of an assistant draft', source.account_id, now, 'draft', 'draft.created')
        return this.draft(id)
      })
    } catch (error) {
      for (const copy of copies) { try { this.blobs.remove(copy.path) } catch { /* best-effort removal of an unpublished copy */ } }
      throw error
    }
  }

  async getDraft(caller: Actor, draftId: string): Promise<Draft> {
    const row = this.store.draftById(requireText(draftId, 'draftId', 80, true))
    if (!row) throw new MailError('not_found', 'Draft was not found.')
    await this.authorize(caller, row.account_id, 'draft')
    if (!this.ownsDraft(row, caller)) throw new MailError('forbidden', 'This draft belongs to another user.')
    return this.draft(draftId)
  }

  async listDrafts(caller: Actor, query: { accountId?: string; limit?: number; cursor?: string | null } = {}): Promise<Page<DraftSummary>> {
    const limit = parseInteger(query.limit ?? 30, 'limit', 1, LIMITS.pageSize)
    const where = ["state = 'open'"]
    const params: Array<string | number> = []
    if (query.accountId) { await this.authorize(caller, query.accountId, 'draft'); where.push('account_id = ?'); params.push(query.accountId) }
    if (caller.kind === 'agent') { where.push('created_by = ?', 'created_by_id = ?'); params.push('agent', caller.id) }
    else if (caller.kind !== 'user') where.push('0 = 1')
    const cursor = decodeCursor(query.cursor)
    if (cursor) { where.push('(updated_at < ? OR (updated_at = ? AND id < ?))'); params.push(cursor.date, cursor.date, cursor.id) }
    params.push(limit + 1)
    const rows = this.store.listDraftRows(where, params)
    const page = rows.filter(row => caller.kind === 'user' || this.hasGrant(row.account_id, 'draft')).slice(0, limit)
    const last = page.at(-1)
    return { items: page.map(row => this.draftSummary(row)), nextCursor: rows.length > limit && last ? encodeCursor({ date: last.updated_at, id: last.id }) : null }
  }

  /** Attach host-supplied bytes to a user's draft. Agents cannot upload from paths. */
  async addDraftAttachment(caller: Actor, draftId: string, expectedRevision: number, filename: string, contentType: string, bytes: Buffer): Promise<Draft> {
    this.requireUser(caller, 'Only the mailbox owner can attach local files.')
    const row = this.store.draftById(requireText(draftId, 'draftId', 80, true))
    if (!row) throw new MailError('not_found', 'Draft was not found.')
    await this.authorize(caller, row.account_id, 'draft')
    const revision = parseInteger(expectedRevision, 'expectedRevision', 1, Number.MAX_SAFE_INTEGER)
    const name = safeFilename(requireText(filename, 'filename', 240, true))
    const type = requireText(contentType, 'contentType', 120, true).trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(type)) invalid('contentType is invalid')
    if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > Math.min(LIMITS.attachmentBytes, this.settingsValue().maxAttachmentBytes)) invalid('attachment size is invalid')
    if (row.revision !== revision) throw new MailError('revision_conflict', 'The draft has changed since it was loaded.', this.draft(draftId))
    if (row.locked === 1 || row.state !== 'open') throw new MailError('revision_conflict', 'The draft has a pending or uncertain delivery and cannot be edited.', this.draft(draftId))
    const count = this.store.draftAttachmentCount(draftId)
    if (count >= LIMITS.attachmentsPerDraft) invalid('too many attachments')
    const id = randomBytes(16).toString('hex')
    const path = this.blobs.write(id, bytes)
    const now = this.now()
    try {
      this.store.withTransaction(() => {
        const changed = this.store.bumpDraftRevision(draftId, revision, now)
        if (changed === 0) throw new MailError('revision_conflict', 'The draft has changed since it was loaded.')
          this.store.insertDraftAttachment({
            id, draft_id: draftId, filename: name, content_type: contentType,
            size: bytes.length, storage_path: path, sha256: createHash('sha256').update(bytes).digest('hex'), created_at: now,
          })
        this.store.supersedeStaleRequests(draftId, revision + 1, now)
        this.store.record(caller, 'draft.attach', 'draft', draftId, `Attached ${name}`, row.account_id, now, 'draft', 'draft.updated')
      })
    } catch (error) {
      try { this.blobs.remove(path) } catch { /* best effort */ }
      throw error
    }
    return this.draft(draftId)
  }

  async removeDraftAttachment(caller: Actor, draftId: string, attachmentId: string, expectedRevision: number): Promise<Draft> {
    this.requireUser(caller, 'Only the mailbox owner can change draft attachments.')
    const row = this.store.draftById(requireText(draftId, 'draftId', 80, true))
    if (!row) throw new MailError('not_found', 'Draft was not found.')
    await this.authorize(caller, row.account_id, 'draft')
    if (!this.ownsDraft(row, caller)) throw new MailError('forbidden', 'This draft belongs to another user.')
    const revision = parseInteger(expectedRevision, 'expectedRevision', 1, Number.MAX_SAFE_INTEGER)
    const att = this.store.draftAttachment(attachmentId, draftId)
    if (!att) throw new MailError('not_found', 'Draft attachment was not found.')
    const now = this.now()
    this.store.withTransaction(() => {
      const changed = this.store.bumpDraftRevision(draftId, revision, now)
      if (changed === 0) throw new MailError('revision_conflict', 'The draft has changed since it was loaded.', this.draft(draftId))
      this.store.deleteDraftAttachment(attachmentId)
      this.store.supersedeStaleRequests(draftId, revision + 1, now)
      this.store.record(caller, 'draft.unattach', 'draft', draftId, 'Removed an attachment', row.account_id, now, 'draft', 'draft.updated')
    })
    try { this.blobs.remove(blobPath(this.blobs.directory, att.id)) } catch { /* unreferenced blob is already absent */ }
    return this.draft(draftId)
  }

  // ── send requests and delivery ─────────────────────────────────────
  async requestSend(caller: Actor, draftId: string, expectedRevision: number, requestId?: string): Promise<SendRequestView> {
    const row = this.store.draftById(requireText(draftId, 'draftId', 80, true))
    if (!row) throw new MailError('not_found', 'Draft was not found.')
    await this.authorize(caller, row.account_id, 'draft')
    if (caller.kind === 'agent' && !this.ownsDraft(row, caller)) throw new MailError('forbidden', 'The assistant can only request delivery of drafts it created.')
    if (caller.kind === 'user' && !this.ownsDraft(row, caller)) throw new MailError('forbidden', 'This draft belongs to another user.')
    const expected = parseInteger(expectedRevision, 'expectedRevision', 1, Number.MAX_SAFE_INTEGER)
    const rid = requestId === undefined ? undefined : requireText(requestId, 'requestId', LIMITS.requestId, true)
    const payload = { draftId, expected }
    if (rid !== undefined) {
      // A replay of an already accepted request returns it without superseding or replacing it.
      const prior = this.replay(caller, 'send.request', rid, payload)
      if (prior) return this.sendRequest((JSON.parse(prior) as { id: string }).id)
    }
    return this.store.withTransaction(() => {
      if (rid !== undefined) {
        const priorInside = this.replay(caller, 'send.request', rid, payload)
        if (priorInside) return this.sendRequest((JSON.parse(priorInside) as { id: string }).id)
      }
      const latest = this.store.draftById(draftId)
      if (!latest) throw new MailError('not_found', 'Draft was not found.')
      if (latest.state !== 'open' || latest.locked === 1) throw new MailError('revision_conflict', 'The draft has a pending or uncertain delivery and cannot be requested again.', this.draft(draftId))
      if (latest.revision !== expected) throw new MailError('revision_conflict', 'The draft has changed since it was loaded.', this.draft(draftId))
      if (!this.ownsDraft(latest, caller)) throw new MailError('forbidden', 'This draft belongs to another user.')
      const draft = this.draft(draftId)
      if (draft.to.length + draft.cc.length + draft.bcc.length === 0) invalid('At least one recipient is required')
      if (draft.to.length + draft.cc.length + draft.bcc.length > LIMITS.recipients) invalid('too many recipients')
      if (draft.attachments.length > LIMITS.attachmentsPerDraft) invalid('too many attachments')
      const attachments = this.store.draftAttachments(draftId)
      for (const a of attachments) {
        let bytes: Buffer
        try { bytes = this.blobs.read(a.storage_path) } catch { throw new MailError('unavailable', 'Draft attachments are not stored correctly.') }
        if (bytes.length !== a.size || createHash('sha256').update(bytes).digest('hex') !== a.sha256) throw new MailError('unavailable', 'Draft attachments are not stored correctly.')
      }
      const snapshot: SendSnapshot = {
        draftId, revision: latest.revision, accountId: latest.account_id,
        from: { name: latest.from_name, address: latest.from_address },
        to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, body: draft.body, blocks: draft.blocks,
        inReplyTo: draft.inReplyTo, references: draft.references,
        attachments: attachments.map(a => ({ id: a.id, filename: a.filename, contentType: a.content_type, size: a.size, sha256: a.sha256, downloaded: true })),
      }
      const digest = contentDigest(snapshot)
      const now = this.now()
      // A new snapshot for the same draft replaces any earlier unconfirmed review.
      this.store.supersedePendingRequestsByDraft(draftId, now)
      const id = randomBytes(16).toString('hex')
      this.store.insertSendRequest({
        id, account_id: latest.account_id, draft_id: draftId, revision: latest.revision, status: 'pending',
        digest, snapshot_json: JSON.stringify(snapshot), requested_by: caller.kind,
        requested_by_id: caller.id, job_id: null, created_at: now, updated_at: now,
      })
      if (rid !== undefined) this.saveReplay(caller, 'send.request', rid, payload, { id }, now)
      this.store.record(caller, 'send.request', 'send_request', id, `Requested confirmation for draft revision ${latest.revision}`, latest.account_id, now, 'send_request', 'send.requested')
      return this.sendRequest(id)
    })
  }

  /**
   * Only a host-attested human action can reach this method. It freezes the
   * reviewed snapshot into exactly one delivery job. No network I/O occurs here.
   */
  async confirmSend(caller: Actor, requestId: string, expectedRevision: number, expectedDigest: string): Promise<SendRequestView> {
    this.requireUser(caller, 'Only the mailbox owner can confirm sending.')
    const id = requireText(requestId, 'requestId', 80, true)
    const revision = parseInteger(expectedRevision, 'expectedRevision', 1, Number.MAX_SAFE_INTEGER)
    const digest = requireText(expectedDigest, 'expectedDigest', 128, true)
    const request = this.store.sendRequestById(id)
    if (!request || request.account_id === null) throw new MailError('not_found', 'Send request was not found.')
    if (request.status !== 'pending') {
      const view = this.sendRequest(id)
      if (request.status === 'superseded' || request.status === 'declined' || request.status === 'cancelled') throw new MailError('revision_conflict', 'This confirmation is no longer valid.', view)
      return view
    }
    if (request.revision !== revision || request.digest !== digest) throw new MailError('revision_conflict', 'The reviewed content does not match this confirmation.', this.sendRequest(id))
    const draft = this.store.draftById(request.draft_id)
    if (!draft || draft.revision !== request.revision || draft.state !== 'open' || draft.locked === 1 || !this.snapshotMatchesDraft(draft, request)) {
      this.store.withTransaction(() => { this.store.supersedeRequest(id, this.now()) })
      throw new MailError('revision_conflict', 'The draft changed after this confirmation was requested.', this.sendRequest(id))
    }
    const account = await this.account(request.account_id)
    const snapshot = JSON.parse(request.snapshot_json) as SendSnapshot
    const domain = account.email.split('@')[1] ?? 'localhost'
    // Compose outside the transaction; if composing throws, the request remains pending and no job exists.
    const { rfcMessageId, raw } = await this.mime.compose(snapshot, account, domain)
    if (!raw || raw.length === 0) throw new MailError('unavailable', 'The message could not be prepared for delivery.')
    const recipients = [...new Set([...snapshot.to, ...snapshot.cc, ...snapshot.bcc].map(a => a.address))]
    const now = this.now()
    return this.store.withTransaction(() => {
      // Re-read inside the synchronous transaction: an edit or another confirmation may have happened while composing.
      const fresh = this.store.sendRequestById(id)
      if (!fresh) throw new MailError('not_found', 'Send request was not found.')
      if (fresh.status !== 'pending') {
        const view = this.sendRequest(id)
        if (fresh.status === 'superseded') throw new MailError('revision_conflict', 'The draft changed before confirmation completed.', view)
        return view
      }
      const latest = this.store.draftById(request.draft_id)
      if (!latest || latest.revision !== fresh.revision || latest.state !== 'open' || latest.locked === 1 || !this.snapshotMatchesDraft(latest, fresh)) {
        this.store.supersedeRequest(id, now)
        throw new MailError('revision_conflict', 'The draft changed before confirmation completed.', this.sendRequest(id))
      }
      const jobId = randomBytes(16).toString('hex')
      this.store.confirmSendRequest(id, jobId, now)
      this.store.insertDeliveryJob({
        id: jobId, send_request_id: id, account_id: request.account_id, status: 'queued',
        rfc_message_id: rfcMessageId, recipients_json: JSON.stringify(recipients),
        raw_mime: raw, error_code: null, last_error: null, attempts: 0, sent_at: null,
        recipient_results_json: '[]', outcome_source: null, evidence_version: 0,
        created_at: now, updated_at: now,
      })
      this.store.lockDraft(request.draft_id, now)
      this.store.record(caller, 'send.confirm', 'send_request', id, `Confirmed sending draft revision ${fresh.revision}`, request.account_id, now, 'send_request', 'send.confirmed')
      return this.sendRequest(id)
    })
  }

  async declineSend(caller: Actor, requestId: string): Promise<SendRequestView> {
    this.requireUser(caller, 'Only the mailbox owner can decline sending.')
    const request = this.store.sendRequestById(requireText(requestId, 'requestId', 80, true))
    if (!request) throw new MailError('not_found', 'Send request was not found.')
    if (request.status === 'pending') this.store.withTransaction(() => {
      this.store.setSendRequestStatus(requestId, 'declined', this.now())
      this.store.record(caller, 'send.decline', 'send_request', requestId, 'Declined sending', request.account_id, this.now(), 'send_request', 'send.declined')
    })
    return this.sendRequest(requestId)
  }

  /**
   * Deliver one fixed job. A persisted claim fences late callbacks; an expired or
   * interrupted claim becomes unknown, never a retry. Network I/O never holds a transaction.
   */
  private readonly delivering = new Set<string>()
  private clockMs(): number {
    const parsed = Date.parse(this.now())
    return Number.isFinite(parsed) ? parsed : Date.now()
  }

  async deliverJob(jobId: string): Promise<DeliveryJob> {
    const initial = this.job(requireText(jobId, 'jobId', 80, true))
    // A concurrent call on this page observes the active transport instead of marking it interrupted.
    if (this.delivering.has(jobId)) return publicJob(initial)
    if (initial.status === 'sent' || initial.status === 'partial' || initial.status === 'unknown') return publicJob(initial)
    if (initial.status === 'sending') {
      this.expireClaim(jobId)
      return publicJob(this.job(jobId))
    }
    if (initial.status === 'failed' && (initial.outcomeSource !== 'smtp' || !retryableDeliveryCode(initial.errorCode))) return publicJob(initial)
    const transport = this.transport
    if (!transport) throw new MailError('capability_unavailable', 'Mail delivery is not available.')
    const account = await this.account(initial.accountId)
    const secrets = await this.credentials.get(initial.accountId)
    if (this.delivering.has(jobId)) return publicJob(this.job(jobId))
    const token = randomBytes(16).toString('hex')
    const claimed = this.store.withTransaction(() => {
      const current = this.job(jobId)
      if (current.attempts !== initial.attempts) return false
      const eligible = current.status === 'queued' || (current.status === 'failed' && current.outcomeSource === 'smtp' && retryableDeliveryCode(current.errorCode))
      if (!eligible) return false
      const now = this.now()
      const changed = this.store.claimDeliveryJob(jobId, token, this.clockMs() + this.deliveryLeaseMs, current.status, current.attempts, now)
      if (changed !== 1) return false
      this.store.setSendRequestStatus(current.sendRequestId, 'sending', now)
      this.store.record({ kind: 'sync', id: 'smtp' }, 'send.attempt', 'delivery_job', jobId, `SMTP delivery attempt ${current.attempts + 1}`, current.accountId, now, 'delivery_job', 'job.sending')
      return true
    })
    if (!claimed) return publicJob(this.job(jobId))
    this.delivering.add(jobId)
    try {
      const claimedJob = this.job(jobId)
      let receipt: unknown
      let failedWith: unknown
      let resolved = false
      try {
        // No database transaction is open during network I/O. The raw bytes come from the frozen job.
        receipt = await transport.deliver({ ...claimedJob, raw: Buffer.from(claimedJob.raw) }, account, secrets)
        resolved = true
      } catch (error) {
        failedWith = error
      }
      const outcome: DeliveryOutcome = resolved ? outcomeFromReceipt(claimedJob.recipients, receipt) : outcomeFromError(claimedJob.recipients, failedWith)
      if (outcome.kind === 'unexpected') {
        this.markUnknown(jobId, token, 'unexpected_transport_error')
        throw outcome.error
      }
      if (outcome.kind === 'unknown') {
        // Only a genuine, complete refusal subset is evidence. Missing or malformed evidence stays unverified.
        this.markUnknown(jobId, token, outcome.reason, outcome.evidence ? outcome.results : undefined)
        // A resolved promise without a trustworthy receipt breaks the transport contract; never report success.
        if (resolved) throw new MailError('unavailable', 'The SMTP result could not be confirmed. Check Sent before trying again.')
        return publicJob(this.job(jobId))
      }
      if (outcome.kind === 'failed') {
        this.finishFailed(jobId, token, outcome.code, outcome.message, outcome.results)
        return publicJob(this.job(jobId))
      }
      this.finishAccepted(jobId, token, outcome.kind, outcome.results)
      return publicJob(this.job(jobId))
    } finally {
      this.delivering.delete(jobId)
    }
  }

  private expireClaim(jobId: string): void {
    const row = this.store.deliveryClaim(jobId)
    if (!row) return
    if (row.claim_token !== null && row.claim_expires_at !== null && row.claim_expires_at > this.clockMs()) return
    // A missing expiry cannot establish that an unknown attempt is still active; report it as uncertain.
    this.markUnknown(jobId, row.claim_token, 'smtp_interrupted')
  }

  private finishAccepted(jobId: string, token: string, status: 'sent' | 'partial', results: DeliveryRecipient[]): void {
    this.store.withTransaction(() => {
      const now = this.now()
      const changed = this.store.finishDeliveryJob(jobId, token, status, {
        errorCode: status === 'partial' ? 'partial_delivery' : null, lastError: status === 'partial' ? 'The mail server refused some recipients.' : null,
        recipientResultsJson: JSON.stringify(results), evidenceVersion: 1, outcomeSource: 'smtp',
        sentAt: now, claimToken: token,
      }, now)
      if (changed !== 1) return
      this.store.setDraftStateForJob(jobId, status, now)
      this.syncJobToRequest(jobId, now)
      const job = this.job(jobId)
      if (status === 'sent') this.store.record({ kind: 'sync', id: 'smtp' }, 'send.sent', 'delivery_job', jobId, 'SMTP server accepted the message', job.accountId, now, 'delivery_job', 'job.sent')
      else this.store.record({ kind: 'sync', id: 'smtp' }, 'send.partial', 'delivery_job', jobId, 'SMTP server refused some recipients after accepting the message for others', job.accountId, now, 'delivery_job', 'job.partial')
    })
  }

  private finishFailed(jobId: string, token: string, code: string, message: string, results: DeliveryRecipient[]): void {
    this.store.withTransaction(() => {
      const now = this.now()
      const changed = this.store.finishDeliveryJob(jobId, token, 'failed', {
        errorCode: code, lastError: message,
        recipientResultsJson: JSON.stringify(results), evidenceVersion: 1, outcomeSource: 'smtp',
        sentAt: null, claimToken: token,
      }, now)
      if (changed !== 1) return
      this.syncJobToRequest(jobId, now)
      const job = this.job(jobId)
      this.store.record({ kind: 'sync', id: 'smtp' }, 'send.failed', 'delivery_job', jobId, `Delivery failed before acceptance: ${code}`, job.accountId, now, 'delivery_job', 'job.failed')
    })
  }

  private markUnknown(jobId: string, token: string | null, reason: string, results?: DeliveryRecipient[]): void {
    this.store.withTransaction(() => {
      const now = this.now()
      const job = this.job(jobId)
      const verified = results !== undefined
      const evidence = results ?? job.recipients.map(address => ({ address, status: 'uncertain' as const }))
      // A claim mismatch means another caller already fenced this attempt; never overwrite its outcome.
      const changed = this.store.finishDeliveryJob(jobId, token, 'unknown', {
        errorCode: 'smtp_uncertain', lastError: `Delivery may or may not have occurred (${reason}). Check Sent before trying again.`,
        recipientResultsJson: JSON.stringify(evidence), evidenceVersion: verified ? 1 : 0,
        outcomeSource: verified ? 'smtp' : null, sentAt: null, claimToken: token,
      }, now)
      if (changed !== 1) return
      // Drafts stay open but locked on ambiguous outcomes; only accepted/partial server outcomes are terminal draft states.
      this.syncJobToRequest(jobId, now)
      this.store.record({ kind: 'sync', id: 'smtp' }, 'send.unknown', 'delivery_job', jobId, 'Delivery outcome is uncertain; not retried automatically', job.accountId, now, 'delivery_job', 'job.unknown')
    })
  }

  /** Deliver queued jobs and proven retryable failures in order for this page. No background loop. */
  async deliverQueue(caller: Actor, limit = 5): Promise<DeliveryJob[]> {
    this.requireUser(caller, 'Only the mailbox owner can run the delivery queue.')
    const queued = parseInteger(limit, 'limit', 1, 20)
    const ids = this.store.retryableJobIds(queued)
    const results: DeliveryJob[] = []
    for (const id of ids) results.push(await this.deliverJob(id.id))
    return results
  }

  /** User explicitly records the outcome after checking Sent. Does not resend or invent an SMTP receipt. */
  async resolveUnknownDelivery(caller: Actor, jobId: string, outcome: 'sent' | 'failed'): Promise<SendRequestView> {
    this.requireUser(caller, 'Only the mailbox owner can resolve uncertain delivery.')
    if (outcome !== 'sent' && outcome !== 'failed') invalid('outcome is invalid')
    const job = this.job(jobId)
    if (job.status !== 'unknown') {
      const current = this.sendRequest(job.sendRequestId)
      if (current.status === outcome && job.outcomeSource === 'owner') return current
      throw new MailError('revision_conflict', 'This delivery is not awaiting reconciliation.')
    }
    this.store.withTransaction(() => {
      const currentJob = this.job(jobId)
      if (currentJob.status !== 'unknown') return
      const now = this.now()
      // The owner resolves a doubt; these are unknown per recipient, not claims of acceptance or non-delivery.
      const placeholders: DeliveryRecipient[] = currentJob.recipients.map(address => ({ address, status: 'uncertain' }))
      const changed = this.store.reconcileDeliveryJob(jobId, outcome, {
        errorCode: outcome === 'failed' ? 'reconciled_as_failed' : null, lastError: null,
        recipientResultsJson: JSON.stringify(placeholders), evidenceVersion: 1, outcomeSource: 'owner',
        sentAt: outcome === 'sent' ? now : null, claimToken: null,
      }, now)
      if (changed !== 1) return
      if (outcome === 'sent') this.store.setDraftStateForRequest(currentJob.sendRequestId, 'sent', now)
      this.syncJobToRequest(jobId, now)
      this.store.record(caller, 'send.reconcile', 'delivery_job', jobId, `Owner recorded delivery as ${outcome}; the server receipt was not verified`, currentJob.accountId, now, 'delivery_job', outcome === 'sent' ? 'job.sent' : 'job.failed')
    })
    return this.sendRequest(job.sendRequestId)
  }

  async getSendRequest(caller: Actor, requestId: string): Promise<SendRequestView> {
    const row = this.store.sendRequestById(requireText(requestId, 'requestId', 80, true))
    if (!row) throw new MailError('not_found', 'Send request was not found.')
    await this.authorize(caller, row.account_id, 'draft')
    if (caller.kind === 'agent' && !(row.requested_by === 'agent' && row.requested_by_id === caller.id)) throw new MailError('forbidden', 'The assistant can only view its own send requests.')
    if (caller.kind === 'user' && row.requested_by !== 'user' && !(await this.ownsDraft(this.store.draftById(row.draft_id) as DraftRow, caller)) && !this.hasGrant(row.account_id, 'read')) throw new MailError('forbidden', 'This send request is not available.')
    return this.sendRequest(requestId)
  }

  /** Pending review count for the rail list; the owner sees every pending request. */
  async countPendingSendRequests(caller: Actor): Promise<number> {
    this.requireUser(caller, 'Only the mailbox owner can review send requests.')
    const rows = this.store.recentSendRequests()
    return rows.filter(row => row.status === 'pending').length
  }

  async listSendRequests(caller: Actor, draftId?: string): Promise<SendRequestView[]> {
    let rows: SendRequestRow[]
    if (draftId) {
      const draft = this.store.draftById(requireText(draftId, 'draftId', 80, true))
      if (!draft) throw new MailError('not_found', 'Draft was not found.')
      await this.authorize(caller, draft.account_id, 'draft')
      rows = this.store.sendRequestsForDraft(draftId)
    } else rows = this.store.recentSendRequests()
    return rows.filter(r => caller.kind === 'user' || (r.requested_by === 'agent' && r.requested_by_id === caller.id && this.hasGrant(r.account_id, 'draft'))).map(r => this.sendRequest(r.id))
  }

  async getDeliveryJob(caller: Actor, jobId: string): Promise<DeliveryJob> {
    const job = this.job(requireText(jobId, 'jobId', 80, true))
    await this.authorize(caller, job.accountId, 'draft')
    if (caller.kind === 'agent') {
      const request = this.store.sendRequestById(job.sendRequestId)
      if (!request || request.requested_by !== 'agent' || request.requested_by_id !== caller.id) {
        throw new MailError('forbidden', 'The assistant can only view delivery jobs for its own send requests.')
      }
    }
    return publicJob(job)
  }

  // ── local ledger and settings ──────────────────────────────────────
  async getOperations(caller: Actor, afterSeq = 0, limit = 50): Promise<OperationPage> {
    const after = parseInteger(afterSeq, 'afterSeq', 0, Number.MAX_SAFE_INTEGER)
    const count = parseInteger(limit, 'limit', 1, LIMITS.listLimit)
    const rows = caller.kind === 'user'
      ? this.store.operationsAfter(after, count + 1)
      : this.store.operationsAfterForActor(after, 'agent', caller.id, count + 1)
    const items: Operation[] = rows.slice(0, count).map(row => ({ seq: row.seq, actorKind: row.actor_kind, actorId: row.actor_id, accountId: row.account_id, action: row.action, targetType: row.target_type, targetId: row.target_id, summary: row.summary, createdAt: row.created_at }))
    return { items, nextSeq: rows.length > count ? items.at(-1)?.seq ?? null : null }
  }

  async getChanges(caller: Actor, afterSeq = 0, limit = 64): Promise<{ changes: Change[]; nextSeq: number }> {
    this.requireUser(caller, 'Local refresh positions are only available to the mailbox owner UI.')
    const after = parseInteger(afterSeq, 'afterSeq', 0, Number.MAX_SAFE_INTEGER)
    const changes = this.store.changesAfter(after, parseInteger(limit, 'limit', 1, 200))
    return { changes, nextSeq: changes.at(-1)?.seq ?? after }
  }

  async getSettings(caller: Actor): Promise<SettingsView> {
    this.requireUser(caller, 'Only the mailbox owner can read local settings.')
    return { ...this.settingsValue(), maxRequestBytes: this.maxRequestBytes }
  }

  async setSettings(caller: Actor, patch: { retentionDays?: number; maxAttachmentBytes?: number; remoteImagePolicy?: 'block' | 'allow'; aiEnabled?: boolean }): Promise<SettingsView> {
    this.requireUser(caller, 'Only the mailbox owner can change local settings.')
    if (!patch || typeof patch !== 'object') invalid('settings are invalid')
    const next = this.settingsValue()
    if (patch.retentionDays !== undefined) next.retentionDays = parseInteger(patch.retentionDays, 'retentionDays', 0, 3650)
    if (patch.maxAttachmentBytes !== undefined) next.maxAttachmentBytes = parseInteger(patch.maxAttachmentBytes, 'maxAttachmentBytes', 1024, LIMITS.attachmentBytes)
    if (patch.remoteImagePolicy !== undefined) {
      if (patch.remoteImagePolicy !== 'block' && patch.remoteImagePolicy !== 'allow') invalid('remoteImagePolicy is invalid')
      next.remoteImagePolicy = patch.remoteImagePolicy
    }
    if (patch.aiEnabled !== undefined) {
      if (typeof patch.aiEnabled !== 'boolean') invalid('aiEnabled is invalid')
      next.aiEnabled = patch.aiEnabled
    }
    if (this.settingsPort) {
      // The host storage domain writes durably first, then the local audit ledger records it.
      await this.settingsPort.write(next, caller, this.now())
      this.store.withTransaction(() => {
        this.store.record(caller, 'settings.update', 'settings', 'cache', 'Updated local cache limits', null, this.now(), 'settings', 'settings.updated', 'cache')
      })
    } else {
      this.store.withTransaction(() => {
        // writeSettings records the single settings.update audit entry in the same commit.
        this.store.writeSettings(next, caller, this.now())
      })
    }
    if (patch.retentionDays !== undefined) this.pruneBodies()
    return { ...next, maxRequestBytes: this.maxRequestBytes }
  }

  // ── internals ───────────────────────────────────────────────────────
  private requireUser(caller: Actor, message: string): void {
    if (!caller || caller.kind !== 'user' || !caller.id) throw new MailError('forbidden', message)
  }

  private hasGrant(accountId: string, permission: Permission): boolean {
    return this.store.grantAllows(accountId, permission)
  }

  private async authorize(caller: Actor, accountId: string, permission: Permission): Promise<void> {
    if (!caller || typeof caller.id !== 'string' || !caller.id) throw new MailError('forbidden', 'Unidentified caller.')
    const exists = this.store.accountExists(accountId) ? { id: accountId } : undefined
    if (!exists) throw new MailError('not_found', 'Account was not found.')
    if (caller.kind === 'user') return
    if (caller.kind !== 'agent') throw new MailError('forbidden', 'Unidentified caller.')
    if (!this.hasGrant(accountId, permission)) throw new MailError('forbidden', `The assistant does not have ${permission} permission for this account.`)
  }

  private async requireAccount(accountId: string): Promise<AccountRow> {
    const row = this.store.accountById(requireText(accountId, 'accountId', 80, true))
    if (!row) throw new MailError('not_found', 'Account was not found.')
    return row
  }

  private grant(accountId: string): Grant {
    const row = this.store.grantByAccount(accountId)
    if (!row) throw new MailError('not_found', 'Account was not found.')
    return { accountId, read: row.read === 1, draft: row.draft === 1, organize: row.organize === 1, trash: row.trash === 1 }
  }

  private async account(accountId: string): Promise<Account> { return toAccount(await this.requireAccount(accountId)) }

  private accountView(account: Account, caller: Actor): AccountView {
    const g = this.grant(account.id)
    const { accountId: _id, ...grant } = g
    return { ...account, fromAddress: account.displayName ? `${account.displayName} <${account.email}>` : account.email, grant, allowed: caller.kind === 'user' || g.read }
  }

  private requireOperations(): MailOperations {
    if (!this.operations) throw new MailError('capability_unavailable', 'Mail server connections are not available.')
    return this.operations
  }

  private liveMessage(id: string): MessageRow {
    const row = this.store.messageById(requireText(id, 'messageId', 80, true))
    if (!row || row.present === 0) throw new MailError('not_found', 'Message was not found.')
    return row
  }

  private messageRow(id: string): MessageRow {
    const row = this.store.messageWithFolder(id)
    if (!row) throw new MailError('not_found', 'Message was not found.')
    return row
  }

  private messageDetail(row: MessageRow): MessageDetail { return this.getMessageRowDetail(row.id) }

  private getMessageRowDetail(id: string): MessageDetail {
    const row = this.messageRow(id)
    const body = this.store.bodyForMessage(id)
    return {
      ...toMessageDetail(row),
      bodyText: body?.body_text ?? null, bodyHtml: body?.body_html ?? null, remoteImagesBlocked: body?.remote_images_blocked ?? 0,
      attachments: this.store.attachmentsForMessage(id).map(toAttachment),
    }
  }

  private bodyTextForQuote(source: MessageRow): string {
    const body = this.store.bodyTextForMessage(source.id)
    if (!body) throw new MailError('unavailable', 'The original message body is not available.')
    return body
  }

  /** Validates that the draft still equals the frozen snapshot, including attachment identity and stored bytes. */
  private snapshotMatchesDraft(draft: DraftRow, request: SendRequestRow): boolean {
    if (request.revision !== draft.revision) return false
    const snapshot = JSON.parse(request.snapshot_json) as SendSnapshot
    if (contentDigest(snapshot) !== request.digest) return false
    const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
    if (!same(snapshot.from, { name: draft.from_name, address: draft.from_address })) return false
    if (!same(snapshot.to, parseJson(draft.to_json, [])) || !same(snapshot.cc, parseJson(draft.cc_json, [])) || !same(snapshot.bcc, parseJson(draft.bcc_json, []))) return false
    if (snapshot.subject !== draft.subject || snapshot.body !== draft.body) return false
    if (Array.isArray(snapshot.blocks) && !same(snapshot.blocks, resolveDraftBlocks(draft.blocks_json, draft.body))) return false
    if (snapshot.inReplyTo !== draft.in_reply_to || !same(snapshot.references, parseJson(draft.references_json, []))) return false
    if (snapshot.accountId !== draft.account_id) return false
    const stored = this.store.draftAttachments(draft.id)
    if (stored.length !== snapshot.attachments.length) return false
    for (let i = 0; i < stored.length; i += 1) {
      const a = stored[i] as DraftAttachmentRow
      const b = snapshot.attachments[i]
      if (!b || a.id !== b.id || a.filename !== b.filename || a.content_type !== b.contentType || a.size !== b.size || a.sha256 !== b.sha256 || !b.downloaded) return false
      let bytes: Buffer
      try { bytes = this.blobs.read(a.storage_path) } catch { return false }
      if (bytes.length !== a.size || createHash('sha256').update(bytes).digest('hex') !== a.sha256) return false
    }
    return true
  }

  private draft(id: string): Draft {
    const row = this.store.draftById(id)
    if (!row) throw new MailError('not_found', 'Draft was not found.')
    return toDraft(row, this.store.draftAttachments(id))
  }

  private draftSummary(row: DraftRow): DraftSummary {
    return toDraftSummary(row, this.store.draftAttachments(row.id))
  }

  private annotation(id: string): Annotation {
    const row = this.store.annotationById(id)
    if (!row) throw new MailError('not_found', 'Annotation was not found.')
    return toAnnotation(row)
  }

  private sendRequest(id: string): SendRequestView {
    const row = this.store.sendRequestById(id)
    if (!row) throw new MailError('not_found', 'Send request was not found.')
    const job = row.job_id ? this.job(row.job_id) : null
    let status: SendRequestView['status']
    if (job) status = job.status === 'queued' ? 'confirmed' : job.status
    else status = row.status === 'confirmed' ? 'cancelled' : row.status as SendRequestView['status']
    return {
      id: row.id, draftId: row.draft_id, revision: row.revision, status, digest: row.digest,
      snapshot: JSON.parse(row.snapshot_json) as SendSnapshot, requestedBy: row.requested_by === 'user' ? 'user' : 'agent',
      jobId: row.job_id, failure: job?.lastError ?? null, createdAt: row.created_at, updatedAt: job?.updatedAt ?? row.updated_at,
    }
  }

  private job(id: string): DeliveryJobInternal {
    const row = this.store.deliveryJobById(id)
    if (!row) throw new MailError('not_found', 'Delivery job was not found.')
    return toJob(row)
  }

  private syncJobToRequest(jobId: string, now = this.now()): void {
    this.store.refreshSendRequestFailure(jobId, jobId, now)
  }

  private replay(caller: Actor, action: string, requestId: string, payload: unknown): string | undefined {
    const row = this.store.idempotencyRecord( actorKey(caller), action, requestId)
    if (!row) return undefined
    if (row.payload_hash !== hashPayload(payload)) throw new MailError('revision_conflict', 'This request id was already used with different content.')
    return row.result_json
  }

  private saveReplay(caller: Actor, action: string, requestId: string, payload: unknown, result: unknown, now: string): void {
    this.store.insertIdempotency({
        actor_key: actorKey(caller), action: action,
        request_id: requestId, payload_hash: hashPayload(payload),
        result_json: JSON.stringify(result), created_at: now,
      })
  }
}

function hashPayload(payload: unknown): string { return createHash('sha256').update(JSON.stringify(payload)).digest('hex') }
function actorKey(caller: Actor): string { return `${caller.kind}:${caller.id}` }
function parseJson<T>(raw: string, fallback: T): T {
  try { return JSON.parse(raw) as T } catch { return fallback }
}

function requireText(value: unknown, field: string, max: number, required = false): string {
  return requireTextRule(value, field, max, required)
}
function parseInteger(value: unknown, field: string, min: number, max: number): number {
  return parseIntegerRule(value, field, min, max)
}

function encodeCursor(c: { date: string; id: string }): string { return Buffer.from(JSON.stringify(c)).toString('base64url') }

function decodeCursor(cursor: string | null | undefined): { date: string; id: string } | null {
  if (cursor === undefined || cursor === null || cursor === '') return null
  if (typeof cursor !== 'string' || cursor.length > 1000) return null
  try {
    const c = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { date: unknown; id: unknown }
    if (typeof c.date !== 'string' || typeof c.id !== 'string') return null
    return { date: c.date, id: c.id }
  } catch { return null }
}

function coalesceDate(row: MessageRow): string { return row.date ?? row.internal_date ?? '' }
function isoDate(raw: string, field: string): string {
  if (typeof raw !== 'string') invalid(`${field} is invalid`)
  const parsed = Date.parse(raw)
  if (Number.isNaN(parsed)) invalid(`${field} is not a date`)
  return new Date(parsed).toISOString()
}
function toAttachment(row: AttachmentRow): AttachmentMeta {
  return { id: row.id, filename: row.filename, contentType: row.content_type, size: row.size, disposition: row.disposition, contentId: row.content_id, downloaded: row.downloaded === 1, readable: row.readable === 1 }
}

function dedupeAddresses(addrs: Array<{ name: string; address: string }>): Array<{ name: string; address: string }> {
  const seen = new Set<string>()
  return addrs.filter(a => { if (seen.has(a.address)) return false; seen.add(a.address); return true })
}

function blobPath(directory: string, id: string): string { return `${directory}/${id}.bin` }

function safeFilename(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '_').replace(/^\.+/, '_').slice(0, 240) || 'attachment'
}

function quoteOriginal(detail: MessageDetail, original: string): string {
  const date = detail.date ? new Date(detail.date).toISOString().slice(0, 10) : ''
  const from = detail.from.map(a => a.name ? `${a.name} <${a.address}>` : a.address).join(', ')
  const header = `\n\nOn ${date}, ${from} wrote:\n`
  const quoted = original.split('\n').map(line => `> ${line}`).join('\n')
  return header + quoted
}

/** Single-line list preview from a hydrated plain-text body; keeps an existing preview when the body is empty. */
export function messagePreview(existing: string, bodyText: string): string {
  const collapsed = bodyText.replace(/\s+/g, ' ').trim()
  if (collapsed === '') return existing
  return collapsed.slice(0, MESSAGE_PREVIEW_CHARS)
}

/** Upper bound for a list preview (same order as draft summaries). */
export const MESSAGE_PREVIEW_CHARS = 160

function normalizeIncoming(m: IncomingMessage): {
  subject: string; from: unknown[]; to: unknown[]; cc: unknown[]; bcc: unknown[]; replyTo: unknown[]; rfcMessageId: string | null; inReplyTo: string | null;
  references: string[]; preview: string; date: string | null; internalDate: string | null; seen: boolean; flagged: boolean; hasAttachments: boolean; size: number | null
} {
  const optDate = (v: string | null | undefined): string | null => { if (!v) return null; const t = Date.parse(v); return Number.isNaN(t) ? null : new Date(t).toISOString() }
  const refs = Array.isArray(m.references) ? m.references.filter((r): r is string => typeof r === 'string').slice(0, 50) : []
  return {
    subject: typeof m.subject === 'string' ? m.subject.slice(0, LIMITS.subject) : '',
    from: safeAddressList(m.from), to: safeAddressList(m.to), cc: safeAddressList(m.cc), bcc: safeAddressList(m.bcc), replyTo: safeAddressList(m.replyTo),
    rfcMessageId: typeof m.messageId === 'string' ? m.messageId.slice(0, 500) : null,
    inReplyTo: typeof m.inReplyTo === 'string' ? m.inReplyTo.slice(0, 500) : null,
    references: refs.map(r => r.slice(0, 500)),
    preview: typeof m.preview === 'string' ? m.preview.slice(0, 280) : '',
    date: optDate(m.date), internalDate: optDate(m.internalDate),
    seen: m.seen === true, flagged: m.flagged === true, hasAttachments: m.hasAttachments === true,
    size: typeof m.size === 'number' && Number.isFinite(m.size) && m.size >= 0 ? Math.floor(m.size) : null,
  }
}

function safeAddressList(value: unknown): unknown[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, 100).map(a => ({
    name: typeof (a as { name?: unknown }).name === 'string' ? ((a as { name: string }).name).slice(0, LIMITS.displayName) : '',
    address: typeof (a as { address?: unknown }).address === 'string' ? ((a as { address: string }).address).toLowerCase() : '',
  })).filter(a => a.address)
}

function threadKey(fields: { rfcMessageId: string | null; inReplyTo: string | null; references: string[]; subject: string }): string {
  const root = fields.references[0] ?? fields.inReplyTo ?? fields.rfcMessageId
  if (root) return 'ref:' + createHash('sha256').update(root.trim().toLowerCase()).digest('hex').slice(0, 24)
  const normalized = fields.subject.replace(/^(?:(?:re|fw|fwd|回复|转发)\s*[:：]\s*)+/i, '').trim().toLowerCase()
  return 'subject:' + createHash('sha256').update(normalized).digest('hex').slice(0, 24)
}

function isReadableText(contentType: string, filename: string): boolean {
  const type = contentType.toLowerCase()
  return type.startsWith('text/') || type === 'application/json' || type === 'application/xml' || type === 'application/csv' || /\.(txt|csv|md|json|log)$/i.test(filename)
}

function parseFolder(f: SyncFolder): { path: string; name: string; delimiter: string; role: FolderRoleValue; selectable: boolean; total: number | null; unseen: number | null; specialUse: string | null; uidValidity: string | null } {
  const path = requireText(f.path, 'folder.path', 512, true)
  const name = typeof f.name === 'string' && f.name ? f.name.slice(0, 512) : path
  const delimiter = typeof f.delimiter === 'string' && f.delimiter.length <= 4 ? f.delimiter : '/'
  const specialUse = f.specialUse ?? null
  const role = f.role === 'inbox' || f.role === 'sent' || f.role === 'drafts' || f.role === 'trash' || f.role === 'archive' || f.role === 'junk' || f.role === 'custom' ? f.role : inferRole(path)
  const uidValidity = typeof f.uidValidity === 'string' && /^[1-9][0-9]{0,15}$/.test(f.uidValidity) ? f.uidValidity : null
  return {
    path, name, delimiter, role, selectable: f.selectable !== false,
    total: typeof f.total === 'number' && Number.isFinite(f.total) ? Math.max(0, Math.floor(f.total)) : null,
    unseen: typeof f.unseen === 'number' && Number.isFinite(f.unseen) ? Math.max(0, Math.floor(f.unseen)) : null,
    specialUse, uidValidity,
  }
}
type FolderRoleValue = Folder['role']

function safeTestFailure(error: unknown): MailError {
  if (error instanceof MailError) return error
  if (error instanceof DeliveryConnectionError) {
    if (error.code === 'authentication') return new MailError('unavailable', 'The mail server rejected the account credentials.')
    if (error.code === 'rate_limited') return new MailError('rate_limited', 'The mail server is rate limiting requests. Try again shortly.')
    return new MailError('unavailable', 'The SMTP connection could not be verified.')
  }
  if (error instanceof DeliveryUncertainError) return new MailError('unavailable', 'The SMTP connection could not be verified.')
  return new MailError('unavailable', 'The mail connection could not be verified.')
}


export interface AccountRow { id: string; email: string; display_name: string; imap_host: string; imap_port: number; imap_secure: number; smtp_host: string; smtp_port: number; smtp_secure: number; created_at: string }

function toAccount(row: AccountRow): Account {
  return { id: row.id, email: row.email, displayName: row.display_name, imapHost: row.imap_host, imapPort: row.imap_port, imapSecure: !!row.imap_secure, smtpHost: row.smtp_host, smtpPort: row.smtp_port, smtpSecure: !!row.smtp_secure, createdAt: row.created_at }
}

function toFolder(row: FolderRow): Folder {
  return { id: row.id, accountId: row.account_id, path: row.path, name: row.name, delimiter: row.delimiter, role: row.role, selectable: row.selectable === 1, total: row.total, unseen: row.unseen, specialUse: row.special_use, uidValidity: row.uid_validity }
}

function toMessageSummary(row: MessageRow): MessageSummary {
  return {
    id: row.id, accountId: row.account_id, folderId: row.folder_id, folderPath: row.folder_path ?? '',
    uid: row.uid, uidValidity: row.uid_validity, subject: row.subject, from: parseJson(row.from_json, []), to: parseJson(row.to_json, []), preview: row.preview,
    date: row.date, internalDate: row.internal_date, seen: row.seen === 1, flagged: row.flagged === 1,
    hasAttachments: row.has_attachments === 1, size: row.size, bodyState: row.body_state,
  }
}

function toMessageDetail(row: MessageRow): MessageDetail {
  return {
    ...toMessageSummary(row), cc: parseJson(row.cc_json, []), bcc: parseJson(row.bcc_json, []), replyTo: parseJson(row.reply_to_json, []),
    rfcMessageId: row.rfc_message_id ?? '', inReplyTo: row.in_reply_to, references: parseJson(row.references_json, []), threadId: row.thread_id,
    bodyText: null, bodyHtml: null, remoteImagesBlocked: 0, attachments: [],
  }
}

function toDraftSummary(row: DraftRow, attachments: DraftAttachmentRow[]): DraftSummary {
  return {
    id: row.id, accountId: row.account_id, kind: row.kind, sourceMessageId: row.source_message_id, revision: row.revision, state: row.state,
    from: { name: row.from_name, address: row.from_address }, to: parseJson(row.to_json, []), cc: parseJson(row.cc_json, []), bcc: parseJson(row.bcc_json, []),
    subject: row.subject, preview: draftBodyPreview(row.body), inReplyTo: row.in_reply_to, references: parseJson(row.references_json, []),
    attachments: attachments.map(a => ({ id: a.id, filename: a.filename, contentType: a.content_type, size: a.size })),
    createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at,
  }
}

function toDraft(row: DraftRow, attachments: DraftAttachmentRow[]): Draft {
  return {
    id: row.id, accountId: row.account_id, kind: row.kind, sourceMessageId: row.source_message_id, revision: row.revision, state: row.state,
    from: { name: row.from_name, address: row.from_address }, to: parseJson(row.to_json, []), cc: parseJson(row.cc_json, []), bcc: parseJson(row.bcc_json, []),
    subject: row.subject, body: row.body, blocks: resolveDraftBlocks(row.blocks_json, row.body), inReplyTo: row.in_reply_to, references: parseJson(row.references_json, []),
    attachments: attachments.map(a => ({ id: a.id, filename: a.filename, contentType: a.content_type, size: a.size })),
    createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at,
  }
}

function toAnnotation(row: AnnotationRow): Annotation {
  return { id: row.id, messageId: row.message_id, actorKind: row.actor_kind, actorId: row.actor_id, kind: row.kind, body: row.body, anchor: parseJson(row.anchor_json, { type: 'message' }), status: row.status, createdAt: row.created_at, updatedAt: row.updated_at }
}

function toJob(row: DeliveryJobRow): DeliveryJobInternal {
  const recipients = parseJson<string[]>(row.recipients_json, [])
  // Absence of surviving evidence is reported as an empty list, never inferred from the old status or envelope.
  const evidence = row.evidence_version === 1 ? validatedStoredEvidence(row.status, recipients, row.recipient_results_json, row.outcome_source, row.evidence_version) : []
  return { id: row.id, sendRequestId: row.send_request_id, accountId: row.account_id, status: row.status, attempts: row.attempts, rfcMessageId: row.rfc_message_id ?? '', recipients, recipientResults: evidence, outcomeSource: row.outcome_source, errorCode: row.error_code, lastError: row.last_error, createdAt: row.created_at, updatedAt: row.updated_at, sentAt: row.sent_at, raw: Buffer.from(row.raw_mime) }
}

function publicJob(job: DeliveryJobInternal): DeliveryJob {
  const { raw: _raw, ...rest } = job
  return rest
}
