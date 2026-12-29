import { chmodSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { Actor, Change, DraftState, Operation } from '../domain/types.ts'
import type {
  AccountRow, AnnotationRow, BodyRow, AttachmentRow, BlobStore, CacheSettings, DeliveryEvidence, DeliveryJobRow, DraftAttachmentRow,
  DraftInsert, DraftRow, DraftUpdatePatch, FolderRow, GrantRow, IdempotencyRow, MailRepository, MessageBodyHeaderPatch, MessageQuery, MessageRow, SendRequestRow,
} from './port.ts'

export type DbValue = string | number | null | bigint | Uint8Array

/** One process-wide connection with synchronous, re-entrant transactions. */
export class MailStore implements MailRepository {
  readonly db: DatabaseSync
  private depth = 0

  constructor(filename: string) {
    this.db = new DatabaseSync(filename)
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
    if (filename !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;')
    this.migrate()
  }

  close(): void {
    this.db.close()
  }

  private migrate(): void {
    const version = Number((this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
    if (version > 4) throw new Error('The mail database uses a newer schema version than this build supports.')
    if (version < 1) this.tx(() => {
      this.db.exec(`
        CREATE TABLE accounts (
          id TEXT PRIMARY KEY, email TEXT NOT NULL, display_name TEXT NOT NULL,
          imap_host TEXT NOT NULL, imap_port INTEGER NOT NULL, imap_secure INTEGER NOT NULL,
          smtp_host TEXT NOT NULL, smtp_port INTEGER NOT NULL, smtp_secure INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE grants (
          account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
          read INTEGER NOT NULL DEFAULT 0, draft INTEGER NOT NULL DEFAULT 0,
          organize INTEGER NOT NULL DEFAULT 0, trash INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE folders (
          id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          path TEXT NOT NULL, name TEXT NOT NULL, delimiter TEXT NOT NULL, role TEXT NOT NULL,
          selectable INTEGER NOT NULL DEFAULT 1, total INTEGER, unseen INTEGER,
          special_use TEXT, uid_validity TEXT, UNIQUE(account_id, path)
        );
        CREATE TABLE messages (
          id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
          uid INTEGER NOT NULL, uid_validity TEXT NOT NULL, present INTEGER NOT NULL DEFAULT 1,
          thread_id TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '',
          from_json TEXT NOT NULL DEFAULT '[]', to_json TEXT NOT NULL DEFAULT '[]',
          cc_json TEXT NOT NULL DEFAULT '[]', bcc_json TEXT NOT NULL DEFAULT '[]',
          reply_to_json TEXT NOT NULL DEFAULT '[]', rfc_message_id TEXT, in_reply_to TEXT,
          references_json TEXT NOT NULL DEFAULT '[]', preview TEXT NOT NULL DEFAULT '',
          date TEXT, internal_date TEXT, seen INTEGER NOT NULL DEFAULT 0,
          flagged INTEGER NOT NULL DEFAULT 0, has_attachments INTEGER NOT NULL DEFAULT 0,
          size INTEGER, body_state TEXT NOT NULL DEFAULT 'summary',
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          UNIQUE(folder_id, uid_validity, uid)
        );
        CREATE INDEX messages_location ON messages(account_id, folder_id, internal_date DESC);
        CREATE TABLE bodies (
          message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
          body_text TEXT NOT NULL, body_html TEXT, remote_images_blocked INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE attachments (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          filename TEXT NOT NULL, content_type TEXT NOT NULL, size INTEGER NOT NULL,
          disposition TEXT NOT NULL, content_id TEXT, storage_path TEXT,
          downloaded INTEGER NOT NULL DEFAULT 0, readable INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX attachments_message ON attachments(message_id);
        CREATE TABLE drafts (
          id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          kind TEXT NOT NULL, source_message_id TEXT, revision INTEGER NOT NULL DEFAULT 1,
          state TEXT NOT NULL DEFAULT 'open', locked INTEGER NOT NULL DEFAULT 0,
          from_name TEXT NOT NULL, from_address TEXT NOT NULL,
          to_json TEXT NOT NULL DEFAULT '[]', cc_json TEXT NOT NULL DEFAULT '[]',
          bcc_json TEXT NOT NULL DEFAULT '[]', subject TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL DEFAULT '', in_reply_to TEXT,
          references_json TEXT NOT NULL DEFAULT '[]', created_by TEXT NOT NULL,
          created_by_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE INDEX drafts_account ON drafts(account_id, state);
        CREATE TABLE draft_attachments (
          id TEXT PRIMARY KEY,
          draft_id TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
          filename TEXT NOT NULL, content_type TEXT NOT NULL, size INTEGER NOT NULL,
          storage_path TEXT NOT NULL, sha256 TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE INDEX draft_attachments_draft ON draft_attachments(draft_id);
        CREATE TABLE annotations (
          id TEXT PRIMARY KEY,
          message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL, kind TEXT NOT NULL,
          body TEXT NOT NULL, anchor_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE INDEX annotations_message ON annotations(message_id);
        CREATE TABLE send_requests (
          id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          draft_id TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
          revision INTEGER NOT NULL, status TEXT NOT NULL, digest TEXT NOT NULL,
          snapshot_json TEXT NOT NULL, requested_by TEXT NOT NULL, requested_by_id TEXT NOT NULL DEFAULT '', job_id TEXT,
          failure TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE INDEX send_requests_draft ON send_requests(draft_id, status);
        CREATE TABLE delivery_jobs (
          id TEXT PRIMARY KEY, send_request_id TEXT NOT NULL UNIQUE REFERENCES send_requests(id) ON DELETE CASCADE,
          account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
          rfc_message_id TEXT NOT NULL, recipients_json TEXT NOT NULL, raw_mime BLOB NOT NULL,
          error_code TEXT, last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          sent_at TEXT
        );
        CREATE TABLE idempotency (
          actor_key TEXT NOT NULL, action TEXT NOT NULL, request_id TEXT NOT NULL,
          payload_hash TEXT NOT NULL, result_json TEXT NOT NULL, created_at TEXT NOT NULL,
          PRIMARY KEY(actor_key, action, request_id)
        );
        CREATE TABLE operations (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL,
          account_id TEXT, action TEXT NOT NULL, target_type TEXT NOT NULL,
          target_id TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE changes (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, operation_seq INTEGER NOT NULL REFERENCES operations(seq),
          entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        PRAGMA user_version = 1;
      `)
    })
    if (version < 2) this.tx(() => {
      // v1 jobs have no trustworthy per-recipient evidence. They keep an empty list, never accepted receipts.
      this.db.exec("ALTER TABLE delivery_jobs ADD COLUMN recipient_results_json TEXT NOT NULL DEFAULT '[]'; PRAGMA user_version = 2;")
    })
    if (version < 3) this.tx(() => {
      // Legacy terminal jobs have no trustworthy per-recipient receipt. Only a validated SMTP result gets evidence_version = 1.
      this.db.exec(`
        ALTER TABLE delivery_jobs ADD COLUMN claim_token TEXT;
      ALTER TABLE delivery_jobs ADD COLUMN claim_expires_at INTEGER;
        ALTER TABLE delivery_jobs ADD COLUMN evidence_version INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE delivery_jobs ADD COLUMN outcome_source TEXT;
        UPDATE delivery_jobs SET outcome_source = 'legacy' WHERE status IN ('sent', 'partial', 'failed', 'unknown');
        PRAGMA user_version = 3;
      `)
    })
    if (version < 4) this.tx(() => {
      // Old drafts keep their text body; their block tree is derived on read until a block save writes it.
      this.db.exec(`
        ALTER TABLE drafts ADD COLUMN blocks_json TEXT NOT NULL DEFAULT '[]';
        PRAGMA user_version = 4;
      `)
    })
  }

  tx<T>(work: () => T): T {
    const savepoint = `mail_sp_${this.depth}`
    if (this.depth === 0) this.db.exec('BEGIN IMMEDIATE')
    else this.db.exec(`SAVEPOINT ${savepoint}`)
    this.depth += 1
    try {
      const value = work()
      this.depth -= 1
      this.db.exec(this.depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`)
      return value
    } catch (error) {
      this.depth -= 1
      try {
        if (this.depth === 0) this.db.exec('ROLLBACK')
        else this.db.exec(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`)
      } catch {
        // The original failure is more useful than a rollback failure.
      }
      throw error
    }
  }

  get<T>(sql: string, ...params: DbValue[]): T | undefined {
    return this.db.prepare(sql).get(...(params as SQLInputValue[])) as T | undefined
  }

  all<T>(sql: string, ...params: DbValue[]): T[] {
    return this.db.prepare(sql).all(...(params as SQLInputValue[])) as T[]
  }

  run(sql: string, ...params: DbValue[]): number {
    return Number(this.db.prepare(sql).run(...(params as SQLInputValue[])).lastInsertRowid)
  }

  /** Number of rows changed by one statement, used for compare-and-set transitions. */
  changes(sql: string, ...params: DbValue[]): number {
    return Number(this.db.prepare(sql).run(...(params as SQLInputValue[])).changes)
  }

  /** Record a local change in the same transaction as its state. */
  record(actor: Actor | { kind: 'sync'; id: string }, action: string, targetType: string, targetId: string, summary: string, accountId: string | null, createdAt: string, entityType: string = targetType, kind: string = action, changeId: string = targetId): number {
    const seq = this.run(
      'INSERT INTO operations (actor_kind, actor_id, account_id, action, target_type, target_id, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      actor.kind, actor.id, accountId, action, targetType, targetId, summary, createdAt,
    )
    this.run('INSERT INTO changes (operation_seq, entity_type, entity_id, kind, created_at) VALUES (?, ?, ?, ?, ?)', seq, entityType, changeId, kind, createdAt)
    return seq
  }

  operation(id: number): Operation | undefined {
    const row = this.get<OperationRow>('SELECT * FROM operations WHERE seq = ?', id)
    return row ? { seq: row.seq, actorKind: row.actor_kind, actorId: row.actor_id, accountId: row.account_id, action: row.action, targetType: row.target_type, targetId: row.target_id, summary: row.summary, createdAt: row.created_at } : undefined
  }

  operationsAfter(after: number, limit: number): OperationRow[] {
    return this.all<OperationRow>('SELECT * FROM operations WHERE seq > ? ORDER BY seq LIMIT ?', after, limit)
  }

  operationsAfterForActor(after: number, actorKind: string, actorId: string, limit: number): OperationRow[] {
    return this.all<OperationRow>('SELECT * FROM operations WHERE seq > ? AND actor_kind = ? AND actor_id = ? ORDER BY seq LIMIT ?', after, actorKind, actorId, limit)
  }

  changesAfter(after: number, limit: number): Change[] {
    return this.all<ChangeRow>('SELECT seq, operation_seq, entity_type, entity_id, kind, created_at FROM changes WHERE seq > ? ORDER BY seq LIMIT ?', after, limit)
      .map(r => ({ seq: r.seq, operationSeq: r.operation_seq, entityType: r.entity_type, entityId: r.entity_id, kind: r.kind, createdAt: r.created_at }))
  }

  settings(): { retentionDays: number; maxBodyChars: number; maxAttachmentBytes: number; remoteImagePolicy: 'block' | 'allow'; aiEnabled: boolean } {
    const raw = this.get<{ value: string }>("SELECT value FROM settings WHERE key = 'cache'")?.value
    const defaults = { retentionDays: 30, maxBodyChars: 2_000_000, maxAttachmentBytes: 32 * 1024 * 1024, remoteImagePolicy: 'block' as const, aiEnabled: true }
    if (!raw) return defaults
    const stored = JSON.parse(raw) as Record<string, unknown>
    return {
      ...defaults,
      ...stored,
      remoteImagePolicy: stored.remoteImagePolicy === 'allow' ? 'allow' : 'block',
      aiEnabled: typeof stored.aiEnabled === 'boolean' ? stored.aiEnabled : true,
    }
  }

  // ---------------------------------------------------------------- port: accounts

  accountExists(accountId: string): boolean {
    return this.get('SELECT id FROM accounts WHERE id = ?', accountId) !== undefined
  }

  accountById(accountId: string): AccountRow | undefined {
    return this.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', accountId)
  }

  insertAccount(row: AccountRow): void {
    this.run('INSERT INTO accounts (id, email, display_name, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, row.email, row.display_name, row.imap_host, row.imap_port, row.imap_secure, row.smtp_host, row.smtp_port, row.smtp_secure, row.created_at)
  }

  updateAccount(row: AccountRow): void {
    this.run('UPDATE accounts SET email = ?, display_name = ?, imap_host = ?, imap_port = ?, imap_secure = ?, smtp_host = ?, smtp_port = ?, smtp_secure = ? WHERE id = ?',
      row.email, row.display_name, row.imap_host, row.imap_port, row.imap_secure, row.smtp_host, row.smtp_port, row.smtp_secure, row.id)
  }

  deleteAccount(accountId: string): void {
    this.run('DELETE FROM accounts WHERE id = ?', accountId)
  }

  insertGrant(accountId: string): void {
    this.run('INSERT INTO grants (account_id) VALUES (?)', accountId)
  }

  updateGrant(accountId: string, grant: Omit<GrantRow, 'account_id'>): void {
    this.run('UPDATE grants SET read = ?, draft = ?, organize = ?, trash = ? WHERE account_id = ?',
      grant.read, grant.draft, grant.organize, grant.trash, accountId)
  }

  grantAllows(accountId: string, permission: string): boolean {
    // The column is chosen by the caller from a closed set, never from request text.
    return this.get(`SELECT account_id FROM grants WHERE account_id = ? AND ${permission} = 1`, accountId) !== undefined
  }

  grantByAccount(accountId: string): GrantRow | undefined {
    return this.get<GrantRow>('SELECT * FROM grants WHERE account_id = ?', accountId)
  }

  // ---------------------------------------------------------------- port: folders

  listAccounts(): AccountRow[] {
    return this.all<AccountRow>('SELECT * FROM accounts ORDER BY created_at, id')
  }

  folderByRole(accountId: string, role: string): { id: string } | undefined {
    return this.get<{ id: string }>('SELECT id FROM folders WHERE account_id = ? AND role = ? AND selectable = 1', accountId, role)
  }

  folderRowByRole(accountId: string, role: string): FolderRow | undefined {
    return this.get<FolderRow>('SELECT * FROM folders WHERE account_id = ? AND role = ? AND selectable = 1', accountId, role)
  }

  selectableFolders(accountId: string): FolderRow[] {
    return this.all<FolderRow>('SELECT * FROM folders WHERE account_id = ? AND selectable = 1 ORDER BY path', accountId)
  }

  folderByPath(accountId: string, path: string): FolderRow | undefined {
    return this.get<FolderRow>('SELECT * FROM folders WHERE account_id = ? AND path = ?', accountId, path)
  }

  folderById(folderId: string): FolderRow | undefined {
    return this.get<FolderRow>('SELECT * FROM folders WHERE id = ?', folderId)
  }

  listFolderPaths(accountId: string): Array<{ id: string; path: string }> {
    return this.all<{ id: string; path: string }>('SELECT id, path FROM folders WHERE account_id = ?', accountId)
  }

  selectableFolder(folderId: string, accountId: string): FolderRow | undefined {
    return this.get<FolderRow>('SELECT * FROM folders WHERE id = ? AND account_id = ? AND selectable = 1', folderId, accountId)
  }

  insertFolder(row: FolderRow): void {
    this.run('INSERT INTO folders (id, account_id, path, name, delimiter, role, selectable, total, unseen, special_use, uid_validity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, row.account_id, row.path, row.name, row.delimiter, row.role, row.selectable, row.total, row.unseen, row.special_use, row.uid_validity)
  }

  updateFolder(row: FolderRow): void {
    this.run('UPDATE folders SET name = ?, delimiter = ?, role = ?, selectable = ?, total = ?, unseen = ?, special_use = ?, uid_validity = ? WHERE id = ?',
      row.name, row.delimiter, row.role, row.selectable, row.total, row.unseen, row.special_use, row.uid_validity, row.id)
  }

  markFolderUnselectable(folderId: string): void {
    this.run('UPDATE folders SET selectable = 0, total = 0, unseen = NULL WHERE id = ?', folderId)
  }

  setFolderUidValidity(folderId: string, uidValidity: string): void {
    this.run('UPDATE folders SET uid_validity = ? WHERE id = ?', uidValidity, folderId)
  }

  setFolderTotal(folderId: string, total: number): void {
    this.run('UPDATE folders SET total = ? WHERE id = ?', total, folderId)
  }

  recountFolderTotal(folderId: string): void {
    this.run('UPDATE folders SET total = (SELECT count(*) FROM messages WHERE folder_id = folders.id AND present = 1) WHERE id = ?', folderId)
  }

  recountFolderUnseen(folderId: string): void {
    this.run('UPDATE folders SET unseen = (SELECT count(*) FROM messages WHERE folder_id = folders.id AND present = 1 AND seen = 0) WHERE id = ?', folderId)
  }

  // ---------------------------------------------------------------- port: messages

  messageByUid(folderId: string, uidValidity: string, uid: number): { id: string } | undefined {
    return this.get<{ id: string }>('SELECT id FROM messages WHERE folder_id = ? AND uid_validity = ? AND uid = ?', folderId, uidValidity, uid)
  }

  messageById(messageId: string): MessageRow | undefined {
    return this.get<MessageRow>('SELECT * FROM messages WHERE id = ?', messageId)
  }

  insertMessage(row: MessageRow): void {
    this.run('INSERT INTO messages (id, account_id, folder_id, uid, uid_validity, present, thread_id, subject, from_json, to_json, cc_json, bcc_json, reply_to_json, rfc_message_id, in_reply_to, references_json, preview, date, internal_date, seen, flagged, has_attachments, size, body_state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, row.account_id, row.folder_id, row.uid, row.uid_validity, row.present, row.thread_id, row.subject, row.from_json, row.to_json,
      row.cc_json, row.bcc_json, row.reply_to_json, row.rfc_message_id, row.in_reply_to, row.references_json, row.preview, row.date,
      row.internal_date, row.seen, row.flagged, row.has_attachments, row.size, row.body_state, row.created_at, row.updated_at)
  }

  updateMessageAfterSync(row: MessageRow): void {
    this.run('UPDATE messages SET present = 1, thread_id = ?, subject = ?, from_json = ?, to_json = ?, cc_json = ?, bcc_json = ?, reply_to_json = ?, rfc_message_id = ?, in_reply_to = ?, references_json = ?, preview = ?, date = ?, internal_date = ?, seen = ?, flagged = ?, has_attachments = ?, size = ?, updated_at = ? WHERE id = ?',
      row.thread_id, row.subject, row.from_json, row.to_json, row.cc_json, row.bcc_json, row.reply_to_json, row.rfc_message_id,
      row.in_reply_to, row.references_json, row.preview, row.date, row.internal_date, row.seen, row.flagged, row.has_attachments,
      row.size, row.updated_at, row.id)
  }

  presentMessagesInFolder(folderId: string, uidValidity: string): Array<{ id: string; uid: number }> {
    return this.all<{ id: string; uid: number }>('SELECT id, uid FROM messages WHERE folder_id = ? AND uid_validity = ? AND present = 1', folderId, uidValidity)
  }

  archiveFolderMessages(folderId: string): void {
    this.run('UPDATE messages SET present = 0 WHERE folder_id = ?', folderId)
  }

  archiveMessage(messageId: string): void {
    this.run('UPDATE messages SET present = 0 WHERE id = ?', messageId)
  }

  setMessageFlags(messageId: string, seen: boolean, flagged: boolean, at: string): void {
    this.run('UPDATE messages SET seen = ?, flagged = ?, updated_at = ? WHERE id = ?', +seen, +flagged, at, messageId)
  }

  moveMessage(messageId: string, folderId: string, uid: number, uidValidity: string, at: string): void {
    this.run('UPDATE messages SET folder_id = ?, uid = ?, uid_validity = ?, updated_at = ? WHERE id = ?', folderId, uid, uidValidity, at, messageId)
  }

  setMessageBodyState(messageId: string, state: string, at: string): void {
    this.run('UPDATE messages SET body_state = ?, updated_at = ? WHERE id = ?', state, at, messageId)
  }

  updateMessageFromBody(messageId: string, fields: MessageBodyHeaderPatch): void {
    this.run("UPDATE messages SET subject = ?, preview = ?, from_json = ?, to_json = ?, cc_json = ?, bcc_json = ?, reply_to_json = ?, rfc_message_id = ?, in_reply_to = ?, references_json = ?, date = ?, body_state = 'hydrated', has_attachments = ?, updated_at = ? WHERE id = ?",
      fields.subject, fields.preview, fields.from_json, fields.to_json, fields.cc_json, fields.bcc_json, fields.reply_to_json,
      fields.rfc_message_id, fields.in_reply_to, fields.references_json, fields.date, fields.has_attachments,
      fields.updated_at, messageId)
  }

  resetAccountBodyStates(accountId: string, at: string): void {
    this.run("UPDATE messages SET body_state = 'summary', updated_at = ? WHERE account_id = ?", at, accountId)
  }

  // ---------------------------------------------------------------- port: bodies and attachments

  bodyForMessage(messageId: string): BodyRow | undefined {
    return this.get<BodyRow>('SELECT * FROM bodies WHERE message_id = ?', messageId)
  }

  bodyTextForMessage(messageId: string): string | undefined {
    return this.get<{ body_text: string }>('SELECT body_text FROM bodies WHERE message_id = ?', messageId)?.body_text
  }

  replaceBody(messageId: string, text: string | null, html: string | null, remoteImagesBlocked: number): void {
    this.run('INSERT OR REPLACE INTO bodies (message_id, body_text, body_html, remote_images_blocked) VALUES (?, ?, ?, ?)',
      messageId, text, html, remoteImagesBlocked)
  }

  deleteBody(messageId: string): void {
    this.run('DELETE FROM bodies WHERE message_id = ?', messageId)
  }

  deleteBodiesForAccount(accountId: string): void {
    this.run('DELETE FROM bodies WHERE message_id IN (SELECT id FROM messages WHERE account_id = ?)', accountId)
  }

  attachmentById(attachmentId: string): AttachmentRow | undefined {
    return this.get<AttachmentRow>('SELECT * FROM attachments WHERE id = ?', attachmentId)
  }

  attachmentByShape(messageId: string, filename: string, size: number, contentType: string): { id: string } | undefined {
    return this.get<{ id: string }>('SELECT id FROM attachments WHERE message_id = ? AND filename = ? AND size = ? AND content_type = ?',
      messageId, filename, size, contentType)
  }

  attachmentPathsForAccount(accountId: string): Array<{ storage_path: string | null }> {
    return this.all<{ storage_path: string | null }>('SELECT a.storage_path FROM attachments a JOIN messages m ON m.id = a.message_id WHERE m.account_id = ?', accountId)
  }

  attachmentsForMessage(messageId: string): AttachmentRow[] {
    return this.all<AttachmentRow>('SELECT * FROM attachments WHERE message_id = ? ORDER BY id', messageId)
  }

  insertAttachment(row: AttachmentRow): void {
    this.run('INSERT INTO attachments (id, message_id, filename, content_type, size, disposition, content_id, storage_path, downloaded, readable) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, row.message_id, row.filename, row.content_type, row.size, row.disposition, row.content_id, row.storage_path, row.downloaded, row.readable)
  }

  deleteAttachment(attachmentId: string): void {
    this.run('DELETE FROM attachments WHERE id = ?', attachmentId)
  }

  deleteAttachmentsForAccount(accountId: string): void {
    this.run('DELETE FROM attachments WHERE message_id IN (SELECT id FROM messages WHERE account_id = ?)', accountId)
  }

  annotationsForMessage(messageId: string): AnnotationRow[] {
    return this.all<AnnotationRow>('SELECT * FROM annotations WHERE message_id = ? ORDER BY created_at, id', messageId)
  }

  annotationById(annotationId: string): AnnotationRow | undefined {
    return this.get<AnnotationRow>('SELECT * FROM annotations WHERE id = ?', annotationId)
  }

  searchMessageRows(query: MessageQuery): MessageRow[] {
    const where = ['m.present = 1']
    const params: DbValue[] = []
    if (query.accountId !== undefined) { where.push('m.account_id = ?'); params.push(query.accountId) }
    if (query.folderId !== undefined) { where.push('m.folder_id = ?'); params.push(query.folderId) }
    if (query.folderPath !== undefined) { where.push('f.path = ?'); params.push(query.folderPath) }
    const like = (term: string): string => `%${term.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`
    for (const key of ['text', 'from', 'to', 'subject'] as const) {
      const value = query[key]
      if (value === undefined) continue
      const escaped = like(value)
      if (key === 'text') {
        where.push("(lower(m.subject) LIKE ? ESCAPE '\\' OR lower(m.preview) LIKE ? ESCAPE '\\' OR lower(m.from_json) LIKE ? ESCAPE '\\' OR lower(m.to_json) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM bodies b WHERE b.message_id = m.id AND lower(b.body_text) LIKE ? ESCAPE '\\'))")
        params.push(escaped, escaped, escaped, escaped, escaped)
      } else if (key === 'from') { where.push("lower(m.from_json) LIKE ? ESCAPE '\\'"); params.push(escaped) }
      else if (key === 'to') { where.push("(lower(m.to_json) LIKE ? ESCAPE '\\' OR lower(m.cc_json) LIKE ? ESCAPE '\\' OR lower(m.bcc_json) LIKE ? ESCAPE '\\')"); params.push(escaped, escaped, escaped) }
      else { where.push("lower(m.subject) LIKE ? ESCAPE '\\'"); params.push(escaped) }
    }
    if (query.unread !== undefined) where.push(query.unread ? 'm.seen = 0' : 'm.seen = 1')
    if (query.flagged !== undefined) where.push(query.flagged ? 'm.flagged = 1' : 'm.flagged = 0')
    if (query.hasAttachments !== undefined) where.push(query.hasAttachments ? 'm.has_attachments = 1' : 'm.has_attachments = 0')
    if (query.after !== undefined) { where.push('coalesce(m.date, m.internal_date) >= ?'); params.push(query.after) }
    if (query.before !== undefined) { where.push('coalesce(m.date, m.internal_date) <= ?'); params.push(query.before) }
    if (query.cursor !== undefined) {
      where.push('(coalesce(m.date, m.internal_date) < ? OR (coalesce(m.date, m.internal_date) = ? AND m.id < ?))')
      params.push(query.cursor.date, query.cursor.date, query.cursor.id)
    }
    params.push(query.limit + 1)
    return this.all<MessageRow>(`SELECT m.*, f.path AS folder_path FROM messages m JOIN folders f ON f.id = m.folder_id WHERE ${where.join(' AND ')} ORDER BY coalesce(m.date, m.internal_date) DESC, m.id DESC LIMIT ?`, ...params)
  }

  threadMessageRows(threadId: string, accountId: string): MessageRow[] {
    return this.all<MessageRow>('SELECT m.*, f.path AS folder_path FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.thread_id = ? AND m.account_id = ? AND m.present = 1 ORDER BY coalesce(m.date, m.internal_date), m.id', threadId, accountId)
  }

  expiredBodyIdsByTime(cutoff: string): Array<{ message_id: string }> {
    return this.all<{ message_id: string }>('SELECT m.id AS message_id FROM messages m JOIN bodies b ON b.message_id = m.id JOIN folders f ON f.id = m.folder_id WHERE m.internal_date IS NOT NULL AND m.internal_date < ?', cutoff)
  }

  expiredBodyIds(cutoff: string, accountId: string): Array<{ message_id: string }> {
    return this.all<{ message_id: string }>('SELECT m.id AS message_id FROM messages m JOIN bodies b ON b.message_id = m.id JOIN folders f ON f.id = m.folder_id WHERE m.internal_date IS NOT NULL AND m.internal_date < ? AND m.account_id = ? ORDER BY m.internal_date, m.id', cutoff, accountId)
  }

  attachmentsForAccount(accountId: string): Array<{ id: string; storage_path: string | null }> {
    return this.all<{ id: string; storage_path: string | null }>('SELECT storage_path, id FROM attachments WHERE message_id IN (SELECT id FROM messages WHERE account_id = ?)', accountId)
  }

  messageUidClash(folderId: string, uidValidity: string, uid: number, exceptId: string): { id: string } | undefined {
    return this.get<{ id: string }>('SELECT id FROM messages WHERE folder_id = ? AND uid_validity = ? AND uid = ? AND id <> ?', folderId, uidValidity, uid, exceptId)
  }

  messageWithFolder(messageId: string): MessageRow | undefined {
    return this.get<MessageRow>('SELECT m.*, f.path AS folder_path FROM messages m LEFT JOIN folders f ON f.id = m.folder_id WHERE m.id = ?', messageId)
  }

  bodyIdsForAccount(accountId: string): Array<{ message_id: string }> {
    return this.all<{ message_id: string }>('SELECT message_id FROM bodies WHERE message_id IN (SELECT id FROM messages WHERE account_id = ?)', accountId)
  }

  // ---------------------------------------------------------------- port: annotations

  insertAnnotation(row: AnnotationRow): void {
    this.run('INSERT INTO annotations (id, message_id, actor_kind, actor_id, kind, body, anchor_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, row.message_id, row.actor_kind, row.actor_id, row.kind, row.body, row.anchor_json, row.status, row.created_at, row.updated_at)
  }

  setAnnotationStatus(annotationId: string, status: string, at: string): void {
    this.run('UPDATE annotations SET status = ?, updated_at = ? WHERE id = ?', status, at, annotationId)
  }

  // ---------------------------------------------------------------- port: drafts

  draftById(draftId: string): DraftRow | undefined {
    return this.get<DraftRow>('SELECT * FROM drafts WHERE id = ?', draftId)
  }

  draftAttachmentCount(draftId: string): number {
    return this.get<{ n: number }>('SELECT count(*) AS n FROM draft_attachments WHERE draft_id = ?', draftId)?.n ?? 0
  }

  draftAttachmentPathsForAccount(accountId: string): Array<{ storage_path: string | null }> {
    return this.all<{ storage_path: string | null }>('SELECT a.storage_path FROM draft_attachments a JOIN drafts d ON d.id = a.draft_id WHERE d.account_id = ?', accountId)
  }

  draftAttachment(attachmentId: string, draftId: string): DraftAttachmentRow | undefined {
    return this.get<DraftAttachmentRow>('SELECT * FROM draft_attachments WHERE id = ? AND draft_id = ?', attachmentId, draftId)
  }

  listDraftRows(where: string[], params: DbValue[]): DraftRow[] {
    return this.all<DraftRow>(`SELECT * FROM drafts WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, id DESC LIMIT ?`, ...params)
  }

  draftAttachments(draftId: string): DraftAttachmentRow[] {
    return this.all<DraftAttachmentRow>('SELECT * FROM draft_attachments WHERE draft_id = ? ORDER BY created_at, rowid', draftId)
  }

  insertDraft(row: DraftInsert): void {
    this.run('INSERT INTO drafts (id, account_id, kind, source_message_id, from_name, from_address, to_json, cc_json, bcc_json, subject, body, blocks_json, in_reply_to, references_json, created_by, created_by_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, row.account_id, row.kind, row.source_message_id, row.from_name, row.from_address, row.to_json, row.cc_json, row.bcc_json,
      row.subject, row.body, row.blocks_json, row.in_reply_to, row.references_json, row.created_by, row.created_by_id, row.created_at, row.updated_at)
  }

  updateDraft(patch: DraftUpdatePatch): number {
    const assignments = patch.columns.map(entry => `${entry.column} = ?`).join(', ')
    return this.changes(`UPDATE drafts SET ${assignments}, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?`,
      ...patch.columns.map(entry => entry.value), patch.updatedAt, patch.draftId, patch.expectedRevision)
  }

  bumpDraftRevision(draftId: string, expectedRevision: number, at: string): number {
    return this.changes('UPDATE drafts SET revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ? AND locked = 0', at, draftId, expectedRevision)
  }

  lockDraft(draftId: string, at: string): void {
    this.run('UPDATE drafts SET locked = 1, updated_at = ? WHERE id = ?', at, draftId)
  }

  insertDraftAttachment(row: DraftAttachmentRow): void {
    this.run('INSERT INTO draft_attachments (id, draft_id, filename, content_type, size, storage_path, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, row.draft_id, row.filename, row.content_type, row.size, row.storage_path, row.sha256, row.created_at)
  }

  deleteDraftAttachment(attachmentId: string): void {
    this.run('DELETE FROM draft_attachments WHERE id = ?', attachmentId)
  }

  sendRequestsForDraft(draftId: string): SendRequestRow[] {
    return this.all<SendRequestRow>('SELECT * FROM send_requests WHERE draft_id = ? ORDER BY created_at DESC, id DESC LIMIT 100', draftId)
  }

  recentSendRequests(): SendRequestRow[] {
    return this.all<SendRequestRow>('SELECT * FROM send_requests ORDER BY created_at DESC, id DESC LIMIT 100')
  }

  deliveryClaim(jobId: string): { claim_token: string | null; claim_expires_at: number | null } | undefined {
    return this.get<{ claim_token: string | null; claim_expires_at: number | null }>('SELECT claim_token, claim_expires_at FROM delivery_jobs WHERE id = ?', jobId)
  }

  retryableJobIds(limit: number): Array<{ id: string }> {
    return this.all<{ id: string }>("SELECT id FROM delivery_jobs WHERE status = 'queued' OR (status = 'failed' AND outcome_source = 'smtp' AND error_code IN ('network', 'authentication')) ORDER BY created_at, id LIMIT ?", limit)
  }

  sendRequestById(requestId: string): SendRequestRow | undefined {
    return this.get<SendRequestRow>('SELECT * FROM send_requests WHERE id = ?', requestId)
  }

  deliveryJobById(jobId: string): DeliveryJobRow | undefined {
    return this.get<DeliveryJobRow>('SELECT * FROM delivery_jobs WHERE id = ?', jobId)
  }

  // ---------------------------------------------------------------- port: send review and delivery

  supersedePendingRequestsByDraft(draftId: string, at: string): void {
    this.run("UPDATE send_requests SET status = 'superseded', updated_at = ? WHERE draft_id = ? AND status = 'pending'", at, draftId)
  }

  supersedeStaleRequests(draftId: string, revision: number, at: string): void {
    this.run("UPDATE send_requests SET status = 'superseded', updated_at = ? WHERE draft_id = ? AND status = 'pending' AND revision <> ?", at, draftId, revision)
  }

  supersedeRequest(requestId: string, at: string): void {
    this.run("UPDATE send_requests SET status = 'superseded', updated_at = ? WHERE id = ? AND status = 'pending'", at, requestId)
  }

  insertSendRequest(row: SendRequestRow): void {
    this.run('INSERT INTO send_requests (id, account_id, draft_id, revision, status, digest, snapshot_json, requested_by, requested_by_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, row.account_id, row.draft_id, row.revision, row.status, row.digest, row.snapshot_json, row.requested_by, row.requested_by_id, row.created_at, row.updated_at)
  }

  insertDeliveryJob(row: DeliveryJobRow): void {
    this.run('INSERT INTO delivery_jobs (id, send_request_id, account_id, status, rfc_message_id, recipients_json, raw_mime, error_code, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      row.id, row.send_request_id, row.account_id, row.status, row.rfc_message_id, row.recipients_json, row.raw_mime, row.error_code, row.last_error, row.created_at, row.updated_at)
  }

  claimDeliveryJob(jobId: string, token: string, claimExpiresAt: number, expectedStatus: string, expectedAttempts: number, at: string): number {
    return this.changes("UPDATE delivery_jobs SET status = 'sending', attempts = attempts + 1, claim_token = ?, claim_expires_at = ?, evidence_version = 0, outcome_source = NULL, recipient_results_json = '[]', last_error = NULL, error_code = NULL, sent_at = NULL, updated_at = ? WHERE id = ? AND status = ? AND attempts = ?",
      token, claimExpiresAt, at, jobId, expectedStatus, expectedAttempts)
  }

  finishDeliveryJob(jobId: string, token: string | null, status: string, evidence: DeliveryEvidence, at: string): number {
    // `IS` rather than `=` so a null claim token still matches the row it fenced.
    return this.changes('UPDATE delivery_jobs SET status = ?, sent_at = ?, error_code = ?, last_error = ?, recipient_results_json = ?, evidence_version = ?, outcome_source = ?, claim_token = NULL, claim_expires_at = NULL, updated_at = ? WHERE id = ? AND status = ? AND claim_token IS ?',
      status, evidence.sentAt, evidence.errorCode, evidence.lastError, evidence.recipientResultsJson, evidence.evidenceVersion,
      evidence.outcomeSource, at, jobId, 'sending', token)
  }

  reconcileDeliveryJob(jobId: string, status: string, evidence: DeliveryEvidence, at: string): number {
    return this.changes("UPDATE delivery_jobs SET status = ?, error_code = ?, last_error = NULL, sent_at = ?, outcome_source = ?, evidence_version = ?, recipient_results_json = ?, claim_token = NULL, claim_expires_at = NULL, updated_at = ? WHERE id = ? AND status = 'unknown'",
      status, evidence.errorCode, evidence.sentAt, evidence.outcomeSource, evidence.evidenceVersion, evidence.recipientResultsJson, at, jobId)
  }

  setSendRequestStatus(requestId: string, status: string, at: string): void {
    this.run('UPDATE send_requests SET status = ?, updated_at = ? WHERE id = ?', status, at, requestId)
  }

  confirmSendRequest(requestId: string, jobId: string, at: string): void {
    this.run("UPDATE send_requests SET status = 'confirmed', job_id = ?, updated_at = ? WHERE id = ? AND status = 'pending'", jobId, at, requestId)
  }

  setDraftStateForRequest(requestId: string, state: DraftState, at: string): void {
    this.run('UPDATE drafts SET state = ?, updated_at = ? WHERE id = (SELECT draft_id FROM send_requests WHERE id = ?)', state, at, requestId)
  }

  setDraftStateForJob(jobId: string, state: DraftState, at: string): void {
    this.run('UPDATE drafts SET state = ?, updated_at = ? WHERE id = (SELECT draft_id FROM send_requests WHERE id = (SELECT send_request_id FROM delivery_jobs WHERE id = ?))', state, at, jobId)
  }

  /**
   * Jobs that still require an account to stay present: queued (not yet sent),
   * in flight, or awaiting owner reconciliation. `partial` is a terminal,
   * evidenced outcome and never blocks removal.
   */
  pendingDeliveryCount(accountId: string): number {
    return this.get<{ n: number }>("SELECT count(*) AS n FROM delivery_jobs WHERE account_id = ? AND status IN ('queued', 'sending', 'unknown')", accountId)?.n ?? 0
  }

  /** Bound the local audit ledger; changes follow their operations. */
  pruneLedger(keep = 5000): number {
    const max = this.get<{ seq: number | null }>('SELECT max(seq) AS seq FROM operations')?.seq
    if (max === null || max === undefined || max <= keep) return 0
    const cutoff = max - keep
    this.run('DELETE FROM changes WHERE operation_seq <= ?', cutoff)
    return this.changes('DELETE FROM operations WHERE seq <= ?', cutoff)
  }

  refreshSendRequestFailure(requestId: string, jobId: string, at: string): void {
    this.run('UPDATE send_requests SET updated_at = ?, failure = (SELECT last_error FROM delivery_jobs WHERE id = ?) WHERE job_id = ?', at, jobId, requestId)
  }

  // ---------------------------------------------------------------- port: idempotency

  idempotencyRecord(actorKey: string, action: string, requestId: string): { payload_hash: string; result_json: string } | undefined {
    return this.get<{ payload_hash: string; result_json: string }>('SELECT payload_hash, result_json FROM idempotency WHERE actor_key = ? AND action = ? AND request_id = ?', actorKey, action, requestId)
  }

  insertIdempotency(row: IdempotencyRow): void {
    this.run('INSERT INTO idempotency (actor_key, action, request_id, payload_hash, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      row.actor_key, row.action, row.request_id, row.payload_hash, row.result_json, row.created_at)
  }

  /** Re-entrant transaction: a nested call becomes a savepoint. */
  withTransaction<T>(work: () => T): T {
    return this.tx(work)
  }

  /** Persist the cache limits as one JSON row, with its audit record in the same commit. */
  writeSettings(value: CacheSettings, actor: Actor, at: string): void {
    this.run("INSERT INTO settings (key, value) VALUES ('cache', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(value))
    this.record(actor, 'settings.update', 'settings', 'cache', 'Updated local cache limits', null, at, 'settings', 'settings.updated')
  }

}

interface OperationRow {
  seq: number; actor_kind: Operation['actorKind']; actor_id: string; account_id: string | null
  action: string; target_type: string; target_id: string; summary: string; created_at: string
}
interface ChangeRow { seq: number; operation_seq: number; entity_type: string; entity_id: string; kind: string; created_at: string }

/** Private, random-name files for draft attachments and cached incoming attachments. */
export class PrivateBlobStore implements BlobStore {
  readonly directory: string
  constructor(directory: string) {
    this.directory = directory
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    chmodSync(directory, 0o700)
  }

  private name(id: string): string {
    if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('invalid blob id')
    return `${this.directory}/${id}.bin`
  }

  write(id: string, bytes: Buffer): string {
    const path = this.name(id)
    // 'wx' refuses to follow or replace an existing path.
    writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' })
    return path
  }

  read(path: string): Buffer {
    if (!path.startsWith(`${this.directory}/`) || !/^[a-f0-9]{32}\.bin$/.test(path.slice(this.directory.length + 1))) throw new Error('invalid blob path')
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('invalid blob')
    return readFileSync(path)
  }

  remove(path: string): void {
    this.read(path) // validates the path before removal
    unlinkSync(path)
  }
}
