import { ImapFlow } from 'imapflow'
import type {
  CopyResponseObject, FetchMessageObject, ImapFlowOptions, ListResponse, MailboxObject, MessageStructureObject, StatusObject,
} from 'imapflow'
import { MailError } from '../domain/errors.ts'
import { parseImap } from '../domain/validate.ts'
import type {
  Account, AccountSecrets, EmailAddress, HydratedBody, IncomingMessage, MailOperations, MessageDetail, MessageSummary, SyncFolder,
} from '../domain/types.ts'
import { parseRawMessage } from './mail-parser.ts'
import { inferRole } from '../domain/validate.ts'

const MAX_RAW_BYTES = 64 * 1024 * 1024
const PAGE_SIZE = 500
const MAX_ADDRESSES = 100

/** Connection limits are finite and enforced by the IMAP parser and socket. */
export const IMAP_LIMITS = {
  connectionTimeout: 12_000, greetingTimeout: 12_000, socketTimeout: 60_000,
  // A complete RFC822 literal may be exactly 64 MiB; framing shares one response budget with it.
  maxLiteralSize: MAX_RAW_BYTES, maxLineLength: 1024 * 1024,
  maxResponseSize: MAX_RAW_BYTES + 4 * 1024 * 1024, maxResponseTokens: 100_000,
} as const

export type ImapClient = InstanceType<typeof ImapFlow>
export type ImapClientFactory = (options: ImapFlowOptions) => ImapClient

const UNAVAILABLE = 'The mail server could not complete this operation.'
const NO_VERIFY = 'The mail connection could not be verified.'
const TLS_CODES = new Set([
  'ClosedAfterConnectTLS', 'STARTTLS_INJECTION', 'ETLS', 'EPROTO', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION', 'ERR_TLS_HANDSHAKE_TIMEOUT',
])
const LOST_CODES = new Set([
  'NoConnection', 'EConnectionClosed', 'StateLogout', 'ClosedAfterConnectText', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT',
  'UPGRADE_TIMEOUT', 'ETIMEOUT', 'LockTimeout', 'PollFailed', 'NotFound', 'UnexpectedTag', 'MissingTag', 'InvalidResponse',
  'ResponseProcessingFailed', 'COMPRESS_TRAILING_DATA', 'DownloadIncomplete',
  'MAX_IMAP_NESTING_REACHED', 'LineTooLarge', 'LiteralTooLarge', 'ResponseTooLarge', 'TooManyTokens',
  'BodyStructureTooLarge', 'TooManyResponses', 'ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'EAI_AGAIN',
  'ENETUNREACH', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'EAI_FAIL', 'EAI_NONAME',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ERR_STREAM_PREMATURE_CLOSE', 'EPROXY', 'ProxyError', 'ERR_INVALID_URL',
])
const MISSING_CODES = new Set(['MissingServerExtension', 'UnsupportedTransportOption', 'UidOnlyNotSupported', 'NoMailboxSelected', 'UidRequired', 'InstanceReused', 'ParserErrorInternal', 'ParserErrorExchange'])
const RATE_CODES = new Set(['ETHROTTLE', 'ERATE', 'EAGAIN', 'EAI_BUSY', 'SERVER_BUSY', 'TOO_MANY_CONNECTIONS', 'MessageLimitExceeded'])

interface SafeFailure { code: string; tls: boolean; auth: boolean; throttle: boolean; serverCode: string }

/** Read only whitelisted fields. Never inspect message, response text, stack or cause. */
function inspectFailure(error: unknown): SafeFailure {
  const result: SafeFailure = { code: '', tls: false, auth: false, throttle: false, serverCode: '' }
  if (!error || typeof error !== 'object') return result
  try {
    const candidate = error as Record<string, unknown>
    const name = candidate.name
    const code = candidate.code
    const tls = candidate.tlsFailed
    const auth = candidate.authenticationFailed
    const throttle = candidate.throttled
    if (typeof name === 'string' && name === 'AuthenticationFailure') result.auth = true
    if (typeof code === 'string') result.code = code
    // The server's own status code (e.g. NO [AUTHENTICATIONFAILED]) tells an operator
    // far more than "credentials rejected"; it carries no password or message text.
    const server = candidate.serverResponseCode ?? candidate.responseText
    // Keep a short status line so the operator can tell a wrong password from a
    // disabled IMAP switch. Bound the length and drop control characters; the server
    // never echoes a password here.
    if (typeof server === 'string' && server.length <= 120) {
      const cleaned = server.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
      if (/^[A-Za-z]/.test(cleaned)) result.serverCode = cleaned
    }
    result.tls = tls === true
    result.auth = result.auth || auth === true
    result.throttle = throttle === true
  } catch {
    // A hostile getter is an unknown failure, never surfaced.
    return { code: '', tls: false, auth: false, throttle: false, serverCode: '' }
  }
  return result
}

/** Map connection/protocol failures to stable domain errors without exposing server text. */
export function classifyImapFailure(error: unknown, verifying = false): MailError {
  if (error instanceof MailError) return error
  const { code, tls, auth, throttle, serverCode } = inspectFailure(error)
  if (tls || TLS_CODES.has(code)) return new MailError('unavailable', 'A verified encrypted connection to the mail server could not be established.')
  if (auth || code === 'EAUTH' || code === 'ENOAUTH' || code === 'LOGIN_DISABLED') return new MailError('unavailable', 'The mail server rejected the account credentials.', { serverCode: serverCode || undefined, code: code || undefined })
  if (throttle || RATE_CODES.has(code)) return new MailError('rate_limited', 'The mail server is rate limiting requests. Try again shortly.')
  if (['UnsupportedTransportOption', 'MissingServerExtension', 'UidOnlyNotSupported', 'UidRequired', 'AppendFlagsRejected'].includes(code)) {
    return new MailError('capability_unavailable', 'The mail server does not support this operation.')
  }
  if (code === 'PartialOperation') return new MailError('rate_limited', 'The mail server could not complete this operation in full. Refresh the mailbox before trying again.')
  if (LOST_CODES.has(code) || MISSING_CODES.has(code) || /^ParserError[0-9]+$/.test(code)) {
    return new MailError('unavailable', verifying ? NO_VERIFY : UNAVAILABLE)
  }
  return new MailError('unavailable', UNAVAILABLE)
}

function unavailable(): never { throw new MailError('unavailable', UNAVAILABLE) }
function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value) }
function isUid(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 0xffffffff }
function isCount(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 }
function isPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value) && value.trim().length > 0
}
function isDelimiter(value: unknown): value is string { return typeof value === 'string' && value.length <= 4 && !/[\u0000-\u001f\u007f]/.test(value) }
function validity(value: unknown): string {
  if (typeof value !== 'bigint' || value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) unavailable()
  return value.toString()
}
function flagSet(value: unknown): Set<string> {
  if (!(value instanceof Set) || value.size > 1024) unavailable()
  for (const flag of value) if (typeof flag !== 'string' || flag.length === 0 || flag.length > 128) unavailable()
  return value
}
function hasFlag(flags: Set<string>, name: string): boolean { for (const flag of flags) if (flag.toLowerCase() === name) return true; return false }
function sameMailbox(left: string, right: string): boolean { return left === right || (left.toUpperCase() === 'INBOX' && right.toUpperCase() === 'INBOX') }

interface Opened { client: ImapClient; box: MailboxObject }

/** One connection per operation. Errors are captured safely; late errors after release are ignored. */
export class ImapFlowAdapter implements MailOperations {
  constructor(private readonly factory: ImapClientFactory = options => new ImapFlow(options)) {}

  private async withConnection<T>(account: Account, secrets: AccountSecrets, verifying: boolean, work: (client: ImapClient) => Promise<T>): Promise<T> {
    const config = parseImap({ host: account.imapHost, port: account.imapPort, secure: account.imapSecure, username: secrets.imapUsername, password: secrets.imapPassword })
    let last: SafeFailure = { code: '', tls: false, auth: false, throttle: false, serverCode: '' }
    let released = false
    let client: ImapClient | undefined
    const onFailure = (error: unknown) => { if (!released) last = inspectFailure(error) }
    try {
      client = this.factory({
        host: config.host, port: config.port, secure: config.secure, auth: { user: config.username, pass: config.password },
        tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' }, logger: false, logRaw: false, emitLogs: false,
        disableAutoIdle: true, disableCompression: true,
        // Implicit TLS on secure connections; non-implicit ports must upgrade. Never cleartext.
        doSTARTTLS: !config.secure, ...IMAP_LIMITS,
      } as ImapFlowOptions)
      // Register before connect; keep the listener attached through and after cleanup so a late error is handled.
      client.on('error', onFailure)
      await client.connect()
      if (client.usable !== true) throw new MailError('unavailable', verifying ? NO_VERIFY : UNAVAILABLE)
      // imapflow already sends ID before AUTHENTICATE when the server advertises it, which
      // is what NetEase (163/126) requires; sending it again here would be redundant.
      return await work(client)
    } catch (error) {
      const classified = inspectFailure(error)
      if (!classified.code && !classified.tls && !classified.auth && !classified.throttle && last.code) throw classifyImapFailure(last, verifying)
      if (error instanceof MailError) throw error
      throw classifyImapFailure(error, verifying)
    } finally {
      released = true
      if (client) {
        // A failed connect may still hold a partially opened socket. Cleanup is independent and never overrides the primary result.
        try { if (client.usable === true) await client.logout() } catch { /* Cleanup cannot become success evidence. */ }
        try { client.close() } catch { /* Already closed or never opened. */ }
      }
    }
  }

  private async open(client: ImapClient, path: string, readOnly: boolean, expectedValidity?: string): Promise<Opened> {
    if (!isPath(path)) unavailable()
    if (client.usable !== true) unavailable()
    const box = await client.mailboxOpen(path, { readOnly })
    if (!isRecord(box) || typeof box.path !== 'string' || !sameMailbox(box.path, path)) unavailable()
    const boxValidity = validity(box.uidValidity)
    if (expectedValidity !== undefined && boxValidity !== expectedValidity) unavailable()
    if (!isCount(box.exists)) unavailable()
    return { client, box: box as MailboxObject }
  }

  /** Verify login with a read-only command, then close. Does not include SMTP. */
  async test(account: Account, secrets: AccountSecrets): Promise<{ imap: boolean; smtp?: boolean }> {
    return this.withConnection(account, secrets, true, async client => {
      const rows = await client.list({ listOnly: true })
      if (!Array.isArray(rows)) unavailable()
      return { imap: true }
    })
  }

  /** Read the server's selectable folders and exact counts. Missing server counts are not invented. */
  async listFolders(account: Account, secrets: AccountSecrets): Promise<SyncFolder[]> {
    return this.withConnection(account, secrets, false, async client => {
      const rows = await client.list({ listOnly: true })
      if (!Array.isArray(rows)) unavailable()
      const result: SyncFolder[] = []
      const seen = new Set<string>()
      for (const row of rows as ListResponse[]) {
        if (!isRecord(row) || !isPath(row.path) || !isDelimiter(row.delimiter)) unavailable()
        const path = row.path
        const key = path.toUpperCase() === 'INBOX' ? 'INBOX' : path
        if (seen.has(key)) unavailable()
        seen.add(key)
        const flags = flagSet(row.flags)
        const selectable = !hasFlag(flags, '\\noselect') && !hasFlag(flags, '\\nonexistent')
        const specialUse = row.specialUse === undefined ? null : typeof row.specialUse === 'string' && row.specialUse.length <= 128 ? row.specialUse : unavailable()
        const base = { path, name: typeof row.name === 'string' && row.name.length > 0 ? row.name.slice(0, 512) : path, delimiter: row.delimiter, specialUse, selectable }
        if (!selectable) { result.push({ ...base, role: inferRole(path, specialUse ?? undefined), total: null, unseen: null, uidValidity: null }); continue }
        if (client.usable !== true) unavailable()
        const status: StatusObject | false = await client.status(path, { messages: true, unseen: true, uidValidity: true })
        if (!isRecord(status) || typeof status.path !== 'string' || !sameMailbox(status.path, path)) unavailable()
        if (!isCount(status.messages) || !isCount(status.unseen)) unavailable()
        result.push({ ...base, role: inferRole(path, specialUse ?? undefined), total: status.messages, unseen: status.unseen, uidValidity: validity(status.uidValidity) })
      }
      return result
    })
  }

  /** Read one bounded page of header-only summaries in UID order. Never downloads body text. */
  async readSyncPage(account: Account, secrets: AccountSecrets, folderPath: string, expectedValidity: string, startUid: number, limit = PAGE_SIZE): Promise<{ uidValidity: string; exists: number; messages: IncomingMessage[]; done: boolean }> {
    if (!isPath(folderPath) || !/^[1-9][0-9]{0,15}$/.test(expectedValidity) || expectedValidity.length > 16 || !isUid(startUid) || !Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_SIZE) unavailable()
    return this.withConnection(account, secrets, false, async client => {
      const { box } = await this.open(client, folderPath, true, expectedValidity)
      if (client.usable !== true) unavailable()
      const top = box.exists
      if (top === 0) return { uidValidity: expectedValidity, exists: 0, messages: [], done: true }
      // Ask for one bounded sequence window. A read-only session does not renumber on fetch.
      const firstSeq = Math.max(1, top - limit + 1)
      const messages: IncomingMessage[] = []
      const seen = new Set<number>()
      const query = { uid: true, flags: true, bodyStructure: true, envelope: true, internalDate: true, size: true }
      let maxSeq = 0
      try {
        for await (const row of client.fetch(`${firstSeq}:${top}`, query, {})) {
          if (!isRecord(row) || !isCount(row.seq) || row.seq < firstSeq || row.seq > top || !isUid(row.uid) || seen.has(row.uid)) unavailable()
          seen.add(row.uid)
          messages.push(decodeImapSummary(row, folderPath, expectedValidity))
          if (row.seq > maxSeq) maxSeq = row.seq
        }
      } catch (error) { if (error instanceof MailError) throw error; throw classifyImapFailure(error) }
      // EXPUNGE cannot occur on these read-only sessions. Missing or extra rows are not a snapshot.
      if (messages.length !== top - firstSeq + 1 || maxSeq !== top) unavailable()
      return { uidValidity: expectedValidity, exists: top, messages, done: firstSeq === 1 }
    })
  }

  async updateFlags(account: Account, secrets: AccountSecrets, message: MessageDetail, patch: { seen?: boolean; flagged?: boolean }): Promise<boolean> {
    if (!isRecord(patch) || (patch.seen !== undefined && typeof patch.seen !== 'boolean') || (patch.flagged !== undefined && typeof patch.flagged !== 'boolean')) {
      throw new MailError('invalid_request', 'Flag values must be booleans.')
    }
    if (!isRecord(message) || !isUid(message.uid) || !isPath(message.folderPath)) unavailable()
    const requested: Array<{ name: 'seen' | 'flagged'; flag: string; value: boolean }> = []
    if (patch.seen !== undefined) requested.push({ name: 'seen', flag: '\\Seen', value: patch.seen })
    if (patch.flagged !== undefined) requested.push({ name: 'flagged', flag: '\\Flagged', value: patch.flagged })
    if (requested.length === 0) return true
    const uid = message.uid
    if (message.uidValidity === undefined) unavailable()
    return this.withConnection(account, secrets, false, async client => {
      await this.open(client, message.folderPath, false, message.uidValidity)
      const applied: Array<'seen' | 'flagged'> = []
      for (const item of requested) {
        if (client.usable !== true) unavailable()
        let ok: boolean
        try {
          ok = await (item.value ? client.messageFlagsAdd(String(uid), [item.flag], { uid: true }) : client.messageFlagsRemove(String(uid), [item.flag], { uid: true }))
        } catch (error) {
          throw applied.length > 0
            ? new MailError('unavailable', 'Some message changes were applied, but the server did not confirm the rest. Refresh before trying again.', { applied, uncertain: item.name })
            : classifyImapFailure(error)
        }
        if (ok !== true) {
          throw applied.length > 0
            ? new MailError('unavailable', 'Some message changes were applied, but the server did not confirm the rest. Refresh before trying again.', { applied, uncertain: item.name })
            : new MailError('unavailable', 'The mail server did not confirm the requested message change.')
        }
        applied.push(item.name)
      }
      return true
    })
  }

  async moveMessage(account: Account, secrets: AccountSecrets, message: MessageDetail, destinationPath: string): Promise<{ uid?: number; uidValidity?: string } | void> {
    if (!isRecord(message) || !isUid(message.uid) || !isPath(message.folderPath) || !isPath(destinationPath)) unavailable()
    const uid = message.uid
    const sourcePath = message.folderPath
    return this.withConnection(account, secrets, false, async client => {
      await this.open(client, sourcePath, false, message.uidValidity)
      if (client.usable !== true) unavailable()
      let result: CopyResponseObject | false
      try { result = await client.messageMove(String(uid), destinationPath, { uid: true }) } catch (error) { throw classifyImapFailure(error) }
      // Only a full COPYUID/MOVE receipt identifies the destination. Never guess an identifier or retry a move.
      if (!isRecord(result) || typeof result.path !== 'string' || !sameMailbox(result.path, sourcePath) || result.destination !== destinationPath || !(result.uidMap instanceof Map)) unavailable()
      const targetUid = result.uidMap.get(uid)
      if (!isUid(targetUid)) unavailable()
      const targetValidity = validity(result.uidValidity)
      return { uid: targetUid, uidValidity: targetValidity }
    })
  }

  async hydrate(account: Account, secrets: AccountSecrets, message: MessageSummary): Promise<HydratedBody> {
    if (!isRecord(message) || !isUid(message.uid) || !isPath(message.folderPath) || message.uidValidity === undefined) unavailable()
    const uid = message.uid
    const raw = await this.withConnection(account, secrets, false, async client => {
      await this.open(client, message.folderPath, true, message.uidValidity)
      if (client.usable !== true) unavailable()
      const row: FetchMessageObject | false = await client.fetchOne(String(uid), { uid: true, source: true, size: true }, { uid: true })
      if (!isRecord(row) || row.uid !== uid || !isUid(row.seq)) unavailable()
      // ImapFlow records partial section origins in a non-enumerable Map. A concatenation of chunks is not a whole RFC822 message.
      const origins = Object.getOwnPropertyDescriptor(row, 'partialOrigins')?.value
      if (origins instanceof Map && origins.size > 0) unavailable()
      const bytes = row.source
      if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_RAW_BYTES) unavailable()
      if (!isCount(row.size) || row.size <= 0 || row.size !== bytes.length) unavailable()
      return bytes
    })
    // Keep one private copy for the parser; this function never persists a body or attachment.
    const copy = Buffer.from(raw)
    try { return await parseRawMessage(copy, 32 * 1024 * 1024) } catch (error) {
      if (error instanceof MailError) throw error
      throw new MailError('invalid_request', 'The message could not be decoded safely.')
    }
  }
}

/**
 * Protocol-only sync primitives. They return data to the service for persistence;
 * a partial page is never marked complete and UIDVALIDITY is checked on every read.
 * This interface is separate from the existing MailOperations contract.
 */
export interface ImapInboxOperations extends MailOperations {
  listFolders(account: Account, secrets: AccountSecrets): Promise<SyncFolder[]>
  readSyncPage(account: Account, secrets: AccountSecrets, folderPath: string, expectedValidity: string, startUid: number, limit?: number): Promise<{ uidValidity: string; exists: number; messages: IncomingMessage[]; done: boolean }>
}

// Summary decoding never requests body text or downloads attachments.
function attachmentProbe(structure: unknown, maxDepth = 16): boolean {
  const seen = new Set<object>()
  function walk(node: unknown, depth: number, embedded: boolean): boolean {
    if (!isRecord(node)) unavailable()
    if (depth > maxDepth || seen.has(node)) unavailable()
    seen.add(node)
    const { type, childNodes, disposition, dispositionParameters } = node as unknown as MessageStructureObject
    if (typeof type !== 'string' || type.length === 0 || type.length > 255) unavailable()
    const lowerType = type.toLowerCase().split(';', 1)[0]?.trim() ?? ''
    if (!/^(multipart\/[a-z0-9.+-]+|text\/[a-z0-9.+-]+|message\/rfc822|[a-z0-9.+-]+\/[a-z0-9.+-]+)$/.test(lowerType)) unavailable()
    const isMultipart = lowerType.startsWith('multipart/')
    if (childNodes !== undefined) {
      if (!Array.isArray(childNodes)) unavailable()
      if (childNodes.length > 1000) unavailable()
      let nested = false
      for (const child of childNodes) nested = walk(child, depth + 1, embedded || lowerType === 'message/rfc822') || nested
      if (!isMultipart && lowerType !== 'message/rfc822' && childNodes.length > 0) unavailable()
      return nested || lowerType === 'message/rfc822'
    }
    if (isMultipart) unavailable()
    const disp = typeof disposition === 'string' ? disposition.toLowerCase().split(';', 1)[0]?.trim() : ''
    const filename = dispositionParameters && typeof dispositionParameters.filename === 'string' ? dispositionParameters.filename : ''
    if (disp === 'attachment') return true
    if (embedded) return true
    if (disp === 'inline') {
      if (lowerType.startsWith('text/') || lowerType === 'message/rfc822') return false
      // Inline images with a name or Content-ID are embedded resources, not body text.
      const hasName = filename.trim().length > 0 || typeof node.id === 'string' && node.id.trim().length > 0
      return hasName || lowerType.startsWith('image/')
    }
    return false
  }
  return walk(structure, 0, false)
}

/** Decode one header-only FETCH row. Missing fields are not fabricated as authoritative metadata. */
export function decodeImapSummary(row: unknown, folderPath: string, expectedValidity: string): IncomingMessage {
  if (!isRecord(row) || !isUid(row.uid)) unavailable()
  const uid = row.uid
  const flags = flagSet(row.flags)
  if (!isRecord(row.envelope)) unavailable()
  const env = row.envelope
  const size = isCount(row.size) && row.size > 0 ? row.size : unavailable()
  const internalDate = isoDate(row.internalDate, true)
  const date = isoDate(env.date, false)
  const subject = env.subject === undefined || env.subject === null ? null : typeof env.subject === 'string' ? env.subject.slice(0, 998) : unavailable()
  const addresses = (value: unknown): EmailAddress[] => {
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > 1000) unavailable()
    const result: EmailAddress[] = []
    for (const entry of value) {
      if (!isRecord(entry) || (entry.name !== undefined && entry.name !== null && typeof entry.name !== 'string') || (entry.address !== undefined && entry.address !== null && typeof entry.address !== 'string')) unavailable()
      const address = typeof entry.address === 'string' ? entry.address.trim().toLowerCase().slice(0, 320) : ''
      if (!address) continue
      if (result.length >= MAX_ADDRESSES) break
      const name = typeof entry.name === 'string' ? entry.name.slice(0, 120) : ''
      result.push({ name, address })
    }
    return result
  }
  const optionalId = (value: unknown): string | null => value === undefined || value === null ? null : typeof value === 'string' && value.length > 0 && value.length <= 1000 ? value : unavailable()
  if (row.bodyStructure === undefined) unavailable()
  const hasAttachments = attachmentProbe(row.bodyStructure)
  return {
    folderPath, uid, uidValidity: expectedValidity, subject, from: addresses(env.from), to: addresses(env.to), cc: addresses(env.cc), bcc: addresses(env.bcc), replyTo: addresses(env.replyTo),
    messageId: optionalId(env.messageId), inReplyTo: optionalId(env.inReplyTo), references: [], preview: null, date, internalDate,
    seen: hasFlag(flags, '\\seen'), flagged: hasFlag(flags, '\\flagged'), hasAttachments, size,
  }
}

function isoDate(value: unknown, required: true): string
function isoDate(value: unknown, required: false): string | null
function isoDate(value: unknown, required: boolean): string | null {
  if (value === undefined || value === null) { if (required) unavailable(); return null }
  const date = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : undefined
  if (!date || !Number.isFinite(date.getTime()) || (typeof value === 'string' && !value.trim())) unavailable()
  return date.toISOString()
}

export { PAGE_SIZE }
