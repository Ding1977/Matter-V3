import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

export const FAKE_MATTER_CHANNEL_TOKEN = 'fake-matter-channel-pat-DO-NOT-LEAK'

export interface FakeChannelHandoff {
  id: string
  channelId: string
  workspaceId: string
  requestMessageId: string
  rootRequestMessageId: string
  chainDepth: number
  requesterId: string
  assigneeId: string
  status: 'queued' | 'leased' | 'retry_wait' | 'completed' | 'failed' | 'dead' | 'canceled'
  attemptCount: number
  maxAttempts: number
  leaseVersion: number
  leaseExpiresAt?: number
  resultMessageId?: string
  linkedIssueId?: string
  linkedDocumentId?: string
  errorCode?: string
  errorMessage?: string
  createdAt: number
  updatedAt: number
  terminalAt?: number
}

export interface FakeChannelMessage {
  id: string
  channelId: string
  seq: number
  senderId: string
  kind: 'request' | 'result' | 'message' | 'reply'
  bodyMd: string
  replyToMessageId?: string
  requestMessageId?: string
  createdAt: number
}

export interface FakeChannelUsage {
  handoffId: string
  workspaceId: string
  channelId: string
  attemptCount: number
  rootRequestMessageId: string
  tokenUnits?: number
  toolCalls?: number
  costMicros?: number
  source?: string
  recordedAt: number
}

export interface FakeChannelApproval {
  id: string
  channelId: string
  handoffId: string
  leaseVersion: number
  clientRequestId: string
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'canceled'
  createdAt: number
  expiresAt: number
  toolTitle?: string
}

export interface FakeMcpChannelCall {
  readonly name: string
  readonly args: Record<string, unknown>
}

export interface FakeMatterChannelOptions {
  readonly token?: string
  readonly channelId?: string
  readonly assigneeId?: string
  readonly requesterId?: string
}

/**
 * Local HTTP fake for the deployed Matter MCP `matter_channel` tool plus the
 * authenticated Channel read model (`GET /api/v1/agent-channels/:channelId`).
 * Never contacts a real Matter deployment.
 */
export class FakeMatterChannelServer {
  readonly token: string
  readonly channelId: string
  readonly assigneeId: string
  readonly requesterId: string
  private readonly server: Server
  private readonly handoffs = new Map<string, FakeChannelHandoff>()
  private readonly handoffsByRequestMessage = new Map<string, string>()
  private readonly messages = new Map<string, FakeChannelMessage[]>()
  private readonly usage: FakeChannelUsage[] = []
  private readonly approvals: FakeChannelApproval[] = []
  private readonly requestIdempotency = new Map<string, { message: FakeChannelMessage; handoff: FakeChannelHandoff }>()
  private readonly retryIdempotency = new Map<string, { message: FakeChannelMessage; handoff: FakeChannelHandoff }>()
  private readonly postIdempotency = new Map<string, FakeChannelMessage>()
  private readonly cancelIdempotency = new Map<string, FakeChannelHandoff>()
  private sequence = { handoff: 0, message: 0, approval: 0 }
  private started = false
  baseUrl = ''
  readonly mcpCalls: FakeMcpChannelCall[] = []
  readonly detailReads: string[] = []

  constructor(options: FakeMatterChannelOptions = {}) {
    this.token = options.token ?? FAKE_MATTER_CHANNEL_TOKEN
    this.channelId = options.channelId ?? 'CHN-1'
    this.assigneeId = options.assigneeId ?? 'USR-worker'
    this.requesterId = options.requesterId ?? 'USR-requester'
    this.messages.set(this.channelId, [])
    this.server = createServer((req, res) => {
      void this.handle(req, res).catch((error: unknown) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: { code: 'fixture-error', message: error instanceof Error ? error.message : 'error' } }))
        } else {
          res.end()
        }
      })
    })
  }

  async start(): Promise<string> {
    if (this.started) return this.baseUrl
    this.started = true
    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', () => resolve())
    })
    const address = this.server.address()
    if (address === null || typeof address === 'string') throw new Error('fake Matter channel server did not bind')
    this.baseUrl = `http://127.0.0.1:${String(address.port)}`
    return this.baseUrl
  }

  async dispose(): Promise<void> {
    const server = this.server
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    })
    this.started = false
  }

  /** All handoffs known to the fake, in creation order. */
  handoffList(): readonly FakeChannelHandoff[] {
    return [...this.handoffs.values()]
  }

  handoff(id: string): FakeChannelHandoff | undefined {
    return this.handoffs.get(id)
  }

  latestHandoff(): FakeChannelHandoff | undefined {
    return [...this.handoffs.values()].at(-1)
  }

  usageList(): readonly FakeChannelUsage[] {
    return [...this.usage]
  }

  approvalList(): readonly FakeChannelApproval[] {
    return [...this.approvals]
  }

  messagesOf(channelId = this.channelId): readonly FakeChannelMessage[] {
    return [...(this.messages.get(channelId) ?? [])]
  }

  requestCalls(): readonly FakeMcpChannelCall[] {
    return this.mcpCalls.filter(call => call.args.action === 'request')
  }

  /** Mark one handoff leased (worker accepted it). */
  lease(handoffId: string): FakeChannelHandoff {
    const handoff = this.requireHandoff(handoffId)
    handoff.status = 'leased'
    handoff.attemptCount += 1
    handoff.leaseVersion += 1
    handoff.leaseExpiresAt = Date.now() + 60_000
    return handoff
  }

  /** Complete one handoff with a result message and optional Matter usage record. */
  complete(
    handoffId: string,
    bodyMd: string,
    usage?: { readonly tokenUnits?: number; readonly toolCalls?: number; readonly costMicros?: number; readonly source?: string },
  ): { readonly handoff: FakeChannelHandoff; readonly message: FakeChannelMessage } {
    const handoff = this.requireHandoff(handoffId)
    if (handoff.status === 'queued') this.lease(handoffId)
    const message = this.pushMessage({
      channelId: handoff.channelId,
      senderId: handoff.assigneeId,
      kind: 'result',
      bodyMd,
      replyToMessageId: handoff.requestMessageId,
      requestMessageId: handoff.rootRequestMessageId,
    })
    handoff.status = 'completed'
    handoff.resultMessageId = message.id
    handoff.errorCode = undefined
    handoff.errorMessage = undefined
    handoff.updatedAt = Date.now()
    handoff.terminalAt = handoff.updatedAt
    if (usage !== undefined) {
      this.usage.push({
        handoffId: handoff.id,
        workspaceId: handoff.workspaceId,
        channelId: handoff.channelId,
        attemptCount: handoff.attemptCount,
        rootRequestMessageId: handoff.rootRequestMessageId,
        ...usage,
        recordedAt: Date.now(),
      })
    }
    return { handoff, message }
  }

  /** Fail one handoff with a non-retryable `failed` or exhausted `dead` state. */
  fail(handoffId: string, errorCode: string, errorMessage: string, terminal: 'failed' | 'dead' = 'failed'): FakeChannelHandoff {
    const handoff = this.requireHandoff(handoffId)
    handoff.status = terminal
    handoff.errorCode = errorCode
    handoff.errorMessage = errorMessage
    handoff.updatedAt = Date.now()
    handoff.terminalAt = handoff.updatedAt
    return handoff
  }

  /** Add a runtime `APR-n` approval row (must stay out of Activity blockers). */
  addApproval(handoffId: string, leaseVersion?: number): FakeChannelApproval {
    const handoff = this.requireHandoff(handoffId)
    this.sequence.approval += 1
    const approval: FakeChannelApproval = {
      id: `APR-${String(this.sequence.approval)}`,
      channelId: handoff.channelId,
      handoffId: handoff.id,
      leaseVersion: leaseVersion ?? Math.max(1, handoff.leaseVersion),
      clientRequestId: `acp-${String(this.sequence.approval)}`,
      status: 'pending',
      createdAt: Date.now(),
      expiresAt: Date.now() + 120_000,
      toolTitle: 'bash',
    }
    this.approvals.push(approval)
    return approval
  }

  /** Simulate a redelivered/duplicate result message for idempotency checks. */
  duplicateResultMessage(handoffId: string, bodyMd: string): FakeChannelMessage {
    const handoff = this.requireHandoff(handoffId)
    return this.pushMessage({
      channelId: handoff.channelId,
      senderId: handoff.assigneeId,
      kind: 'result',
      bodyMd,
      replyToMessageId: handoff.requestMessageId,
      requestMessageId: handoff.rootRequestMessageId,
    })
  }

  private requireHandoff(id: string): FakeChannelHandoff {
    const handoff = this.handoffs.get(id)
    if (handoff === undefined) throw new Error(`fixture missing handoff ${id}`)
    return handoff
  }

  private pushMessage(input: Omit<FakeChannelMessage, 'id' | 'seq' | 'createdAt'>): FakeChannelMessage {
    this.sequence.message += 1
    const list = this.messages.get(input.channelId) ?? []
    const message: FakeChannelMessage = {
      id: `MSG-${String(this.sequence.message)}`,
      seq: list.length + 1,
      createdAt: Date.now(),
      ...input,
    }
    list.push(message)
    this.messages.set(input.channelId, list)
    return message
  }

  private createHandoff(input: { channelId: string; assigneeId: string; bodyMd: string; maxAttempts?: number }): { message: FakeChannelMessage; handoff: FakeChannelHandoff } {
    this.sequence.handoff += 1
    const message = this.pushMessage({
      channelId: input.channelId,
      senderId: this.requesterId,
      kind: 'request',
      bodyMd: input.bodyMd,
    })
    const handoff: FakeChannelHandoff = {
      id: `DSP-${String(this.sequence.handoff)}`,
      channelId: input.channelId,
      workspaceId: 'workspace-default',
      requestMessageId: message.id,
      rootRequestMessageId: message.id,
      chainDepth: 1,
      requesterId: this.requesterId,
      assigneeId: input.assigneeId,
      status: 'queued',
      attemptCount: 0,
      maxAttempts: input.maxAttempts ?? 3,
      leaseVersion: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    message.requestMessageId = message.id
    this.handoffs.set(handoff.id, handoff)
    this.handoffsByRequestMessage.set(message.id, handoff.id)
    return { message, handoff }
  }

  private async readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  private send(res: ServerResponse, status: number, payload: unknown): void {
    const text = JSON.stringify(payload)
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) })
    res.end(text)
  }

  private sendToolResult(res: ServerResponse, id: unknown, value: unknown, isError = false): void {
    this.send(res, 200, {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
        ...(isError ? { isError: true } : {}),
      },
    })
  }

  private handleChannelAction(id: unknown, res: ServerResponse, args: Record<string, unknown>): void {
    const action = typeof args.action === 'string' ? args.action : ''
    const text = (key: string): string => typeof args[key] === 'string' ? args[key] as string : ''
    if (action === 'request') {
      const requestId = text('requestId')
      const cached = this.requestIdempotency.get(requestId)
      if (cached !== undefined) {
        this.sendToolResult(res, id, cached)
        return
      }
      const channelId = text('channelId')
      const assigneeId = text('assigneeId')
      if (channelId !== this.channelId || assigneeId !== this.assigneeId) {
        this.sendToolResult(res, id, 'channel/invalid-request: unknown channel or assignee', true)
        return
      }
      const created = this.createHandoff({
        channelId,
        assigneeId,
        bodyMd: text('bodyMd'),
        ...(typeof args.maxAttempts === 'number' ? { maxAttempts: args.maxAttempts } : {}),
      })
      this.requestIdempotency.set(requestId, created)
      this.sendToolResult(res, id, created)
      return
    }
    if (action === 'getHandoff') {
      const handoff = this.handoffs.get(text('handoffId'))
      if (handoff === undefined) {
        this.sendToolResult(res, id, `handoff/not-found: no handoff ${text('handoffId')}`, true)
        return
      }
      this.sendToolResult(res, id, handoff)
      return
    }
    if (action === 'linkIssue') {
      const handoff = this.handoffs.get(text('handoffId'))
      if (handoff === undefined) {
        this.sendToolResult(res, id, `handoff/not-found: no handoff ${text('handoffId')}`, true)
        return
      }
      const issueId = text('issueId')
      if (!/^ISS-\d+$/.test(issueId)) {
        this.sendToolResult(res, id, 'channel/invalid-request: invalid issueId', true)
        return
      }
      handoff.linkedIssueId = issueId
      handoff.updatedAt = Date.now()
      this.sendToolResult(res, id, handoff)
      return
    }
    if (action === 'cancel') {
      const requestId = text('requestId')
      const cached = this.cancelIdempotency.get(requestId)
      if (cached !== undefined) {
        this.sendToolResult(res, id, cached)
        return
      }
      const handoff = this.handoffs.get(text('handoffId'))
      if (handoff === undefined) {
        this.sendToolResult(res, id, `handoff/not-found: no handoff ${text('handoffId')}`, true)
        return
      }
      if (handoff.status === 'completed' || handoff.status === 'failed' || handoff.status === 'dead' || handoff.status === 'canceled') {
        this.sendToolResult(res, id, `handoff/invalid-state: handoff ${handoff.id} is ${handoff.status}`, true)
        return
      }
      handoff.status = 'canceled'
      handoff.updatedAt = Date.now()
      handoff.terminalAt = handoff.updatedAt
      this.cancelIdempotency.set(requestId, handoff)
      this.sendToolResult(res, id, handoff)
      return
    }
    if (action === 'retry') {
      const requestId = text('requestId')
      const cached = this.retryIdempotency.get(requestId)
      if (cached !== undefined) {
        this.sendToolResult(res, id, cached)
        return
      }
      const old = this.handoffs.get(text('handoffId'))
      if (old === undefined) {
        this.sendToolResult(res, id, `handoff/not-found: no handoff ${text('handoffId')}`, true)
        return
      }
      if (old.status !== 'failed' && old.status !== 'dead') {
        this.sendToolResult(res, id, `handoff/invalid-state: handoff ${old.id} is ${old.status}`, true)
        return
      }
      const created = this.createHandoff({
        channelId: old.channelId,
        assigneeId: old.assigneeId,
        bodyMd: typeof args.bodyMd === 'string' && args.bodyMd.length > 0 ? args.bodyMd : this.messages.get(old.channelId)?.find(m => m.id === old.requestMessageId)?.bodyMd ?? '',
      })
      this.retryIdempotency.set(requestId, created)
      this.sendToolResult(res, id, created)
      return
    }
    if (action === 'read') {
      const channelId = text('channelId')
      if (channelId !== this.channelId) {
        this.sendToolResult(res, id, `channel/not-found: no channel ${channelId}`, true)
        return
      }
      const since = typeof args.since === 'number' ? args.since : 0
      const limitRaw = typeof args.limit === 'number' ? args.limit : 50
      const limit = Math.min(100, Math.max(1, Math.floor(limitRaw)))
      const list = (this.messages.get(channelId) ?? []).filter(message => message.seq > since).slice(0, limit)
      this.sendToolResult(res, id, {
        messages: list,
        nextSeq: list.at(-1)?.seq ?? since,
        cursor: { channelId, memberId: this.requesterId, lastReadSeq: list.at(-1)?.seq ?? since, lastAckedSeq: 0, updatedAt: Date.now() },
      })
      return
    }
    if (action === 'post') {
      const channelId = text('channelId')
      if (channelId !== this.channelId) {
        this.sendToolResult(res, id, `channel/not-found: no channel ${channelId}`, true)
        return
      }
      const requestId = text('requestId')
      if (requestId.length === 0) {
        this.sendToolResult(res, id, 'channel/invalid-request: requestId is required', true)
        return
      }
      const key = `${channelId}:${requestId}`
      const cached = this.postIdempotency.get(key)
      if (cached !== undefined) {
        this.sendToolResult(res, id, cached)
        return
      }
      const replyToMessageId = typeof args.replyToMessageId === 'string' && args.replyToMessageId.length > 0 ? args.replyToMessageId : undefined
      const message = this.pushMessage({
        channelId,
        senderId: this.requesterId,
        kind: replyToMessageId === undefined ? 'message' : 'reply',
        bodyMd: text('bodyMd'),
        ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
      })
      this.postIdempotency.set(key, message)
      this.sendToolResult(res, id, message)
      return
    }
    this.sendToolResult(res, id, `channel/invalid-request: unknown action ${action}`, true)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://matter.invalid')
    const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
    const bearer = /^Bearer\s+(.+)$/i.exec(auth.trim())?.[1]?.trim()
    if (bearer !== this.token) {
      this.send(res, 401, { error: { code: -32001, message: 'Unauthorized' } })
      return
    }
    if (req.method === 'POST' && url.pathname === '/mcp') {
      const raw = await this.readBody(req)
      let body: Record<string, unknown>
      try {
        body = JSON.parse(raw) as Record<string, unknown>
      } catch {
        this.send(res, 400, { error: { code: -32700, message: 'Invalid JSON' } })
        return
      }
      const id = body.id ?? null
      const params = body.params as { name?: unknown; arguments?: unknown } | undefined
      const name = typeof params?.name === 'string' ? params.name : ''
      const args = typeof params?.arguments === 'object' && params.arguments !== null ? params.arguments as Record<string, unknown> : {}
      this.mcpCalls.push({ name, args })
      if (name === 'matter_channel') {
        this.handleChannelAction(id, res, args)
        return
      }
      this.sendToolResult(res, id, `unknown tool: ${name}`, true)
      return
    }
    if (req.method === 'GET' && url.pathname === `/api/v1/agent-channels/${encodeURIComponent(this.channelId)}`) {
      this.detailReads.push(this.channelId)
      this.send(res, 200, {
        ok: true,
        result: {
          channel: { id: this.channelId, name: 'fixture channel' },
          participants: [],
          handoffs: this.handoffList(),
          usage: this.usage,
          approvals: this.approvals,
          workers: [],
          webhooks: [],
          webhookDeliveries: [],
          webhookAlerts: [],
          cursor: { channelId: this.channelId, memberId: this.requesterId, lastReadSeq: 0, lastAckedSeq: 0, updatedAt: Date.now() },
        },
      })
      return
    }
    this.send(res, 404, { ok: false, error: { code: 'HTTP_NOT_FOUND', message: 'not found' } })
  }
}
