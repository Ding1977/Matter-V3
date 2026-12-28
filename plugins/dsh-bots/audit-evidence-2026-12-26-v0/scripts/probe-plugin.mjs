/**
 * Temporary Host probe plugin for the isolated V0 DSH verification.
 *
 * It is copied into a disposable profile's node_modules for the duration of a
 * probe run and is never part of the product plugin. It uses only Host
 * services (sessionController, sessions, agents, tools, workspaceRegistry,
 * llm) plus the fixture adapter so no paid model is called.
 */
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

export const name = 'v0-probe-host'
export const inject = ['sessionController', 'sessions', 'agents', 'agentPresets', 'tools', 'llm', 'workspaceRegistry']

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value
  for (const key of Object.keys(value)) deepFreeze(value[key])
  return Object.freeze(value)
}

/** Same shape as `createUserMessage` from @deepseek-ai/dsh-llm, frozen for publication. */
function makeUserMessage(senderSessionId, text) {
  return deepFreeze({
    id: randomUUID(),
    role: 'user',
    content: [
      { type: 'text', text: `Session ${senderSessionId} sent a message: ` },
      { type: 'text', text },
    ],
    source: { kind: 'agent-message', form: 'relay', senderSessionId },
  })
}

function messageTexts(content) {
  if (!Array.isArray(content)) return []
  return content.flatMap(block => block && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])
}

function summarizeEvent(event) {
  if (event.type === 'user/message') {
    return {
      seq: event.seq,
      type: event.type,
      id: event.data.id,
      source: event.data.source,
      texts: messageTexts(event.data.content),
    }
  }
  if (event.type === 'assistant/message') {
    return {
      seq: event.seq,
      type: event.type,
      id: event.data.id,
      texts: messageTexts(event.data.content),
      source: event.data.source,
    }
  }
  if (event.type === 'agent/inbox/spliced') {
    return {
      seq: event.seq,
      type: event.type,
      target: event.data.target,
      inserted: (event.data.inserted ?? []).map(message => ({
        id: message.id,
        source: message.source,
        texts: messageTexts(message.content),
      })),
      removedCount: event.data.removedCount,
      outcome: event.data.outcome,
    }
  }
  if (event.type === 'agent-preset/selected' || event.type === 'permission/preset' || event.type === 'turn/start' || event.type === 'turn/end') {
    return { seq: event.seq, type: event.type, data: event.data }
  }
  return { seq: event.seq, type: event.type }
}

function agentMessages(session) {
  return session.snapshotEvents()
    .filter(event => event.type === 'user/message' && event.data.source?.kind === 'agent-message')
    .map(event => summarizeEvent(event))
}

function toolSnapshot(ctx, agent) {
  return ctx.tools.getAll(agent).map(tool => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    host: tool.host ?? 'local',
  }))
}

function summarizeToolResult(result) {
  return JSON.parse(JSON.stringify({
    isError: result.isError,
    value: result.value,
    error: result.error,
    content: result.content,
  }))
}

async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await sleep(25)
  }
  throw new Error(`timed out waiting for ${label}`)
}

class FixtureAdapter {
  constructor(log) {
    this.log = log
    this.calls = 0
    this.holdNext = false
    this.holdGate = undefined
    this.holding = false
    this.releaseHold = undefined
  }

  providerInfo(provider) {
    return { id: provider, name: 'V0 Fixture Adapter (no network)' }
  }

  providerRetryPolicy() {
    return undefined
  }

  async listModels(provider) {
    return [{ id: 'v0-fixture-model', name: 'V0 Fixture Model' }]
  }

  async resolveModel(provider, model) {
    return { provider, id: model, name: model }
  }

  async prepareCall(provider, model, signal) {
    return {
      model: await this.resolveModel(provider, model, signal),
      stream: options => this.stream(options),
    }
  }

  holdNextCall() {
    this.holdNext = true
    this.holdGate = new Promise(resolve => { this.releaseHold = resolve })
    return this.holdGate
  }

  release() {
    this.holdNext = false
    this.holding = false
    const release = this.releaseHold
    this.releaseHold = undefined
    release?.()
  }

  async *stream(options) {
    const callIndex = ++this.calls
    this.log.push({
      event: 'fixture-stream',
      callIndex,
      provider: options.provider,
      model: options.model,
      toolCount: Array.isArray(options.tools) ? options.tools.length : 0,
      messages: (options.messages ?? []).map(message => ({
        role: message.role,
        texts: messageTexts(message.content ?? []),
      })),
    })
    if (this.holdNext) {
      const gate = this.holdGate
      this.holdNext = false
      this.holding = true
      await new Promise((resolve, reject) => {
        const signal = options.signal
        if (signal?.aborted) { reject(signal.reason ?? new Error('aborted')); return }
        const onAbort = () => { reject(signal.reason ?? new Error('aborted')) }
        signal?.addEventListener('abort', onAbort, { once: true })
        gate.then(() => { signal?.removeEventListener('abort', onAbort); resolve() })
      }).finally(() => { this.holding = false })
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: `V0 fixture response #${callIndex}` } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export function apply(ctx) {
  const adapterLog = []
  const adapter = new FixtureAdapter(adapterLog)
  ctx.llm.registerAdapter(['v0-fixture'], adapter)
  const outPath = process.env['V0_PROBE_OUT']
  if (!outPath) return
  const mode = process.env['V0_PROBE_MODE'] ?? 'internal'
  const sessionA = process.env['V0_SESSION_A']
  const sessionB = process.env['V0_SESSION_B']

  const write = (value) => {
    writeFileSync(outPath, JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? String(item) : item, 2) + '\n')
  }

  const run = async () => {
    await sleep(250)
    const statusLog = []
    const insertLog = []
    const eventTypes = []
    ctx.on('agent/status', ({ agent, status }) => {
      if (agent.id === sessionA || agent.id === sessionB || agent.id.includes('subagent')) {
        statusLog.push({ id: agent.id, status, at: Date.now() })
      }
    })
    ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      if (agent.id === sessionA || agent.id === sessionB) {
        insertLog.push({ id: agent.id, messageId: message.id, source: message.source, texts: messageTexts(message.content) })
      }
    })
    ctx.on('session/event', (session, event) => {
      if (session.id === sessionA || session.id === sessionB || session.id.includes('subagent')) {
        eventTypes.push({ id: session.id, seq: event.seq, type: event.type })
      }
    })

    if (mode === 'internal') {
      const result = { mode, startedAt: new Date().toISOString() }
      const foundA = await ctx.sessionController.resolveAgent(sessionA)
      if ('error' in foundA) throw new Error(`resolve A failed: ${JSON.stringify(foundA.error)}`)
      const foundB = await ctx.sessionController.resolveAgent(sessionB)
      if ('error' in foundB) throw new Error(`resolve B failed: ${JSON.stringify(foundB.error)}`)
      const a = foundA.agent
      const b = foundB.agent
      result.toolRowEnabled = ctx.tools.get('session_send_message') !== undefined || ctx.tools.getAll(a).some(tool => tool.name === 'session_send_message')
      result.toolsForA = toolSnapshot(ctx, a)
      result.toolsForB = toolSnapshot(ctx, b)
      result.headers = { A: a.session.header, B: b.session.header }
      result.initial = {
        A: { status: a.status, events: a.session.snapshotEvents().map(summarizeEvent) },
        B: { status: b.status, events: b.session.snapshotEvents().map(summarizeEvent) },
      }

      // 1) Idle recipient: followup wakes a new turn.
      adapterLog.length = 0
      statusLog.length = 0
      insertLog.length = 0
      const seqBeforeIdle = b.session.seq
      const idleMessage = makeUserMessage(sessionA, 'V0-V4 idle followup probe')
      b.followup(idleMessage)
      await b.whenIdle()
      const idleFlush = await ctx.sessions.flush(b.session)
      result.idleWake = {
        messageId: idleMessage.id,
        flush: idleFlush,
        statusTransitions: statusLog.map(entry => entry.status),
        newEvents: b.session.snapshotEvents().slice(Number(seqBeforeIdle)).map(summarizeEvent),
        adapterCalls: adapterLog.map(entry => entry.event === 'fixture-stream' ? { callIndex: entry.callIndex, lastMessages: entry.messages.slice(-2) } : entry),
        agentMessages: agentMessages(b.session).filter(item => item.id === idleMessage.id),
      }

      // 2) Running recipient: steer is claimed at the next input/step boundary.
      adapterLog.length = 0
      statusLog.length = 0
      insertLog.length = 0
      const holdGate = adapter.holdNextCall()
      const seqBeforeSteer = b.session.seq
      const baseMessage = makeUserMessage(sessionA, 'V0-V4 running base message')
      const steerMessage = makeUserMessage(sessionA, 'V0-V4 steer at next boundary')
      b.steer(baseMessage)
      await waitFor(() => b.status === 'running' && adapter.holding === true, 5000, 'B running and fixture holding')
      const beforeSecondSteer = b.session.snapshotEvents().slice(Number(seqBeforeSteer)).map(summarizeEvent)
      b.steer(steerMessage)
      await sleep(100)
      const whileRunning = b.session.snapshotEvents().slice(Number(seqBeforeSteer)).map(summarizeEvent)
      const steerUserMessageBeforeRelease = whileRunning.filter(event => event.type === 'user/message' && event.id === steerMessage.id)
      const steerInboxBeforeRelease = whileRunning.filter(event => event.type === 'agent/inbox/spliced' && (event.inserted ?? []).some(item => item.id === steerMessage.id))
      adapter.release()
      await holdGate
      await b.whenIdle()
      const runningFlush = await ctx.sessions.flush(b.session)
      result.runningSteer = {
        baseMessageId: baseMessage.id,
        steerMessageId: steerMessage.id,
        flush: runningFlush,
        statusTransitions: statusLog.map(entry => entry.status),
        beforeSecondSteer,
        steerUserMessageBeforeRelease,
        steerInboxBeforeRelease,
        afterRelease: b.session.snapshotEvents().slice(Number(seqBeforeSteer)).map(summarizeEvent),
        adapterCalls: adapterLog.filter(entry => entry.event === 'fixture-stream').map(entry => entry.callIndex),
      }

      // 3) Running recipient: followup waits for the next turn.
      adapterLog.length = 0
      statusLog.length = 0
      insertLog.length = 0
      const secondHold = adapter.holdNextCall()
      const seqBeforeFollowup = b.session.seq
      const runningMessage = makeUserMessage(sessionA, 'V0-V4 running turn base')
      const queuedMessage = makeUserMessage(sessionA, 'V0-V4 followup queued for next turn')
      b.followup(runningMessage)
      await waitFor(() => b.status === 'running' && adapter.holding === true, 5000, 'B running for followup boundary')
      b.followup(queuedMessage)
      await sleep(100)
      const whileRunningFollowup = b.session.snapshotEvents().slice(Number(seqBeforeFollowup)).map(summarizeEvent)
      const queuedUserMessageBeforeRelease = whileRunningFollowup.filter(event => event.type === 'user/message' && event.id === queuedMessage.id)
      const queuedInboxBeforeRelease = whileRunningFollowup.filter(event => event.type === 'agent/inbox/spliced' && (event.inserted ?? []).some(item => item.id === queuedMessage.id))
      adapter.release()
      await secondHold
      await b.whenIdle()
      const followupFlush = await ctx.sessions.flush(b.session)
      result.runningFollowup = {
        runningMessageId: runningMessage.id,
        queuedMessageId: queuedMessage.id,
        flush: followupFlush,
        statusTransitions: statusLog.map(entry => entry.status),
        queuedUserMessageBeforeRelease,
        queuedInboxBeforeRelease,
        afterRelease: b.session.snapshotEvents().slice(Number(seqBeforeFollowup)).map(summarizeEvent),
        adapterCalls: adapterLog.filter(entry => entry.event === 'fixture-stream').map(entry => entry.callIndex),
      }

      result.finalB = {
        agentMessages: agentMessages(b.session),
        eventsCount: b.session.snapshotEvents().length,
      }
      result.rawLogTail = { adapter: adapterLog, inserts: insertLog, eventTypesTail: eventTypes.slice(-30) }
      result.finishedAt = new Date().toISOString()
      write(result)
      return
    }

    if (mode === 'boundaries') {
      const result = { mode, startedAt: new Date().toISOString() }
      const foundA = await ctx.sessionController.resolveAgent(sessionA)
      if ('error' in foundA) throw new Error(`resolve A failed: ${JSON.stringify(foundA.error)}`)
      const foundB = await ctx.sessionController.resolveAgent(sessionB)
      if ('error' in foundB) throw new Error(`resolve B failed: ${JSON.stringify(foundB.error)}`)
      const a = foundA.agent
      const b = foundB.agent
      result.restart = {
        headers: { A: a.session.header, B: b.session.header },
        agentPresets: await ctx.agentPresets.remoteExportList(),
        A: { status: a.status, events: a.session.snapshotEvents().map(summarizeEvent), agentMessages: agentMessages(a.session) },
        B: { status: b.status, events: b.session.snapshotEvents().map(summarizeEvent), agentMessages: agentMessages(b.session) },
        archivedSessionIds: ctx.workspaceRegistry.archivedSessionIds,
      }
      result.tools = {
        A: toolSnapshot(ctx, a),
        B: toolSnapshot(ctx, b),
        sessionSendMessage: toolSnapshot(ctx, a).find(tool => tool.name === 'session_send_message') ?? null,
      }
      result.toolRow = {
        get: ctx.tools.get('session_send_message') !== undefined,
      }

      const sendTool = async (caller, targetId, text, signal = new AbortController().signal) => {
        const callId = `v0-call-${randomUUID()}`
        const batch = await ctx.tools.execute({
          calls: [{
            type: 'tool-call',
            id: callId,
            name: 'session_send_message',
            arguments: JSON.stringify({ session_id: targetId, message: text }),
          }],
          signal,
          agent: caller,
        })
        return summarizeToolResult(batch.results[0].result)
      }

      // self target
      const beforeSelf = b.session.snapshotEvents().length
      result.selfTarget = await sendTool(a, sessionA, 'V0-V5 self send')
      result.selfTargetBEventsUnchanged = b.session.snapshotEvents().length === beforeSelf

      // blank message
      result.blankMessage = await sendTool(a, sessionB, '   ')

      // tool delivery A -> B (no model-visible call; direct tool execution on the real registered tool)
      adapterLog.length = 0
      statusLog.length = 0
      const beforeTool = b.session.snapshotEvents().length
      const toolDelivery = await sendTool(a, sessionB, 'V0-V5 tool-path preflight message')
      await b.whenIdle()
      const toolFlush = await ctx.sessions.flush(b.session)
      const newEvents = b.session.snapshotEvents().slice(beforeTool).map(summarizeEvent)
      result.toolDelivery = {
        result: toolDelivery,
        flush: toolFlush,
        newEvents,
        agentMessages: agentMessages(b.session),
        adapterCalls: adapterLog.filter(entry => entry.event === 'fixture-stream').map(entry => entry.callIndex),
        statusTransitions: statusLog.map(entry => entry.status),
      }
      result.noAutoReplyFromB = agentMessages(a.session).length === result.restart.A.agentMessages.length

      // rapid sends (no rate/hop limit observed locally)
      const beforeRapid = b.session.snapshotEvents().length
      const rapid = []
      for (let index = 1; index <= 3; index += 1) {
        rapid.push(await sendTool(a, sessionB, `V0-V5 rapid send ${index}`))
      }
      await b.whenIdle()
      await ctx.sessions.flush(b.session)
      result.rapidSends = {
        receipts: rapid,
        newAgentMessages: agentMessages(b.session).slice(-3),
        newUserEventCount: b.session.snapshotEvents().slice(beforeRapid).filter(event => event.type === 'user/message').length,
      }

      // archive target
      await ctx.workspaceRegistry.archiveSession(sessionB)
      const archivedBefore = [...ctx.workspaceRegistry.archivedSessionIds]
      const beforeArchiveAttempt = b.session.snapshotEvents().length
      const archiveFirst = await sendTool(a, sessionB, 'V0-V5 archived target')
      const archiveSecond = await sendTool(a, sessionB, 'V0-V5 archived target again')
      result.archiveTarget = {
        archivedBefore,
        archivedAfter: [...ctx.workspaceRegistry.archivedSessionIds],
        first: archiveFirst,
        second: archiveSecond,
        bEventsUnchanged: b.session.snapshotEvents().length === beforeArchiveAttempt,
        bStillArchived: ctx.workspaceRegistry.archivedSessionIds.includes(sessionB),
      }
      await ctx.workspaceRegistry.unarchiveSession(sessionB)
      result.archiveTarget.unarchived = ctx.workspaceRegistry.archivedSessionIds.includes(sessionB) === false

      // subagent target unavailable
      const childId = `session-v0-subagent-${randomUUID()}`
      const childHandle = await ctx.agents.create({
        sessionId: childId,
        agentOptions: { provider: 'v0-fixture', model: 'v0-fixture-model' },
        meta: {
          cwd: b.session.header.cwd,
          origin: 'subagent',
          parentSession: sessionB,
          delegationDepth: 1,
        },
      })
      const child = childHandle.agent
      const childBefore = child.session.snapshotEvents().length
      const childTool = await sendTool(a, childId, 'V0-V5 subagent target')
      await sleep(100)
      result.subagentTarget = {
        childId,
        childHeader: child.session.header,
        result: childTool,
        childEventsUnchanged: child.session.snapshotEvents().length === childBefore,
        childUserMessages: agentMessages(child.session),
      }
      await childHandle.dispose()

      // cancellation before acceptance
      const preAborted = new AbortController()
      preAborted.abort(new DOMException('V0 cancel before acceptance', 'AbortError'))
      const beforeCancel = b.session.snapshotEvents().length
      result.cancelBeforeAcceptance = {
        result: await sendTool(a, sessionB, 'V0-V5 cancelled before acceptance', preAborted.signal),
        bEventsUnchanged: b.session.snapshotEvents().length === beforeCancel,
      }

      // cancellation triggered during inbox acceptance: message stays delivered
      const duringController = new AbortController()
      let trigger = true
      const offInsert = ctx.on('agent/inbox/inserted', ({ agent, message }) => {
        if (trigger && agent.id === sessionB && messageTexts(message.content).includes('V0-V5 cancel during acceptance')) {
          trigger = false
          duringController.abort(new DOMException('V0 cancel after acceptance', 'AbortError'))
        }
      })
      const duringResult = await sendTool(a, sessionB, 'V0-V5 cancel during acceptance', duringController.signal)
      offInsert()
      await b.whenIdle()
      await ctx.sessions.flush(b.session)
      result.cancelDuringAcceptance = {
        result: duringResult,
        delivered: agentMessages(b.session).filter(item => item.texts.includes('V0-V5 cancel during acceptance')),
      }

      // cancellation of an already accepted running turn does not retract the user message
      const cancelHold = adapter.holdNextCall()
      const cancelMessage = makeUserMessage(sessionA, 'V0-V5 cancel running keeping inbox message')
      b.followup(cancelMessage)
      await waitFor(() => b.status === 'running' && adapter.holding === true, 5000, 'B running for cancel')
      const cancelReturn = ctx.sessionController.cancel({ sessionId: sessionB })
      await b.whenIdle()
      adapter.release()
      await cancelHold.catch(() => {})
      await ctx.sessions.flush(b.session)
      result.cancelRunningTurn = {
        cancelReturn,
        messageStillLogged: agentMessages(b.session).some(item => item.id === cancelMessage.id),
        lastEvents: b.session.snapshotEvents().slice(-12).map(summarizeEvent),
      }

      result.finalFlush = {
        A: await ctx.sessions.flush(a.session),
        B: await ctx.sessions.flush(b.session),
      }
      result.finalB = {
        agentMessages: agentMessages(b.session),
        eventsCount: b.session.snapshotEvents().length,
      }
      result.finishedAt = new Date().toISOString()
      write(result)
      return
    }

    if (mode === 'v6') {
      const result = { mode, startedAt: new Date().toISOString() }
      const infoPath = process.env['V0_MATTER_INFO']
      if (!infoPath) throw new Error('missing V0_MATTER_INFO env')
      const { readFileSync } = await import('node:fs')
      const info = JSON.parse(readFileSync(infoPath, 'utf8'))
      const matterBase = info.baseUrl
      const channelId = info.channelId
      const botToken = info.botToken
      const workerToken = info.workerToken
      const assigneeId = info.assigneeId
      if (!matterBase || !botToken || !workerToken) throw new Error('missing fake matter info fields')
      const foundA = await ctx.sessionController.resolveAgent(sessionA)
      if ('error' in foundA) throw new Error(`resolve A failed: ${JSON.stringify(foundA.error)}`)
      const a = foundA.agent

      // 1) Open the Matter channel event SSE stream as the Bot participant (same wire contract as `GET /api/v1/agent-channels/events`).
      const sseAbort = new AbortController()
      const rawEvents = []
      const sseResponse = await fetch(`${matterBase}/api/v1/agent-channels/events?since=0`, {
        headers: { authorization: `Bearer ${botToken}`, accept: 'text/event-stream' },
        signal: sseAbort.signal,
      })
      result.sseStatus = sseResponse.status
      const reader = sseResponse.body.getReader()
      const decoder = new TextDecoder()
      const sseTask = (async () => {
        let buffer = ''
        try {
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            const frames = buffer.split('\n\n')
            buffer = frames.pop() ?? ''
            for (const frame of frames) {
              const dataLine = frame.split('\n').find(line => line.startsWith('data: '))
              if (dataLine === undefined) continue
              const parsed = JSON.parse(dataLine.slice(6))
              if (Object.hasOwn(parsed, 'type')) rawEvents.push(parsed)
            }
          }
        } catch (error) {
          if (!sseAbort.signal.aborted) result.sseError = String(error)
        }
      })()

      // 2) Outbound: Bot as channel participant posts a message and requests a Handoff via MCP `matter_channel`.
      const mcp = async (action, args) => {
        const response = await fetch(`${matterBase}/mcp`, {
          method: 'POST',
          headers: { authorization: `Bearer ${botToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'matter_channel', arguments: { action, ...args } } }),
        })
        const payload = await response.json()
        if (payload.error) throw new Error(`MCP error ${JSON.stringify(payload.error)}`)
        if (payload.result?.isError) throw new Error(payload.result.content?.[0]?.text ?? 'MCP error')
        return JSON.parse(payload.result.content[0].text)
      }
      const workerRpc = async (operation, input) => {
        const response = await fetch(`${matterBase}/api/v1/agent-worker`, {
          method: 'POST',
          headers: { authorization: `Bearer ${workerToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ operation, ...input }),
        })
        const payload = await response.json()
        if (!response.ok || payload.ok !== true) throw new Error(`worker RPC error ${JSON.stringify(payload)}`)
        return payload.result
      }

      result.postMessage = await mcp('post', { channelId, requestId: 'v0-v6-post-1', bodyMd: 'V0 V6 bot message from isolated DSH Host' })
      result.requestHandoff = await mcp('request', { channelId, assigneeId, bodyMd: 'V0 V6 handoff from isolated DSH Host', requestId: 'v0-v6-request-1', maxAttempts: 2 })
      const handoffId = result.requestHandoff.handoff.id
      const accepted = await workerRpc('accept', { requestId: 'v0-v6-accept-1', handoffId })
      result.workerApproval = await workerRpc('requestPermission', { requestId: 'v0-v6-perm-1', handoffId, leaseVersion: accepted.leaseVersion, toolTitle: 'fixture bash tool' })
      result.workerComplete = await workerRpc('complete', {
        requestId: 'v0-v6-complete-1', handoffId, leaseVersion: accepted.leaseVersion,
        bodyMd: 'V0 V6 worker result', usage: { tokenUnits: 321, toolCalls: 4, costMicros: 7654, source: 'v0-fixture-worker' },
      })

      // 3) Read model & MCP reads from the Bot participant identity.
      result.getHandoff = await mcp('getHandoff', { handoffId })
      result.readAfterResult = await mcp('read', { channelId, since: 0, limit: 100 })
      result.detail = await fetch(`${matterBase}/api/v1/agent-channels/${channelId}`, { headers: { authorization: `Bearer ${botToken}` } }).then(r => r.json())

      // 4) Wait for the SSE feed to deliver all channel/* and handoff/* frames.
      const expectedTypes = ['channel/message', 'handoff/queued', 'handoff/leased', 'handoff/approval-requested', 'handoff/completed']
      await waitFor(() => expectedTypes.every(type => rawEvents.some(event => event.type === type)), 8000, 'SSE event types')
      sseAbort.abort()
      await sseTask.catch(() => {})
      result.sseEvents = rawEvents

      // 5) Route each channel/* / handoff/* frame into Bot Home session A via the native Host delivery path
      //    (resolveAgent + createUserMessage + followup + sessions.flush), with a producer-declared
      //    message source kind (same merge-extensible mechanism as dsh-bots-wake / webhook).
      await a.whenIdle()
      const beforeSeq = a.session.seq
      const statusLog = []
      ctx.on('agent/status', ({ agent, status }) => { if (agent.id === sessionA) statusLog.push({ status, at: Date.now() }) })
      const delivered = []
      for (const frame of rawEvents.filter(event => event.type.startsWith('channel/') || event.type.startsWith('handoff/'))) {
        const text = `Matter channel event ${frame.type} seq=${frame.seq}: ${JSON.stringify(frame.payload)}`
        const message = deepFreeze({
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: `Channel ${frame.channelId} delivered an event: ` }, { type: 'text', text }],
          source: {
            kind: 'v0-matter-channel-event',
            form: 'notice',
            summary: `Matter ${frame.type} on ${frame.channelId}`,
            eventType: frame.type,
            eventSeq: frame.seq,
            channelId: frame.channelId,
          },
        })
        a.followup(message)
        delivered.push({ frameType: frame.type, messageId: message.id })
      }
      await a.whenIdle()
      const flush = await ctx.sessions.flush(a.session)
      result.botHome = {
        flush,
        statusTransitions: statusLog.map(entry => entry.status),
        delivered,
        newEvents: a.session.snapshotEvents().slice(Number(beforeSeq)).map(summarizeEvent),
        channelUserMessages: a.session.snapshotEvents()
          .slice(Number(beforeSeq))
          .filter(event => event.type === 'user/message' && event.data.source?.kind === 'v0-matter-channel-event')
          .map(event => ({ seq: event.seq, id: event.data.id, source: event.data.source, texts: messageTexts(event.data.content) })),
      }
      result.finalFlushA = await ctx.sessions.flush(a.session)
      result.finishedAt = new Date().toISOString()
      write(result)
      return
    }

    if (mode === 'v6real') {
      // Real Matter CHN-2 write smoke (owner-approved 2026-12-26):
      //   1) baseline read-only snapshot of CHN-2 and CHN-1 counts,
      //   2) Bot (USR-3) posts one tagged message and requests one tagged Handoff on CHN-2,
      //   3) read back the message and Handoff status, then cancel the Handoff (no independent channel.work worker identity is available),
      //   4) open channel-event SSE from the pre-write cursor and collect our channel/message + handoff/* events,
      //   5) route those events into Bot Home session A through the native Host delivery path.
      // Token values are read from credential files into memory only and never returned or written.
      const result = { mode, startedAt: new Date().toISOString() }
      if (process.env['V0_REAL_WRITE_APPROVED'] !== '1') throw new Error('v6real requires V0_REAL_WRITE_APPROVED=1')
      const { readFileSync } = await import('node:fs')
      const matterBase = process.env['V0_MATTER_BASE'] ?? 'http://192.168.3.153:3211'
      const channelId = process.env['V0_CHANNEL_ID'] ?? 'CHN-2'
      const assigneeId = process.env['V0_ASSIGNEE_ID'] ?? 'USR-1'
      const marker = process.env['V0_MARKER']
      const botTokenFile = process.env['V0_MATTER_BOT_TOKEN_FILE']
      if (!marker || !botTokenFile) throw new Error('v6real requires V0_MARKER and V0_MATTER_BOT_TOKEN_FILE')
      const botToken = readFileSync(botTokenFile, 'utf8').trim()
      if (!botToken) throw new Error('bot token file empty')
      result.target = { matterBase, channelId, assigneeId, marker, botTokenFile, botTokenValueRecorded: false }

      const botFetch = (path, init = {}) => fetch(`${matterBase}${path}`, {
        ...init,
        headers: {
          accept: 'application/json',
          ...(init.headers ?? {}),
          authorization: `Bearer ${botToken}`,
        },
        signal: AbortSignal.timeout(15_000),
      })
      const callTool = async (name, args) => {
        const response = await botFetch('/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        })
        const payload = await response.json()
        if (payload.error) throw new Error(`MCP error ${JSON.stringify(payload.error)}`)
        if (payload.result?.isError) throw new Error(payload.result.content?.[0]?.text ?? 'MCP tool error')
        return JSON.parse(payload.result.content[0].text)
      }
      const mcp = (action, args) => callTool('matter_channel', { action, ...args })
      const getJson = async path => {
        const response = await botFetch(path)
        const payload = await response.json()
        return { status: response.status, ok: payload?.ok === true, payload }
      }
      const messageSummary = message => ({
        id: message.id, channelId: message.channelId, seq: message.seq, senderId: message.senderId,
        kind: message.kind, bodyMd: message.bodyMd, createdAt: message.createdAt,
        ...(message.replyToMessageId === undefined ? {} : { replyToMessageId: message.replyToMessageId }),
        ...(message.requestMessageId === undefined ? {} : { requestMessageId: message.requestMessageId }),
      })
      const handoffSummary = handoff => ({
        id: handoff.id, channelId: handoff.channelId, requestMessageId: handoff.requestMessageId,
        rootRequestMessageId: handoff.rootRequestMessageId, chainDepth: handoff.chainDepth,
        requesterId: handoff.requesterId, assigneeId: handoff.assigneeId, status: handoff.status,
        attemptCount: handoff.attemptCount, maxAttempts: handoff.maxAttempts, leaseVersion: handoff.leaseVersion,
        ...(handoff.leaseExpiresAt === undefined ? {} : { leaseExpiresAt: handoff.leaseExpiresAt }),
        ...(handoff.resultMessageId === undefined ? {} : { resultMessageId: handoff.resultMessageId }),
        ...(handoff.errorCode === undefined ? {} : { errorCode: handoff.errorCode }),
        createdAt: handoff.createdAt, updatedAt: handoff.updatedAt,
        ...(handoff.terminalAt === undefined ? {} : { terminalAt: handoff.terminalAt }),
      })

      // 1) Baseline read-only counts from the Matter read model.
      //    CHN-1 is inspected through its detail endpoint only (no /messages call, because readMessages advances
      //    the caller's channel cursor and CHN-1 must stay untouched).
      const snapshotChannels = async () => {
        const out = {}
        for (const id of ['CHN-1', channelId]) {
          const detail = await getJson(`/api/v1/agent-channels/${id}`)
          const d = detail.payload?.result ?? {}
          const base = {
            status: detail.status,
            name: d.channel?.name,
            handoffIds: (d.handoffs ?? []).map(h => ({ id: h.id, status: h.status })),
            usageCount: (d.usage ?? []).length,
            approvalCount: (d.approvals ?? []).length,
            cursor: d.cursor,
            participants: (d.participants ?? []).map(p => ({ memberId: p.memberId, role: p.role })),
          }
          if (id === channelId) {
            const messages = await getJson(`/api/v1/agent-channels/${id}/messages?since=0&limit=100`)
            base.messageCount = messages.payload?.result?.messages?.length ?? null
            base.lastMessageId = messages.payload?.result?.messages?.at(-1)?.id ?? null
            base.lastSeq = messages.payload?.result?.nextSeq ?? null
          }
          out[id] = base
        }
        return out
      }
      result.before = await snapshotChannels()

      // Compute the outbox head so SSE observes only this smoke's events.
      let baselineCursor = 0
      for (let index = 0; index < 100; index += 1) {
        const batch = await callTool('matter_watch', { action: 'poll', since: baselineCursor, limit: 200 })
        if (batch.reset === true) { baselineCursor = 0; continue }
        const next = typeof batch.next === 'number' ? batch.next : baselineCursor
        if (next === baselineCursor) break
        baselineCursor = next
      }
      result.sseBaselineCursor = baselineCursor

      // 2) Subscribe to the channel event SSE stream before writing.
      const sseAbort = new AbortController()
      const rawEvents = []
      const sseResponse = await fetch(`${matterBase}/api/v1/agent-channels/events?since=${baselineCursor}`, {
        headers: { authorization: `Bearer ${botToken}`, accept: 'text/event-stream' },
        signal: sseAbort.signal,
      })
      result.sseStatus = sseResponse.status
      const sseReader = sseResponse.body.getReader()
      const sseDecoder = new TextDecoder()
      let sseReady = false
      const sseTask = (async () => {
        let buffer = ''
        try {
          while (true) {
            const { value, done } = await sseReader.read()
            if (done) break
            buffer += sseDecoder.decode(value, { stream: true })
            const frames = buffer.split('\n\n')
            buffer = frames.pop() ?? ''
            for (const frame of frames) {
              const dataLine = frame.split('\n').find(line => line.startsWith('data: '))
              if (dataLine === undefined) continue
              const parsed = JSON.parse(dataLine.slice(6))
              if (Object.hasOwn(parsed, 'type')) rawEvents.push(parsed)
              else if (Object.hasOwn(parsed, 'since')) sseReady = true
            }
          }
        } catch (error) {
          if (!sseAbort.signal.aborted) result.sseError = String(error)
        }
      })()
      await waitFor(() => sseReady, 5000, 'Matter SSE ready frame')

      // 3) Bot (USR-3, channel participant/requester) writes one tagged message and one tagged Handoff.
      const stamp = Date.now()
      const postRequestId = `v0-real-post-${stamp}`
      result.postMessage = await mcp('post', {
        channelId, requestId: postRequestId,
        bodyMd: `${marker} V0 real CHN-2 smoke`,
      })
      const requestId = `v0-real-request-${stamp}`
      result.requestHandoff = await mcp('request', {
        channelId, assigneeId, requestId,
        bodyMd: `${marker} V0 real CHN-2 handoff smoke`,
        maxAttempts: 1,
      })
      const handoffId = result.requestHandoff.handoff?.id
      if (!handoffId) throw new Error('requestHandoff returned no handoff id')

      // 4) Observe queued (read back) before transitioning the Handoff.
      result.afterRequest = {
        getHandoff: await mcp('getHandoff', { handoffId }),
        handoff: handoffSummary(result.requestHandoff.handoff),
      }

      // 5) No independent channel.work worker identity is available for CHN-2 (assignee USR-1 has no channel.work PAT;
      //    the only channel.work PAT belongs to the requester USR-3, and requestHandoff forbids requester == assignee).
      //    Exercise the public cancel path as requester and record the terminal state.
      const cancelRequestId = `v0-real-cancel-${stamp}`
      result.cancelHandoff = await mcp('cancel', { requestId: cancelRequestId, handoffId })
      result.handoff = handoffSummary(result.cancelHandoff)

      // 6) Read model and MCP read-back of the tagged writes.
      result.mcpRead = await mcp('read', { channelId, since: 0, limit: 100 })
      const taggedMessages = (result.mcpRead.messages ?? []).filter(message => typeof message.bodyMd === 'string' && message.bodyMd.includes(marker))
      result.taggedMessages = taggedMessages.map(messageSummary)
      result.httpMessages = (await getJson(`/api/v1/agent-channels/${channelId}/messages?since=0&limit=100`)).payload?.result?.messages
        ?.filter(message => typeof message.bodyMd === 'string' && message.bodyMd.includes(marker)).map(messageSummary)
      const detail = await getJson(`/api/v1/agent-channels/${channelId}`)
      const d = detail.payload?.result ?? {}
      result.channelDetail = {
        status: detail.status,
        channel: d.channel,
        participants: d.participants,
        workers: d.workers,
        ourHandoffs: (d.handoffs ?? []).filter(item => item.id === handoffId).map(handoffSummary),
        ourUsage: (d.usage ?? []).filter(item => item.handoffId === handoffId),
        ourApprovals: (d.approvals ?? []).filter(item => item.handoffId === handoffId),
        usageCount: (d.usage ?? []).length,
        approvalCount: (d.approvals ?? []).length,
        cursor: d.cursor,
      }
      result.getHandoffAfter = handoffSummary(await mcp('getHandoff', { handoffId }))

      // 7) Wait for the SSE frames of this smoke's writes.
      const expectedEventTypes = ['channel/message', 'handoff/queued', 'handoff/canceled']
      await waitFor(
        () => expectedEventTypes.every(type => rawEvents.some(event => event.type === type && (event.payload?.messageId === result.postMessage.id || event.payload?.handoffId === handoffId || event.payload?.channelId === channelId))),
        8000,
        'our SSE events',
      )
      // Let one more tick pass in case a duplicate event arrives, then stop SSE.
      await sleep(600)
      sseAbort.abort()
      await sseTask.catch(() => {})
      result.sseEvents = rawEvents.filter(event => event.channelId === channelId || event.payload?.channelId === channelId)
      result.sseChannelsSeen = [...new Set(rawEvents.map(event => event.channelId ?? event.payload?.channelId).filter(Boolean))]

      // 8) After snapshot (read-only) for CHN-1 untouched and CHN-2 deltas.
      result.after = await snapshotChannels()

      // 9) Route this smoke's channel/* and handoff/* events into Bot Home session A via the native Host path.
      const cwd = process.env['V0_CWD'] ?? process.cwd()
      const created = await ctx.sessionController.create({ cwd, agentPreset: 'standard' })
      const sessionA2 = created.sessionId
      result.botHomeSession = created
      const foundA = await ctx.sessionController.resolveAgent(sessionA2)
      if ('error' in foundA) throw new Error(`resolve Bot Home failed: ${JSON.stringify(foundA.error)}`)
      const a = foundA.agent
      await a.whenIdle()
      const beforeSeq = a.session.seq
      const statusLog = []
      ctx.on('agent/status', ({ agent, status }) => { if (agent.id === sessionA2) statusLog.push({ status, at: Date.now() }) })
      const delivered = []
      for (const frame of result.sseEvents) {
        if (!frame.type.startsWith('channel/') && !frame.type.startsWith('handoff/')) continue
        const text = `Matter channel event ${frame.type} seq=${frame.seq}: ${JSON.stringify(frame.payload)}`
        const message = deepFreeze({
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text: `Channel ${frame.channelId} delivered an event: ` }, { type: 'text', text }],
          source: {
            kind: 'v0-matter-channel-event',
            form: 'notice',
            summary: `Matter ${frame.type} on ${frame.channelId}`,
            eventType: frame.type,
            eventSeq: frame.seq,
            channelId: frame.channelId,
          },
        })
        a.followup(message)
        delivered.push({ frameType: frame.type, eventSeq: frame.seq, messageId: message.id, channelId: frame.channelId })
      }
      await a.whenIdle()
      const flush = await ctx.sessions.flush(a.session)
      result.botHome = {
        sessionId: sessionA2,
        flush,
        statusTransitions: statusLog.map(entry => entry.status),
        delivered,
        newEvents: a.session.snapshotEvents().slice(Number(beforeSeq)).map(summarizeEvent),
        channelUserMessages: a.session.snapshotEvents()
          .slice(Number(beforeSeq))
          .filter(event => event.type === 'user/message' && event.data.source?.kind === 'v0-matter-channel-event')
          .map(event => ({ seq: event.seq, id: event.data.id, source: event.data.source, texts: messageTexts(event.data.content) })),
      }

      // 10) Check summary.
      const postedId = result.postMessage?.id
      const requestMessageId = result.requestHandoff?.message?.id
      result.checks = {
        baselineCaptured: result.before?.[channelId]?.status === 200 && result.before?.['CHN-1']?.status === 200,
        botIsParticipant: (result.channelDetail.participants ?? []).some(p => p.memberId === result.postMessage?.senderId),
        postedMessageReadBack: result.taggedMessages.some(m => m.id === postedId && m.senderId === result.postMessage.senderId && m.kind === 'message'),
        requestMessageReadBack: result.taggedMessages.some(m => m.id === requestMessageId && m.kind === 'request' && m.bodyMd.includes(marker)),
        handoffQueuedObserved: result.afterRequest.handoff.status === 'queued' && result.afterRequest.handoff.assigneeId === assigneeId && result.afterRequest.handoff.requesterId === result.postMessage.senderId,
        handoffCanceledTerminal: result.getHandoffAfter.status === 'canceled' && result.getHandoffAfter.terminalAt !== undefined,
        readModelHasOurHandoff: result.channelDetail.ourHandoffs.length === 1 && result.channelDetail.ourHandoffs[0].status === 'canceled',
        noWorkerResultOrUsage: result.channelDetail.ourUsage.length === 0 && result.getHandoffAfter.resultMessageId === undefined,
        sseReceivedAllExpected: expectedEventTypes.every(type => result.sseEvents.some(event => event.type === type))
          && result.sseEvents.some(event => event.type === 'channel/message' && event.payload?.messageId === postedId)
          && result.sseEvents.some(event => event.type === 'handoff/queued' && event.payload?.handoffId === handoffId)
          && result.sseEvents.some(event => event.type === 'handoff/canceled' && event.payload?.handoffId === handoffId),
        chn1Untouched: JSON.stringify(result.before['CHN-1']) === JSON.stringify(result.after['CHN-1']),
        messagesRetainedForAudit: result.after[channelId].messageCount === result.before[channelId].messageCount + 2,
        botHomeReceivedEvents: result.botHome.flush === true
          && result.botHome.channelUserMessages.length === result.sseEvents.filter(e => e.type.startsWith('channel/') || e.type.startsWith('handoff/')).length
          && result.botHome.channelUserMessages.every(m => m.source.channelId === channelId)
          && result.botHome.statusTransitions.includes('running') && result.botHome.statusTransitions.includes('idle'),
      }
      result.ok = Object.values(result.checks).every(Boolean)
      result.finishedAt = new Date().toISOString()
      write(result)
      return
    }

    throw new Error(`unknown V0_PROBE_MODE: ${mode}`)
  }

  void run().catch(error => {
    write({ mode, error: { name: error?.name, message: error?.message, stack: error?.stack, code: error?.code }, partialLog: { adapterLog } })
  })
}
