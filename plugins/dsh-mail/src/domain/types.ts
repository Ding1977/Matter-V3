import type { Block } from '../vendor/blocks/index.ts'

export type Actor =
  | { readonly kind: 'user'; readonly id: string }
  | { readonly kind: 'agent'; readonly id: string }

export interface EmailAddress {
  name: string
  address: string
}

export interface ImapConfig {
  host: string
  port: number
  secure: boolean
  username: string
  password: string
}

export interface SmtpConfig {
  host: string
  port: number
  secure: boolean
  username: string
  password: string
}

export interface AccountSecrets {
  imapUsername: string
  imapPassword: string
  smtpUsername: string
  smtpPassword: string
}

/** Public account data. Login names and passwords live in the key store only. */
export interface Account {
  id: string
  email: string
  displayName: string
  imapHost: string
  imapPort: number
  imapSecure: boolean
  smtpHost: string
  smtpPort: number
  smtpSecure: boolean
  createdAt: string
}

export interface AccountInput {
  email: string
  displayName: string
  imapHost: string
  imapPort: number
  imapSecure: boolean
  smtpHost: string
  smtpPort: number
  smtpSecure: boolean
  imapUsername: string
  imapPassword: string
  smtpUsername: string
  smtpPassword: string
}

export interface Grant {
  accountId: string
  read: boolean
  draft: boolean
  organize: boolean
  trash: boolean
}

export type FolderRole = 'inbox' | 'sent' | 'drafts' | 'trash' | 'archive' | 'junk' | 'custom'

export interface Folder {
  id: string
  accountId: string
  path: string
  name: string
  delimiter: string
  role: FolderRole
  selectable: boolean
  total: number | null
  unseen: number | null
  specialUse: string | null
  uidValidity: string | null
}

export interface FolderInput {
  path: string
  name: string
  delimiter: string
  specialUse?: string | null
  selectable?: boolean
  total?: number | null
  unseen?: number | null
  uidValidity?: string | null
}

export interface MessageSummary {
  id: string
  accountId: string
  folderId: string
  folderPath: string
  uid: number
  /** Server mailbox generation for this cached row; never taken from caller input. */
  uidValidity?: string
  subject: string
  from: EmailAddress[]
  to: EmailAddress[]
  preview: string
  date: string | null
  internalDate: string | null
  seen: boolean
  flagged: boolean
  hasAttachments: boolean
  size: number | null
  bodyState: 'summary' | 'hydrated'
}

export interface MessageDetail extends MessageSummary {
  cc: EmailAddress[]
  bcc: EmailAddress[]
  replyTo: EmailAddress[]
  rfcMessageId: string | null
  inReplyTo: string | null
  references: string[]
  threadId: string
  bodyText: string | null
  bodyHtml: string | null
  remoteImagesBlocked: number
  attachments: AttachmentMeta[]
}

export type AttachmentDisposition = 'attachment' | 'inline'

export interface AttachmentMeta {
  id: string
  filename: string
  contentType: string
  size: number
  disposition: AttachmentDisposition
  contentId: string | null
  downloaded: boolean
  readable: boolean
}

export interface ParsedAttachment {
  filename: string
  contentType: string
  contentDisposition: AttachmentDisposition
  contentId: string | null
  size: number
  bytes: Buffer
  isImage: boolean
}

export interface HydratedBody {
  subject: string | null
  from: EmailAddress[]
  to: EmailAddress[]
  cc: EmailAddress[]
  bcc: EmailAddress[]
  replyTo: EmailAddress[]
  rfcMessageId: string | null
  inReplyTo: string | null
  references: string[]
  date: string | null
  bodyText: string
  /** Sanitized markup; absent when the source had no HTML part. */
  bodyHtml: string | null
  remoteImagesBlocked: number
  attachments: ParsedAttachment[]
}

export interface MessageOpenResult {
  message: MessageDetail
  thread?: { id: string; messages: MessageSummary[]; truncated: boolean }
}

export type Anchor =
  | { type: 'message' }
  | { type: 'selection'; start: number; end: number; quote: string }

export interface AnnotationInput {
  messageId: string
  kind: 'summary' | 'todo' | 'question' | 'note'
  body: string
  anchor: Anchor
}

export interface Annotation {
  id: string
  messageId: string
  actorKind: 'user' | 'agent'
  actorId: string
  kind: AnnotationInput['kind']
  body: string
  anchor: Anchor
  status: 'open' | 'resolved'
  createdAt: string
  updatedAt: string
}

export type DraftKind = 'new' | 'reply' | 'reply_all' | 'forward'
/** `partial` is terminal: at least one recipient was accepted, so the frozen draft must not be sent again. */
export type DraftState = 'open' | 'sent' | 'partial'

export interface DraftAttachment {
  id: string
  filename: string
  contentType: string
  size: number
}

export interface Draft {
  id: string
  accountId: string
  kind: DraftKind
  sourceMessageId: string | null
  revision: number
  state: DraftState
  from: EmailAddress
  to: EmailAddress[]
  cc: EmailAddress[]
  bcc: EmailAddress[]
  subject: string
  body: string
  /** Canonical block tree for the draft body. Empty array is possible for an empty body. */
  blocks: Block[]
  inReplyTo: string | null
  references: string[]
  attachments: DraftAttachment[]
  createdBy: 'user' | 'agent'
  createdAt: string
  updatedAt: string
}

/** 草稿列表投影：列表/预览字段与纯文本摘要，不含完整正文与块树；完整内容由 `getDraft` 返回。 */
export interface DraftSummary {
  id: string
  accountId: string
  kind: DraftKind
  sourceMessageId: string | null
  revision: number
  state: DraftState
  from: EmailAddress
  to: EmailAddress[]
  cc: EmailAddress[]
  bcc: EmailAddress[]
  subject: string
  /** 派生正文的空白折叠摘要，长度有上限；不是完整正文。 */
  preview: string
  inReplyTo: string | null
  references: string[]
  attachments: DraftAttachment[]
  createdBy: 'user' | 'agent'
  createdAt: string
  updatedAt: string
}

export interface DraftCreateInput {
  accountId: string
  kind: DraftKind
  sourceMessageId?: string | null
  to?: Array<string | EmailAddress>
  cc?: Array<string | EmailAddress>
  bcc?: Array<string | EmailAddress>
  subject?: string
  body?: string
  /** Block tree truth; takes precedence over `body` when both are supplied. */
  blocks?: Block[]
  requestId: string
}

export interface DraftUpdateInput {
  draftId: string
  expectedRevision: number
  requestId?: string
  to?: Array<string | EmailAddress>
  cc?: Array<string | EmailAddress>
  bcc?: Array<string | EmailAddress>
  subject?: string
  body?: string
  /** Block tree truth; takes precedence over `body` when both are supplied. */
  blocks?: Block[]
}

export interface SendSnapshot {
  draftId: string
  revision: number
  accountId: string
  from: EmailAddress
  to: EmailAddress[]
  cc: EmailAddress[]
  bcc: EmailAddress[]
  subject: string
  body: string
  /** Frozen block tree; absent only on snapshots persisted before the block engine existed. */
  blocks?: Block[]
  inReplyTo: string | null
  references: string[]
  attachments: Array<DraftAttachment & { sha256: string; downloaded: boolean }>
}

export interface SendRequestView {
  id: string
  draftId: string
  revision: number
  status:
    | 'pending'
    | 'confirmed'
    | 'sending'
    | 'sent'
    | 'partial'
    | 'failed'
    | 'unknown'
    | 'declined'
    | 'superseded'
    | 'cancelled'
  digest: string
  snapshot: SendSnapshot
  requestedBy: 'user' | 'agent'
  jobId: string | null
  failure: string | null
  createdAt: string
  updatedAt: string
}

export type JobStatus = 'queued' | 'sending' | 'sent' | 'partial' | 'failed' | 'unknown'

/** Per-recipient SMTP evidence. RCPT 2xx is not delivery; only the final DATA 2xx accepts a sent message. */
export interface DeliveryRecipient {
  address: string
  status: 'accepted' | 'rejected' | 'not_sent' | 'uncertain'
}

/** A validated partition of the frozen envelope. Accepted entries have a final DATA 2xx; rejected entries have explicit RCPT refusals. */
export interface DeliveryReceipt {
  accepted: string[]
  rejected: string[]
}

export interface DeliveryJob {
  id: string
  sendRequestId: string
  accountId: string
  status: JobStatus
  attempts: number
  rfcMessageId: string
  recipients: string[]
  errorCode: string | null
  lastError: string | null
  /** Validated SMTP evidence only; an owner's manual outcome uses uncertain placeholders, legacy rows have none. */
  recipientResults: DeliveryRecipient[]
  /** Who supplied the terminal outcome; null while no outcome is recorded. */
  outcomeSource: 'smtp' | 'owner' | 'legacy' | null
  createdAt: string
  updatedAt: string
  sentAt: string | null
}

export interface DeliveryJobInternal extends DeliveryJob {
  raw: Buffer
}

export interface Operation {
  seq: number
  actorKind: 'user' | 'agent' | 'sync'
  actorId: string
  accountId: string | null
  action: string
  targetType: string
  targetId: string
  summary: string
  createdAt: string
}

export interface Change {
  seq: number
  operationSeq: number
  entityType: string
  entityId: string
  kind: string
  createdAt: string
}

export interface MessageListQuery {
  accountId?: string
  folderPath?: string
  folderId?: string
  limit?: number
  cursor?: string | null
}

export interface SearchQuery extends MessageListQuery {
  text?: string
  from?: string
  to?: string
  subject?: string
  unread?: boolean
  flagged?: boolean
  hasAttachments?: boolean
  after?: string
  before?: string
}

/** Operations the mail service needs from the live connection layer. */
export interface MailOperations {
  test(account: Account, secrets: AccountSecrets): Promise<{ imap: boolean; smtp?: boolean }>
  /** List the server's folders so the sidebar can show them. */
  listFolders(account: Account, secrets: AccountSecrets): Promise<SyncFolder[]>
  /** Read one bounded page of header summaries in UID order; never downloads body text. */
  readSyncPage(account: Account, secrets: AccountSecrets, folderPath: string, expectedValidity: string, startUid: number, limit?: number): Promise<{ uidValidity: string; exists: number; messages: IncomingMessage[]; done: boolean }>
  updateFlags(account: Account, secrets: AccountSecrets, message: MessageDetail, patch: { seen?: boolean; flagged?: boolean }): Promise<boolean>
  moveMessage(account: Account, secrets: AccountSecrets, message: MessageDetail, destinationPath: string): Promise<{ uid?: number; uidValidity?: string } | void>
  hydrate(account: Account, secrets: AccountSecrets, message: MessageSummary): Promise<HydratedBody>
}

export type Permission = 'read' | 'draft' | 'organize' | 'trash'

export interface AccountView extends Account {
  fromAddress: string
  grant: { read: boolean; draft: boolean; organize: boolean; trash: boolean }
  /** Whether this caller may operate this account; never a secret. */
  allowed: boolean
}

export interface SyncFolder extends FolderInput { role: FolderRole }

export interface IncomingMessage {
  folderPath: string
  uid: number
  uidValidity: string
  subject?: string | null
  from?: EmailAddress[]
  to?: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  replyTo?: EmailAddress[]
  messageId?: string | null
  inReplyTo?: string | null
  references?: string[]
  preview?: string | null
  date?: string | null
  internalDate?: string | null
  seen?: boolean
  flagged?: boolean
  hasAttachments?: boolean
  size?: number | null
}

export interface Page<T> { items: T[]; nextCursor: string | null }

export interface OperationPage { items: Operation[]; nextSeq: number | null }

export interface DeliveryTransport {
  /** Return the exact recipient receipt after the final DATA reply. A wholly refused envelope throws DeliveryConnectionError with a receipt. */
  deliver(job: DeliveryJobInternal, account: Account, secrets: AccountSecrets): Promise<DeliveryReceipt>
  /** Optional real login check for SMTP; a missing check is never treated as a pass. */
  verify?(account: Account, secrets: AccountSecrets): Promise<void>
}

/** Composes the raw RFC 5322 message for one reviewed draft snapshot. */
export interface MimeComposer {
  compose(snapshot: SendSnapshot, from: Account, domain: string): Promise<{ rfcMessageId: string; raw: Buffer }> | { rfcMessageId: string; raw: Buffer }
}
