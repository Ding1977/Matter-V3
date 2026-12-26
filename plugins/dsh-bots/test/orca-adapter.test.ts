import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { HttpMatterChannelClient } from '../src/host/matter-channel-client.ts'
import { OrcaAdapter, lastAssistantText, workerResultFromOrcad } from '../src/host/orca-adapter.ts'
import {
  HttpOrcadTransport,
  OrcadRpcError,
  WebSocketOrcadTransport,
  normalizeOrcadWsUrl,
  orcadErrorRetryable,
  type OrcadWebSocketLike,
} from '../src/host/orcad-rpc.ts'
import { WorkerFailure } from '../src/host/worker-types.ts'
import { FAKE_MATTER_CHANNEL_TOKEN, FakeMatterChannelServer } from './matter-channel-support.ts'
import { provide } from './support.ts'

const ORCA_TOKEN = 'fake-orcad-token-DO-NOT-LEAK'

interface FakeOrcadCall {
  readonly method: string
  readonly params: Record<string, unknown>
  readonly authToken: string
  readonly id: string
}

class FakeOrcadHttpServer {
  private readonly server: Server
  private started = false
  baseUrl = ''
  readonly calls: FakeOrcadCall[] = []
  readonly states = new Map<string, string>()
  readonly workspaces = new Map<string, string>()
  resultText = 'Completed Orca task https://github.com/acme/repo/pull/9'
  nextError: { readonly status?: number; readonly code?: string; readonly message?: string; readonly retryable?: boolean } | undefined
  responseDelayMs = 0
  private seq = 0

  constructor(readonly token = ORCA_TOKEN) {
    this.server = createServer((req, res) => { void this.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end() }) })
  }

  async start(): Promise<string> {
    if (this.started) return this.baseUrl
    this.started = true
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', () => resolve()))
    const address = this.server.address()
    if (address === null || typeof address === 'string') throw new Error('fake orcad server did not bind')
    this.baseUrl = `http://127.0.0.1:${String(address.port)}`
    return this.baseUrl
  }

  async dispose(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve())
      this.server.closeAllConnections?.()
    })
    this.started = false
  }

  private async body(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    return Buffer.concat(chunks).toString('utf8')
  }

  private send(res: ServerResponse, status: number, value: unknown): void {
    const text = JSON.stringify(value)
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) })
    res.end(text)
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST' || !(req.url ?? '').startsWith('/rpc')) {
      this.send(res, 404, { ok: false, error: { code: 'HTTP_NOT_FOUND', message: 'not found' } })
      return
    }
    let frame: Record<string, unknown>
    try {
      frame = JSON.parse((await this.body(req)).split('\n')[0] ?? '') as Record<string, unknown>
    } catch {
      this.send(res, 400, { ok: false, error: { code: 'bad_request', message: 'invalid JSON' } })
      return
    }
    const method = typeof frame.method === 'string' ? frame.method : ''
    const params = typeof frame.params === 'object' && frame.params !== null ? frame.params as Record<string, unknown> : {}
    const id = typeof frame.id === 'string' ? frame.id : ''
    const authToken = typeof frame.authToken === 'string' ? frame.authToken : ''
    this.calls.push({ method, params, authToken, id })
    if (this.responseDelayMs > 0) {
      const delay = this.responseDelayMs
      this.responseDelayMs = 0
      await new Promise(resolve => setTimeout(resolve, delay))
    }
    if (authToken !== this.token) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: { code: 'unauthorized', message: 'Invalid auth token' } }))
      return
    }
    const pendingError = this.nextError
    this.nextError = undefined
    if (pendingError !== undefined) {
      if (pendingError.status !== undefined) {
        res.writeHead(pendingError.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id, ok: false, error: { code: pendingError.code ?? 'error', message: pendingError.message ?? 'failed' } }))
        return
      }
      this.send(res, 200, {
        id,
        ok: false,
        error: { code: pendingError.code ?? 'error', message: pendingError.message ?? 'failed', data: { retryable: pendingError.retryable } },
      })
      return
    }
    const ok = (result: unknown): void => { this.send(res, 200, { id, ok: true, result }) }
    const fail = (code: string, message: string): void => { this.send(res, 200, { id, ok: false, error: { code, message } }) }
    if (method === 'status.get') {
      ok({ runtimeId: 'fake-runtime', pid: 1 })
      return
    }
    if (method === 'orchestration.workerStart') {
      this.seq += 1
      const dispatchId = `disp_${String(this.seq)}`
      const workspace = `/tmp/fake-orca-wt-${String(this.seq)}`
      this.states.set(dispatchId, 'ready')
      this.workspaces.set(dispatchId, workspace)
      ok({ dispatchId, state: 'ready', workspace, receipt: { dispatchId, state: 'ready', taskId: `task_${String(this.seq)}` } })
      return
    }
    const dispatch = typeof params.dispatch === 'string' ? params.dispatch : ''
    if (method === 'orchestration.workerShow') {
      const state = this.states.get(dispatch)
      if (state === undefined) {
        fail('dispatch_not_found', `Worker Dispatch ${dispatch} was not found.`)
        return
      }
      ok({
        dispatch: { id: dispatch, status: state === 'succeeded' ? 'closed' : 'open' },
        worker: {
          dispatchId: dispatch,
          state,
          worktree: { path: this.workspaces.get(dispatch) },
        },
      })
      return
    }
    if (method === 'orchestration.workerRead') {
      if (!this.states.has(dispatch)) {
        fail('dispatch_not_found', `Dispatch ${dispatch} was not found.`)
        return
      }
      ok({
        dispatchId: dispatch,
        source: 'transcript',
        transcript: {
          messages: [{ role: 'assistant', blocks: [{ type: 'text', text: this.resultText }] }],
          nextCursor: 'end',
          limited: false,
        },
        status: { worker: this.states.get(dispatch) === 'succeeded' ? 'done' : 'running' },
        warnings: [],
      })
      return
    }
    if (method === 'orchestration.workerStop') {
      if (!this.states.has(dispatch)) {
        fail('dispatch_not_found', `Worker Dispatch ${dispatch} was not found.`)
        return
      }
      this.states.set(dispatch, 'canceled')
      ok({ dispatchId: dispatch, state: 'canceled', outcome: 'stopped' })
      return
    }
    fail('unknown_method', `unknown method ${method}`)
  }
}

function configWith(orca: Partial<BotsConfig['orca']> = {}, matter: Partial<BotsConfig['matter']> = {}): BotsConfig {
  return Config({ orca, matter } as unknown as BotsConfig) as BotsConfig
}

function fakeActivity(): {
  readonly links: Array<Record<string, unknown>>
  readonly link: (input: Record<string, unknown>) => Promise<{ readonly created: boolean; readonly link: Record<string, unknown> }>
  readonly getSidecar: () => Promise<Record<string, unknown>>
} {
  const links: Array<Record<string, unknown>> = []
  return {
    links,
    async link(input) {
      links.push(input)
      return { created: true, link: input }
    },
    async getSidecar() {
      return { issueId: 'ISS-5' }
    },
  }
}

test('OrcaAdapter disabled mode reports unavailable without starting anything', async () => {
  const config = configWith({ mode: 'disabled' })
  const adapter = new OrcaAdapter({ config })
  assert.deepEqual(await adapter.detect(), { available: false, detail: 'orca-disabled' })
  await assert.rejects(adapter.start({ activityId: 'act_1', goal: 'x' }, {
    workerRunId: 'wr_1', botId: 'bot_1', signal: new AbortController().signal,
  }), (error: unknown) => {
    assert.ok(error instanceof WorkerFailure)
    assert.equal(error.code, 'agent_unavailable')
    assert.equal(error.retryable, false)
    return true
  })
  assert.equal((await adapter.status({ externalId: 'anything' })).state, 'failed')
  assert.equal(await adapter.attach({ dispatchId: 'disp_1' }), undefined)
  assert.equal((adapter as unknown as { send?: unknown }).send, undefined)
})

test('OrcaAdapter matter-handoff mode dispatches through Matter Channel to the orca bridge worker', async () => {
  const server = new FakeMatterChannelServer()
  await server.start()
  try {
    const missingConfig = new OrcaAdapter({
      config: configWith({ mode: 'matter-handoff', channelId: '', assigneeId: '' }),
    })
    assert.equal((await missingConfig.detect()).available, false)

    const ctx = new Context()
    provide(ctx, 'credentials', { resolve: async (ref: string) => ref === 'MATTER_BOT_PAT' ? FAKE_MATTER_CHANNEL_TOKEN : undefined })
    const config = configWith(
      { mode: 'matter-handoff', channelId: server.channelId, assigneeId: server.assigneeId, pollMs: 20 },
      { baseUrl: server.baseUrl, credentialRef: 'MATTER_BOT_PAT' },
    )
    const client = new HttpMatterChannelClient({ baseUrl: server.baseUrl, token: async () => FAKE_MATTER_CHANNEL_TOKEN })
    const activity = fakeActivity()
    const logger = { info(message: string) { logs.push(message) }, warn() {}, debug() {} }
    const logs: string[] = []
    const adapter = new OrcaAdapter({ ctx, config, channelClient: client, activity: activity as never, logger, now: () => 1000 })
    const detected = await adapter.detect()
    assert.equal(detected.available, true)
    assert.match(detected.detail ?? '', /orca-matter-handoff/)

    const handle = await adapter.start({
      activityId: 'act_orca',
      goal: 'Run the task through the Orca bridge worker',
      instructions: 'Finish with evidence',
      adapter: 'orca-orcad',
    }, { workerRunId: 'wr_orca_handoff', botId: 'bot_1', signal: new AbortController().signal, attempt: 1 })
    const handoff = server.latestHandoff()
    assert.ok(handoff)
    assert.equal(handle.handoffId, handoff.id)
    const request = server.requestCalls()[0]
    assert.equal(request?.args.channelId, server.channelId)
    assert.equal(request?.args.assigneeId, server.assigneeId)
    assert.match(String(request?.args.requestId), /^worker:wr_orca_handoff:handoff:1$/)
    assert.ok(activity.links.some(link => link.kind === 'dsp' && link.value === handoff.id))
    assert.equal(handoff.linkedIssueId, 'ISS-5')
    assert.equal((await adapter.status(handle)).state, 'running')

    server.lease(handoff.id)
    server.complete(handoff.id, 'Orca bridge worker finished dispatch:disp_42 https://github.com/acme/repo/pull/11', { tokenUnits: 40, toolCalls: 2 })
    assert.equal((await adapter.status(handle)).state, 'succeeded')
    const stoppedHandle = await adapter.attach({ handoffId: handoff.id })
    assert.equal(stoppedHandle?.handoffId, handoff.id)
    await adapter.stop(handle, 'done')
    assert.equal(server.handoff(handoff.id)?.status, 'completed')
    const info = logs.join('\n')
    assert.equal(info.includes(FAKE_MATTER_CHANNEL_TOKEN), false)
    assert.equal(JSON.stringify(handle).includes(FAKE_MATTER_CHANNEL_TOKEN), false)
  } finally {
    await server.dispose()
  }
})

test('OrcaAdapter orcad mode starts, tracks, reads, stops, and attaches via the local RPC transport', async () => {
  const server = new FakeOrcadHttpServer()
  await server.start()
  try {
    const ctx = new Context()
    let tokenValue: string | undefined = ORCA_TOKEN
    provide(ctx, 'credentials', { resolve: async (ref: string) => ref === 'ORCA_ORCAD_TOKEN' ? tokenValue : undefined })
    const config = configWith({
      mode: 'orcad',
      orcadUrl: server.baseUrl,
      credentialRef: 'ORCA_ORCAD_TOKEN',
      repo: 'repo-1',
      agent: 'opencode',
      worktree: 'new-child',
      setup: 'skip',
      taskTitlePrefix: 'Matter Bot',
      requestTimeoutMs: 3000,
      pollMs: 20,
      maxPollErrors: 2,
    })
    const transport = new HttpOrcadTransport({
      url: server.baseUrl,
      authToken: async () => tokenValue,
      requestTimeoutMs: 3000,
    })
    const activity = fakeActivity()
    const logs: string[] = []
    const adapter = new OrcaAdapter({
      ctx,
      config,
      orcadTransport: transport,
      activity: activity as never,
      logger: { info(message: string) { logs.push(message) }, warn(message: string) { logs.push(message) }, debug() {} },
      now: () => 1000,
    })

    assert.deepEqual(await adapter.detect(), { available: true, command: 'orcad', detail: 'orcad-rpc' })
    tokenValue = undefined
    assert.deepEqual(await adapter.detect(), { available: false, detail: 'credential-missing' })
    tokenValue = ORCA_TOKEN

    const handle = await adapter.start({
      activityId: 'act_orcad',
      goal: 'Implement Orca task',
      instructions: 'Report evidence',
      adapter: 'orca-orcad',
    }, { workerRunId: 'wr_orca_orcad', botId: 'bot_1', signal: new AbortController().signal, attempt: 1 })
    assert.equal(handle.dispatchId, 'disp_1')
    assert.equal(handle.worktree, '/tmp/fake-orca-wt-1')
    const startCall = server.calls.find(call => call.method === 'orchestration.workerStart')
    assert.ok(startCall)
    const spec = String(startCall.params.spec)
    assert.match(spec, /Implement Orca task/)
    assert.match(spec, /Report evidence/)
    assert.equal(startCall.params.repo, 'repo-1')
    assert.equal(startCall.params.worktree, 'new-child')
    assert.equal(startCall.params.agent, 'opencode')
    assert.equal(startCall.params.setup, 'skip')
    assert.ok(activity.links.some(link => link.kind === 'dispatch' && link.value === 'dispatch:disp_1'))
    assert.ok(activity.links.some(link => link.kind === 'file' && String(link.value).includes('fake-orca-wt-1')))

    assert.equal((await adapter.status(handle)).state, 'running')
    server.states.set('disp_1', 'succeeded')
    const done = await adapter.status(handle)
    assert.equal(done.state, 'succeeded')
    assert.match(done.result?.summary ?? '', /Completed Orca task/)
    assert.ok(done.result?.evidence?.some(item => item.kind === 'dispatch' && item.ref === 'dispatch:disp_1'))
    assert.ok(done.result?.links?.some(item => item.kind === 'pr' && item.value.includes('/pull/9')))
    assert.ok(Buffer.byteLength(done.result?.summary ?? '', 'utf8') <= 4096)

    const attached = await adapter.attach({ dispatchId: 'disp_1' })
    assert.equal(attached?.dispatchId, 'disp_1')
    assert.equal(await adapter.attach({ dispatchId: 'disp_missing' }), undefined)
    assert.equal((adapter as unknown as { send?: unknown }).send, undefined)

    // Error classification: invalid argument is permanent; HTTP 5xx is retryable.
    server.nextError = { code: 'invalid_argument', message: 'bad request', retryable: false }
    await assert.rejects(adapter.status(handle), (error: unknown) => {
      assert.ok(error instanceof WorkerFailure)
      assert.equal(error.retryable, false)
      return true
    })
    server.nextError = { status: 503, code: 'unavailable', message: 'server busy' }
    await assert.rejects(adapter.status(handle), (error: unknown) => {
      assert.ok(error instanceof WorkerFailure)
      assert.equal(error.code, 'orca_upstream_unavailable')
      assert.equal(error.retryable, true)
      return true
    })

    await adapter.stop(handle, 'stop now')
    assert.equal(server.calls.some(call => call.method === 'orchestration.workerStop'), true)
    assert.equal(server.states.get('disp_1'), 'canceled')
    const allLogs = logs.join('\n')
    assert.equal(allLogs.includes(ORCA_TOKEN), false)
    assert.equal(JSON.stringify(handle).includes(ORCA_TOKEN), false)
    assert.equal(JSON.stringify(activity.links).includes(ORCA_TOKEN), false)
  } finally {
    await server.dispose()
  }
})

test('OrcaAdapter orcad detect reports auth and reachability failures cleanly', async () => {
  const server = new FakeOrcadHttpServer()
  await server.start()
  try {
    const base = { mode: 'orcad' as const, orcadUrl: server.baseUrl, credentialRef: 'ORCA_ORCAD_TOKEN', repo: 'repo-1', requestTimeoutMs: 3000, pollMs: 20 }
    const noRepo = new OrcaAdapter({ config: configWith({ ...base, repo: '' }), resolveCredential: () => ORCA_TOKEN })
    assert.deepEqual(await noRepo.detect(), { available: false, detail: 'orca-repo-not-configured' })
    const invalidUrl = new OrcaAdapter({ config: configWith({ ...base, orcadUrl: 'file:///tmp/x' }), resolveCredential: () => ORCA_TOKEN })
    assert.deepEqual(await invalidUrl.detect(), { available: false, detail: 'orca-invalid-url' })
    const wrongCred = new OrcaAdapter({
      config: configWith(base),
      resolveCredential: () => 'wrong-token',
      orcadTransport: new HttpOrcadTransport({ url: server.baseUrl, authToken: 'wrong-token', requestTimeoutMs: 3000 }),
    })
    assert.deepEqual(await wrongCred.detect(), { available: false, detail: 'orca-auth-failed' })
    const unreachable = new OrcaAdapter({
      config: configWith({ ...base, orcadUrl: 'http://127.0.0.1:1' }),
      resolveCredential: () => ORCA_TOKEN,
      orcadTransport: new HttpOrcadTransport({ url: 'http://127.0.0.1:1', authToken: ORCA_TOKEN, requestTimeoutMs: 300 }),
    })
    assert.deepEqual(await unreachable.detect(), { available: false, detail: 'orca-unreachable' })
  } finally {
    await server.dispose()
  }
})

test('Orcad transports follow the NDJSON WebSocket and HTTP bridge contracts and helpers bound output', async () => {
  assert.equal(normalizeOrcadWsUrl('http://127.0.0.1:6768'), 'ws://127.0.0.1:6768/')
  assert.equal(normalizeOrcadWsUrl('https://orca.example/base'), 'wss://orca.example/base')
  assert.equal(orcadErrorRetryable('unauthorized'), false)
  assert.equal(orcadErrorRetryable('orca_rpc_timeout'), true)

  class FakeSocket implements OrcadWebSocketLike {
    static last: FakeSocket | undefined
    onopen: (() => void) | null = null
    onmessage: ((event: { readonly data: unknown }) => void) | null = null
    onerror: ((event: unknown) => void) | null = null
    onclose: (() => void) | null = null
    url: string
    sent: string[] = []
    constructor(url: string) {
      this.url = url
      FakeSocket.last = this
    }
    send(data: string): void {
      this.sent.push(data)
      const frame = JSON.parse(data.trim()) as { readonly id?: string; readonly method?: string }
      queueMicrotask(() => {
        this.onmessage?.({ data: `${JSON.stringify({ id: frame.id, ok: true, result: { method: frame.method } })}\n` })
      })
    }
    close(): void {}
  }
  const transport = new WebSocketOrcadTransport({
    url: 'http://127.0.0.1:6768',
    authToken: 'ws-fake-token',
    WebSocketImpl: FakeSocket,
  })
  // onopen is driven after construction inside call(); wire it through a constructor shim.
  class AutoOpenSocket extends FakeSocket {
    constructor(url: string) {
      super(url)
      queueMicrotask(() => this.onopen?.())
    }
  }
  const autoTransport = new WebSocketOrcadTransport({
    url: 'http://127.0.0.1:6768',
    authToken: 'ws-fake-token',
    WebSocketImpl: AutoOpenSocket,
  })
  assert.deepEqual(await autoTransport.call('status.get', { a: 1 }), { method: 'status.get' })
  assert.equal(AutoOpenSocket.last?.url, 'ws://127.0.0.1:6768/')
  assert.equal(AutoOpenSocket.last?.sent.join('').includes('ws-fake-token'), true)
  void transport

  // Transcript helper picks the last assistant text and keeps result evidence bounded.
  assert.equal(lastAssistantText({ messages: [{ role: 'assistant', blocks: [{ type: 'text', text: 'first' }] }, { role: 'user', blocks: [{ type: 'text', text: 'x' }] }, { role: 'assistant', blocks: [{ type: 'text', text: 'last' }] }] }), 'last')
  const longResult = workerResultFromOrcad('disp_9', 'y'.repeat(9000))
  assert.ok(Buffer.byteLength(longResult.summary, 'utf8') <= 4096)
  assert.ok(longResult.evidence?.some(item => item.kind === 'dispatch' && item.ref === 'dispatch:disp_9'))
  assert.equal(longResult.links?.some(item => item.kind === 'dispatch'), true)

  // WebSocket error frames map to typed errors.
  class ErrorSocket extends FakeSocket {
    override send(data: string): void {
      const frame = JSON.parse(data.trim()) as { readonly id?: string }
      queueMicrotask(() => {
        this.onmessage?.({ data: `${JSON.stringify({ id: frame.id, ok: false, error: { code: 'invalid_argument', message: 'nope' } })}\n` })
      })
    }
  }
  class AutoErrorSocket extends ErrorSocket {
    constructor(url: string) {
      super(url)
      queueMicrotask(() => this.onopen?.())
    }
  }
  const errorTransport = new WebSocketOrcadTransport({
    url: 'ws://127.0.0.1:6768/rpc',
    authToken: 'ws-fake-token',
    WebSocketImpl: AutoErrorSocket,
  })
  await assert.rejects(errorTransport.call('orchestration.workerShow', {}), (error: unknown) => {
    assert.ok(error instanceof OrcadRpcError)
    assert.equal(error.code, 'invalid_argument')
    assert.equal(error.retryable, false)
    return true
  })
})

test('HttpOrcadTransport rejects bad config and HTTP auth/5xx responses with typed errors', async () => {
  assert.throws(() => new HttpOrcadTransport({ url: 'ftp://x', authToken: 't' }), OrcadRpcError)
  const server = new FakeOrcadHttpServer()
  await server.start()
  try {
    const wrong = new HttpOrcadTransport({ url: server.baseUrl, authToken: 'wrong' })
    await assert.rejects(wrong.call('status.get', {}), (error: unknown) => {
      assert.ok(error instanceof OrcadRpcError)
      assert.equal(error.code, 'orca_auth_failed')
      assert.equal(error.retryable, false)
      return true
    })
    server.nextError = { status: 502, code: 'bad_gateway', message: 'upstream' }
    const good = new HttpOrcadTransport({ url: server.baseUrl, authToken: ORCA_TOKEN })
    await assert.rejects(good.call('status.get', {}), (error: unknown) => {
      assert.ok(error instanceof OrcadRpcError)
      assert.equal(error.code, 'orca_upstream_unavailable')
      assert.equal(error.retryable, true)
      return true
    })
    server.responseDelayMs = 150
    const timeoutTransport = new HttpOrcadTransport({ url: server.baseUrl, authToken: ORCA_TOKEN, requestTimeoutMs: 20 })
    await assert.rejects(timeoutTransport.call('status.get', {}), (error: unknown) => {
      assert.ok(error instanceof OrcadRpcError)
      assert.equal(error.retryable, true)
      return true
    })
  } finally {
    await server.dispose()
  }
})
