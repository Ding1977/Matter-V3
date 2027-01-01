import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { BotsStore } from '../src/host/store.ts'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { dshBotsDomain, type DshBotsDomain } from '../src/host/domain.ts'
import { BotMatter } from '../src/host/matter.ts'
import type { MatterEventTimers } from '../src/host/matter-events.ts'
import { BotsMetrics } from '../src/host/metrics.ts'
import { SerialQueue } from '../src/host/queue.ts'
import { TaskProjection } from '../src/host/task-projection.ts'
import type { BotToolDefinition } from '../src/host/tool-types.ts'
import { BotWake } from '../src/host/wake.ts'
import { createStorageHarness, provide, type StorageHarness } from './support.ts'

export const FAKE_MATTER_TOKEN = 'fake-bot-pat-secret-DO-NOT-LEAK'

interface FakeIssue {
  id: string
  title: string
  status: string
  issueType: string
  rev: number
  contentRev: number
  md?: string
  noDeliverableReason?: string
  links: { documentId: string; role: string; createdBy?: string; createdAt?: number }[]
  assignees: string[]
  createdAt: number
  updatedAt: number
  deleted: boolean
}

interface FakeComment {
  id: string
  workspaceId: string
  entityKind: string
  entityId: string
  parentId?: string
  authorId: string
  md: string
  createdAt: number
  updatedAt: number
}

interface FakeEvent {
  seq: number
  type: string
  entityKind: string
  entityId: string
  rev?: number
  actorId?: string
  at: number
  fields?: Record<string, { from?: unknown; to: unknown }>
}

export interface FakeMatterOptions {
  readonly token?: string
  /** Extra bearer tokens accepted alongside `token` (e.g. owner vs Bot PAT). */
  readonly additionalTokens?: readonly string[]
  readonly sseStatus?: number
  readonly eventsContentType?: string
  readonly pollMode?: 'supported' | 'unsupported' | 'fail'
  readonly linkDocumentSupported?: boolean
}

export interface FakeMcpCall {
  readonly name: string
  readonly args: Record<string, unknown>
}

export interface FakeChannelMessage {
  id: string
  channelId: string
  seq: number
  senderId: string
  kind: 'message' | 'request' | 'reply' | 'result'
  bodyMd: string
  createdAt: number
  replyToMessageId?: string
  requestMessageId?: string
}

export interface FakeChannelHandoff {
  id: string
  channelId: string
  requestMessageId: string
  rootRequestMessageId?: string
  chainDepth?: number
  requesterId: string
  assigneeId: string
  status: 'queued' | 'leased' | 'retry_wait' | 'completed' | 'failed' | 'dead' | 'canceled'
  attemptCount: number
  maxAttempts: number
  leaseVersion: number
  leaseExpiresAt?: number
  availableAt?: number
  resultMessageId?: string
  linkedIssueId?: string
  linkedDocumentId?: string
  errorCode?: string
  errorMessage?: string
  createdAt: number
  updatedAt: number
  terminalAt?: number
}

export interface FakeChannelUsage {
  handoffId: string
  channelId?: string
  attemptCount: number
  tokenUnits?: number
  toolCalls?: number
  costMicros?: number
  source?: string
  recordedAt?: number
}

export interface FakeChannelApproval {
  id: string
  channelId?: string
  handoffId: string
  leaseVersion: number
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'canceled'
  createdAt?: number
  expiresAt?: number
}

/** Local HTTP fake implementing the deployed Matter MCP, SSE, and poll contracts. */
export class FakeMatterServer {
  readonly token: string
  private readonly server: Server
  private readonly options: FakeMatterOptions
  private issues = new Map<string, FakeIssue>()
  private comments = new Map<string, FakeComment[]>()
  private events: FakeEvent[] = []
  private seq = 0
  private idSeq = 0
  private commentSeq = 0
  private issueCreateRequests = new Map<string, string>()
  private commentCreateRequests = new Map<string, string>()
  private channelIds = new Set<string>()
  private channelMessageRows: FakeChannelMessage[] = []
  private channelHandoffMap = new Map<string, FakeChannelHandoff>()
  private channelUsageRows: FakeChannelUsage[] = []
  private channelApprovals: FakeChannelApproval[] = []
  private channelRequestIdempotency = new Map<string, { message: FakeChannelMessage; handoff: FakeChannelHandoff }>()
  private channelRetryIdempotency = new Map<string, { message: FakeChannelMessage; handoff: FakeChannelHandoff }>()
  private channelPostIdempotency = new Map<string, FakeChannelMessage>()
  private channelMsgSeq = 0
  private channelHandoffSeq = 0
  private channelApprovalSeq = 0
  private sseClients = new Set<ServerResponse>()
  readonly issueAssignees: Array<{ issueId: string; memberIds: readonly string[] }> = []
  readonly timelineRows: Array<{ uid: string; issueId: string; row?: Record<string, unknown>; item: Record<string, unknown>; payload: Record<string, unknown> }> = []
  readonly answerAskRequests: Array<{ requestId: string; issueId: string; askId: string; choices?: readonly string[]; text?: string }> = []
  readonly failNextApi = new Set<string>()
  private activitySeq = 0
  private answerSeq = 0
  private readonly answerRequests = new Map<string, Record<string, unknown>>()
  private started = false
  baseUrl = ''
  readonly mcpCalls: FakeMcpCall[] = []
  readonly requests: { method: string; url: string; authorization?: string; cookie?: string }[] = []
  sseConnections = 0
  resetOnNextPoll = false
  eventFloor = 0
  private sseStatusOverride: number | undefined
  failNextSseConnections = 0
  private readonly mcpFailures: { tool?: string; action?: string; status: number; left: number }[] = []

  constructor(options: FakeMatterOptions = {}) {
    this.options = options
    this.token = options.token ?? FAKE_MATTER_TOKEN
    this.server = createServer((req, res) => {
      void this.handle(req, res).catch(() => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'internal' }))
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
    if (address === null || typeof address === 'string') throw new Error('fake Matter server did not bind')
    this.baseUrl = `http://127.0.0.1:${String(address.port)}`
    return this.baseUrl
  }

  async dispose(): Promise<void> {
    for (const res of this.sseClients) {
      try { res.destroy() } catch { /* already closed */ }
    }
    this.sseClients.clear()
    const server = this.server
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    })
    this.started = false
  }

  issue(issueId: string): FakeIssue | undefined {
    return this.issues.get(issueId)
  }

  issueIds(): readonly string[] {
    return [...this.issues.keys()]
  }

  issueList(): readonly FakeIssue[] {
    return [...this.issues.values()]
  }

  commentsFor(issueId: string): readonly FakeComment[] {
    return [...(this.comments.get(issueId) ?? [])]
  }

  eventsSoFar(): readonly FakeEvent[] {
    return [...this.events]
  }

  createCallsFor(tool: string): number {
    return this.mcpCalls.filter(call => call.name === tool && call.args.action === 'create').length
  }

  /** Ensure one fake Agent Channel exists. */
  ensureChannel(channelId = 'CHN-1'): void {
    this.channelIds.add(channelId)
  }

  /**
   * Emulate an inbound Matter Channel message from a human (or another member)
   * and broadcast its `channel/message` SSE event.
   */
  humanChannelMessage(channelId: string, bodyMd: string, senderId = 'USR-human', replyToMessageId?: string): FakeChannelMessage {
    if (!this.channelIds.has(channelId)) throw new Error(`channel/not-found: no channel ${channelId}`)
    const message = this.appendChannelMessage(channelId, senderId, replyToMessageId === undefined ? 'message' : 'reply', bodyMd, replyToMessageId)
    this.recordEvent('channel/message', 'message', message.id, {
      actorId: senderId,
      fields: {
        channelId: { to: channelId },
        messageId: { to: message.id },
        seq: { to: message.seq },
        kind: { to: message.kind },
        senderId: { to: senderId },
        ...(replyToMessageId === undefined ? {} : { replyToMessageId: { to: replyToMessageId } }),
      },
    })
    return message
  }

  /** Create one issue row directly for linkIssue/adopt tests. */
  seedIssue(issueId: string, title = 'Seed issue', status = 'todo'): void {
    const now = Date.now()
    this.issues.set(issueId, {
      id: issueId,
      title,
      status,
      issueType: 'task',
      rev: 1,
      contentRev: 1,
      links: [],
      assignees: [],
      createdAt: now,
      updatedAt: now,
      deleted: false,
    })
  }

  channelCallCount(action: string): number {
    return this.mcpCalls.filter(call => call.name === 'matter_channel' && call.args.action === action).length
  }

  channelHandoff(handoffId: string): FakeChannelHandoff | undefined {
    return this.channelHandoffMap.get(handoffId)
  }

  channelHandoffs(): readonly FakeChannelHandoff[] {
    return [...this.channelHandoffMap.values()]
  }

  channelMessages(channelId?: string): readonly FakeChannelMessage[] {
    return channelId === undefined ? [...this.channelMessageRows] : this.channelMessageRows.filter(message => message.channelId === channelId)
  }

  channelUsage(channelId?: string): readonly FakeChannelUsage[] {
    return channelId === undefined ? [...this.channelUsageRows] : this.channelUsageRows.filter(row => row.channelId === channelId)
  }

  channelApprovalsFor(handoffId: string): readonly FakeChannelApproval[] {
    return this.channelApprovals.filter(row => row.handoffId === handoffId)
  }

  /** Emulate a worker leasing a handoff (attempt + lease increment). */
  acceptHandoff(handoffId: string): FakeChannelHandoff {
    const handoff = this.requireChannelHandoff(handoffId)
    if (handoff.status !== 'queued') throw new Error(`handoff/invalid-state: ${handoff.id} is ${handoff.status}, not queued`)
    handoff.status = 'leased'
    handoff.attemptCount += 1
    handoff.leaseVersion += 1
    handoff.leaseExpiresAt = Date.now() + 60_000
    handoff.updatedAt = Date.now()
    return handoff
  }

  /** Emulate a worker completing a handoff with an optional usage ledger row and a result message. */
  completeHandoff(handoffId: string, bodyMd: string, usage?: { readonly tokenUnits?: number; readonly toolCalls?: number; readonly costMicros?: number }): { readonly handoff: FakeChannelHandoff; readonly message: FakeChannelMessage } {
    const handoff = this.requireChannelHandoff(handoffId)
    if (handoff.status === 'queued') this.acceptHandoff(handoffId)
    if (handoff.status !== 'leased') throw new Error(`handoff/invalid-state: ${handoff.id} is ${handoff.status}`)
    const now = Date.now()
    const message = this.appendChannelMessage(handoff.channelId, handoff.assigneeId, 'result', bodyMd, handoff.requestMessageId, handoff.rootRequestMessageId)
    handoff.status = 'completed'
    handoff.resultMessageId = message.id
    handoff.leaseExpiresAt = undefined
    handoff.updatedAt = now
    handoff.terminalAt = now
    if (usage !== undefined) {
      this.channelUsageRows.push({
        handoffId: handoff.id,
        channelId: handoff.channelId,
        attemptCount: handoff.attemptCount,
        ...(usage.tokenUnits === undefined ? {} : { tokenUnits: usage.tokenUnits }),
        ...(usage.toolCalls === undefined ? {} : { toolCalls: usage.toolCalls }),
        ...(usage.costMicros === undefined ? {} : { costMicros: usage.costMicros }),
        source: 'test',
        recordedAt: now,
      })
    }
    return { handoff, message }
  }

  /** Emulate a worker failing a handoff; retryable consumes attempts and yields retry_wait or dead. */
  failHandoff(handoffId: string, input: { readonly retryable: boolean; readonly errorCode: string; readonly errorMessage?: string }): FakeChannelHandoff {
    const handoff = this.requireChannelHandoff(handoffId)
    if (handoff.status === 'queued') this.acceptHandoff(handoffId)
    if (handoff.status !== 'leased') throw new Error(`handoff/invalid-state: ${handoff.id} is ${handoff.status}`)
    const now = Date.now()
    const retry = input.retryable && handoff.attemptCount < handoff.maxAttempts
    const exhausted = input.retryable && handoff.attemptCount >= handoff.maxAttempts
    handoff.status = retry ? 'retry_wait' : exhausted ? 'dead' : 'failed'
    handoff.availableAt = retry ? now + 10 : undefined
    handoff.leaseExpiresAt = undefined
    handoff.errorCode = input.errorCode
    handoff.errorMessage = input.errorMessage
    handoff.updatedAt = now
    handoff.terminalAt = retry ? undefined : now
    return handoff
  }

  /** Emulate a channel owner canceling a non-terminal handoff. */
  cancelHandoff(handoffId: string): FakeChannelHandoff {
    const handoff = this.requireChannelHandoff(handoffId)
    if (!['queued', 'leased', 'retry_wait'].includes(handoff.status)) throw new Error(`handoff/invalid-state: ${handoff.id} is already ${handoff.status}`)
    const now = Date.now()
    handoff.status = 'canceled'
    handoff.leaseExpiresAt = undefined
    handoff.availableAt = undefined
    handoff.updatedAt = now
    handoff.terminalAt = now
    return handoff
  }

  /** Attach one runtime approval row kept in the Matter channel panel. */
  addChannelApproval(handoffId: string, status: FakeChannelApproval['status'] = 'pending'): FakeChannelApproval {
    const handoff = this.requireChannelHandoff(handoffId)
    this.channelApprovalSeq += 1
    const approval: FakeChannelApproval = {
      id: `APR-${String(this.channelApprovalSeq)}`,
      channelId: handoff.channelId,
      handoffId: handoff.id,
      leaseVersion: handoff.leaseVersion,
      status,
      createdAt: Date.now(),
      expiresAt: Date.now() + 120_000,
    }
    this.channelApprovals.push(approval)
    return approval
  }

  private requireChannelHandoff(handoffId: string): FakeChannelHandoff {
    const handoff = this.channelHandoffMap.get(handoffId)
    if (handoff === undefined) throw new Error(`handoff/not-found: no handoff ${handoffId}`)
    return handoff
  }

  private appendChannelMessage(channelId: string, senderId: string, kind: FakeChannelMessage['kind'], bodyMd: string, replyToMessageId?: string, requestMessageId?: string): FakeChannelMessage {
    this.channelMsgSeq += 1
    const message: FakeChannelMessage = {
      id: `MSG-${String(this.channelMsgSeq)}`,
      channelId,
      seq: this.channelMsgSeq,
      senderId,
      kind,
      bodyMd,
      createdAt: Date.now(),
      ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
      ...(requestMessageId === undefined ? {} : { requestMessageId }),
    }
    this.channelMessageRows.push(message)
    return message
  }

  private createChannelRequest(channelId: string, assigneeId: string, bodyMd: string, maxAttempts?: number): { message: FakeChannelMessage; handoff: FakeChannelHandoff } {
    if (!this.channelIds.has(channelId)) throw new Error(`channel/not-found: no channel ${channelId}`)
    this.channelHandoffSeq += 1
    const now = Date.now()
    const handoffId = `DSP-${String(this.channelHandoffSeq)}`
    const message = this.appendChannelMessage(channelId, 'USR-bot', 'request', bodyMd)
    const handoff: FakeChannelHandoff = {
      id: handoffId,
      channelId,
      requestMessageId: message.id,
      rootRequestMessageId: message.id,
      chainDepth: 1,
      requesterId: 'USR-bot',
      assigneeId,
      status: 'queued',
      attemptCount: 0,
      maxAttempts: maxAttempts ?? 3,
      leaseVersion: 0,
      createdAt: now,
      updatedAt: now,
    }
    message.requestMessageId = message.id
    this.channelHandoffMap.set(handoffId, handoff)
    return { message, handoff }
  }

  /** Emulate linking a deliverable document in the Matter UI. */
  linkDeliverable(issueId: string, documentId = 'DOC-1'): void {
    const issue = this.requireIssue(issueId)
    if (!issue.links.some(link => link.documentId === documentId && link.role === 'deliverable')) {
      issue.links.push({ documentId, role: 'deliverable', createdBy: 'USR-human', createdAt: Date.now() })
    }
    issue.rev += 1
  }

  /** Emulate a human directly changing status in Matter (with the same close gate). */
  humanSetStatus(issueId: string, status: string): void {
    const issue = this.requireIssue(issueId)
    this.assertGate(issue, status)
    const from = issue.status
    issue.status = status
    issue.rev += 1
    issue.updatedAt = Date.now()
    this.recordEvent('issue/status', 'issue', issue.id, { actorId: 'USR-human', rev: issue.rev, fields: { status: { from, to: status } } })
  }

  /** Emulate a human commenting on an issue, optionally as a reply thread. */
  humanComment(issueId: string, md: string, parentId?: string): FakeComment {
    const issue = this.requireIssue(issueId)
    if (parentId !== undefined) {
      const parent = (this.comments.get(issueId) ?? []).find(comment => comment.id === parentId)
      if (parent === undefined) throw new Error(`no parent comment ${parentId}`)
    }
    this.commentSeq += 1
    const comment: FakeComment = {
      id: `CMT-${String(this.commentSeq)}`,
      workspaceId: 'workspace-default',
      entityKind: 'issue',
      entityId: issue.id,
      ...(parentId === undefined ? {} : { parentId }),
      authorId: 'USR-human',
      md,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    const list = this.comments.get(issueId) ?? []
    list.push(comment)
    this.comments.set(issueId, list)
    this.recordEvent('comment/created', 'issue', issue.id, {
      actorId: 'USR-human',
      fields: { commentId: { to: comment.id } },
    })
    return comment
  }

  humanTrash(issueId: string): void {
    const issue = this.requireIssue(issueId)
    issue.deleted = true
    issue.rev += 1
    this.recordEvent('issue/trashed', 'issue', issue.id, { actorId: 'USR-human', rev: issue.rev })
  }

  humanRestore(issueId: string): void {
    const issue = this.issues.get(issueId)
    if (issue === undefined || !issue.deleted) throw new Error(`issue ${issueId} is not trashed`)
    issue.deleted = false
    issue.rev += 1
    this.recordEvent('issue/restored', 'issue', issue.id, { actorId: 'USR-human', rev: issue.rev })
  }

  /** Write a reset frame to every open SSE connection (retention reset simulation). */
  sendReset(): number {
    for (const res of this.sseClients) {
      try {
        res.write(`id: 0\nevent: reset\ndata: ${JSON.stringify({ seq: 0, type: 'reset', entityKind: '', entityId: '', at: Date.now(), reset: true })}\n\n`)
      } catch { /* closed */ }
    }
    return this.sseClients.size
  }

  /** Close all active SSE connections to simulate a dropped stream. */
  closeStreams(): void {
    for (const res of this.sseClients) {
      try { res.end() } catch { /* already closed */ }
    }
    this.sseClients.clear()
  }

  /** Number of currently open SSE responses. */
  get connectedSseClients(): number {
    return this.sseClients.size
  }

  /** Override the SSE HTTP status to simulate an outage (`undefined` restores SSE). */
  setSseStatus(status: number | undefined): void {
    this.sseStatusOverride = status
  }

  /** Fail the next matching MCP tool calls with one HTTP status. */
  failNextMcp(input: { readonly tool?: string; readonly action?: string; readonly status: number; readonly times?: number }): void {
    this.mcpFailures.push({
      ...(input.tool === undefined ? {} : { tool: input.tool }),
      ...(input.action === undefined ? {} : { action: input.action }),
      status: input.status,
      left: input.times ?? 1,
    })
  }

  /** Emit one arbitrary outbox event to SSE and poll subscribers. */
  emit(type: string, entityKind: string, entityId: string, options: { readonly actorId?: string; readonly rev?: number; readonly fields?: Record<string, { from?: unknown; to: unknown }> } = {}): number {
    return this.recordEvent(type, entityKind, entityId, options).seq
  }

  /** Change status without writing an outbox event (discovered only by full reread). */
  humanSetStatusSilent(issueId: string, status: string): void {
    const issue = this.requireIssue(issueId)
    this.assertGate(issue, status)
    issue.status = status
    issue.rev += 1
    issue.updatedAt = Date.now()
  }

  /** Create an issue directly for adopt tests. */
  createIssueDirect(title: string, status = 'todo', md?: string): FakeIssue {
    this.idSeq += 1
    const now = Date.now()
    const issue: FakeIssue = {
      id: `ISS-${String(this.idSeq)}`,
      title,
      status,
      issueType: 'task',
      rev: 1,
      contentRev: 1,
      ...(md === undefined ? {} : { md }),
      links: [],
      assignees: [],
      createdAt: now,
      updatedAt: now,
      deleted: false,
    }
    this.issues.set(issue.id, issue)
    return issue
  }

  /** Normalize one stored activity row to the wire `getActivity` item shape. */
  private activityView(row: { item: Record<string, unknown>; payload: Record<string, unknown> }): Record<string, unknown> {
    const item = row.item
    return {
      id: String(item.id ?? ''),
      source: 'matter',
      kind: String(item.kind ?? 'event'),
      eventType: String(item.eventType ?? ''),
      seq: Number(item.seq ?? 0),
      actorId: String(item.actorId ?? ''),
      at: Number(item.at ?? 0),
      ...(typeof item.payloadJson === 'string' ? { payloadJson: item.payloadJson } : {}),
    }
  }

  /** Aggregate per-issue secondary states from `timelineRows`, most recent row first. */
  listBotStates(): Record<string, unknown>[] {
    const issues = new Map<string, { rows: Array<{ uid: string; issueId: string; row?: Record<string, unknown>; item: Record<string, unknown>; payload: Record<string, unknown> }> }>()
    for (const row of this.timelineRows) {
      const entry = issues.get(row.issueId) ?? { rows: [] }
      entry.rows.push(row)
      issues.set(row.issueId, entry)
    }
    const states: Record<string, unknown>[] = []
    for (const [issueId, group] of issues) {
      const rows = group.rows.filter(row => String(row.item.eventType ?? '').startsWith('bots/'))
      const bySeq = [...rows].sort((left, right) => Number(left.item.seq) - Number(right.item.seq))
      const stateRows = bySeq.filter(row => row.item.eventType === 'bots/state')
      const latestState = stateRows.at(-1)
      const statePayload = latestState?.payload ?? {}
      const state = typeof statePayload.state === 'string' ? statePayload.state : undefined
      if (latestState === undefined && !bySeq.some(row => row.item.eventType === 'bots/ask')) continue
      const since = typeof statePayload.since === 'number'
        ? statePayload.since
        : latestState === undefined ? undefined : Number(latestState.item.at ?? 0)
      // latest `bots/ask` per askId, unanswered when no later `bots/answer` shares the askId
      const asks = new Map<string, { row: typeof bySeq[number]; payload: Record<string, unknown> }>()
      for (const row of bySeq) {
        if (row.item.eventType !== 'bots/ask') continue
        const askId = typeof row.payload.askId === 'string' ? row.payload.askId : undefined
        if (askId === undefined) continue
        asks.set(askId, { row, payload: row.payload })
      }
      let ask: Record<string, unknown> | undefined
      for (const [askId, candidate] of asks) {
        const answered = bySeq.some(row => row.item.eventType === 'bots/answer'
          && row.payload.askId === askId
          && Number(row.item.seq) > Number(candidate.row.item.seq))
        if (answered) continue
        ask = candidate.payload
        break
      }
      const issue = this.issues.get(issueId)
      const actorId = typeof latestState?.item.actorId === 'string' ? latestState.item.actorId : undefined
      if (state === undefined && ask === undefined) continue
      states.push({
        issueId,
        issueTitle: issue?.title ?? issueId,
        ...(state === undefined ? {} : { state }),
        ...(since === undefined ? {} : { since }),
        ...(ask === undefined ? {} : { ask }),
        ...(actorId === undefined ? {} : { actorId }),
      })
    }
    // Most recent bot activity first.
    states.sort((left, right) => {
      const leftSeq = Math.max(...(issues.get(String(left.issueId))?.rows ?? []).map(row => Number(row.item.seq)))
      const rightSeq = Math.max(...(issues.get(String(right.issueId))?.rows ?? []).map(row => Number(row.item.seq)))
      return rightSeq - leftSeq
    })
    return states
  }

  /** Record one owner answer against the latest open ask for `askId`. */
  answerAsk(issueId: string, askId: string, request: Record<string, unknown>): Record<string, unknown> {
    const requestId = typeof request.requestId === 'string' ? request.requestId : ''
    const cached = requestId.length === 0 ? undefined : this.answerRequests.get(requestId)
    if (cached !== undefined) return { ...cached, duplicate: true }
    // Insertion order is append order (mirrors Matter's `seq`); sort by it so a
    // re-asked id picks the latest ask and an answer only covers a later ask.
    const rows = this.timelineRows
      .map((row, index) => ({ row, index }))
      .filter(entry => entry.row.issueId === issueId)
      .sort((left, right) => left.index - right.index)
      .map(entry => entry.row)
    const asks = rows.filter(row => row.item.eventType === 'bots/ask' && row.payload.askId === askId)
    const latestAsk = asks.at(-1)
    if (latestAsk === undefined) return { ok: false, code: 'ask-not-found' }
    const latestIndex = rows.lastIndexOf(latestAsk)
    const existing = rows.slice(latestIndex + 1).find(row => row.item.eventType === 'bots/answer' && row.payload.askId === askId)
    if (existing !== undefined) {
      return { ok: false, code: 'ask-already-answered', answeredAt: Number(existing.item.at ?? 0), duplicate: true }
    }
    this.answerSeq += 1
    // Distinct monotonically increasing answer instants, even in the same millisecond.
    const at = Date.now() + this.answerSeq - 1
    this.activitySeq += 1
    const answerPayload: Record<string, unknown> = {
      askId,
      ...(Array.isArray(request.choices) ? { choices: request.choices } : {}),
      ...(typeof request.text === 'string' ? { text: request.text } : {}),
      by: 'owner',
      at,
    }
    const answerGen = rows.filter(row => row.item.eventType === 'bots/answer' && row.payload.askId === askId).length + 1
    const answerUid = answerGen <= 1 ? `bots:answer:${issueId}:${askId}` : `bots:answer:${issueId}:${askId}:${String(answerGen)}`
    const answerItem = {
      id: `matter:activity:${String(this.activitySeq)}`,
      source: 'matter',
      kind: 'event',
      eventType: 'bots/answer',
      seq: this.activitySeq,
      actorId: 'owner',
      at,
      payloadJson: JSON.stringify(answerPayload),
    }
    this.timelineRows.push({ uid: answerUid, issueId, item: answerItem, payload: answerPayload })
    this.activitySeq += 1
    const statePayload = { state: 'working', by: 'owner', since: at, reason: 'answer' }
    const stateItem = {
      id: `matter:activity:${String(this.activitySeq)}`,
      source: 'matter',
      kind: 'event',
      eventType: 'bots/state',
      seq: this.activitySeq,
      actorId: 'owner',
      at,
      payloadJson: JSON.stringify(statePayload),
    }
    const stateUid = answerGen <= 1 ? `bots:state:${issueId}:${askId}:answer` : `bots:state:${issueId}:${askId}:answer:${String(answerGen)}`
    this.timelineRows.push({ uid: stateUid, issueId, item: stateItem, payload: statePayload })
    const result: Record<string, unknown> = { ok: true, answeredAt: at, duplicate: false }
    if (requestId.length > 0) this.answerRequests.set(requestId, result)
    return result
  }

  pushRawSse(text: string): void {
    for (const res of this.sseClients) {
      try { res.write(text) } catch { /* closed */ }
    }
  }

  private requireIssue(issueId: string): FakeIssue {
    const issue = this.issues.get(issueId)
    if (issue === undefined || issue.deleted) throw new Error(`no issue ${issueId}`)
    return issue
  }

  private assertGate(issue: FakeIssue, status: string): void {
    if (status !== 'done') return
    const delivered = issue.links.some(link => link.role === 'deliverable')
    if (!delivered && (issue.noDeliverableReason === undefined || issue.noDeliverableReason.trim().length === 0)) {
      throw new Error(`issue ${issue.id} needs a deliverable document link or a no-deliverable reason before it can close`)
    }
  }

  private recordEvent(
    type: string,
    entityKind: string,
    entityId: string,
    input: { readonly actorId?: string; readonly rev?: number; readonly fields?: Record<string, { from?: unknown; to: unknown }>; readonly at?: number } = {},
  ): FakeEvent {
    this.seq += 1
    const event: FakeEvent = {
      seq: this.seq,
      type,
      entityKind,
      entityId,
      ...(input.rev === undefined ? {} : { rev: input.rev }),
      ...(input.actorId === undefined ? {} : { actorId: input.actorId }),
      at: input.at ?? Date.now(),
      ...(input.fields === undefined ? {} : { fields: input.fields }),
    }
    this.events.push(event)
    this.broadcast(event)
    return event
  }

  private wireFrame(event: FakeEvent): Record<string, unknown> {
    return {
      seq: event.seq,
      type: event.type,
      entityKind: event.entityKind,
      entityId: event.entityId,
      ...(event.rev === undefined ? {} : { rev: event.rev }),
      ...(event.actorId === undefined ? {} : { actorId: event.actorId }),
      at: event.at,
      ...(event.fields === undefined ? {} : { fieldsJson: JSON.stringify(event.fields) }),
    }
  }

  private sseFrame(event: FakeEvent): string {
    return `id: ${String(event.seq)}\nevent: ${event.type}\ndata: ${JSON.stringify(this.wireFrame(event))}\n\n`
  }

  private broadcast(event: FakeEvent): void {
    const text = this.sseFrame(event)
    for (const res of this.sseClients) {
      try { res.write(text) } catch { /* closed */ }
    }
  }

  private authorize(req: IncomingMessage): boolean {
    const value = req.headers.authorization
    const token = typeof value === 'string' ? value.trim() : ''
    if (token === `Bearer ${this.token}`) return true
    return (this.options.additionalTokens ?? []).some(extra => token === `Bearer ${extra}`)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://fake-matter.invalid')
    const authorization = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined
    const cookie = typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined
    this.requests.push({
      method: req.method ?? 'GET',
      url: req.url ?? '/',
      ...(authorization === undefined ? {} : { authorization }),
      ...(cookie === undefined ? {} : { cookie }),
    })
    if (req.method === 'POST' && url.pathname === '/mcp') {
      await this.handleMcp(req, res)
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/events') {
      this.handleSse(req, res, url)
      return
    }
    if (req.method === 'POST' && (
      url.pathname === '/api/matterIssues/setAssignees'
      || url.pathname === '/api/matterIssues/appendBotTimeline'
      || url.pathname === '/api/matterIssues/listBotStates'
      || url.pathname === '/api/matterIssues/answerAsk'
      || url.pathname === '/api/matterIssues/getActivity'
    )) {
      await this.handleIssueWriteApi(req, res, url.pathname)
      return
    }
    const channelPath = '/api/v1/agent-channels/'
    if (req.method === 'GET' && url.pathname.startsWith(channelPath) && url.pathname.slice(channelPath.length).length > 0) {
      if (!this.authorize(req)) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: { code: 'unauthorized', message: 'invalid token' } }))
        return
      }
      const channelId = decodeURIComponent(url.pathname.slice(channelPath.length))
      if (!this.channelIds.has(channelId)) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: { code: 'channel/not-found', message: `no channel ${channelId}` } }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        ok: true,
        result: {
          channel: { id: channelId, workspaceId: 'workspace-default', name: channelId, policyJson: '{}', createdBy: 'USR-bot', createdAt: 1 },
          participants: [{ channelId, memberId: 'USR-bot', role: 'owner', joinedAt: 1 }],
          handoffs: [...this.channelHandoffMap.values()].filter(handoff => handoff.channelId === channelId).map(handoff => ({ ...handoff })),
          usage: this.channelUsageRows.filter(row => row.channelId === channelId).map(row => ({ ...row })),
          approvals: this.channelApprovals.filter(row => row.channelId === channelId).map(row => ({ ...row })),
          cursor: { channelId, memberId: 'USR-bot', lastReadSeq: 0, lastAckedSeq: 0, updatedAt: 1 },
        },
      }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'not-found' }))
  }

  /** Handle the R3 issue write HTTP endpoints (setAssignees, appendBotTimeline). */
  private async handleIssueWriteApi(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    if (!this.authorize(req)) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: { code: 'identity/unauthorized', message: 'invalid token' } }))
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { args?: Record<string, unknown> }
    const request = (body.args?.request ?? {}) as Record<string, unknown>
    try {
      if (pathname === '/api/matterIssues/listBotStates') {
        if (this.failNextApi.has('listBotStates')) {
          this.failNextApi.delete('listBotStates')
          res.writeHead(503, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: { code: 'gateway/bad-request', message: 'injected unavailable' } }))
          return
        }
        const limit = typeof request.limit === 'number' ? Math.min(100, Math.max(1, Math.floor(request.limit))) : 100
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, value: this.listBotStates() .slice(0, limit) }))
        return
      }
      if (pathname === '/api/matterIssues/answerAsk') {
        if (this.failNextApi.has('answerAsk')) {
          this.failNextApi.delete('answerAsk')
          res.writeHead(503, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: { code: 'gateway/bad-request', message: 'injected unavailable' } }))
          return
        }
        const issueId = String(request.issueId ?? '')
        const askId = String(request.askId ?? '')
        const requestId = String(request.requestId ?? '')
        this.answerAskRequests.push({ requestId, issueId, askId, choices: Array.isArray(request.choices) ? request.choices.filter((v): v is string => typeof v === 'string') : undefined, text: typeof request.text === 'string' ? request.text : undefined })
        const answered = this.answerAsk(issueId, askId, request)
        if (answered.ok === false && answered.code === 'ask-not-found') {
          // Mirror the real controller's `issue/invalid` with reason ask-not-found;
          // an already-answered ask is a normal value result carrying `code`.
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: { code: 'issue/invalid', message: 'invalid askId: ask-not-found', details: { field: 'askId', reason: 'ask-not-found' } } }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, value: answered }))
        return
      }
      if (pathname === '/api/matterIssues/getActivity') {
        if (this.failNextApi.has('getActivity')) {
          this.failNextApi.delete('getActivity')
          res.writeHead(503, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: { code: 'gateway/bad-request', message: 'injected unavailable' } }))
          return
        }
        const issueId = String(request.issueId ?? '')
        const limit = typeof request.limit === 'number' ? Math.min(100, Math.max(1, Math.floor(request.limit))) : 20
        const beforeSeq = typeof request.beforeSeq === 'number' ? request.beforeSeq : undefined
        const rows = this.timelineRows
          .filter(row => row.issueId === issueId && (beforeSeq === undefined || Number(row.item.seq) < beforeSeq))
          .sort((left, right) => Number(left.item.seq) - Number(right.item.seq))
        const pageRows = rows.slice(Math.max(0, rows.length - limit))
        const oldest = pageRows[0]
        const hasOlder = rows.length > pageRows.length
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          ok: true,
          value: {
            items: [...pageRows].reverse().map(row => this.activityView(row)),
            ...(hasOlder && oldest !== undefined ? { nextBeforeSeq: Number(oldest.item.seq) } : {}),
          },
        }))
        return
      }
      if (pathname === '/api/matterIssues/setAssignees') {
        if (this.failNextApi.has('setAssignees')) {
          this.failNextApi.delete('setAssignees')
          res.writeHead(503, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: { code: 'gateway/bad-request', message: 'injected unavailable' } }))
          return
        }
        const issueId = String(request.issueId ?? '')
        const memberIds = Array.isArray(request.memberIds) ? request.memberIds.filter((v): v is string => typeof v === 'string') : []
        const issue = this.requireIssue(issueId)
        issue.assignees = memberIds
        issue.rev += 1
        issue.updatedAt = Date.now()
        this.issueAssignees.push({ issueId, memberIds })
        this.recordEvent('issue/assigned', 'issue', issueId, { actorId: 'USR-bot', rev: issue.rev, fields: { assignees: { from: [], to: memberIds } } })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, value: issue.assignees }))
        return
      }
      if (pathname === '/api/matterIssues/appendBotTimeline') {
        if (this.failNextApi.has('appendBotTimeline')) {
          this.failNextApi.delete('appendBotTimeline')
          res.writeHead(503, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: { code: 'gateway/bad-request', message: 'injected unavailable' } }))
          return
        }
        const issueId = String(request.issueId ?? '')
        this.requireIssue(issueId)
        const event = String(request.event ?? '')
        const uidPrefix: Record<string, string> = {
          'bots/step': 'bots:step',
          'bots/report': 'bots:report',
          'bots/state': 'bots:state',
          'bots/ask': 'bots:ask',
          'bots/answer': 'bots:answer',
          'bots/wait': 'bots:wait',
        }
        const uid = `${uidPrefix[event] ?? event}:${String(request.sourceId ?? '')}`
        const existing = this.timelineRows.find(row => row.uid === uid)
        if (existing !== undefined) {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: true, value: { item: existing.item, duplicate: true } }))
          return
        }
        this.activitySeq += 1
        const item = {
          id: `matter:activity:${String(this.activitySeq)}`,
          source: 'matter',
          kind: event === 'bots/ask' ? 'ask' : event === 'bots/wait' ? 'wait' : 'event',
          eventType: event,
          seq: this.activitySeq,
          actorId: String(request.actorId ?? 'USR-bot'),
          at: Number(request.at ?? Date.now()),
          payloadJson: JSON.stringify(request.payload ?? {}),
        }
        this.timelineRows.push({ uid, issueId, item, payload: (request.payload ?? {}) as Record<string, unknown> })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, value: { item, duplicate: false } }))
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: { code: 'http/not-found', message: 'not found' } }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const code = /not found|no issue/.test(message) ? 'issue/not-found' : 'issue/invalid'
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: { code, message } }))
    }
  }

  private async handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authorize(req)) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'unauthorized: a valid personal access token is required' } }))
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      id?: number | string | null
      method?: string
      params?: { name?: string; arguments?: Record<string, unknown> }
    }
    if (body.method !== 'tools/call') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? null, error: { code: -32601, message: 'method not found' } }))
      return
    }
    const name = body.params?.name ?? ''
    const args = body.params?.arguments ?? {}
    const action = String(args.action ?? '')
    const failIndex = this.mcpFailures.findIndex(item => item.left > 0 && (item.tool === undefined || item.tool === name) && (item.action === undefined || item.action === action))
    if (failIndex >= 0) {
      const fail = this.mcpFailures[failIndex]
      if (fail !== undefined) {
        fail.left -= 1
        if (fail.left <= 0) this.mcpFailures.splice(failIndex, 1)
        res.writeHead(fail.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: `injected ${String(fail.status)}` }))
        return
      }
    }
    this.mcpCalls.push({ name, args })
    try {
      const value = this.runTool(name, args)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id ?? null,
        result: { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false },
      }))
    } catch (error) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id ?? null,
        result: { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true },
      }))
    }
  }

  private issueSummary(issue: FakeIssue): Record<string, unknown> {
    return {
      id: issue.id,
      title: issue.title,
      status: issue.status,
      issueType: issue.issueType,
      rev: issue.rev,
      contentRev: issue.contentRev,
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
      ...(issue.noDeliverableReason === undefined ? {} : { noDeliverableReason: issue.noDeliverableReason }),
    }
  }

  private runTool(name: string, args: Record<string, unknown>): unknown {
    if (name === 'matter_issue') {
      const action = String(args.action ?? '')
      if (action === 'get') {
        const issue = this.requireIssue(String(args.issueId ?? ''))
        const md = issue.md ?? ''
        return {
          issue: { ...this.issueSummary(issue), md },
          assignees: [...issue.assignees],
          links: issue.links.map(link => ({ ...link })),
        }
      }
      if (action === 'create') {
        const requestId = String(args.requestId ?? '')
        if (requestId.length === 0) throw new Error('matter_issue/create needs requestId')
        const cached = this.issueCreateRequests.get(requestId)
        if (cached !== undefined) {
          const existing = this.issues.get(cached)
          if (existing === undefined) throw new Error(`no issue ${cached}`)
          return this.issueSummary(existing)
        }
        this.idSeq += 1
        const now = Date.now()
        const issue: FakeIssue = {
          id: `ISS-${String(this.idSeq)}`,
          title: String(args.title ?? ''),
          status: String(args.status ?? 'todo'),
          issueType: String(args.issueType ?? 'task'),
          rev: 1,
          contentRev: 1,
          ...(typeof args.md === 'string' ? { md: args.md } : {}),
          links: [],
          assignees: [],
          createdAt: now,
          updatedAt: now,
          deleted: false,
        }
        this.issues.set(issue.id, issue)
        this.issueCreateRequests.set(requestId, issue.id)
        return this.issueSummary(issue)
      }
      if (action === 'status') {
        const issue = this.requireIssue(String(args.issueId ?? ''))
        const baseRev = Number(args.baseRev)
        if (baseRev !== issue.rev) throw new Error(`issue ${issue.id} is at rev ${String(issue.rev)}, not ${String(baseRev)}`)
        const status = String(args.status ?? '')
        const reason = typeof args.noDeliverableReason === 'string' && args.noDeliverableReason.trim().length > 0
          ? args.noDeliverableReason
          : undefined
        const before = issue.status
        const delivered = issue.links.some(link => link.role === 'deliverable')
        const effectiveReason = issue.noDeliverableReason ?? reason
        if (status === 'done' && !delivered && (effectiveReason === undefined || effectiveReason.trim().length === 0)) {
          throw new Error(`issue ${issue.id} needs a deliverable document link or a no-deliverable reason before it can close`)
        }
        issue.status = status
        if (reason !== undefined) issue.noDeliverableReason = reason
        issue.rev += 1
        issue.updatedAt = Date.now()
        this.recordEvent('issue/status', 'issue', issue.id, {
          actorId: 'USR-bot',
          rev: issue.rev,
          fields: { status: { from: before, to: status } },
        })
        return this.issueSummary(issue)
      }
      throw new Error(`unknown action for matter_issue: ${action}`)
    }
    if (name === 'matter_comment') {
      const action = String(args.action ?? '')
      if (action === 'create') {
        const requestId = String(args.requestId ?? '')
        if (requestId.length === 0) throw new Error('matter_comment/create needs requestId')
        const data = JSON.stringify({ entityId: String(args.entityId ?? ''), text: String(args.text ?? '') })
        const cached = this.commentCreateRequests.get(requestId)
        if (cached !== undefined) {
          const all = [...this.comments.values()].flat()
          const existing = all.find(comment => comment.id === cached)
          if (existing === undefined) throw new Error(`no comment ${cached}`)
          return { comment: existing, notified: [], mentions: [] }
        }
        const entityId = String(args.entityId ?? '')
        this.requireIssue(entityId)
        this.commentSeq += 1
        const comment: FakeComment = {
          id: `CMT-${String(this.commentSeq)}`,
          workspaceId: 'workspace-default',
          entityKind: String(args.entityKind ?? 'issue'),
          entityId,
          authorId: 'USR-bot',
          md: String(args.text ?? ''),
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }
        if (typeof args.parentId === 'string' && args.parentId.length > 0) comment.parentId = args.parentId
        const list = this.comments.get(entityId) ?? []
        list.push(comment)
        this.comments.set(entityId, list)
        this.commentCreateRequests.set(requestId, comment.id)
        if (entityId.length > 0 && String(args.entityKind ?? 'issue') === 'issue') {
          this.recordEvent('comment/created', 'issue', entityId, {
            actorId: 'USR-bot',
            fields: { commentId: { to: comment.id } },
          })
        }
        void data
        return { comment, notified: [], mentions: [] }
      }
      if (action === 'list') {
        const entityId = String(args.entityId ?? '')
        const list = (this.comments.get(entityId) ?? []).map(comment => ({ ...comment }))
        return list
      }
      throw new Error(`unknown action for matter_comment: ${action}`)
    }
    if (name === 'matter_channel') {
      const action = String(args.action ?? '')
      if (action === 'request') {
        const channelId = String(args.channelId ?? '')
        const assigneeId = String(args.assigneeId ?? '')
        const bodyMd = String(args.bodyMd ?? '')
        const requestId = String(args.requestId ?? '')
        if (requestId.length === 0) throw new Error('channel/invalid-request: requestId is required')
        const key = `${channelId}:${requestId}`
        const cached = this.channelRequestIdempotency.get(key)
        if (cached !== undefined) {
          return { message: { ...cached.message }, handoff: { ...cached.handoff } }
        }
        const created = this.createChannelRequest(
          channelId,
          assigneeId,
          bodyMd,
          typeof args.maxAttempts === 'number' ? args.maxAttempts : undefined,
        )
        this.channelRequestIdempotency.set(key, created)
        return { message: { ...created.message }, handoff: { ...created.handoff } }
      }
      if (action === 'getHandoff') {
        const handoff = this.requireChannelHandoff(String(args.handoffId ?? ''))
        return { ...handoff }
      }
      if (action === 'linkIssue') {
        const handoff = this.requireChannelHandoff(String(args.handoffId ?? ''))
        const issueId = String(args.issueId ?? '')
        if (!this.issues.has(issueId)) throw new Error(`channel/not-found: no issue ${issueId}`)
        handoff.linkedIssueId = issueId
        handoff.updatedAt = Date.now()
        return { ...handoff }
      }
      if (action === 'cancel') {
        const requestId = String(args.requestId ?? '')
        if (requestId.length === 0) throw new Error('channel/invalid-request: requestId is required')
        const handoff = this.requireChannelHandoff(String(args.handoffId ?? ''))
        if (!['queued', 'leased', 'retry_wait'].includes(handoff.status)) {
          throw new Error(`handoff/invalid-state: handoff ${handoff.id} is already ${handoff.status}`)
        }
        handoff.status = 'canceled'
        handoff.leaseExpiresAt = undefined
        handoff.availableAt = undefined
        handoff.updatedAt = Date.now()
        handoff.terminalAt = handoff.updatedAt
        return { ...handoff }
      }
      if (action === 'retry') {
        const requestId = String(args.requestId ?? '')
        if (requestId.length === 0) throw new Error('channel/invalid-request: requestId is required')
        const key = `${args.handoffId as string}:${requestId}`
        const cached = this.channelRetryIdempotency.get(key)
        if (cached !== undefined) return { message: { ...cached.message }, handoff: { ...cached.handoff } }
        const previous = this.requireChannelHandoff(String(args.handoffId ?? ''))
        if (previous.status !== 'failed' && previous.status !== 'dead') {
          throw new Error(`handoff/invalid-state: only failed or dead handoffs may be retried (status ${previous.status})`)
        }
        const original = this.channelMessageRows.find(message => message.id === previous.requestMessageId)
        const bodyMd = typeof args.bodyMd === 'string' ? args.bodyMd : original?.bodyMd ?? ''
        const created = this.createChannelRequest(previous.channelId, previous.assigneeId, bodyMd, previous.maxAttempts)
        this.channelRetryIdempotency.set(key, created)
        return { message: { ...created.message }, handoff: { ...created.handoff } }
      }
      if (action === 'read') {
        const channelId = String(args.channelId ?? '')
        if (!this.channelIds.has(channelId)) throw new Error(`channel/not-found: no channel ${channelId}`)
        const since = Number.isFinite(Number(args.since)) ? Math.max(0, Math.floor(Number(args.since))) : 0
        const limit = Number.isFinite(Number(args.limit)) ? Math.min(100, Math.max(1, Math.floor(Number(args.limit)))) : 50
        const messages = this.channelMessageRows
          .filter(message => message.channelId === channelId && message.seq > since)
          .slice(0, limit)
          .map(message => ({ ...message }))
        const nextSeq = messages.at(-1)?.seq ?? since
        return { messages, nextSeq, cursor: { channelId, memberId: 'USR-bot', lastReadSeq: nextSeq, lastAckedSeq: 0, updatedAt: Date.now() } }
      }
      if (action === 'post') {
        const channelId = String(args.channelId ?? '')
        const requestId = String(args.requestId ?? '')
        if (channelId.length === 0 || !this.channelIds.has(channelId)) throw new Error(`channel/not-found: no channel ${channelId}`)
        if (requestId.length === 0) throw new Error('channel/invalid-request: requestId is required')
        const key = `${channelId}:USR-bot:${requestId}`
        const cached = this.channelPostIdempotency.get(key)
        if (cached !== undefined) return { ...cached }
        const bodyMd = String(args.bodyMd ?? '')
        const replyToMessageId = typeof args.replyToMessageId === 'string' && args.replyToMessageId.length > 0 ? args.replyToMessageId : undefined
        if (replyToMessageId !== undefined && !this.channelMessageRows.some(message => message.id === replyToMessageId && message.channelId === channelId)) {
          throw new Error('channel/invalid-request: replyToMessageId must reference a message in the same channel')
        }
        const message = this.appendChannelMessage(channelId, 'USR-bot', replyToMessageId === undefined ? 'message' : 'reply', bodyMd, replyToMessageId)
        this.channelPostIdempotency.set(key, message)
        // The deployed Matter outbox delivers channel events asynchronously after the post commits.
        setTimeout(() => {
          try {
            this.recordEvent('channel/message', 'message', message.id, {
              actorId: 'USR-bot',
              fields: {
                channelId: { to: channelId },
                messageId: { to: message.id },
                seq: { to: message.seq },
                kind: { to: message.kind },
                senderId: { to: 'USR-bot' },
                ...(replyToMessageId === undefined ? {} : { replyToMessageId: { to: replyToMessageId } }),
              },
            })
          } catch {
            // Server may be closed before the async event fires.
          }
        }, 10)
        return { ...message }
      }
      throw new Error(`unknown action for matter_channel: ${action}`)
    }
    if (name === 'matter_watch') {
      const action = String(args.action ?? '')
      if (action !== 'poll') throw new Error(`unknown action for matter_watch: ${action}`)
      if (this.options.pollMode === 'unsupported') throw new Error('unknown action for matter_watch: poll')
      if (this.options.pollMode === 'fail') throw new Error('Matter poll unavailable')
      if (this.resetOnNextPoll) {
        this.resetOnNextPoll = false
        return { events: [], next: 0, reset: true }
      }
      const since = Number.isFinite(Number(args.since)) ? Math.max(0, Math.floor(Number(args.since))) : 0
      const limitRaw = Number.isFinite(Number(args.limit)) ? Math.floor(Number(args.limit)) : 50
      const limit = Math.min(200, Math.max(1, limitRaw))
      if (since > 0 && since < this.eventFloor - 1) return { events: [], next: 0, reset: true }
      const rows = this.events.filter(event => event.seq > since).slice(0, limit)
      const next = rows.length === 0 ? since : rows[rows.length - 1]?.seq ?? since
      return {
        events: rows.map(event => ({
          seq: event.seq,
          type: event.type,
          entity: { kind: event.entityKind, id: event.entityId },
          ...(event.rev === undefined ? {} : { rev: event.rev }),
          ...(event.actorId === undefined ? {} : { actorId: event.actorId }),
          at: event.at,
          ...(event.fields === undefined ? {} : { patch: { fields: event.fields } }),
        })),
        next,
        reset: false,
      }
    }
    throw new Error(`unknown tool: ${name}`)
  }

  private handleSse(req: IncomingMessage, res: ServerResponse, url: URL): void {
    if (!this.authorize(req)) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    if (this.failNextSseConnections > 0) {
      this.failNextSseConnections -= 1
      res.writeHead(503, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'sse-unavailable' }))
      return
    }
    const statusOverride = this.sseStatusOverride ?? this.options.sseStatus
    if (statusOverride !== undefined) {
      res.writeHead(statusOverride, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'sse-status' }))
      return
    }
    if (this.options.eventsContentType !== undefined) {
      res.writeHead(200, { 'content-type': this.options.eventsContentType })
      res.end(JSON.stringify({ events: [] }))
      return
    }
    const sinceRaw = Number(url.searchParams.get('since') ?? '0')
    const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : 0
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    })
    res.write(': ping\n\n')
    this.sseConnections += 1
    this.sseClients.add(res)
    res.on('close', () => {
      this.sseClients.delete(res)
    })
    if (since > 0 && since < this.eventFloor - 1) {
      res.write(`id: 0\nevent: reset\ndata: ${JSON.stringify({ seq: 0, type: 'reset', entityKind: '', entityId: '', at: Date.now(), reset: true })}\n\n`)
    }
    for (const event of this.events.filter(item => item.seq > since)) {
      try { res.write(this.sseFrame(event)) } catch { /* closed */ }
    }
  }
}

export interface MatterEnvOptions {
  readonly clock?: { value: number }
  readonly matter?: Partial<BotsConfig['matter']>
  readonly wake?: Partial<BotsConfig['wake']>
  readonly fake?: FakeMatterOptions | false
  readonly withCredentials?: boolean
  readonly credentialToken?: string | null
  readonly ownerCredentialToken?: string | null
  readonly reconnectBaseMs?: number
  readonly reconnectMaxMs?: number
  readonly rng?: () => number
  readonly timers?: MatterEventTimers
}

export interface MatterEnv {
  readonly harness: StorageHarness
  readonly ctx: Context
  readonly domain: DshBotsDomain
  readonly clock: { value: number }
  readonly botsRoot: string
  readonly queue: SerialQueue
  readonly config: BotsConfig
  readonly store: BotsStore
  readonly matter: BotMatter
  readonly projection: TaskProjection
  readonly wake: BotWake
  readonly metrics: BotsMetrics
  readonly logs: string[]
  readonly fake: FakeMatterServer | undefined
  readonly agents: Map<string, FakeAgent>
  readonly delivered: { readonly sessionId: string; readonly message: unknown }[]
  readonly tools: readonly BotToolDefinition[]
  flushOk: boolean
  seedBot(id?: string, overrides?: Record<string, unknown>): Promise<string>
  outbox(): readonly Record<string, unknown>[]
  startEvents(): void
  stopEvents(): Promise<void>
  callTool(name: string, args: unknown, sessionId?: string): Promise<any>
  dispose(): Promise<void>
}

export interface FakeAgent {
  readonly id: string
  readonly session: { readonly id: string; readonly header: { readonly agentPreset?: string } }
  followup(message: unknown): void
}

/** Isolated S2+S3+S4 stack backed by local fake Matter HTTP MCP/SSE. */
export async function createMatterEnv(options: MatterEnvOptions = {}): Promise<MatterEnv> {
  const harness = await createStorageHarness()
  const domain = await harness.facility.open(dshBotsDomain)
  const ctx = new Context()
  const clock = options.clock ?? { value: 100_000 }
  const botsRoot = mkdtempSync(join(tmpdir(), 'dsh-bots-matter-'))
  const queue = new SerialQueue()
  const fake = options.fake === false
    ? undefined
    : new FakeMatterServer({
      ...(options.fake ?? {}),
      ...(options.credentialToken === null ? {} : {}),
    })
  const baseUrl = fake === undefined ? '' : await fake.start()
  const config = Config({
    botsRoot,
    ...(options.wake === undefined ? {} : { wake: options.wake }),
    matter: {
      baseUrl,
      credentialRef: 'MATTER_BOT_PAT',
      eventsPath: '/api/v1/events',
      pollFallbackMs: 5,
      ...(options.matter ?? {}),
    },
  } as BotsConfig) as BotsConfig
  const logs: string[] = []
  const logger = {
    info(message: string) { logs.push(message) },
    warn(message: string) { logs.push(message) },
    debug(message: string) { logs.push(message) },
  }
  const metrics = new BotsMetrics()
  const store = new BotsStore(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
  })
  await store.ensureInitialized()
  const agents = new Map<string, FakeAgent>()
  const delivered: { readonly sessionId: string; readonly message: unknown }[] = []
  provide(ctx, 'agents', { get: (id: string) => agents.get(id), list: () => [...agents.values()] })
  provide(ctx, 'sessions', {
    get: (id: string) => (agents.has(id) ? { id } : undefined),
    flush: async (session: unknown) => {
      const id = typeof session === 'object' && session !== null && typeof (session as { id?: unknown }).id === 'string'
        ? (session as { id: string }).id
        : 'unknown'
      void id
      return env.flushOk
    },
  })
  provide(ctx, 'sessionController', {
    resolveAgent: async (sessionId: string) => {
      const agent = agents.get(sessionId)
      if (agent === undefined) return { error: { code: 'session/not-found', message: 'not found', details: { sessionId } } }
      return { agent }
    },
  })
  provide(ctx, 'workspaceRegistry', {
    archivedSessionIds: [],
    isSessionArchived: () => false,
  })
  if (options.withCredentials !== false) {
    const token = options.credentialToken === undefined ? FAKE_MATTER_TOKEN : options.credentialToken
    const ownerToken = options.ownerCredentialToken === undefined ? undefined : options.ownerCredentialToken
    provide(ctx, 'credentials', {
      resolve: async (ref: string) => {
        if (ref === config.matter.credentialRef && token !== null) return { value: token }
        if (ref === config.matter.ownerCredentialRef && ownerToken !== undefined && ownerToken !== null) return { value: ownerToken }
        return undefined
      },
    })
  }
  const wake = new BotWake(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
    store,
    metrics,
    logger,
    rng: options.rng,
    instanceId: 'matter_test_1',
  })
  let matter!: BotMatter
  matter = new BotMatter(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
    store,
    wake,
    metrics,
    logger,
    ...(options.reconnectBaseMs === undefined ? {} : { reconnectBaseMs: options.reconnectBaseMs }),
    ...(options.reconnectMaxMs === undefined ? {} : { reconnectMaxMs: options.reconnectMaxMs }),
    ...(options.rng === undefined ? {} : { rng: options.rng }),
    ...(options.timers === undefined ? {} : { timers: options.timers }),
  })
  const projection = new TaskProjection(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    store,
    getClient: async () => await matter.getClient(),
    ...(options.rng === undefined ? {} : { rng: options.rng }),
  })
  const tools: BotToolDefinition[] = []
  let env!: MatterEnv
  const addAgent = (sessionId: string): void => {
    agents.set(sessionId, {
      id: sessionId,
      session: { id: sessionId, header: { agentPreset: 'matter' } },
      followup(message: unknown) { delivered.push({ sessionId, message }) },
    })
  }
  env = {
    harness,
    ctx,
    domain,
    clock,
    botsRoot,
    queue,
    config,
    store,
    matter,
    projection,
    wake,
    metrics,
    logs,
    fake,
    agents,
    delivered,
    tools,
    flushOk: true,
    async seedBot(id = 'bot_1', overrides: Record<string, unknown> = {}): Promise<string> {
      const sessionId = typeof overrides.homeSessionId === 'string' ? overrides.homeSessionId : `session-home-${id}`
      await domain.table('bots').put(id, {
        id,
        hostId: 'local',
        name: `Bot ${id}`,
        folder: id,
        homeDir: join(botsRoot, id),
        agentPreset: 'matter',
        homeSessionState: 'ready',
        homeSessionId: sessionId,
        whoCanAsk: [],
        paused: false,
        createdAt: 1,
        updatedAt: 1,
        rev: 1,
        ...overrides,
      } as never)
      addAgent(sessionId)
      return sessionId
    },
    outbox(): readonly Record<string, unknown>[] {
      return [...domain.table('mail_outbox').entries()].map(([, row]) => row as Record<string, unknown>)
    },
    startEvents(): void {
      matter.start()
    },
    async stopEvents(): Promise<void> {
      matter.stop()
      await matter.whenEventsIdle()
    },
    async callTool(name: string, args: unknown, sessionId = 'session-home-bot_1'): Promise<any> {
      const definition = tools.find(item => item.name === name)
      if (definition === undefined) throw new Error(`unknown tool ${name}`)
      const exec = { agent: { id: sessionId, session: { id: sessionId } }, signal: new AbortController().signal }
      return await definition.execute(args, exec as never)
    },
    async dispose(): Promise<void> {
      matter.stop()
      await matter.whenEventsIdle().catch(() => undefined)
      wake.stop()
      await harness.dispose()
      await fake?.dispose()
      rmSync(botsRoot, { recursive: true, force: true })
    },
  }
  return env
}

/** Wait until a condition holds, or fail after the timeout. */
export async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 2000, label = 'condition'): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}
