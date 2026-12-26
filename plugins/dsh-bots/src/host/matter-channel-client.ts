/**
 * Matter Agent Channel client shared by MatterAdapter and OrcaAdapter
 * (matter-handoff mode).
 *
 * Dispatch, handoff status, cancel, linkIssue, and message reads use the
 * deployed Matter MCP endpoint (`POST /mcp`, `matter_channel` action). Channel
 * detail (`handoffs`, `usage`, `approvals`) reads the authenticated Channel
 * HTTP read model (`GET /api/v1/agent-channels/:channelId`). The PAT is
 * resolved per request and never logged, stored, or placed in a URL.
 */
import { MatterClientError, normalizeMatterBaseUrl } from './matter-client.ts'

/** Matter handoff status values from the Agent Channel domain. */
export type MatterChannelHandoffStatus =
  | 'queued'
  | 'leased'
  | 'retry_wait'
  | 'completed'
  | 'failed'
  | 'dead'
  | 'canceled'

/** One Matter Channel handoff projection. */
export interface MatterChannelHandoff {
  readonly id: string
  readonly workspaceId?: string
  readonly channelId: string
  readonly requestMessageId: string
  readonly rootRequestMessageId?: string
  readonly chainDepth?: number
  readonly requesterId?: string
  readonly assigneeId: string
  readonly status: MatterChannelHandoffStatus
  readonly attemptCount: number
  readonly maxAttempts: number
  readonly leaseVersion: number
  readonly leaseExpiresAt?: number
  readonly availableAt?: number
  readonly resultMessageId?: string
  readonly linkedIssueId?: string
  readonly linkedDocumentId?: string
  readonly errorCode?: string
  readonly errorMessage?: string
  readonly createdAt?: number
  readonly updatedAt?: number
  readonly terminalAt?: number
}

/** One Matter Channel message projection. */
export interface MatterChannelMessage {
  readonly id: string
  readonly channelId: string
  readonly seq: number
  readonly senderId?: string
  readonly kind: string
  readonly bodyMd: string
  readonly replyToMessageId?: string
  readonly requestMessageId?: string
  readonly createdAt?: number
}

/** One Matter Channel usage ledger row. */
export interface MatterChannelUsageRecord {
  readonly handoffId: string
  readonly attemptCount: number
  readonly tokenUnits?: number
  readonly toolCalls?: number
  readonly costMicros?: number
  readonly source?: string
  readonly recordedAt?: number
}

/** One runtime approval row kept in the Matter channel panel, never an Activity blocker. */
export interface MatterChannelApproval {
  readonly id: string
  readonly handoffId?: string
  readonly leaseVersion?: number
  readonly status: 'pending' | 'approved' | 'denied' | 'expired' | 'canceled' | string
  readonly createdAt?: number
  readonly expiresAt?: number
}

/** Channel detail used for usage/approval projections. */
export interface MatterChannelDetail {
  readonly channelId: string
  readonly handoffs: readonly MatterChannelHandoff[]
  readonly usage: readonly MatterChannelUsageRecord[]
  readonly approvals: readonly MatterChannelApproval[]
}

/** S5b view aliases used by MatterAdapter and OrcaAdapter imports. */
export type MatterHandoffStatus = MatterChannelHandoffStatus
export type MatterHandoffView = MatterChannelHandoff
export type MatterChannelMessageView = MatterChannelMessage
export type MatterChannelUsageView = MatterChannelUsageRecord
export type MatterChannelApprovalView = MatterChannelApproval
export type MatterChannelDetailView = MatterChannelDetail
export type MatterChannelHttpClientOptions = HttpMatterChannelClientOptions
export interface MatterRequestHandoffInput {
  readonly channelId: string
  readonly assigneeId: string
  readonly bodyMd: string
  readonly requestId: string
  readonly maxAttempts?: number
  readonly replyToMessageId?: string
}
export interface MatterRequestHandoffResult {
  readonly message?: MatterChannelMessage
  readonly handoff: MatterChannelHandoff
}
export interface MatterRetryHandoffInput {
  readonly handoffId: string
  readonly requestId: string
  readonly bodyMd?: string
}
export interface MatterCancelHandoffInput {
  readonly handoffId: string
  readonly requestId: string
}
export interface MatterReadMessagesInput {
  readonly channelId: string
  readonly since?: number
  readonly limit?: number
}
export interface MatterReadMessagesResult {
  readonly messages: readonly MatterChannelMessage[]
  readonly nextSeq: number
}

/** Outbound Agent Channel contract shared by HTTP client and fake tests. */
export interface MatterChannelClient {
  requestHandoff(input: {
    readonly channelId: string
    readonly assigneeId: string
    readonly bodyMd: string
    readonly requestId: string
    readonly maxAttempts?: number
    readonly replyToMessageId?: string
  }): Promise<{ readonly message?: MatterChannelMessage; readonly handoff: MatterChannelHandoff }>
  getHandoff(handoffId: string): Promise<MatterChannelHandoff>
  linkIssue(handoffId: string, issueId: string): Promise<MatterChannelHandoff>
  cancelHandoff(input: { readonly handoffId: string; readonly requestId: string }): Promise<MatterChannelHandoff>
  retryHandoff(input: {
    readonly handoffId: string
    readonly requestId: string
    readonly bodyMd?: string
  }): Promise<{ readonly message?: MatterChannelMessage; readonly handoff: MatterChannelHandoff }>
  readMessages(input: {
    readonly channelId: string
    readonly since?: number
    readonly limit?: number
  }): Promise<{ readonly messages: readonly MatterChannelMessage[]; readonly nextSeq: number }>
  postMessage(input: {
    readonly channelId: string
    readonly bodyMd: string
    readonly requestId: string
    readonly replyToMessageId?: string
  }): Promise<MatterChannelMessage>
  getChannelDetail(channelId: string): Promise<MatterChannelDetail>
}

/** Constructor options for the HTTP Matter Channel client. */
export interface HttpMatterChannelClientOptions {
  readonly baseUrl: string
  readonly token: string | (() => Promise<string | undefined> | string | undefined)
  readonly fetch?: typeof globalThis.fetch
  readonly requestTimeoutMs?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function normalizeHandoff(raw: unknown): MatterChannelHandoff {
  if (!isRecord(raw)) throw new MatterClientError('matter/invalid', 'Matter returned a malformed handoff projection')
  const id = stringOrUndefined(raw.id)
  const channelId = stringOrUndefined(raw.channelId)
  const requestMessageId = stringOrUndefined(raw.requestMessageId)
  const assigneeId = stringOrUndefined(raw.assigneeId)
  const status = stringOrUndefined(raw.status)
  const attemptCount = numberOrUndefined(raw.attemptCount)
  const leaseVersion = numberOrUndefined(raw.leaseVersion)
  const maxAttempts = numberOrUndefined(raw.maxAttempts)
  const allowed = ['queued', 'leased', 'retry_wait', 'completed', 'failed', 'dead', 'canceled']
  if (id === undefined || channelId === undefined || requestMessageId === undefined
    || assigneeId === undefined || status === undefined || !allowed.includes(status)
    || attemptCount === undefined || leaseVersion === undefined) {
    throw new MatterClientError('matter/invalid', 'Matter returned a malformed handoff projection')
  }
  const leaseExpiresAt = numberOrUndefined(raw.leaseExpiresAt)
  const availableAt = numberOrUndefined(raw.availableAt)
  const resultMessageId = stringOrUndefined(raw.resultMessageId)
  const linkedIssueId = stringOrUndefined(raw.linkedIssueId)
  const linkedDocumentId = stringOrUndefined(raw.linkedDocumentId)
  const errorCode = stringOrUndefined(raw.errorCode)
  const errorMessage = stringOrUndefined(raw.errorMessage)
  const workspaceId = stringOrUndefined(raw.workspaceId)
  const rootRequestMessageId = stringOrUndefined(raw.rootRequestMessageId)
  const chainDepth = numberOrUndefined(raw.chainDepth)
  const requesterId = stringOrUndefined(raw.requesterId)
  const createdAt = numberOrUndefined(raw.createdAt)
  const updatedAt = numberOrUndefined(raw.updatedAt)
  const terminalAt = numberOrUndefined(raw.terminalAt)
  return {
    id,
    ...(workspaceId === undefined ? {} : { workspaceId }),
    channelId,
    requestMessageId,
    ...(rootRequestMessageId === undefined ? {} : { rootRequestMessageId }),
    ...(chainDepth === undefined ? {} : { chainDepth }),
    ...(requesterId === undefined ? {} : { requesterId }),
    assigneeId,
    status: status as MatterChannelHandoffStatus,
    attemptCount,
    maxAttempts: maxAttempts ?? 1,
    leaseVersion,
    ...(leaseExpiresAt === undefined ? {} : { leaseExpiresAt }),
    ...(availableAt === undefined ? {} : { availableAt }),
    ...(resultMessageId === undefined ? {} : { resultMessageId }),
    ...(linkedIssueId === undefined ? {} : { linkedIssueId }),
    ...(linkedDocumentId === undefined ? {} : { linkedDocumentId }),
    ...(errorCode === undefined ? {} : { errorCode }),
    ...(errorMessage === undefined ? {} : { errorMessage }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(terminalAt === undefined ? {} : { terminalAt }),
  }
}

function normalizeMessage(raw: unknown): MatterChannelMessage {
  if (!isRecord(raw)) throw new MatterClientError('matter/invalid', 'Matter returned a malformed channel message')
  const id = stringOrUndefined(raw.id)
  const channelId = stringOrUndefined(raw.channelId)
  const seq = numberOrUndefined(raw.seq)
  const bodyMd = typeof raw.bodyMd === 'string' ? raw.bodyMd : ''
  const kind = stringOrUndefined(raw.kind)
  if (id === undefined || channelId === undefined || seq === undefined || kind === undefined) {
    throw new MatterClientError('matter/invalid', 'Matter returned a malformed channel message')
  }
  const senderId = stringOrUndefined(raw.senderId)
  const replyToMessageId = stringOrUndefined(raw.replyToMessageId)
  const requestMessageId = stringOrUndefined(raw.requestMessageId)
  const createdAt = numberOrUndefined(raw.createdAt)
  return {
    id,
    channelId,
    seq,
    ...(senderId === undefined ? {} : { senderId }),
    kind,
    bodyMd,
    ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
    ...(requestMessageId === undefined ? {} : { requestMessageId }),
    ...(createdAt === undefined ? {} : { createdAt }),
  }
}

function normalizeUsage(raw: unknown): MatterChannelUsageRecord | undefined {
  if (!isRecord(raw)) return undefined
  const handoffId = stringOrUndefined(raw.handoffId)
  const attemptCount = numberOrUndefined(raw.attemptCount)
  if (handoffId === undefined || attemptCount === undefined) return undefined
  const tokenUnits = numberOrUndefined(raw.tokenUnits)
  const toolCalls = numberOrUndefined(raw.toolCalls)
  const costMicros = numberOrUndefined(raw.costMicros)
  const source = stringOrUndefined(raw.source)
  const recordedAt = numberOrUndefined(raw.recordedAt)
  return {
    handoffId,
    attemptCount,
    ...(tokenUnits === undefined ? {} : { tokenUnits }),
    ...(toolCalls === undefined ? {} : { toolCalls }),
    ...(costMicros === undefined ? {} : { costMicros }),
    ...(source === undefined ? {} : { source }),
    ...(recordedAt === undefined ? {} : { recordedAt }),
  }
}

function normalizeApproval(raw: unknown): MatterChannelApproval | undefined {
  if (!isRecord(raw)) return undefined
  const id = stringOrUndefined(raw.id)
  const status = stringOrUndefined(raw.status)
  if (id === undefined || status === undefined) return undefined
  const handoffId = stringOrUndefined(raw.handoffId)
  const leaseVersion = numberOrUndefined(raw.leaseVersion)
  const createdAt = numberOrUndefined(raw.createdAt)
  const expiresAt = numberOrUndefined(raw.expiresAt)
  return {
    id,
    status,
    ...(handoffId === undefined ? {} : { handoffId }),
    ...(leaseVersion === undefined ? {} : { leaseVersion }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  }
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
  if (lowered.includes('channel/lease-invalid') || lowered.includes('handoff/invalid-state') || lowered.includes('channel/conflict')) {
    return new MatterClientError('matter/conflict', 'Matter handoff state does not allow this operation', {
      retryable: false,
      causeCode: trimmed.slice(0, 100),
    })
  }
  if (lowered.includes('channel/forbidden') || lowered.includes('forbidden:') || lowered.includes('permission denied') || lowered.includes('may not call')) {
    return new MatterClientError('matter/forbidden', 'Matter denied this operation', { retryable: false, causeCode: 'matter/forbidden' })
  }
  if (lowered.includes('unauthorized') || lowered.includes('token scope')) {
    return new MatterClientError('matter/unauthorized', 'Matter rejected the Bot credential', { retryable: false, causeCode: 'matter/unauthorized' })
  }
  if (lowered.includes('handoff/not-found') || lowered.includes('channel/not-found') || lowered.includes('not found') || lowered.includes('no handoff')) {
    return new MatterClientError('matter/not-found', 'Matter entity was not found', { retryable: false, causeCode: 'matter/not-found' })
  }
  if (lowered.includes('channel/paused') || lowered.includes('channel/rate-limited') || lowered.includes('channel/budget-exhausted') || lowered.includes('channel/depth-exceeded')) {
    return new MatterClientError('matter/invalid', 'Matter channel rejected the request', {
      retryable: false,
      causeCode: trimmed.slice(0, 100),
    })
  }
  if (lowered.includes('needs ') || lowered.includes('unknown action') || lowered.includes('invalid') || lowered.includes('channel/invalid-request')) {
    return new MatterClientError('matter/invalid', 'Matter rejected the arguments', { retryable: false, causeCode: trimmed.slice(0, 100) })
  }
  return new MatterClientError('matter/tool', 'Matter tool call failed', { retryable: false, causeCode: 'matter/tool' })
}

/** HTTP MCP + Channel read-model implementation of the Agent Channel client. */
export class HttpMatterChannelClient implements MatterChannelClient {
  private readonly baseUrl: string
  private readonly fetchImpl: typeof globalThis.fetch
  private readonly requestTimeoutMs: number
  private mcpId = 0

  /**
   * @param options - base URL, credential provider, optional fetch override.
   */
  constructor(private readonly options: HttpMatterChannelClientOptions) {
    this.baseUrl = normalizeMatterBaseUrl(options.baseUrl)
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000
  }

  private async token(): Promise<string> {
    let raw: string | undefined
    if (typeof this.options.token === 'string') raw = this.options.token
    else raw = await this.options.token()
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (trimmed.length === 0) {
      throw new MatterClientError('matter/not-ready', 'Matter Bot credential is not available', { retryable: false })
    }
    return trimmed
  }

  private async callTool<T>(name: string, args: Readonly<Record<string, unknown>>): Promise<T> {
    const token = await this.token()
    this.mcpId += 1
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: this.mcpId,
      method: 'tools/call',
      params: { name, arguments: args },
    })
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}/mcp`, {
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
    if (!response.ok) throw mapHttpStatus(response.status)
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
    const content = Array.isArray(result.content) ? result.content : []
    const text = content
      .filter(isRecord)
      .map(item => (typeof item.text === 'string' ? item.text : ''))
      .filter(value => value.length > 0)
      .join('\n')
    if (result.isError === true) throw classifyToolError(text)
    if (text.length === 0) return undefined as T
    try {
      return JSON.parse(text) as T
    } catch {
      return text as unknown as T
    }
  }

  async requestHandoff(input: {
    readonly channelId: string
    readonly assigneeId: string
    readonly bodyMd: string
    readonly requestId: string
    readonly maxAttempts?: number
    readonly replyToMessageId?: string
  }): Promise<{ readonly message?: MatterChannelMessage; readonly handoff: MatterChannelHandoff }> {
    const raw = await this.callTool<Record<string, unknown>>('matter_channel', {
      action: 'request',
      requestId: input.requestId,
      channelId: input.channelId,
      assigneeId: input.assigneeId,
      bodyMd: input.bodyMd,
      ...(input.maxAttempts === undefined ? {} : { maxAttempts: input.maxAttempts }),
      ...(input.replyToMessageId === undefined ? {} : { replyToMessageId: input.replyToMessageId }),
    })
    if (!isRecord(raw)) throw new MatterClientError('matter/invalid', 'Matter returned a malformed handoff result')
    const handoff = normalizeHandoff(raw.handoff ?? raw)
    const message = isRecord(raw.message) ? normalizeMessage(raw.message) : undefined
    return { ...(message === undefined ? {} : { message }), handoff }
  }

  async getHandoff(handoffId: string): Promise<MatterChannelHandoff> {
    const raw = await this.callTool<Record<string, unknown>>('matter_channel', {
      action: 'getHandoff',
      handoffId,
    })
    return normalizeHandoff(raw)
  }

  async linkIssue(handoffId: string, issueId: string): Promise<MatterChannelHandoff> {
    const raw = await this.callTool<Record<string, unknown>>('matter_channel', {
      action: 'linkIssue',
      handoffId,
      issueId,
    })
    return normalizeHandoff(raw)
  }

  async cancelHandoff(input: { readonly handoffId: string; readonly requestId: string }): Promise<MatterChannelHandoff> {
    const raw = await this.callTool<Record<string, unknown>>('matter_channel', {
      action: 'cancel',
      handoffId: input.handoffId,
      requestId: input.requestId,
    })
    return normalizeHandoff(raw)
  }

  async retryHandoff(input: {
    readonly handoffId: string
    readonly requestId: string
    readonly bodyMd?: string
  }): Promise<{ readonly message?: MatterChannelMessage; readonly handoff: MatterChannelHandoff }> {
    const raw = await this.callTool<Record<string, unknown>>('matter_channel', {
      action: 'retry',
      handoffId: input.handoffId,
      requestId: input.requestId,
      ...(input.bodyMd === undefined ? {} : { bodyMd: input.bodyMd }),
    })
    if (!isRecord(raw)) throw new MatterClientError('matter/invalid', 'Matter returned a malformed handoff retry result')
    const handoff = normalizeHandoff(raw.handoff ?? raw)
    const message = isRecord(raw.message) ? normalizeMessage(raw.message) : undefined
    return { ...(message === undefined ? {} : { message }), handoff }
  }

  async readMessages(input: {
    readonly channelId: string
    readonly since?: number
    readonly limit?: number
  }): Promise<{ readonly messages: readonly MatterChannelMessage[]; readonly nextSeq: number }> {
    const raw = await this.callTool<Record<string, unknown>>('matter_channel', {
      action: 'read',
      channelId: input.channelId,
      ...(input.since === undefined ? {} : { since: input.since }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    })
    if (!isRecord(raw)) throw new MatterClientError('matter/invalid', 'Matter returned a malformed message page')
    const rawMessages = Array.isArray(raw.messages) ? raw.messages : []
    const messages = rawMessages.map(normalizeMessage)
    const nextSeq = numberOrUndefined(raw.nextSeq) ?? messages.at(-1)?.seq ?? input.since ?? 0
    return { messages, nextSeq }
  }

  async postMessage(input: {
    readonly channelId: string
    readonly bodyMd: string
    readonly requestId: string
    readonly replyToMessageId?: string
  }): Promise<MatterChannelMessage> {
    const raw = await this.callTool<Record<string, unknown>>('matter_channel', {
      action: 'post',
      channelId: input.channelId,
      bodyMd: input.bodyMd,
      requestId: input.requestId,
      ...(input.replyToMessageId === undefined ? {} : { replyToMessageId: input.replyToMessageId }),
    })
    return normalizeMessage(raw)
  }

  async getChannelDetail(channelId: string): Promise<MatterChannelDetail> {
    const token = await this.token()
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}/api/v1/agent-channels/${encodeURIComponent(channelId)}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      })
    } catch (error) {
      const nameOf = error instanceof Error ? error.name : ''
      const causeCode = nameOf === 'TimeoutError' || nameOf === 'AbortError' ? 'timeout' : 'network'
      throw new MatterClientError('matter/unavailable', 'Matter channel read failed', { retryable: true, causeCode, cause: error })
    }
    let payload: unknown
    try {
      payload = await response.json() as unknown
    } catch {
      if (!response.ok) throw mapHttpStatus(response.status)
      throw new MatterClientError('matter/unavailable', 'Matter returned a non-JSON channel response', { retryable: true, status: response.status, causeCode: 'bad-response' })
    }
    if (!response.ok) throw mapHttpStatus(response.status)
    if (isRecord(payload) && payload.ok === false) {
      const error = isRecord(payload.error) ? payload.error : {}
      const code = typeof error.code === 'string' ? error.code : 'CHANNEL_ERROR'
      if (code.includes('forbidden')) throw new MatterClientError('matter/forbidden', 'Matter denied channel read', { retryable: false, causeCode: code })
      if (code.includes('not-found')) throw new MatterClientError('matter/not-found', 'Matter channel was not found', { retryable: false, causeCode: code })
      throw new MatterClientError('matter/invalid', 'Matter channel read failed', { retryable: false, causeCode: code })
    }
    const result = isRecord(payload) && isRecord(payload.result) ? payload.result : undefined
    if (result === undefined) throw new MatterClientError('matter/invalid', 'Matter returned a malformed channel detail')
    const rawHandoffs = Array.isArray(result.handoffs) ? result.handoffs : []
    const handoffs: MatterChannelHandoff[] = []
    for (const item of rawHandoffs) {
      try {
        handoffs.push(normalizeHandoff(item))
      } catch {
        // Malformed unrelated rows do not block reading usage for this handoff.
      }
    }
    const usage = (Array.isArray(result.usage) ? result.usage : [])
      .map(normalizeUsage)
      .filter((item): item is MatterChannelUsageRecord => item !== undefined)
    const approvals = (Array.isArray(result.approvals) ? result.approvals : [])
      .map(normalizeApproval)
      .filter((item): item is MatterChannelApproval => item !== undefined)
    return { channelId, handoffs, usage, approvals }
  }
}
