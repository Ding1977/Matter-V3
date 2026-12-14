/**
 * Storage ports and failure codes for Matter's server-side SQLite truth.
 *
 * Business packages depend on this contract only; `@matter/storage-sqlite`
 * owns the statements, schema, migrations, and backups behind it.
 *
 * @module @matter/storage
 */

export {
  assertSynchronous,
  StorageError,
  storageErrorOf,
  type StorageErrorCode,
} from "./errors.ts"
export type {
  ActivityInput,
  ActivityRow,
  ActivityStore,
  ActorContext,
  BackupResult,
  DocumentInsert,
  DocumentMetaPatch,
  DocumentRecord,
  DocumentStore,
  DocumentLinkRecord,
  DocumentLinkStore,
  IssueInsert,
  IssuePatch,
  IssueRecord,
  IssueStore,
  CommitListener,
  IdempotencyStore,
  MatterDb,
  MatterTransaction,
  OutboxInput,
  OutboxRow,
  OutboxStore,
  ProjectInsert,
  ProjectPatch,
  ProjectRecord,
  ProjectStore,
  SearchDocument,
  SearchHit,
  SearchStore,
  SequenceStore,
  ExternalIdentityRecord,
  ExternalIdentityStore,
  InviteInsert,
  InviteRecord,
  MemberInsert,
  MemberRecord,
  PersonalTokenInsert,
  PersonalTokenRecord,
  SessionInsert,
  SessionRecord,
  SessionStore,
  UserInsert,
  UserRecord,
  UserStore,
  WorkspaceInsert,
  WorkspaceRecord,
  WorkspaceStore,
  TimelineEntry,
  TimelineInsert,
  TimelineStore,
} from "./types.ts"
