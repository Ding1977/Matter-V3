/**
 * Persistence port for the mail service.
 *
 * The service never writes SQL: it names the state transition it wants and this
 * interface declares what that means. The SQLite provider implements it with
 * prepared statements, so swapping storage touches one file and never the
 * business rules.
 *
 * Transactions are re-entrant. A repository method that must be atomic opens its
 * own transaction, and a caller that already holds one gets a savepoint instead
 * of a second connection-level transaction. That is what lets the service keep an
 * audit record in the same commit as the write it describes: `withTransaction`
 * nests, so `record` inside the caller's block still rolls back with it.
 */
import type { Actor, Annotation, Change, DeliveryJob, DraftKind, DraftState, FolderRole, Operation } from '../domain/types.ts'

/** Values SQLite accepts as a bound parameter. */
export type DbValue = string | number | null | bigint | Uint8Array

/** One cached account row, exactly as stored. */
export interface AccountRow {
  id: string
  email: string
  display_name: string
  imap_host: string
  imap_port: number
  imap_secure: number
  smtp_host: string
  smtp_port: number
  smtp_secure: number
  created_at: string
}

/** One stored grant row. */
export interface GrantRow {
  account_id: string
  read: number
  draft: number
  organize: number
  trash: number
}

/** One stored folder row. */
export interface FolderRow {
  id: string
  account_id: string
  path: string
  name: string
  delimiter: string
  role: FolderRole
  selectable: number
  total: number | null
  unseen: number | null
  special_use: string | null
  uid_validity: string | null
}

/** A message row plus the columns the service reads back. */
export interface MessageRow {
  id: string
  account_id: string
  folder_id: string
  uid: number
  uid_validity: string
  present: number
  thread_id: string
  subject: string
  from_json: string
  to_json: string
  cc_json: string
  bcc_json: string
  reply_to_json: string
  rfc_message_id: string | null
  in_reply_to: string | null
  references_json: string
  folder_path?: string
  preview: string
  date: string | null
  internal_date: string | null
  seen: number
  flagged: number
  has_attachments: number
  size: number | null
  body_state: 'summary' | 'hydrated'
  created_at: string
  updated_at: string
}

/** One message query, expressed as values rather than SQL predicates. */
export interface MessageQuery {
  readonly accountId?: string
  readonly folderId?: string
  readonly folderPath?: string
  /** Lower-cased substring matched against subject, preview, sender and recipients. */
  readonly text?: string
  readonly from?: string
  readonly to?: string
  readonly subject?: string
  readonly unread?: boolean
  readonly flagged?: boolean
  readonly hasAttachments?: boolean
  /** Inclusive lower bound on the effective message date. */
  readonly after?: string
  /** Inclusive upper bound on the effective message date. */
  readonly before?: string
  /** Keyset cursor: the last row of the previous page. */
  readonly cursor?: { readonly date: string; readonly id: string }
  readonly limit: number
}

/** Header fields a hydrated body may replace on an existing message row. */
export interface MessageBodyHeaderPatch {
  readonly subject: string
  /** Single-line list preview derived from the hydrated body. */
  readonly preview: string
  readonly from_json: string
  readonly to_json: string
  readonly cc_json: string
  readonly bcc_json: string
  readonly reply_to_json: string
  readonly rfc_message_id: string | null
  readonly in_reply_to: string | null
  readonly references_json: string
  readonly date: string | null
  readonly has_attachments: number
  readonly updated_at: string
}

/** The write set for one draft update. Column names are fixed; values are bound. */
export interface DraftUpdatePatch {
  readonly draftId: string
  readonly columns: ReadonlyArray<{ readonly column: string; readonly value: DbValue }>
  readonly updatedAt: string
  readonly expectedRevision: number
}

/** Local cache limits. */
export interface CacheSettings {
  retentionDays: number
  maxBodyChars: number
  maxAttachmentBytes: number
  remoteImagePolicy: 'block' | 'allow'
  aiEnabled: boolean
}

/**
 * Every persistent read and write the mail service performs.
 *
 * A method returns rows as stored; the service owns mapping them to domain
 * objects. Compare-and-set methods return the number of affected rows so the
 * service can turn a lost race into a revision conflict.
 */
export interface MailRepository {
  /** Run `work` atomically, joining the caller's transaction when one is open. */
  withTransaction<T>(work: () => T): T

  /** Append one audit row and its change row in the caller's transaction. */
  record(
    actor: Actor | { kind: 'sync'; id: string },
    action: string,
    targetType: string,
    targetId: string,
    summary: string,
    accountId: string | null,
    createdAt: string,
    /** Defaults to the target type; the change feed groups by it. */
    entityType?: string,
    /** Defaults to the action name. */
    kind?: string,
    /** Defaults to the target id; overrides the entity the change row points at. */
    changeId?: string,
  ): number

  /** Read one audit row. */
  operation(id: number): Operation | undefined

  /** Read the change feed after a sequence. */
  changesAfter(after: number, limit: number): Change[]
  operationsAfter(after: number, limit: number): OperationRow[]
  operationsAfterForActor(after: number, actorKind: string, actorId: string, limit: number): OperationRow[]

  /** Read the local cache limits. */
  settings(): CacheSettings

  /** Persist the local cache limits. */
  writeSettings(value: CacheSettings, actor: Actor, at: string): void

  // Accounts and grants

  accountExists(accountId: string): boolean
  accountById(accountId: string): AccountRow | undefined
  insertAccount(row: AccountRow): void
  updateAccount(row: AccountRow): void
  deleteAccount(accountId: string): void
  insertGrant(accountId: string): void
  updateGrant(accountId: string, grant: Omit<GrantRow, 'account_id'>): void
  grantAllows(accountId: string, permission: string): boolean

  grantByAccount(accountId: string): GrantRow | undefined

  // Folders

  listAccounts(): AccountRow[]
  selectableFolders(accountId: string): FolderRow[]
  folderByRole(accountId: string, role: string): { id: string } | undefined
  folderRowByRole(accountId: string, role: string): FolderRow | undefined
  folderByPath(accountId: string, path: string): FolderRow | undefined
  folderById(folderId: string): FolderRow | undefined
  listFolderPaths(accountId: string): Array<{ id: string; path: string }>
  selectableFolder(folderId: string, accountId: string): FolderRow | undefined
  insertFolder(row: FolderRow): void
  updateFolder(row: FolderRow): void
  markFolderUnselectable(folderId: string): void
  setFolderUidValidity(folderId: string, uidValidity: string): void
  setFolderTotal(folderId: string, total: number): void
  recountFolderTotal(folderId: string): void
  /** Recompute a folder's unread count from its cached present messages. */
  recountFolderUnseen(folderId: string): void

  // Messages

  messageByUid(folderId: string, uidValidity: string, uid: number): { id: string } | undefined
  messageById(messageId: string): MessageRow | undefined
  insertMessage(row: MessageRow): void
  updateMessageAfterSync(row: MessageRow): void
  presentMessagesInFolder(folderId: string, uidValidity: string): Array<{ id: string; uid: number }>
  archiveFolderMessages(folderId: string): void
  archiveMessage(messageId: string): void
  setMessageFlags(messageId: string, seen: boolean, flagged: boolean, at: string): void
  moveMessage(messageId: string, folderId: string, uid: number, uidValidity: string, at: string): void
  setMessageBodyState(messageId: string, state: string, at: string): void
  /** Apply the header fields a parsed body supplies, leaving unparsed ones as they were. */
  updateMessageFromBody(messageId: string, fields: MessageBodyHeaderPatch): void
  resetAccountBodyStates(accountId: string, at: string): void

  // Bodies and attachments

  bodyForMessage(messageId: string): BodyRow | undefined
  bodyTextForMessage(messageId: string): string | undefined
  replaceBody(messageId: string, text: string | null, html: string | null, remoteImagesBlocked: number): void
  deleteBody(messageId: string): void
  deleteBodiesForAccount(accountId: string): void
  attachmentById(attachmentId: string): AttachmentRow | undefined
  attachmentsForMessage(messageId: string): AttachmentRow[]
  attachmentByShape(messageId: string, filename: string, size: number, contentType: string): { id: string } | undefined
  attachmentPathsForAccount(accountId: string): Array<{ storage_path: string | null }>
  insertAttachment(row: AttachmentRow): void
  deleteAttachment(attachmentId: string): void
  deleteAttachmentsForAccount(accountId: string): void

  annotationById(annotationId: string): AnnotationRow | undefined
  annotationsForMessage(messageId: string): AnnotationRow[]

  /** Rows matching one structured message query; the provider owns every predicate. */
  searchMessageRows(query: MessageQuery): MessageRow[]
  threadMessageRows(threadId: string, accountId: string): MessageRow[]
  bodyIdsForAccount(accountId: string): Array<{ message_id: string }>
  expiredBodyIds(cutoff: string, accountId: string): Array<{ message_id: string }>
  expiredBodyIdsByTime(cutoff: string): Array<{ message_id: string }>
  attachmentsForAccount(accountId: string): Array<{ id: string; storage_path: string | null }>
  messageUidClash(folderId: string, uidValidity: string, uid: number, exceptId: string): { id: string } | undefined
  messageWithFolder(messageId: string): MessageRow | undefined

  // Annotations

  insertAnnotation(row: AnnotationRow): void
  setAnnotationStatus(annotationId: string, status: string, at: string): void

  // Drafts

  draftById(draftId: string): DraftRow | undefined
  listDraftRows(where: string[], params: DbValue[]): DraftRow[]
  draftAttachments(draftId: string): DraftAttachmentRow[]
  draftAttachment(attachmentId: string, draftId: string): DraftAttachmentRow | undefined
  draftAttachmentCount(draftId: string): number
  draftAttachmentPathsForAccount(accountId: string): Array<{ storage_path: string | null }>
  insertDraft(row: DraftInsert): void
  updateDraft(patch: DraftUpdatePatch): number
  bumpDraftRevision(draftId: string, expectedRevision: number, at: string): number
  lockDraft(draftId: string, at: string): void
  insertDraftAttachment(row: DraftAttachmentRow): void
  deleteDraftAttachment(attachmentId: string): void

  sendRequestById(requestId: string): SendRequestRow | undefined
  sendRequestsForDraft(draftId: string): SendRequestRow[]
  recentSendRequests(): SendRequestRow[]
  deliveryClaim(jobId: string): { claim_token: string | null; claim_expires_at: number | null } | undefined
  retryableJobIds(limit: number): Array<{ id: string }>
  deliveryJobById(jobId: string): DeliveryJobRow | undefined

  // Send review and delivery

  supersedePendingRequestsByDraft(draftId: string, at: string): void
  supersedeRequest(requestId: string, at: string): void
  /** Retire pending reviews whose snapshot no longer matches the edited revision. */
  supersedeStaleRequests(draftId: string, revision: number, at: string): void
  insertSendRequest(row: SendRequestRow): void
  insertDeliveryJob(row: DeliveryJobRow): void
  pendingDeliveryCount(accountId: string): number
  /** Delete operations/changes older than the most recent `keep` operations. */
  pruneLedger(keep?: number): number
  refreshSendRequestFailure(requestId: string, jobId: string, at: string): void
  /** Claim a queued job for one attempt; returns rows changed so a lost race is visible. */
  claimDeliveryJob(jobId: string, token: string, claimExpiresAt: number, expectedStatus: string, expectedAttempts: number, at: string): number
  /** Record a proven SMTP outcome on a claimed job. */
  finishDeliveryJob(jobId: string, token: string | null, status: string, evidence: DeliveryEvidence, at: string): number
  /** Record an owner's manual reconciliation of an unknown outcome. */
  reconcileDeliveryJob(jobId: string, status: string, evidence: DeliveryEvidence, at: string): number
  /** Move a send request to a new status. */
  setSendRequestStatus(requestId: string, status: string, at: string): void
  /** Confirm a request and attach its delivery job. */
  confirmSendRequest(requestId: string, jobId: string, at: string): void
  /** Advance the draft behind a send request. */
  setDraftStateForRequest(requestId: string, state: DraftState, at: string): void
  setDraftStateForJob(jobId: string, state: DraftState, at: string): void

  // Idempotency

  idempotencyRecord(actorKey: string, action: string, requestId: string): { payload_hash: string; result_json: string } | undefined
  insertIdempotency(row: IdempotencyRow): void
}

/** One cached body row. */
export interface BodyRow {
  message_id: string
  body_text: string
  body_html: string | null
  remote_images_blocked: number
}

/** One audit row as stored. */
export interface OperationRow {
  seq: number
  actor_kind: Operation['actorKind']
  actor_id: string
  account_id: string | null
  action: string
  target_type: string
  target_id: string
  summary: string
  created_at: string
}

/** One stored attachment row. */
export interface AttachmentRow {
  id: string
  message_id: string
  filename: string
  content_type: string
  size: number
  disposition: 'attachment' | 'inline'
  content_id: string | null
  storage_path: string | null
  downloaded: number
  readable: number
}

/** One stored annotation row. */
export interface AnnotationRow {
  id: string
  message_id: string
  actor_kind: 'user' | 'agent'
  actor_id: string
  kind: Annotation['kind']
  body: string
  anchor_json: string
  status: Annotation['status']
  created_at: string
  updated_at: string
}

/** One stored draft row. */
export interface DraftRow {
  id: string
  account_id: string
  kind: DraftKind
  source_message_id: string | null
  revision: number
  state: DraftState
  locked: number
  from_name: string
  from_address: string
  to_json: string
  cc_json: string
  bcc_json: string
  subject: string
  body: string
  blocks_json: string
  in_reply_to: string | null
  references_json: string
  created_by: 'user' | 'agent'
  created_by_id: string
  created_at: string
  updated_at: string
}

/** The columns a new draft supplies; revision, state and locked come from their defaults. */
export type DraftInsert = Omit<DraftRow, 'revision' | 'state' | 'locked'>

/** One stored draft attachment row. */
export interface DraftAttachmentRow {
  id: string
  draft_id: string
  filename: string
  content_type: string
  size: number
  storage_path: string
  sha256: string
  created_at: string
}

/** One stored send request row. */
export interface SendRequestRow {
  id: string
  account_id: string
  draft_id: string
  revision: number
  status: string
  digest: string
  snapshot_json: string
  requested_by: string
  requested_by_id: string
  job_id: string | null
  created_at: string
  updated_at: string
}

/** One stored delivery job row. */
export interface DeliveryJobRow {
  id: string
  send_request_id: string
  account_id: string
  status: DeliveryJob['status']
  rfc_message_id: string | null
  recipients_json: string
  raw_mime: Uint8Array
  error_code: string | null
  last_error: string | null
  attempts: number
  sent_at: string | null
  recipient_results_json: string
  outcome_source: DeliveryJob['outcomeSource']
  evidence_version: number
  created_at: string
  updated_at: string
}

/** One stored idempotency record. */
export interface IdempotencyRow {
  actor_key: string
  action: string
  request_id: string
  payload_hash: string
  result_json: string
  created_at: string
}

/** What one delivery attempt proved about each recipient. */
export interface DeliveryEvidence {
  readonly errorCode: string | null
  readonly lastError: string | null
  readonly recipientResultsJson: string
  readonly evidenceVersion: number
  readonly outcomeSource: DeliveryJob['outcomeSource']
  readonly sentAt: string | null
  readonly claimToken: string | null
}

/** Private attachment bytes on disk, outside the database. */
export interface BlobStore {
  /** Root directory the store owns; callers use it only to describe the location. */
  readonly directory: string
  write(id: string, bytes: Buffer): string
  read(path: string): Buffer
  remove(path: string): void
}
