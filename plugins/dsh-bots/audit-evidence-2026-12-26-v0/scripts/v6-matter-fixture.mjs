/**
 * V6 isolated fake Matter Agent Channel fixture verification.
 *
 * Starts a loopback fake Matter HTTP server implementing the real read-model
 * wire contract (`GET /api/v1/agent-channels*`), the deployed MCP
 * `matter_channel` actions (`POST /mcp`), the worker RPC surface
 * (`POST /api/v1/agent-worker`), health, and the channel event SSE stream.
 * Drives it with a Bot participant token only; never contacts a real Matter
 * deployment, never writes a real database, and never reads a real secret.
 */
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'

const OUT = process.env['V0_FAKE_MATTER_OUT']
const BOT_TOKEN = 'v0-fixture-bot-token-not-a-secret'
const WORKER_TOKEN = 'v0-fixture-worker-token-not-a-secret'
const CHANNEL_ID = 'CHN-9'
const BOT_ID = 'BOT-1'
const WORKER_ID = 'USR-worker'
const NOW = () => Date.now()

function json(res, status, payload) {
  const text = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) })
  res.end(text)
}

function toolResult(res, id, value, isError = false) {
  json(res, 200, {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
      ...(isError ? { isError: true } : {}),
    },
  })
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  return Buffer.concat(chunks).toString('utf8')
}

function bearer(req) {
  const header = typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
  return /^Bearer\s+(.+)$/i.exec(header.trim())?.[1]?.trim()
}

const state = {
  channel: {
    id: CHANNEL_ID,
    workspaceId: 'default',
    name: 'V0 Fixture Channel',
    purposeMd: 'Isolated V0 fake Matter Agent Channel fixture',
    policyJson: JSON.stringify({ leaseMs: 30000, maxAttempts: 2 }),
    createdBy: BOT_ID,
    createdAt: NOW(),
    pausedAt: null,
    archivedAt: null,
  },
  participants: [
    { channelId: CHANNEL_ID, memberId: BOT_ID, role: 'owner', joinedAt: NOW() },
    { channelId: CHANNEL_ID, memberId: WORKER_ID, role: 'worker', joinedAt: NOW() },
  ],
  messages: [],
  handoffs: [],
  usage: [],
  approvals: [],
  events: [],
  eventSeq: 0,
  messageSeq: 0,
  handoffSeq: 0,
  approvalSeq: 0,
  idempotency: new Map(),
  workerRpcCalls: [],
  mcpCalls: [],
}

function pushEvent(type, payload) {
  state.eventSeq += 1
  const at = NOW()
  const event = { seq: state.eventSeq, type, channelId: CHANNEL_ID, at, payload }
  state.events.push(event)
  for (const client of sseClients) sseWrite(client, event)
}

function pushMessage({ senderId, kind, bodyMd, replyToMessageId, requestMessageId }) {
  state.messageSeq += 1
  const message = {
    id: `MSG-${state.messageSeq}`,
    channelId: CHANNEL_ID,
    workspaceId: 'default',
    seq: state.messages.length + 1,
    senderId,
    kind,
    bodyMd,
    ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
    ...(requestMessageId === undefined ? {} : { requestMessageId }),
    createdAt: NOW(),
  }
  state.messages.push(message)
  return message
}

function createHandoff({ assigneeId, bodyMd, requestId, maxAttempts }) {
  const cached = state.idempotency.get(`request:${requestId}`)
  if (cached !== undefined) return cached
  const message = pushMessage({ senderId: BOT_ID, kind: 'request', bodyMd })
  message.requestMessageId = message.id
  state.handoffSeq += 1
  const handoff = {
    id: `DSP-${state.handoffSeq}`,
    workspaceId: 'default',
    channelId: CHANNEL_ID,
    requestMessageId: message.id,
    rootRequestMessageId: message.id,
    chainDepth: 1,
    requesterId: BOT_ID,
    assigneeId,
    status: 'queued',
    attemptCount: 0,
    maxAttempts: maxAttempts ?? 2,
    leaseVersion: 0,
    createdAt: NOW(),
    updatedAt: NOW(),
  }
  state.handoffs.push(handoff)
  pushEvent('channel/message', { channelId: CHANNEL_ID, messageId: message.id, seq: message.seq, senderId: BOT_ID, kind: 'request' })
  pushEvent('handoff/queued', { channelId: CHANNEL_ID, handoffId: handoff.id, assigneeId })
  const created = { message, handoff }
  state.idempotency.set(`request:${requestId}`, created)
  return created
}

function channelDetail() {
  return {
    channel: state.channel,
    participants: state.participants,
    handoffs: state.handoffs,
    usage: state.usage,
    approvals: state.approvals,
    cursor: { channelId: CHANNEL_ID, memberId: BOT_ID, lastReadSeq: state.messages.at(-1)?.seq ?? 0, lastAckedSeq: 0, updatedAt: NOW() },
    webhooks: [],
    webhookDeliveries: [],
    webhookAlerts: [],
    workers: [],
  }
}

const sseClients = new Set()

function sseWrite(res, event) {
  res.write(`id: ${String(event.seq)}\nevent: channel-event\ndata: ${JSON.stringify(event)}\n\n`)
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/healthz') {
      json(res, 200, { ok: true })
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/agent-channels/events') {
      if (bearer(req) !== BOT_TOKEN) {
        json(res, 401, { ok: false, error: { code: 'unauthorized', message: 'valid token required' } })
        return
      }
      const since = Number(url.searchParams.get('since') ?? '0')
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      res.write(`retry: 1000\nevent: ready\ndata: ${JSON.stringify({ since: since > 0 ? since : 0 })}\n\n`)
      for (const event of state.events) if (event.seq > since) sseWrite(res, event)
      sseClients.add(res)
      req.once('close', () => sseClients.delete(res))
      return
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/v1/agent-channels')) {
      if (bearer(req) !== BOT_TOKEN) {
        json(res, 401, { ok: false, error: { code: 'unauthorized', message: 'a valid personal access token or Matter session cookie is required' } })
        return
      }
      if (!state.participants.some(p => p.memberId === BOT_ID && p.channelId === CHANNEL_ID)) {
        json(res, 403, { ok: false, error: { code: 'channel/forbidden', message: 'bot is not a channel participant' } })
        return
      }
      if (url.pathname === '/api/v1/agent-channels') {
        json(res, 200, { ok: true, result: { channels: [state.channel] } })
        return
      }
      const parts = url.pathname.split('/').filter(Boolean).slice(3).map(decodeURIComponent)
      const channelId = parts[0]
      if (channelId !== CHANNEL_ID) {
        json(res, 404, { ok: false, error: { code: 'channel/not-found', message: `unknown channel ${channelId}` } })
        return
      }
      if (parts.length === 1) {
        json(res, 200, { ok: true, result: channelDetail() })
        return
      }
      if (parts.length === 2 && parts[1] === 'messages') {
        const since = Number(url.searchParams.get('since') ?? '0')
        const limit = Number(url.searchParams.get('limit') ?? '50')
        if (!Number.isFinite(since) || since < 0 || !Number.isFinite(limit) || limit < 1) {
          json(res, 400, { ok: false, error: { code: 'HTTP_BAD_QUERY', message: 'since must be >= 0 and limit >= 1' } })
          return
        }
        const messages = state.messages.filter(message => message.seq > since).slice(0, limit)
        json(res, 200, { ok: true, result: { messages, nextSeq: messages.at(-1)?.seq ?? since } })
        return
      }
      json(res, 404, { ok: false, error: { code: 'HTTP_NOT_FOUND', message: 'unknown channel read endpoint' } })
      return
    }
    if (req.method !== 'POST') {
      json(res, 404, { ok: false, error: { code: 'http/not-found', message: 'not found' } })
      return
    }
    if (url.pathname === '/mcp') {
      if (bearer(req) !== BOT_TOKEN) {
        json(res, 401, { ok: false, error: { code: -32001, message: 'Unauthorized' } })
        return
      }
      const body = JSON.parse(await readBody(req))
      const id = body.id ?? null
      const params = body.params ?? {}
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
      state.mcpCalls.push({ name: params.name, args })
      if (params.name !== 'matter_channel') {
        toolResult(res, id, `unknown tool: ${String(params.name)}`, true)
        return
      }
      const action = typeof args.action === 'string' ? args.action : ''
      if (action === 'post') {
        const requestId = typeof args.requestId === 'string' ? args.requestId : ''
        if (args.channelId !== CHANNEL_ID || requestId.length === 0 || typeof args.bodyMd !== 'string' || args.bodyMd.length === 0) {
          toolResult(res, id, 'channel/invalid-request: channelId, requestId and bodyMd are required', true)
          return
        }
        const key = `post:${requestId}`
        const cached = state.idempotency.get(key)
        if (cached !== undefined) { toolResult(res, id, cached); return }
        const message = pushMessage({ senderId: BOT_ID, kind: 'message', bodyMd: args.bodyMd })
        pushEvent('channel/message', { channelId: CHANNEL_ID, messageId: message.id, seq: message.seq, senderId: BOT_ID, kind: 'message' })
        state.idempotency.set(key, message)
        toolResult(res, id, message)
        return
      }
      if (action === 'request') {
        if (args.channelId !== CHANNEL_ID || typeof args.assigneeId !== 'string' || typeof args.bodyMd !== 'string') {
          toolResult(res, id, 'channel/invalid-request: channelId, assigneeId, bodyMd and requestId are required', true)
          return
        }
        const created = createHandoff({
          assigneeId: args.assigneeId,
          bodyMd: args.bodyMd,
          requestId: typeof args.requestId === 'string' ? args.requestId : '',
          maxAttempts: typeof args.maxAttempts === 'number' ? args.maxAttempts : undefined,
        })
        toolResult(res, id, created)
        return
      }
      if (action === 'getHandoff') {
        const handoff = state.handoffs.find(item => item.id === args.handoffId)
        if (handoff === undefined) { toolResult(res, id, `handoff/not-found: no handoff ${String(args.handoffId)}`, true); return }
        toolResult(res, id, handoff)
        return
      }
      if (action === 'read') {
        const since = typeof args.since === 'number' ? args.since : 0
        const limit = typeof args.limit === 'number' ? Math.min(100, Math.max(1, Math.floor(args.limit))) : 50
        const messages = state.messages.filter(message => message.seq > since).slice(0, limit)
        toolResult(res, id, {
          messages,
          nextSeq: messages.at(-1)?.seq ?? since,
          cursor: { channelId: CHANNEL_ID, memberId: BOT_ID, lastReadSeq: messages.at(-1)?.seq ?? since, lastAckedSeq: 0, updatedAt: NOW() },
        })
        return
      }
      toolResult(res, id, `channel/invalid-request: unknown action ${action}`, true)
      return
    }
    if (url.pathname === '/api/v1/agent-worker') {
      if (bearer(req) !== WORKER_TOKEN) {
        json(res, 403, { ok: false, error: { code: 'forbidden', message: 'worker RPC requires worker PAT' } })
        return
      }
      const body = JSON.parse(await readBody(req))
      state.workerRpcCalls.push(body)
      const op = body.operation
      const handoff = state.handoffs.find(item => item.id === body.handoffId)
      if (op === 'accept') {
        if (handoff === undefined) { json(res, 404, { ok: false, error: { code: 'handoff/not-found', message: 'not found' } }); return }
        handoff.status = 'leased'
        handoff.attemptCount += 1
        handoff.leaseVersion += 1
        handoff.leaseExpiresAt = NOW() + 60_000
        handoff.updatedAt = NOW()
        pushEvent('handoff/leased', { channelId: CHANNEL_ID, handoffId: handoff.id, assigneeId: WORKER_ID })
        json(res, 200, { ok: true, result: handoff })
        return
      }
      if (op === 'heartbeat') {
        if (handoff === undefined) { json(res, 404, { ok: false, error: { code: 'handoff/not-found', message: 'not found' } }); return }
        json(res, 200, { ok: true, result: handoff })
        return
      }
      if (op === 'requestPermission') {
        if (handoff === undefined) { json(res, 404, { ok: false, error: { code: 'handoff/not-found', message: 'not found' } }); return }
        state.approvalSeq += 1
        const approval = {
          id: `APR-${state.approvalSeq}`,
          workspaceId: 'default',
          channelId: CHANNEL_ID,
          handoffId: handoff.id,
          leaseVersion: handoff.leaseVersion,
          clientRequestId: body.requestId ?? `acp-${state.approvalSeq}`,
          status: 'pending',
          toolTitle: body.toolTitle ?? 'fixture tool',
          createdAt: NOW(),
          expiresAt: NOW() + 120_000,
        }
        state.approvals.push(approval)
        pushEvent('handoff/approval-requested', { channelId: CHANNEL_ID, handoffId: handoff.id, approvalId: approval.id, leaseVersion: handoff.leaseVersion })
        json(res, 200, { ok: true, result: approval })
        return
      }
      if (op === 'complete') {
        if (handoff === undefined) { json(res, 404, { ok: false, error: { code: 'handoff/not-found', message: 'not found' } }); return }
        if (handoff.status !== 'leased' || handoff.leaseVersion !== body.leaseVersion) {
          json(res, 409, { ok: false, error: { code: 'handoff/invalid-lease', message: 'lease mismatch' } })
          return
        }
        const message = pushMessage({
          senderId: WORKER_ID,
          kind: 'result',
          bodyMd: body.bodyMd,
          replyToMessageId: handoff.requestMessageId,
          requestMessageId: handoff.rootRequestMessageId,
        })
        handoff.status = 'completed'
        handoff.resultMessageId = message.id
        handoff.updatedAt = NOW()
        handoff.terminalAt = NOW()
        if (body.usage !== undefined) {
          state.usage.push({
            handoffId: handoff.id,
            workspaceId: 'default',
            channelId: CHANNEL_ID,
            attemptCount: handoff.attemptCount,
            rootRequestMessageId: handoff.rootRequestMessageId,
            ...body.usage,
            recordedAt: NOW(),
          })
        }
        pushEvent('channel/message', { channelId: CHANNEL_ID, messageId: message.id, seq: message.seq, senderId: WORKER_ID, kind: 'result' })
        pushEvent('handoff/completed', { channelId: CHANNEL_ID, handoffId: handoff.id, resultMessageId: message.id })
        json(res, 200, { ok: true, result: { handoff, message } })
        return
      }
      json(res, 400, { ok: false, error: { code: 'WORKER_BAD_REQUEST', message: `unknown operation ${String(op)}` } })
      return
    }
    json(res, 404, { ok: false, error: { code: 'http/not-found', message: 'not found' } })
  } catch (error) {
    if (!res.headersSent) json(res, 500, { ok: false, error: { code: 'fixture-error', message: error instanceof Error ? error.message : String(error) } })
    else res.end()
  }
})

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
if (address === null || typeof address === 'string') throw new Error('fixture did not bind')
const baseUrl = `http://127.0.0.1:${address.port}`

if (process.env['V0_FAKE_MATTER_MODE'] === 'serve') {
  const infoPath = process.env['V0_FAKE_MATTER_INFO']
  if (!infoPath) throw new Error('V0_FAKE_MATTER_INFO is required in serve mode')
  writeFileSync(infoPath, JSON.stringify({
    baseUrl,
    channelId: CHANNEL_ID,
    botId: BOT_ID,
    workerId: WORKER_ID,
    assigneeId: WORKER_ID,
    botToken: BOT_TOKEN,
    workerToken: WORKER_TOKEN,
  }, null, 2))
  await new Promise(resolve => {
    process.once('SIGTERM', resolve)
    process.once('SIGINT', resolve)
  })
  for (const client of sseClients) client.end()
  await new Promise(resolve => server.close(resolve))
  process.exit(0)
}

const botHeaders = { authorization: `Bearer ${BOT_TOKEN}`, 'content-type': 'application/json' }
const workerHeaders = { authorization: `Bearer ${WORKER_TOKEN}`, 'content-type': 'application/json' }

async function callMcp(action, args) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: botHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'matter_channel', arguments: { action, ...args } } }),
  })
  const payload = await response.json()
  if (payload.error) throw new Error(`MCP error: ${JSON.stringify(payload.error)}`)
  if (payload.result?.isError) throw new Error(payload.result.content?.[0]?.text ?? 'MCP tool error')
  return JSON.parse(payload.result.content[0].text)
}

async function callWorker(operation, input) {
  const response = await fetch(`${baseUrl}/api/v1/agent-worker`, {
    method: 'POST',
    headers: workerHeaders,
    body: JSON.stringify({ operation, ...input }),
  })
  const payload = await response.json()
  if (!response.ok || payload.ok !== true) throw new Error(`worker RPC error: ${JSON.stringify(payload)}`)
  return payload.result
}

const report = { baseUrl, startedAt: new Date().toISOString() }
try {
  const health = await fetch(`${baseUrl}/healthz`)
  report.healthz = { status: health.status, body: await health.json() }

  const unauth = await fetch(`${baseUrl}/api/v1/agent-channels`)
  report.unauthenticatedChannels = { status: unauth.status, body: await unauth.json() }

  const listed = await fetch(`${baseUrl}/api/v1/agent-channels`, { headers: botHeaders }).then(r => r.json())
  report.botChannels = listed

  // Open SSE before worker completion so the feed contains all channel/* and handoff/* events.
  const sseAbort = new AbortController()
  const sseEvents = []
  const sseResponse = await fetch(`${baseUrl}/api/v1/agent-channels/events?since=0`, { headers: { authorization: `Bearer ${BOT_TOKEN}`, accept: 'text/event-stream' }, signal: sseAbort.signal })
  report.sseStatus = sseResponse.status
  const sseReader = sseResponse.body.getReader()
  const decoder = new TextDecoder()
  const sseTask = (async () => {
    let buffer = ''
    try {
      while (true) {
        const { value, done } = await sseReader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const frames = buffer.split('\n\n')
        buffer = frames.pop() ?? ''
        for (const frame of frames) {
          const dataLine = frame.split('\n').find(line => line.startsWith('data: '))
          if (dataLine === undefined) continue
          const parsed = JSON.parse(dataLine.slice(6))
          if (Object.hasOwn(parsed, 'type')) sseEvents.push(parsed)
        }
        if (['channel/message', 'handoff/queued', 'handoff/leased', 'handoff/approval-requested', 'handoff/completed'].every(type => sseEvents.some(event => event.type === type))
          && sseEvents.some(event => event.type === 'channel/message' && event.payload?.kind === 'result')) break
      }
    } catch (error) {
      if (!sseAbort.signal.aborted) report.sseError = String(error)
    }
  })()

  report.postMessage = await callMcp('post', { channelId: CHANNEL_ID, requestId: 'v0-fixture-post-1', bodyMd: 'V0 fixture bot message' })
  report.requestHandoff = await callMcp('request', {
    channelId: CHANNEL_ID,
    assigneeId: WORKER_ID,
    bodyMd: 'V0 fixture bot handoff request',
    requestId: 'v0-fixture-request-1',
    maxAttempts: 2,
  })
  const handoffId = report.requestHandoff.handoff.id

  report.workerAccept = await callWorker('accept', { requestId: 'v0-fixture-accept-1', handoffId })
  report.workerApproval = await callWorker('requestPermission', {
    requestId: 'v0-fixture-perm-1',
    handoffId,
    leaseVersion: report.workerAccept.leaseVersion,
    toolTitle: 'fixture bash tool',
  })
  report.workerComplete = await callWorker('complete', {
    requestId: 'v0-fixture-complete-1',
    handoffId,
    leaseVersion: report.workerAccept.leaseVersion,
    bodyMd: 'V0 fixture worker result',
    usage: { tokenUnits: 123, toolCalls: 2, costMicros: 4567, source: 'v0-fixture-worker' },
    sessionId: 'session-fixture-worker',
    provider: 'fixture',
    workerId: 'v0-fixture-worker',
  })

  report.getHandoff = await callMcp('getHandoff', { handoffId })
  report.readAfterResult = await callMcp('read', { channelId: CHANNEL_ID, since: 0, limit: 100 })
  report.detail = await fetch(`${baseUrl}/api/v1/agent-channels/${CHANNEL_ID}`, { headers: botHeaders }).then(r => r.json())
  report.messagesPage = await fetch(`${baseUrl}/api/v1/agent-channels/${CHANNEL_ID}/messages?since=0&limit=100`, { headers: botHeaders }).then(r => r.json())

  await Promise.race([sseTask, new Promise(resolve => setTimeout(resolve, 2000))])
  sseAbort.abort()
  report.sseEvents = sseEvents

  report.assertions = {
    healthOk: report.healthz.status === 200 && report.healthz.body.ok === true,
    unauthenticatedReadRejected: report.unauthenticatedChannels.status === 401,
    botCanListChannel: report.botChannels.ok === true && report.botChannels.result.channels.some(channel => channel.id === CHANNEL_ID),
    postRecorded: report.postMessage.kind === 'message' && report.postMessage.bodyMd === 'V0 fixture bot message',
    handoffQueuedByBot: report.requestHandoff.handoff.status === 'queued' && report.requestHandoff.handoff.requesterId === BOT_ID && report.requestHandoff.handoff.assigneeId === WORKER_ID,
    workerCompletedHandoff: report.getHandoff.status === 'completed' && report.getHandoff.resultMessageId === report.workerComplete.message.id,
    resultReadableViaMcp: report.readAfterResult.messages.some(message => message.id === report.workerComplete.message.id && message.kind === 'result' && message.bodyMd === 'V0 fixture worker result'),
    detailReadModelHasCompletedHandoff: report.detail.ok === true && report.detail.result.handoffs.some(handoff => handoff.id === handoffId && handoff.status === 'completed'),
    detailReadModelHasUsage: report.detail.result.usage.some(row => row.handoffId === handoffId && row.tokenUnits === 123 && row.toolCalls === 2 && row.costMicros === 4567),
    detailReadModelHasApproval: report.detail.result.approvals.some(row => row.id === report.workerApproval.id && row.status === 'pending'),
    sseReceivedChannelAndHandoffEvents: ['channel/message', 'handoff/queued', 'handoff/leased', 'handoff/approval-requested', 'handoff/completed'].every(type => report.sseEvents.some(event => event.type === type)),
    noLocalBotGroupProtocolInFixture: state.messages.every(message => ['message', 'request', 'result', 'reply'].includes(message.kind)),
  }
  report.ok = Object.values(report.assertions).every(Boolean)
} catch (error) {
  report.ok = false
  report.error = { name: error?.name, message: error?.message, stack: error?.stack }
} finally {
  for (const client of sseClients) client.end()
  await new Promise(resolve => server.close(resolve))
  report.finishedAt = new Date().toISOString()
  const text = JSON.stringify(report, null, 2) + '\n'
  if (OUT) writeFileSync(OUT, text)
  console.log(text)
  if (!report.ok) process.exitCode = 1
}
