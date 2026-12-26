import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  HttpMatterClient,
  MatterClientError,
  matterFrameFromSseBlock,
  normalizeMatterBaseUrl,
  parseMatterSseBlock,
} from '../src/host/matter-client.ts'
import { matterReconnectDelayMs } from '../src/host/matter-events.ts'
import { FAKE_MATTER_TOKEN, FakeMatterServer } from './matter-support.ts'

async function expectClientError(promise: Promise<unknown>, code: string): Promise<MatterClientError> {
  try {
    await promise
    assert.fail(`expected MatterClientError ${code}`)
  } catch (error) {
    assert.ok(error instanceof MatterClientError, `expected MatterClientError, got ${String(error)}`)
    assert.equal(error.code, code)
    return error
  }
}

test('SSE parser handles ids, data, heartbeats, CRLF, fieldsJson, and reset frames', () => {
  const parsed = parseMatterSseBlock('id: 12\nevent: issue/status\ndata: {"seq":12,"type":"issue/status","entityKind":"issue","entityId":"ISS-1","rev":3,"actorId":"USR-1","at":9,"fieldsJson":"{\\"status\\":{\\"from\\":\\"todo\\",\\"to\\":\\"done\\"}}"}')
  assert.ok(parsed)
  assert.equal(parsed.id, 12)
  assert.equal(parsed.event, 'issue/status')
  const frame = matterFrameFromSseBlock(parsed)
  assert.ok(frame)
  assert.equal(frame.seq, 12)
  assert.equal(frame.type, 'issue/status')
  assert.equal(frame.entityKind, 'issue')
  assert.equal(frame.entityId, 'ISS-1')
  assert.equal(frame.rev, 3)
  assert.equal(frame.actorId, 'USR-1')
  assert.deepEqual(frame.fields?.status, { from: 'todo', to: 'done' })

  assert.equal(parseMatterSseBlock(': ping'), undefined)
  assert.equal(matterFrameFromSseBlock({ data: '' }), undefined)

  const reset = matterFrameFromSseBlock({ id: 0, event: 'reset', data: '{"seq":0,"type":"reset","reset":true,"at":5}' })
  assert.ok(reset)
  assert.equal(reset.reset, true)
  assert.equal(reset.type, 'reset')
  assert.equal(reset.seq, 0)

  // CRLF blocks are normalized before parsing.
  const crlf = parseMatterSseBlock('id: 7\r\nevent: comment/created\r\ndata: {"seq":7,"type":"comment/created","entityKind":"issue","entityId":"ISS-2","fieldsJson":"{\\"commentId\\":{\\"to\\":\\"CMT-4\\"}}"}')
  assert.ok(crlf)
  const commentFrame = matterFrameFromSseBlock(crlf)
  assert.equal(commentFrame?.seq, 7)
  assert.deepEqual(commentFrame?.fields?.commentId, { to: 'CMT-4' })
})

test('reconnect backoff follows 1s→30s with jitter and cap', () => {
  const bases = [0, 1, 2, 3, 4, 5, 10].map(attempt => matterReconnectDelayMs(attempt, { rng: () => 0.5, jitterRatio: 0 }))
  assert.deepEqual(bases.slice(0, 6), [1000, 2000, 4000, 8000, 16000, 30000])
  assert.equal(bases[6], 30000)
  assert.equal(matterReconnectDelayMs(0, { rng: () => 0, baseMs: 1000, maxMs: 30000 }), 800)
  assert.equal(matterReconnectDelayMs(0, { rng: () => 1, baseMs: 1000, maxMs: 30000 }), 1200)
  assert.equal(matterReconnectDelayMs(5, { rng: () => 1, baseMs: 1000, maxMs: 30000 }), 36000)
  assert.throws(() => normalizeMatterBaseUrl(''), MatterClientError)
  assert.throws(() => normalizeMatterBaseUrl('http://user:pass@matter.example'), MatterClientError)
  assert.equal(normalizeMatterBaseUrl('http://127.0.0.1:3211/'), 'http://127.0.0.1:3211')
})

test('HttpMatterClient speaks real MCP tool names/args for get/create/status/comment/poll and classifies conflicts/gates', async () => {
  const server = new FakeMatterServer()
  const baseUrl = await server.start()
  try {
    const client = new HttpMatterClient({ baseUrl, token: async () => FAKE_MATTER_TOKEN })
    const created = await client.createIssue({
      requestId: 'activity:act_1:promote',
      title: 'Promote me',
      issueType: 'task',
      status: 'in_progress',
      md: 'Trace **act_1**',
    })
    assert.equal(created.id, 'ISS-1')
    assert.equal(created.status, 'in_progress')
    assert.equal(created.rev, 1)
    const replayCreate = await client.createIssue({
      requestId: 'activity:act_1:promote',
      title: 'Promote me',
      issueType: 'task',
      status: 'in_progress',
      md: 'Trace **act_1**',
    })
    assert.equal(replayCreate.id, 'ISS-1')
    assert.equal(server.issueIds().length, 1)
    const firstCall = server.mcpCalls.find(call => call.name === 'matter_issue' && call.args.action === 'create')
    assert.equal(firstCall?.args.requestId, 'activity:act_1:promote')
    assert.equal(firstCall?.args.issueType, 'task')

    const got = await client.getIssue('ISS-1')
    assert.equal(got.id, 'ISS-1')
    assert.equal(got.links.length, 0)

    const comment = await client.createComment({ issueId: 'ISS-1', md: 'Question?', requestId: 'activity:act_1:ask:evt_1' })
    assert.equal(comment.authorId, 'USR-bot')
    const replayComment = await client.createComment({ issueId: 'ISS-1', md: 'Question?', requestId: 'activity:act_1:ask:evt_1' })
    assert.equal(replayComment.id, comment.id)
    const commentCall = server.mcpCalls.find(call => call.name === 'matter_comment' && call.args.action === 'create')
    assert.deepEqual(commentCall?.args, {
      action: 'create', entityKind: 'issue', entityId: 'ISS-1', text: 'Question?', requestId: 'activity:act_1:ask:evt_1',
    })
    const listed = await client.listComments({ issueId: 'ISS-1' })
    assert.equal(listed.length, 1)
    assert.equal(listed[0]?.md, 'Question?')

    // Stale baseRev maps to matter/conflict with currentRev parsed from Matter's error text.
    server.humanSetStatusSilent('ISS-1', 'in_review')
    const conflict = await expectClientError(client.setStatus({ issueId: 'ISS-1', status: 'done', baseRev: 1, requestId: 'r1' }), 'matter/conflict')
    assert.equal(conflict.currentRev, 2)
    assert.equal(conflict.message.includes(FAKE_MATTER_TOKEN), false)

    // Close gate error maps to matter/gate.
    const gate = await expectClientError(client.setStatus({ issueId: 'ISS-1', status: 'done', baseRev: 2, requestId: 'r2' }), 'matter/gate')
    assert.equal(gate.message.includes(FAKE_MATTER_TOKEN), false)

    // Poll fallback reads matter_watch/poll and normalizes event/patch shapes.
    server.humanSetStatus('ISS-1', 'in_progress')
    const poll = await client.pollEvents({ since: 0 })
    assert.ok(poll.frames.length >= 2)
    assert.ok(poll.frames.some(frame => frame.type === 'comment/created'))
    assert.ok(poll.frames.some(frame => frame.type === 'issue/status'))
    assert.equal(poll.reset, false)
  } finally {
    await server.dispose()
  }
})

test('HttpMatterClient SSE uses Bearer PAT without cookies, yields frames, supports abort, and reports unsupported fallbacks', async () => {
  const server = new FakeMatterServer()
  const baseUrl = await server.start()
  try {
    const client = new HttpMatterClient({ baseUrl, token: FAKE_MATTER_TOKEN })
    const controller = new AbortController()
    const frames: unknown[] = []
    const iterator = client.followEvents({ since: 0, signal: controller.signal })
    const pump = (async () => {
      for await (const frame of iterator) {
        frames.push(frame)
        if (frame.type === 'issue/status') controller.abort()
      }
    })()
    // Wait for the SSE connection then push a human status event.
    await new Promise(resolve => setTimeout(resolve, 10))
    const issue = server.createIssueDirect('SSE issue')
    server.humanSetStatus(issue.id, 'in_progress')
    await pump
    assert.ok(frames.length >= 1)
    const sseRequest = server.requests.find(request => request.url.startsWith('/api/v1/events'))
    assert.equal(sseRequest?.authorization, `Bearer ${FAKE_MATTER_TOKEN}`)
    assert.equal(sseRequest?.cookie, undefined)
    assert.equal(sseRequest?.url.includes('since=0'), true)

    const missing = new HttpMatterClient({ baseUrl, token: async () => undefined })
    await expectClientError(missing.getIssue('ISS-1'), 'matter/not-ready')

    const wrong = new HttpMatterClient({ baseUrl, token: 'wrong-secret' })
    const unauthorized = await expectClientError(wrong.getIssue('ISS-1'), 'matter/unauthorized')
    assert.equal(unauthorized.message.includes('wrong-secret'), false)

    server.setSseStatus(405)
    const unsupportedController = new AbortController()
    const runUnsupported = (async () => {
      for await (const _frame of client.followEvents({ since: 0, signal: unsupportedController.signal })) {
        // no frames expected
      }
    })()
    await expectClientError(runUnsupported, 'matter/unsupported')
  } finally {
    await server.dispose()
  }
})
