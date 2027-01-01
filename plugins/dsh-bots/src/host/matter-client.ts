/**
 * Matter HTTP backend for S4 binding and event replay.
 *
 * The default implementation speaks the deployed Matter MCP endpoint
 * (`POST /mcp`, JSON-RPC `tools/call` with the `matter_issue`,
 * `matter_comment`, and `matter_watch` tools) and the Matter SSE stream
 * (`GET <eventsPath>?since=<cursor>`). A Bearer PAT is resolved per request
 * from the host credential seam; it is never placed in logs, errors, storage,
 * URLs, or config. Browser cookies are never used.
 */

/** Stable failure codes raised by the Matter client. */
export type MatterClientErrorCode =
  | 'matter/conflict'
  | 'matter/gate'
  | 'matter/not-found'
  | 'matter/forbidden'
  | 'matter/unauthorized'
  | 'matter/invalid'
  | 'matter/tool'
  | 'matter/unavailable'
  | 'matter/unsupported'
  | 'matter/not-ready'

/** Structured failure from one Matter HTTP/MCP/SSE interaction. */
export class MatterClientError extends Error {
  readonly code: MatterClientErrorCode
  readonly retryable: boolean
  readonly status?: number
  readonly currentRev?: number
  readonly causeCode?: string
  /** Structured Matter failure details (`field`/`reason`), when the endpoint envelope carried them. */
  readonly details?: Readonly<Record<string, unknown>>

  constructor(
    code: MatterClientErrorCode,
    message: string,
    options: {
      readonly retryable?: boolean
      readonly status?: number
      readonly currentRev?: number
      readonly causeCode?: string
      readonly details?: Readonly<Record<string, unknown>>
      readonly cause?: unknown
    } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'MatterClientError'
    this.code = code
    this.retryable = options.retryable ?? false
    if (options.status !== undefined) this.status = options.status
    if (options.currentRev !== undefined) this.currentRev = options.currentRev
    if (options.causeCode !== undefined) this.causeCode = options.causeCode
    if (options.details !== undefined) this.details = options.details
  }
}

/** One document link attached to a Matter work item. */
export interface MatterIssueLinkView {
  readonly documentId: string
  readonly role: string
  readonly createdBy?: string
  readonly createdAt?: number
}

/** Authoritative work-item projection returned by Matter. */
export interface MatterIssueView {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly rev: number
  readonly contentRev?: number
  readonly md?: string
  readonly noDeliverableReason?: string
  readonly links: readonly MatterIssueLinkView[]
  readonly assignees?: readonly string[]
  readonly createdAt?: number
  readonly updatedAt?: number
}

/** Authoritative comment projection returned by Matter. */
export interface MatterCommentView {
  readonly id: string
  readonly authorId: string
  readonly md: string
  readonly parentId?: string
  readonly createdAt?: number
  readonly entityKind?: string
  readonly entityId?: string
}

/** One event frame from either SSE (`GET /api/v1/events`) or `matter_watch/poll`. */
export interface MatterEventFrame {
  readonly seq: number
  readonly type: string
  readonly entityKind: string
  readonly entityId: string
  readonly rev?: number
  readonly actorId?: string
  readonly at?: number
  readonly fields?: Readonly<Record<string, { readonly from?: unknown; readonly to?: unknown }>>
  readonly ids?: readonly string[]
  readonly invalidate?: readonly string[]
  readonly reset?: boolean
}

/** Options for creating one work item. */
export interface MatterCreateIssueInput {
  readonly title: string
  readonly md: string
  readonly issueType?: string
  readonly status?: string
  readonly requestId: string
}

/** Options for one authoritative status write. */
export interface MatterSetStatusInput {
  readonly issueId: string
  readonly status: string
  readonly baseRev: number
  readonly requestId: string
  readonly noDeliverableReason?: string
}

/** Secondary activity state a Bot writes into a work item's timeline. */
export type MatterBotSecondaryState = 'working' | 'waiting' | 'needs_you' | 'reviewing'

/** Source family paired with each bot timeline event. */
export type MatterBotTimelineSourceKind =
  | 'dsh-todo'
  | 'dsh-report'
  | 'dsh-bot-state'
  | 'dsh-bot-ask'
  | 'dsh-bot-answer'
  | 'dsh-bot-wait'

/** Event name a bot timeline projection may write. */
export type MatterBotTimelineEvent =
  | 'bots/step'
  | 'bots/report'
  | 'bots/state'
  | 'bots/ask'
  | 'bots/answer'
  | 'bots/wait'

/** One bot timeline projection write (step, report, state, ask, answer, or wait) sent to Matter. */
export interface MatterAppendBotTimelineInput {
  readonly requestId: string
  readonly issueId: string
  readonly sourceKind: MatterBotTimelineSourceKind
  readonly sourceId: string
  readonly event: MatterBotTimelineEvent
  readonly actorId?: string
  readonly at?: number
  readonly payload: Readonly<Record<string, unknown>>
}

/** One unanswered bot ask as aggregated by Matter's `listBotStates`. */
export interface MatterBotAskView {
  readonly askId: string
  readonly question: string
  readonly options: readonly { readonly key: string; readonly label: string }[]
  readonly recommendedKey?: string
  readonly multi?: boolean
  readonly askFreeText?: boolean
  readonly askedAt: number
  readonly askedBy?: string
}

/** One issue's secondary state as aggregated by Matter's `listBotStates`. */
export interface MatterBotStateView {
  readonly issueId: string
  readonly issueTitle: string
  readonly state?: MatterBotSecondaryState
  readonly since?: number
  readonly ask?: MatterBotAskView
  readonly actorId?: string
}

/** Options for Matter's `listBotStates`. */
export interface MatterListBotStatesInput {
  readonly limit?: number
}

/** Options for Matter's `answerAsk`. */
export interface MatterAnswerAskInput {
  readonly requestId: string
  readonly issueId: string
  readonly askId: string
  readonly choices?: readonly string[]
  readonly text?: string
}

/** Result of Matter's `answerAsk`. */
export interface MatterAnswerAskResult {
  readonly ok: boolean
  readonly code?: 'ask-not-found' | 'ask-already-answered' | 'invalid' | 'forbidden' | 'matter-unavailable'
  readonly answeredAt?: number
  readonly duplicate?: boolean
}

/** One activity item returned by Matter's `getActivity`. */
export interface MatterActivityItem {
  readonly id: string
  readonly kind: string
  readonly eventType: string
  readonly seq: number
  readonly actorId: string
  readonly at: number
  readonly payloadJson?: string
}

/** One activity page returned by Matter's `getActivity`. */
export interface MatterActivityPage {
  readonly items: readonly MatterActivityItem[]
  readonly nextBeforeSeq?: number
}

/** Options for Matter's `getActivity`. */
export interface MatterGetActivityInput {
  readonly issueId: string
  readonly limit?: number
  readonly beforeSeq?: number
}

/** Result of one bot timeline projection write. */
export interface MatterAppendBotTimelineResult {
  readonly seq: number
  readonly eventType: string
  readonly duplicate: boolean
}

/** Options for one authoritative assignee replacement. */
export interface MatterSetAssigneesInput {
  readonly issueId: string
  readonly memberIds: readonly string[]
  readonly requestId: string
}

/** Options for one comment write. */
export interface MatterCreateCommentInput {
  readonly issueId: string
  readonly md: string
  readonly requestId: string
}

/** One result page from the polling fallback. */
export interface MatterPollResult {
  readonly frames: readonly MatterEventFrame[]
  readonly next: number
  readonly reset: boolean
}

/** Streaming options for the event follower. */
export interface MatterFollowInput {
  readonly since: number
  readonly signal: AbortSignal
  /** Called once after the SSE response is accepted with an event-stream body. */
  readonly onOpen?: () => void
}

/** Outbound Matter contract shared by HTTP, fake tests, and optional Remote adapters. */
export interface MatterClient {
  /** Read the authoritative work item, links, and cached reason. */
  getIssue(issueId: string): Promise<MatterIssueView>
  /** Create a work item; a retried `requestId` returns the first item. */
  createIssue(input: MatterCreateIssueInput): Promise<MatterIssueView>
  /** Change status with Matter's `baseRev` compare-and-set. */
  setStatus(input: MatterSetStatusInput): Promise<MatterIssueView>
  /** Replace the assignee set through Matter's `matterIssues/setAssignees`; `requestId` is idempotent. */
  setAssignees?(input: MatterSetAssigneesInput): Promise<readonly string[]>
  /** Append one bot timeline projection row (step, report, state, ask, answer, or wait) as Matter activity; uid/requestId idempotent. */
  appendBotTimeline?(input: MatterAppendBotTimelineInput): Promise<MatterAppendBotTimelineResult>
  /** Aggregate per-issue secondary states and unanswered asks, most recent bot activity first. */
  listBotStates?(input?: MatterListBotStatesInput): Promise<readonly MatterBotStateView[]>
  /** Answer one open `bots/ask` as the deployment owner; the first answer wins. */
  answerAsk?(input: MatterAnswerAskInput): Promise<MatterAnswerAskResult>
  /** Read one issue's local activity page, newest first. */
  getActivity?(input: MatterGetActivityInput): Promise<MatterActivityPage>
  /** Create one issue comment; `requestId` is idempotent on the Matter side. */
  createComment(input: MatterCreateCommentInput): Promise<MatterCommentView>
  /** List one issue's comments for answer matching and excerpting. */
  listComments(input: { readonly issueId: string }): Promise<readonly MatterCommentView[]>
  /** Follow the SSE stream from a cursor until the stream ends or aborts. */
  followEvents(input: MatterFollowInput): AsyncIterable<MatterEventFrame>
  /** Poll fallback via `matter_watch/poll` when available. */
  pollEvents?(input: { readonly since: number; readonly limit?: number }): Promise<MatterPollResult>
}

/** Options for `HttpMatterClient`. */
export interface MatterHttpClientOptions {
  readonly baseUrl: string
  /** Static PAT or a provider resolved per request; never logged or persisted. */
  readonly token: string | (() => Promise<string | undefined> | string | undefined)
  readonly eventsPath?: string
  readonly fetch?: typeof globalThis.fetch
  readonly requestTimeoutMs?: number
  readonly pollLimit?: number
}

/** Validate and normalize the configured Matter base URL. */
export function normalizeMatterBaseUrl(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    throw new MatterClientError('matter/not-ready', 'Matter base URL is not configured')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new MatterClientError('matter/invalid', 'Matter base URL is not a valid HTTP(S) URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MatterClientError('matter/invalid', 'Matter base URL must use http or https')
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new MatterClientError('matter/invalid', 'Matter base URL must not embed credentials')
  }
  return trimmed.replace(/\/+$/, '')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function normalizeIssue(raw: Record<string, unknown>, linksRaw: unknown): MatterIssueView {
  const id = stringOrUndefined(raw.id)
  const title = typeof raw.title === 'string' ? raw.title : ''
  const status = typeof raw.status === 'string' ? raw.status : ''
  const rev = numberOrUndefined(raw.rev)
  if (id === undefined || status.length === 0 || rev === undefined) {
    throw new MatterClientError('matter/invalid', 'Matter returned a malformed issue projection')
  }
  const links: MatterIssueLinkView[] = []
  if (Array.isArray(linksRaw)) {
    for (const item of linksRaw) {
      if (!isRecord(item)) continue
      const documentId = stringOrUndefined(item.documentId)
      const role = stringOrUndefined(item.role)
      if (documentId === undefined || role === undefined) continue
      links.push({
        documentId,
        role,
        ...(typeof item.createdBy === 'string' ? { createdBy: item.createdBy } : {}),
        ...(typeof item.createdAt === 'number' ? { createdAt: item.createdAt } : {}),
      })
    }
  }
  const contentRev = numberOrUndefined(raw.contentRev)
  return {
    id,
    title,
    status,
    rev,
    ...(contentRev === undefined ? {} : { contentRev }),
    ...(typeof raw.md === 'string' ? { md: raw.md } : {}),
    ...(typeof raw.noDeliverableReason === 'string' && raw.noDeliverableReason.length > 0
      ? { noDeliverableReason: raw.noDeliverableReason }
      : {}),
    links,
    ...(Array.isArray(raw.assignees) ? { assignees: raw.assignees.filter((item): item is string => typeof item === 'string') } : {}),
    ...(typeof raw.createdAt === 'number' ? { createdAt: raw.createdAt } : {}),
    ...(typeof raw.updatedAt === 'number' ? { updatedAt: raw.updatedAt } : {}),
  }
}

function normalizeComment(raw: Record<string, unknown>): MatterCommentView {
  const id = stringOrUndefined(raw.id)
  const authorId = stringOrUndefined(raw.authorId)
  if (id === undefined || authorId === undefined) {
    throw new MatterClientError('matter/invalid', 'Matter returned a malformed comment projection')
  }
  const parentId = stringOrUndefined(raw.parentId)
  const entityKind = stringOrUndefined(raw.entityKind)
  const entityId = stringOrUndefined(raw.entityId)
  return {
    id,
    authorId,
    md: typeof raw.md === 'string' ? raw.md : '',
    ...(parentId === undefined ? {} : { parentId }),
    ...(typeof raw.createdAt === 'number' ? { createdAt: raw.createdAt } : {}),
    ...(entityKind === undefined ? {} : { entityKind }),
    ...(entityId === undefined ? {} : { entityId }),
  }
}

const BOT_SECONDARY_STATES: readonly MatterBotSecondaryState[] = ['working', 'waiting', 'needs_you', 'reviewing']

function normalizeBotAsk(raw: unknown): MatterBotAskView | undefined {
  if (!isRecord(raw)) return undefined
  const askId = stringOrUndefined(raw.askId)
  const question = stringOrUndefined(raw.question)
  const askedAt = numberOrUndefined(raw.askedAt)
  if (askId === undefined || question === undefined || askedAt === undefined) return undefined
  const options: { key: string; label: string }[] = []
  if (Array.isArray(raw.options)) {
    for (const entry of raw.options) {
      if (!isRecord(entry)) continue
      const key = stringOrUndefined(entry.key)
      const label = stringOrUndefined(entry.label)
      if (key === undefined || label === undefined) continue
      options.push({ key, label })
    }
  }
  const recommendedKey = stringOrUndefined(raw.recommendedKey)
  const askedBy = stringOrUndefined(raw.askedBy)
  return {
    askId,
    question,
    options,
    ...(recommendedKey === undefined ? {} : { recommendedKey }),
    ...(typeof raw.multi === 'boolean' ? { multi: raw.multi } : {}),
    ...(typeof raw.askFreeText === 'boolean' ? { askFreeText: raw.askFreeText } : {}),
    askedAt,
    ...(askedBy === undefined ? {} : { askedBy }),
  }
}

function normalizeBotState(raw: unknown): MatterBotStateView | undefined {
  if (!isRecord(raw)) return undefined
  const issueId = stringOrUndefined(raw.issueId)
  const issueTitle = typeof raw.issueTitle === 'string' ? raw.issueTitle : undefined
  if (issueId === undefined || issueTitle === undefined) return undefined
  const stateRaw = stringOrUndefined(raw.state)
  const state = stateRaw !== undefined && (BOT_SECONDARY_STATES as readonly string[]).includes(stateRaw)
    ? stateRaw as MatterBotSecondaryState
    : undefined
  const since = numberOrUndefined(raw.since)
  const ask = normalizeBotAsk(raw.ask)
  const actorId = stringOrUndefined(raw.actorId)
  return {
    issueId,
    issueTitle,
    ...(state === undefined ? {} : { state }),
    ...(since === undefined ? {} : { since }),
    ...(ask === undefined ? {} : { ask }),
    ...(actorId === undefined ? {} : { actorId }),
  }
}

function normalizeActivityItem(raw: unknown): MatterActivityItem | undefined {
  if (!isRecord(raw)) return undefined
  const id = stringOrUndefined(raw.id)
  const eventType = stringOrUndefined(raw.eventType)
  const seq = numberOrUndefined(raw.seq)
  if (id === undefined || eventType === undefined || seq === undefined) return undefined
  return {
    id,
    kind: typeof raw.kind === 'string' ? raw.kind : 'event',
    eventType,
    seq,
    actorId: typeof raw.actorId === 'string' ? raw.actorId : '',
    at: numberOrUndefined(raw.at) ?? 0,
    ...(typeof raw.payloadJson === 'string' ? { payloadJson: raw.payloadJson } : {}),
  }
}

function normalizePatchFields(raw: unknown): Readonly<Record<string, { readonly from?: unknown; readonly to?: unknown }>> | undefined {
  if (!isRecord(raw)) return undefined
  const out: Record<string, { readonly from?: unknown; readonly to?: unknown }> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue
    out[key] = {
      ...(Object.prototype.hasOwnProperty.call(value, 'from') ? { from: value.from } : {}),
      ...(Object.prototype.hasOwnProperty.call(value, 'to') ? { to: value.to } : {}),
    }
  }
  return Object.keys(out).length === 0 ? undefined : out
}

function normalizeEvent(raw: Record<string, unknown>, fallback: { readonly seq?: number; readonly type?: string } = {}): MatterEventFrame | undefined {
  const reset = raw.reset === true || raw.type === 'reset'
  if (reset) {
    return {
      seq: 0,
      type: 'reset',
      entityKind: '',
      entityId: '',
      ...(typeof raw.at === 'number' ? { at: raw.at } : {}),
      reset: true,
    }
  }
  const seq = numberOrUndefined(raw.seq) ?? fallback.seq
  const type = stringOrUndefined(raw.type) ?? fallback.type
  if (seq === undefined || type === undefined) return undefined
  const entity = isRecord(raw.entity) ? raw.entity : undefined
  const entityKind = stringOrUndefined(raw.entityKind) ?? (entity === undefined ? '' : stringOrUndefined(entity.kind) ?? '')
  const entityId = stringOrUndefined(raw.entityId) ?? (entity === undefined ? '' : stringOrUndefined(entity.id) ?? '')
  const patch = isRecord(raw.patch) ? raw.patch : undefined
  let fields = normalizePatchFields(raw.fields ?? patch?.fields)
  if (fields === undefined && typeof raw.fieldsJson === 'string' && raw.fieldsJson.length > 0) {
    try {
      fields = normalizePatchFields(JSON.parse(raw.fieldsJson) as unknown)
    } catch {
      fields = undefined
    }
  }
  const ids = Array.isArray(raw.ids) ? raw.ids.filter((item): item is string => typeof item === 'string')
    : patch !== undefined && Array.isArray(patch.ids)
      ? patch.ids.filter((item): item is string => typeof item === 'string')
      : undefined
  const invalidate = Array.isArray(raw.invalidate) ? raw.invalidate.filter((item): item is string => typeof item === 'string')
    : patch !== undefined && Array.isArray(patch.invalidate)
      ? patch.invalidate.filter((item): item is string => typeof item === 'string')
      : undefined
  const rev = numberOrUndefined(raw.rev)
  const actorId = stringOrUndefined(raw.actorId)
  return {
    seq,
    type,
    entityKind,
    entityId,
    ...(rev === undefined ? {} : { rev }),
    ...(actorId === undefined ? {} : { actorId }),
    ...(typeof raw.at === 'number' ? { at: raw.at } : {}),
    ...(fields === undefined ? {} : { fields }),
    ...(ids === undefined ? {} : { ids }),
    ...(invalidate === undefined ? {} : { invalidate }),
  }
}

/** One parsed SSE block. */
export interface ParsedSseBlock {
  readonly id?: number
  readonly event?: string
  readonly data: string
  readonly retry?: number
}

/**
 * Parse one SSE event block (lines joined without the terminating blank line).
 * Heartbeat/comment-only blocks return `undefined`.
 */
export function parseMatterSseBlock(block: string): ParsedSseBlock | undefined {
  let id: number | undefined
  let event: string | undefined
  let retry: number | undefined
  const dataLines: string[] = []
  for (const rawLine of block.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    if (line.length === 0 || line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    let value = colon < 0 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'id') {
      const parsed = Number(value)
      if (Number.isFinite(parsed) && parsed >= 0) id = Math.floor(parsed)
    } else if (field === 'event') {
      event = value
    } else if (field === 'retry') {
      const parsed = Number(value)
      if (Number.isFinite(parsed) && parsed >= 0) retry = Math.floor(parsed)
    } else if (field === 'data') {
      dataLines.push(value)
    }
  }
  const data = dataLines.join('\n')
  if (id === undefined && event === undefined && data.length === 0 && retry === undefined) return undefined
  return {
    ...(id === undefined ? {} : { id }),
    ...(event === undefined ? {} : { event }),
    data,
    ...(retry === undefined ? {} : { retry }),
  }
}

/**
 * Turn one parsed SSE block into a normalized Matter event frame.
 * Heartbeats and malformed/unknown frames are ignored (returned as undefined).
 */
export function matterFrameFromSseBlock(block: ParsedSseBlock): MatterEventFrame | undefined {
  if (block.data.trim().length === 0) {
    if (block.event === 'reset') {
      return { seq: 0, type: 'reset', entityKind: '', entityId: '', reset: true }
    }
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(block.data) as unknown
  } catch {
    return undefined
  }
  if (!isRecord(parsed)) return undefined
  if (block.event === 'reset' || parsed.reset === true || parsed.type === 'reset') {
    return {
      seq: 0,
      type: 'reset',
      entityKind: '',
      entityId: '',
      ...(typeof parsed.at === 'number' ? { at: parsed.at } : {}),
      reset: true,
    }
  }
  return normalizeEvent(parsed, {
    ...(block.id === undefined ? {} : { seq: block.id }),
    ...(block.event === undefined ? {} : { type: block.event }),
  })
}

/** Map one Matter endpoint error envelope onto the stable Matter client failure codes. */
function mapEndpointError(code: string, message: string, details: Record<string, unknown>): MatterClientError {
  const lowered = message.toLowerCase()
  if (code === 'issue/conflict' || code === 'matter/conflict') {
    const currentRev = numberOrUndefined(details.rev)
    return new MatterClientError('matter/conflict', message || 'Matter revision conflict', {
      retryable: false,
      ...(currentRev === undefined ? {} : { currentRev }),
      causeCode: code,
    })
  }
  if (code === 'issue/deliverable-required') {
    return new MatterClientError('matter/gate', message || 'Matter completion gate refused', { retryable: false, causeCode: code })
  }
  if (code === 'issue/not-found' || code === 'http/not-found' || lowered.includes('not found')) {
    return new MatterClientError('matter/not-found', message || 'Matter entity was not found', { retryable: false, causeCode: code })
  }
  if (code === 'issue/forbidden' || code === 'remote-access/denied' || lowered.includes('may not')) {
    return new MatterClientError('matter/forbidden', message || 'Matter denied this operation', { retryable: false, causeCode: code })
  }
  if (code === 'identity/unauthorized') {
    return new MatterClientError('matter/unauthorized', message || 'Matter rejected the Bot credential', { retryable: false, causeCode: code })
  }
  if (code === 'issue/invalid' || code === 'http/invalid-request' || code === 'gateway/bad-request') {
    return new MatterClientError('matter/invalid', message || 'Matter rejected the request', {
      retryable: false,
      causeCode: code,
      details,
    })
  }
  if (code === 'http/too-large') {
    return new MatterClientError('matter/invalid', message || 'Matter rejected an oversized request', { retryable: false, causeCode: code })
  }
  if (code === 'http/internal') {
    return new MatterClientError('matter/unavailable', message || 'Matter internal failure', { retryable: true, causeCode: code })
  }
  return new MatterClientError('matter/tool', message || 'Matter endpoint failed', { retryable: false, causeCode: code })
}

function mapHttpStatus(status: number, causeCode = `http/${status}`): MatterClientError {
  if (status === 401) return new MatterClientError('matter/unauthorized', 'Matter rejected the Bot credential', { retryable: false, status, causeCode })
  if (status === 403) return new MatterClientError('matter/forbidden', 'Matter denied this operation', { retryable: false, status, causeCode })
  if (status === 404 || status === 405 || status === 501 || status === 415) {
    return new MatterClientError('matter/unsupported', 'Matter endpoint does not support this operation', { retryable: false, status, causeCode })
  }
  if (status === 408 || status === 425 || status === 429 || status >= 500) {
    return new MatterClientError('matter/unavailable', 'Matter is temporarily unavailable', { retryable: true, status, causeCode })
  }
  return new MatterClientError('matter/invalid', 'Matter rejected the request', { retryable: false, status, causeCode })
}

function classifyToolError(message: string): MatterClientError {
  const trimmed = message.trim()
  const lowered = trimmed.toLowerCase()
  const conflict = /is at rev (\d+), not (\d+)/i.exec(trimmed)
  if (conflict !== null || lowered.includes('storage/conflict') || lowered.includes('revision conflict')) {
    const currentRev = conflict === null ? undefined : Number(conflict[1])
    return new MatterClientError('matter/conflict', 'Matter revision conflict', {
      retryable: false,
      ...(currentRev === undefined ? {} : { currentRev }),
      causeCode: 'matter/conflict',
    })
  }
  if (lowered.includes('needs a deliverable document link') || lowered.includes('no-deliverable reason')) {
    return new MatterClientError('matter/gate', 'Matter close gate requires a deliverable document or noDeliverableReason', {
      retryable: false,
      causeCode: 'matter/deliverable-required',
    })
  }
  if (lowered.includes('forbidden:') || lowered.includes('permission denied') || lowered.includes('may not call')) {
    return new MatterClientError('matter/forbidden', 'Matter denied this operation', { retryable: false, causeCode: 'matter/forbidden' })
  }
  if (lowered.includes('unauthorized') || lowered.includes('token scope')) {
    return new MatterClientError('matter/unauthorized', 'Matter rejected the Bot credential', { retryable: false, causeCode: 'matter/unauthorized' })
  }
  if (lowered.includes('not found') || /no (issue|comment) /.test(lowered)) {
    return new MatterClientError('matter/not-found', 'Matter entity was not found', { retryable: false, causeCode: 'matter/not-found' })
  }
  if (lowered.includes('needs ') || lowered.includes('unknown action') || lowered.includes('invalid')) {
    return new MatterClientError('matter/invalid', 'Matter rejected the arguments', { retryable: false, causeCode: 'matter/invalid' })
  }
  return new MatterClientError('matter/tool', 'Matter tool call failed', { retryable: false, causeCode: 'matter/tool' })
}

/** HTTP MCP + SSE implementation of the Matter client contract. */
export class HttpMatterClient implements MatterClient {
  private readonly baseUrl: string
  private readonly eventsPath: string
  private readonly fetchImpl: typeof globalThis.fetch
  private readonly requestTimeoutMs: number
  private readonly pollLimit?: number
  private mcpId = 0

  constructor(private readonly options: MatterHttpClientOptions) {
    this.baseUrl = normalizeMatterBaseUrl(options.baseUrl)
    this.eventsPath = options.eventsPath ?? '/api/v1/events'
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000
    if (options.pollLimit !== undefined) this.pollLimit = options.pollLimit
  }

  /** Resolve the credential for one request without ever logging it. */
  private async token(): Promise<string> {
    let raw: string | undefined
    if (typeof this.options.token === 'string') {
      raw = this.options.token
    } else if (typeof this.options.token === 'function') {
      raw = await this.options.token()
    }
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (trimmed.length === 0) {
      throw new MatterClientError('matter/not-ready', 'Matter Bot credential is not available', { retryable: false })
    }
    return trimmed
  }

  /** Call one MCP tool and decode its JSON text payload. */
  private async callTool<T>(name: string, args: Readonly<Record<string, unknown>>): Promise<T> {
    const token = await this.token()
    const url = `${this.baseUrl}/mcp`
    this.mcpId += 1
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: this.mcpId,
      method: 'tools/call',
      params: { name, arguments: args },
    })
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body,
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      })
    } catch (error) {
      const nameOf = error instanceof Error ? error.name : ''
      const causeCode = nameOf === 'TimeoutError' || nameOf === 'AbortError' ? 'timeout' : 'network'
      throw new MatterClientError('matter/unavailable', 'Matter request failed', { retryable: true, causeCode, cause: error })
    }
    let payload: unknown
    try {
      payload = await response.json() as unknown
    } catch {
      if (!response.ok) throw mapHttpStatus(response.status)
      throw new MatterClientError('matter/unavailable', 'Matter returned a non-JSON response', { retryable: true, status: response.status, causeCode: 'bad-response' })
    }
    if (!response.ok) {
      throw mapHttpStatus(response.status)
    }
    if (isRecord(payload) && isRecord(payload.error)) {
      const rpcCode = numberOrUndefined(payload.error.code)
      const rpcMessage = typeof payload.error.message === 'string' ? payload.error.message : ''
      if (rpcCode === -32001 || rpcMessage.toLowerCase().includes('unauthorized')) {
        throw new MatterClientError('matter/unauthorized', 'Matter rejected the Bot credential', { retryable: false, causeCode: 'matter/unauthorized' })
      }
      throw new MatterClientError('matter/invalid', 'Matter JSON-RPC call failed', { retryable: false, causeCode: `rpc/${rpcCode ?? 'error'}` })
    }
    const result = isRecord(payload) && isRecord(payload.result) ? payload.result : undefined
    if (result === undefined) {
      throw new MatterClientError('matter/unavailable', 'Matter returned no tool result', { retryable: true, causeCode: 'bad-response' })
    }
    const text = this.contentText(result)
    if (result.isError === true) {
      throw classifyToolError(text)
    }
    if (text.length === 0) return undefined as T
    try {
      return JSON.parse(text) as T
    } catch {
      return text as unknown as T
    }
  }

  /** Call one Matter HTTP JSON endpoint (`/api/<namespace>/<method>`) and unwrap the envelope. */
  private async callApi<T>(endpoint: string, args: Readonly<Record<string, unknown>>): Promise<T> {
    const token = await this.token()
    const url = `${this.baseUrl}/api/${endpoint}`
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({ args }),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      })
    } catch (error) {
      const nameOf = error instanceof Error ? error.name : ''
      const causeCode = nameOf === 'TimeoutError' || nameOf === 'AbortError' ? 'timeout' : 'network'
      throw new MatterClientError('matter/unavailable', 'Matter request failed', { retryable: true, causeCode, cause: error })
    }
    let payload: unknown
    try {
      payload = await response.json() as unknown
    } catch {
      throw new MatterClientError('matter/unavailable', 'Matter returned a non-JSON response', {
        retryable: true,
        status: response.status,
        causeCode: 'bad-response',
      })
    }
    if (!response.ok) throw mapHttpStatus(response.status)
    if (!isRecord(payload) || typeof payload.ok !== 'boolean') {
      throw new MatterClientError('matter/invalid', 'Matter returned a malformed envelope', { causeCode: 'bad-envelope' })
    }
    if (payload.ok === false) {
      const failure = isRecord(payload.error) ? payload.error : {}
      const code = typeof failure.code === 'string' ? failure.code : 'http/error'
      const message = typeof failure.message === 'string' ? failure.message : 'Matter endpoint failed'
      const details = isRecord(failure.details) ? failure.details : {}
      throw mapEndpointError(code, message, details)
    }
    return payload.value as T
  }

  private contentText(result: Record<string, unknown>): string {
    const content = result.content
    if (!Array.isArray(content)) return ''
    const parts: string[] = []
    for (const item of content) {
      if (!isRecord(item)) continue
      if (typeof item.text === 'string') parts.push(item.text)
    }
    return parts.join('\n')
  }

  async getIssue(issueId: string): Promise<MatterIssueView> {
    const raw = await this.callTool<Record<string, unknown>>('matter_issue', { action: 'get', issueId })
    if (!isRecord(raw)) throw new MatterClientError('matter/invalid', 'Matter returned a malformed issue')
    const issueRaw = isRecord(raw.issue) ? raw.issue : raw
    // The MCP get result carries `assignees` beside `issue` (not inside it).
    const merged = Array.isArray(raw.assignees) && isRecord(raw.issue) && !Array.isArray(issueRaw.assignees)
      ? { ...issueRaw, assignees: raw.assignees }
      : issueRaw
    return normalizeIssue(merged, raw.links ?? issueRaw.links)
  }

  async createIssue(input: MatterCreateIssueInput): Promise<MatterIssueView> {
    const raw = await this.callTool<Record<string, unknown>>('matter_issue', {
      action: 'create',
      requestId: input.requestId,
      title: input.title,
      issueType: input.issueType ?? 'task',
      ...(input.status === undefined ? {} : { status: input.status }),
      md: input.md,
    })
    if (!isRecord(raw)) throw new MatterClientError('matter/invalid', 'Matter returned a malformed issue')
    return normalizeIssue(isRecord(raw.issue) ? raw.issue : raw, raw.links)
  }

  async setStatus(input: MatterSetStatusInput): Promise<MatterIssueView> {
    const raw = await this.callTool<Record<string, unknown>>('matter_issue', {
      action: 'status',
      issueId: input.issueId,
      status: input.status,
      baseRev: input.baseRev,
      ...(input.noDeliverableReason === undefined ? {} : { noDeliverableReason: input.noDeliverableReason }),
    })
    if (!isRecord(raw)) throw new MatterClientError('matter/invalid', 'Matter returned a malformed issue')
    return normalizeIssue(isRecord(raw.issue) ? raw.issue : raw, raw.links)
  }

  async setAssignees(input: MatterSetAssigneesInput): Promise<readonly string[]> {
    // Matter's setAssignees request has no requestId field; callers keep their
    // own matter_intents idempotency key and avoid duplicate state writes.
    void input.requestId
    const raw = await this.callApi<unknown>('matterIssues/setAssignees', {
      request: { issueId: input.issueId, memberIds: [...input.memberIds] },
    })
    if (!Array.isArray(raw) || raw.some(item => typeof item !== 'string')) {
      throw new MatterClientError('matter/invalid', 'Matter returned malformed assignees')
    }
    return raw as readonly string[]
  }

  async appendBotTimeline(input: MatterAppendBotTimelineInput): Promise<MatterAppendBotTimelineResult> {
    const raw = await this.callApi<Record<string, unknown>>('matterIssues/appendBotTimeline', {
      request: {
        requestId: input.requestId,
        issueId: input.issueId,
        sourceKind: input.sourceKind,
        sourceId: input.sourceId,
        event: input.event,
        ...(input.actorId === undefined ? {} : { actorId: input.actorId }),
        ...(input.at === undefined ? {} : { at: input.at }),
        payload: input.payload,
      },
    })
    if (!isRecord(raw) || !isRecord(raw.item)) {
      throw new MatterClientError('matter/invalid', 'Matter returned a malformed timeline result')
    }
    const seq = numberOrUndefined(raw.item.seq)
    const eventType = typeof raw.item.eventType === 'string' ? raw.item.eventType : ''
    if (seq === undefined || eventType.length === 0) {
      throw new MatterClientError('matter/invalid', 'Matter returned a malformed timeline item')
    }
    return { seq, eventType, duplicate: raw.duplicate === true }
  }

  async listBotStates(input: MatterListBotStatesInput = {}): Promise<readonly MatterBotStateView[]> {
    const raw = await this.callApi<unknown>('matterIssues/listBotStates', {
      ...(input.limit === undefined ? {} : { request: { limit: input.limit } }),
    })
    if (!Array.isArray(raw)) {
      throw new MatterClientError('matter/invalid', 'Matter returned a malformed bot-state list')
    }
    const states: MatterBotStateView[] = []
    for (const item of raw) {
      const state = normalizeBotState(item)
      if (state !== undefined) states.push(state)
    }
    return states
  }

  async answerAsk(input: MatterAnswerAskInput): Promise<MatterAnswerAskResult> {
    const raw = await this.callApi<Record<string, unknown>>('matterIssues/answerAsk', {
      request: {
        requestId: input.requestId,
        issueId: input.issueId,
        askId: input.askId,
        ...(input.choices === undefined ? {} : { choices: [...input.choices] }),
        ...(input.text === undefined ? {} : { text: input.text }),
      },
    })
    if (!isRecord(raw) || typeof raw.ok !== 'boolean') {
      throw new MatterClientError('matter/invalid', 'Matter returned a malformed answer result')
    }
    const code = typeof raw.code === 'string' ? raw.code : undefined
    const answeredAt = numberOrUndefined(raw.answeredAt)
    return {
      ok: raw.ok,
      ...(code === undefined ? {} : { code: code as MatterAnswerAskResult['code'] }),
      ...(answeredAt === undefined ? {} : { answeredAt }),
      ...(raw.duplicate === true ? { duplicate: true } : {}),
    }
  }

  async getActivity(input: MatterGetActivityInput): Promise<MatterActivityPage> {
    const raw = await this.callApi<Record<string, unknown>>('matterIssues/getActivity', {
      request: {
        issueId: input.issueId,
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        ...(input.beforeSeq === undefined ? {} : { beforeSeq: input.beforeSeq }),
      },
    })
    if (!isRecord(raw) || !Array.isArray(raw.items)) {
      throw new MatterClientError('matter/invalid', 'Matter returned a malformed activity page')
    }
    const items: MatterActivityItem[] = []
    for (const item of raw.items) {
      const normalized = normalizeActivityItem(item)
      if (normalized !== undefined) items.push(normalized)
    }
    const nextBeforeSeq = numberOrUndefined(raw.nextBeforeSeq)
    return { items, ...(nextBeforeSeq === undefined ? {} : { nextBeforeSeq }) }
  }

  async createComment(input: MatterCreateCommentInput): Promise<MatterCommentView> {
    const raw = await this.callTool<Record<string, unknown>>('matter_comment', {
      action: 'create',
      entityKind: 'issue',
      entityId: input.issueId,
      text: input.md,
      requestId: input.requestId,
    })
    if (!isRecord(raw)) throw new MatterClientError('matter/invalid', 'Matter returned a malformed comment')
    const commentRaw = isRecord(raw.comment) ? raw.comment : raw
    return normalizeComment(commentRaw)
  }

  async listComments(input: { readonly issueId: string }): Promise<readonly MatterCommentView[]> {
    const raw = await this.callTool<unknown>('matter_comment', {
      action: 'list',
      entityKind: 'issue',
      entityId: input.issueId,
    })
    if (!Array.isArray(raw)) throw new MatterClientError('matter/invalid', 'Matter returned malformed comments')
    const comments: MatterCommentView[] = []
    for (const item of raw) {
      if (!isRecord(item)) continue
      comments.push(normalizeComment(item))
    }
    return comments
  }

  async pollEvents(input: { readonly since: number; readonly limit?: number }): Promise<MatterPollResult> {
    const raw = await this.callTool<Record<string, unknown>>('matter_watch', {
      action: 'poll',
      since: input.since,
      ...(input.limit === undefined && this.pollLimit === undefined ? {} : { limit: input.limit ?? this.pollLimit }),
    })
    if (!isRecord(raw)) throw new MatterClientError('matter/invalid', 'Matter returned a malformed poll page')
    const reset = raw.reset === true
    const frames: MatterEventFrame[] = []
    if (!reset && Array.isArray(raw.events)) {
      for (const item of raw.events) {
        if (!isRecord(item)) continue
        const frame = normalizeEvent(item)
        if (frame !== undefined) frames.push(frame)
      }
    }
    const next = numberOrUndefined(raw.next)
    const last = frames.at(-1)
    return {
      frames,
      next: reset ? 0 : next ?? last?.seq ?? input.since,
      reset,
    }
  }

  async *followEvents(input: MatterFollowInput): AsyncIterable<MatterEventFrame> {
    const token = await this.token()
    const separator = this.eventsPath.includes('?') ? '&' : '?'
    const url = `${this.baseUrl}${this.eventsPath.startsWith('/') ? this.eventsPath : `/${this.eventsPath}`}${separator}since=${String(Math.max(0, Math.floor(input.since)))}`
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'text/event-stream',
          'cache-control': 'no-cache',
        },
        signal: input.signal,
      })
    } catch (error) {
      if (input.signal.aborted) return
      const nameOf = error instanceof Error ? error.name : ''
      throw new MatterClientError('matter/unavailable', 'Matter event stream connection failed', {
        retryable: true,
        causeCode: nameOf === 'AbortError' || nameOf === 'TimeoutError' ? 'timeout' : 'network',
        cause: error,
      })
    }
    if (!response.ok) {
      try { await response.body?.cancel() } catch { /* response is already unusable */ }
      throw mapHttpStatus(response.status)
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
    if (!contentType.includes('text/event-stream')) {
      try { await response.body?.cancel() } catch { /* response is already unusable */ }
      throw new MatterClientError('matter/unsupported', 'Matter events endpoint is not an SSE stream', {
        retryable: false,
        status: response.status,
        causeCode: 'sse-unsupported',
      })
    }
    input.onOpen?.()
    const body = response.body
    if (body === null) {
      throw new MatterClientError('matter/unavailable', 'Matter event stream had no body', { retryable: true, causeCode: 'empty-stream' })
    }
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let pending = ''
    try {
      while (!input.signal.aborted) {
        const { done, value } = await reader.read()
        if (done) break
        pending += decoder.decode(value, { stream: true })
        pending = pending.replace(/\r\n/g, '\n')
        let boundary = pending.indexOf('\n\n')
        while (boundary >= 0) {
          const block = pending.slice(0, boundary)
          pending = pending.slice(boundary + 2)
          const parsed = parseMatterSseBlock(block)
          if (parsed !== undefined) {
            const frame = matterFrameFromSseBlock(parsed)
            if (frame !== undefined) yield frame
          }
          boundary = pending.indexOf('\n\n')
        }
      }
    } catch (error) {
      if (input.signal.aborted) return
      throw new MatterClientError('matter/unavailable', 'Matter event stream failed', {
        retryable: true,
        causeCode: 'stream-error',
        cause: error,
      })
    } finally {
      try { await reader.cancel() } catch { /* cancellation is best effort */ }
      try { reader.releaseLock() } catch { /* lock may already be released */ }
    }
  }
}
