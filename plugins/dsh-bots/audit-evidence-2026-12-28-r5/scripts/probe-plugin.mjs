/**
 * Temporary Host probe plugin for isolated R5 verification (disposable profile only).
 *
 * Drives the real R5 Bots surfaces inside the disposable DSH profile:
 *  1. Bot A bound to a Matter agent member participant (`matterMemberId`) of a
 *     real Matter Agent Channel on the loopback matter-server;
 *  2. mapping: room ↔ channel mapping seeded through the BotGroups service and
 *     read back by `dshBots.listChannelLinks`;
 *  3. Bot A as an Agent Channel participant: posts a message, requests a
 *     Handoff to Bot B, Bot B accepts/completes via the real worker RPC
 *     (scoped `channel.work` fixture PAT), Bot A replies; the Bots frozen
 *     tables (`group_messages`/`group_requests`/`group_matter_links`/`counters`)
 *     stay empty (one message authority);
 *  4. Matter Agent Channel SSE `channel/*` frames feed only the automation thin
 *     entry (`matterBotsAutomations.handleChannelFrame`): a matching webhook
 *     rule enqueues one wake, repeated frames/post replays never duplicate it,
 *     and the `event_cursors` cursor advances;
 *  5. Automation rules + `ctx.schedule` authority: a real `after` timed task
 *     delivers to the Bot Home session through the Host schedule runtime,
 *     delivery history is read from `ctx.schedule.history` (one ledger), a
 *     `runAutomation` manual run returns the schedule receipt reference only,
 *     and the `automations` row stores no prompt/recentRuns/secret;
 *  6. `ctx.webhookRuntime` is not mounted in this profile → webhook rules report
 *     `degradedReason: webhook-runtime-unavailable` (degraded path §3.4).
 *
 * Never contacts a real model or the real Matter service; credentials stay in
 * process memory (injected via env by the isolated runner, never written here).
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'

export const name = 'r5-probe'
export const inject = ['dshBots', 'llm', 'sessionController', 'schedule', 'matterBotsStore', 'matterBotsGroups', 'matterBotsAutomations', 'matterBotsMatter']

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await predicate()
    if (value) return value
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${label}`)
}
function errorCode(error) {
  if (error && typeof error === 'object' && typeof error.code === 'string') return error.code
  return error instanceof Error ? error.message : String(error)
}
function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(block => block && block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
}

/** Minimal fixture LLM adapter: never calls the network; replies with one text block. */
class R5FixtureAdapter {
  providerInfo(provider) { return { id: provider, name: 'R5 Fixture Adapter (no network)' } }
  providerRetryPolicy() { return undefined }
  async listModels(provider) { return [{ id: 'r5-fixture-model', name: 'R5 Fixture Model' }] }
  async resolveModel(provider, model) { return { provider, id: model, name: model } }
  async prepareCall(provider, model) { return { model: await this.resolveModel(provider, model), stream: options => this.stream(options) } }
  async *stream() {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'R5 fixture reply: noted.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export function apply(ctx) {
  ctx.llm.registerAdapter(['r5-fixture'], new R5FixtureAdapter())
  const outPath = process.env['R5_PROBE_OUT']
  if (!outPath) return
  let latest = null
  const write = (value) => writeFileSync(outPath, JSON.stringify(value, (_k, item) => (typeof item === 'bigint' ? String(item) : item), 2) + '\n')
  const run = async () => {
    await sleep(800)
    const result = { startedAt: new Date().toISOString(), checks: {}, steps: {} }
    latest = result
    const flush = () => write(result)
    const dshBots = ctx.get('dshBots')
    const store = ctx.get('matterBotsStore')
    const groups = ctx.get('matterBotsGroups')
    const automations = ctx.get('matterBotsAutomations')
    const schedule = ctx.get('schedule')
    const sessionController = ctx.get('sessionController')
    if (!dshBots || !store || !groups || !automations || !schedule || !sessionController) throw new Error('required R5 host services missing')
    const matterUrl = process.env['R5_MATTER_URL'] || ''
    const channelId = process.env['R5_CHANNEL_ID'] || 'CHN-1'
    const memberA = process.env['R5_BOT_A_MEMBER'] || ''
    const memberB = process.env['R5_BOT_B_MEMBER'] || ''
    const tokenA = process.env['MATTER_BOT_PAT'] || ''
    const workerTokenB = process.env['R5_BOT_B_WORKER_TOKEN'] || ''
    if (!matterUrl || !memberA || !memberB || !tokenA || !workerTokenB) throw new Error('missing R5 env')
    const runTag = Math.random().toString(36).slice(2, 8)

    /** Small JSON HTTP helper against the loopback matter-server (never logs tokens). */
    async function httpJson(method, path, token, body) {
      return await new Promise((resolve, reject) => {
        const url = new URL(path, matterUrl)
        const payload = body === undefined ? undefined : JSON.stringify(body)
        const req = httpRequest({
          method, hostname: url.hostname, port: url.port, path: url.pathname + url.search,
          headers: {
            ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
            ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
            accept: 'application/json',
          },
        }, res => {
          const chunks = []
          res.on('data', chunk => chunks.push(chunk))
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8')
            let parsed
            try { parsed = JSON.parse(text) } catch { parsed = undefined }
            resolve({ status: res.statusCode, body: parsed, text })
          })
        })
        req.on('error', reject)
        if (payload !== undefined) req.write(payload)
        req.end()
      })
    }
    let mcpId = 0
    /** Call one `matter_channel` MCP tool action as the Bot participant (same wire contract the Bot uses). */
    async function mcp(token, action, args) {
      mcpId += 1
      const response = await httpJson('POST', '/mcp', token, {
        jsonrpc: '2.0', id: mcpId, method: 'tools/call',
        params: { name: 'matter_channel', arguments: { action, ...args } },
      })
      if (response.status !== 200) throw new Error(`mcp ${action} HTTP ${response.status}: ${response.text.slice(0, 200)}`)
      const body = response.body
      if (body?.error) throw new Error(`mcp ${action} rpc error: ${JSON.stringify(body.error).slice(0, 200)}`)
      const content = Array.isArray(body?.result?.content) ? body.result.content : []
      const text = content.filter(item => item && typeof item.text === 'string').map(item => item.text).join('\n')
      if (body?.result?.isError === true) throw new Error(`mcp ${action} tool error: ${text.slice(0, 200)}`)
      return text.length === 0 ? undefined : JSON.parse(text)
    }

    // ── 1. Bot A bound to Matter agent member A; Bot Home session online ──
    const created = await dshBots.createBot({ requestId: `r5-bot-${runTag}`, name: `R5 Probe Bot ${runTag}` })
    const bot = await dshBots.updateBot({
      requestId: `r5-bot-member-${runTag}`,
      botId: created.id,
      expectedRev: created.rev,
      patch: { matterMemberId: memberA, permissionMode: 'workspace-write' },
    })
    const botId = bot.id
    const homeSessionId = bot.homeSessionId
    result.checks.botCreated = typeof botId === 'string' && typeof homeSessionId === 'string' && homeSessionId.length > 0
    result.steps.bot = { id: botId, name: bot.name, matterMemberId: bot.matterMemberId, homeSessionId }
    flush()

    // ── 2. Room ↔ channel mapping: seed via BotGroups service, read via listChannelLinks Remote ──
    const room = await groups.createRoom({
      name: 'R5 Ops Room',
      memberBotIds: [botId],
      channelId,
      settings: { replyMode: 'mentions', maxRequestDepth: 3 },
    })
    const links = await dshBots.listChannelLinks()
    const mapped = links.find(link => link.roomId === room.roomId)
    result.steps.channelLink = mapped ?? null
    result.checks.channelMappingListed = mapped !== undefined
      && mapped.channelId === channelId
      && mapped.name === 'R5 Ops Room'
      && mapped.replyMode === 'mentions'
      && mapped.maxRequestDepth === 3
      && mapped.memberBotIds.includes(botId)
    flush()

    // ── 3. Bot A as Agent Channel participant: post / request handoff / reply; Bot B worker RPC accept+complete ──
    const posted = await mcp(tokenA, 'post', {
      channelId, bodyMd: `R5 Bot A participant message (${runTag}): status check?`, requestId: `r5-post-${runTag}`,
    })
    result.checks.botParticipantPosted = posted.channelId === channelId && posted.kind === 'message' && posted.senderId === memberA
    // Replaying the same requestId is idempotent: same message id, no second message.
    const postedReplay = await mcp(tokenA, 'post', {
      channelId, bodyMd: `R5 Bot A participant message (${runTag}): status check?`, requestId: `r5-post-${runTag}`,
    })
    result.checks.postReplayIdempotent = postedReplay.id === posted.id

    const requested = await mcp(tokenA, 'request', {
      channelId, assigneeId: memberB, bodyMd: `R5 Bot A handoff request (${runTag}): please handle item 7`,
      requestId: `r5-request-${runTag}`, maxAttempts: 2,
    })
    const handoffId = requested.handoff.id
    result.steps.handoffQueued = {
      handoffId, status: requested.handoff.status, requesterId: requested.handoff.requesterId, assigneeId: requested.handoff.assigneeId,
      requestMessageId: requested.handoff.requestMessageId,
    }
    result.checks.handoffRequested = requested.handoff.status === 'queued'
      && requested.handoff.requesterId === memberA && requested.handoff.assigneeId === memberB

    // Bot B (assignee) accepts and completes through the real worker RPC with a channel.work fixture PAT.
    const accepted = await httpJson('POST', '/api/v1/agent-worker', workerTokenB, {
      operation: 'accept', requestId: `r5-accept-${runTag}`, handoffId,
    })
    if (accepted.status !== 200 || accepted.body?.ok !== true) {
      throw new Error(`worker accept failed (${accepted.status}): ${JSON.stringify(accepted.body).slice(0, 200)}`)
    }
    const leaseVersion = accepted.body.result.leaseVersion
    const completed = await httpJson('POST', '/api/v1/agent-worker', workerTokenB, {
      operation: 'complete', requestId: `r5-complete-${runTag}`, handoffId, leaseVersion,
      bodyMd: `R5 Bot B result (${runTag}): item 7 done`, usage: { tokenUnits: 11, toolCalls: 1, source: 'r5-fixture' },
    })
    if (completed.status !== 200 || completed.body?.ok !== true) {
      throw new Error(`worker complete failed (${completed.status}): ${JSON.stringify(completed.body).slice(0, 200)}`)
    }
    result.checks.workerRpcAcceptComplete = completed.body.result?.handoff?.status === 'completed'
      && completed.body.result?.handoff?.leaseVersion === leaseVersion
    result.steps.handoffCompleted = {
      handoffId,
      status: completed.body.result.handoff.status,
      attemptCount: completed.body.result.handoff.attemptCount,
      resultMessageId: completed.body.result.handoff.resultMessageId,
    }

    // Bot A replies to the handoff request message (reply kind).
    const reply = await mcp(tokenA, 'post', {
      channelId, bodyMd: `R5 Bot A reply (${runTag}): thanks, verified`, requestId: `r5-reply-${runTag}`,
      replyToMessageId: requested.handoff.requestMessageId,
    })
    result.checks.botReplyLinked = reply.kind === 'reply' && reply.replyToMessageId === requested.handoff.requestMessageId
    const handoffAfter = await mcp(tokenA, 'getHandoff', { handoffId })
    result.checks.handoffCompletedVisible = handoffAfter.status === 'completed'
    const readBack = await mcp(tokenA, 'read', { channelId, since: 0, limit: 100 })
    result.steps.channelReadBack = {
      messageCount: readBack.messages.length,
      kinds: readBack.messages.map(message => message.kind),
      senders: readBack.messages.map(message => message.senderId),
      texts: readBack.messages.map(message => String(message.bodyMd ?? '').slice(0, 120)),
    }
    result.checks.channelReadBackCarriesConversation = readBack.messages.some(message => message.bodyMd.includes('R5 Bot A participant message'))
      && readBack.messages.some(message => message.kind === 'request')
      && readBack.messages.some(message => message.kind === 'result' && message.bodyMd.includes('item 7 done'))
      && readBack.messages.some(message => message.kind === 'reply' && message.bodyMd.includes('thanks, verified'))
    flush()

    // ── 4. One message authority: Bots frozen tables and counters stay empty ──
    async function counts() {
      const domain = await store.openDomainForWrite()
      const countOf = (table) => { let n = 0; for (const _ of domain.table(table).entries()) n += 1; return n }
      return { group_messages: countOf('group_messages'), group_requests: countOf('group_requests'), group_matter_links: countOf('group_matter_links'), counters: countOf('counters') }
    }
    const tableCounts = await counts()
    result.steps.frozenTableCounts = tableCounts
    result.checks.oneMessageAuthority = tableCounts.group_messages === 0 && tableCounts.group_requests === 0 && tableCounts.group_matter_links === 0
    result.checks.countersNotWritten = tableCounts.counters === 0
    flush()

    // ── 5. Automation: Matter Channel SSE thin entry + repeated event idempotency + cursor ──
    const channelRule = await dshBots.createAutomation({
      requestId: `r5-channel-rule-${runTag}`,
      botId,
      title: 'R5 Channel event hook',
      trigger: { kind: 'webhook', events: ['channel/message'] },
      channelId,
    })
    result.steps.channelRule = {
      automationId: channelRule.automationId, trigger: channelRule.trigger, channelId: channelRule.channelId,
      webhookRuntimeAvailable: channelRule.webhookRuntimeAvailable, degradedReason: channelRule.degradedReason,
    }
    result.checks.webhookRuntimeDegraded = channelRule.webhookRuntimeAvailable === false
      && channelRule.degradedReason === 'webhook-runtime-unavailable'
    result.checks.channelRuleBound = channelRule.trigger.kind === 'webhook' && channelRule.channelId === channelId
    const rowOf = async (automationId) => {
      const domain = await store.openDomainForWrite()
      return domain.table('automations').get(automationId)
    }
    const channelRow = await rowOf(channelRule.automationId)
    result.checks.ruleRowThinned = channelRow !== undefined
      && !('recentRuns' in channelRow) && !('webhookSecretHash' in channelRow) && !('prompt' in channelRow)

    // Post one more Bot participant message AFTER the rule exists so the shared Matter SSE consumer
    // forwards its `channel/message` frame to the automation thin entry.
    const afterRule = await mcp(tokenA, 'post', {
      channelId, bodyMd: `R5 Bot A after-rule message (${runTag})`, requestId: `r5-after-rule-${runTag}`,
    })
    result.checks.afterRulePostAccepted = afterRule.kind === 'message'

    // Wait until the shared Matter SSE consumer has forwarded a `channel/message` frame to the thin entry and
    // the automation enqueued a wake tagged with channelId.
    const outboxForAutomation = async () => {
      const domain = await store.openDomainForWrite()
      return [...domain.table('mail_outbox').entries()].map(([, row]) => row)
    }
    const wakeForChannel = await waitFor(async () => {
      const rows = await outboxForAutomation()
      return rows.find(row => typeof row.idempotencyKey === 'string'
        && row.idempotencyKey.startsWith(`automation:${channelRule.automationId}:event:channel:`)) ?? null
    }, 40_000, 'automation wake from channel SSE frame')
    result.steps.matterEventsMode = (() => { try { return ctx.get('matterBotsMatter')?.eventMode?.() ?? 'unknown' } catch { return 'unknown' } })()
    result.steps.channelWake = {
      outboxId: wakeForChannel.outboxId, channelId: wakeForChannel.channelId, idempotencyKey: wakeForChannel.idempotencyKey,
      digestKind: wakeForChannel.digestItem?.kind, fact: String(wakeForChannel.digestItem?.fact ?? '').slice(0, 160),
    }
    result.checks.matterEventStreamLive = result.steps.matterEventsMode === 'sse'
    result.checks.channelFrameWake = wakeForChannel.channelId === channelId
      && wakeForChannel.digestItem?.kind === 'automation-webhook'
      && String(wakeForChannel.digestItem?.fact ?? '').includes('channel/message')
      && !('groupContext' in wakeForChannel.digestItem)
      && !('activityId' in wakeForChannel)
    result.checks.digestNoPromptLeak = String(wakeForChannel.digestItem?.fact ?? '').includes('R5 Channel event hook')
      && !String(wakeForChannel.digestItem?.fact ?? '').includes('Inspect')

    // Cursor persisted per channel in event_cursors.
    const cursorKey = `automation-channel-${channelId}`
    const cursor = await automations.eventCursor(cursorKey)
    result.steps.channelCursor = { cursorKey, cursor }
    result.checks.channelCursorPersisted = typeof cursor === 'number' && cursor > 0

    // Repeated event never triggers twice: wait until the shared SSE cursor settles (no new frame for 1.5s),
    // snapshot the automation wake keys, replay a frame whose seq the consumer already forwarded (the exact cursor),
    // and assert the wake outbox gained nothing new (its stable idempotency key makes the replay a no-op).
    let settledCursor = cursor
    for (let round = 0; round < 20; round += 1) {
      await sleep(1500)
      const nowCursor = await automations.eventCursor(cursorKey)
      if (nowCursor === settledCursor) break
      settledCursor = nowCursor
    }
    const wakeKeysOf = async () => (await outboxForAutomation())
      .filter(row => typeof row.idempotencyKey === 'string' && row.idempotencyKey.startsWith(`automation:${channelRule.automationId}:event:channel:`))
      .map(row => row.idempotencyKey).sort()
    const wakeKeysBeforeReplay = await wakeKeysOf()
    const replayedSeq = typeof settledCursor === 'number' ? settledCursor : cursor
    const replayResult = await automations.handleChannelFrame({
      seq: replayedSeq, type: 'channel/message', entityKind: 'message', entityId: 'MSG-replay',
      fields: { channelId: { to: channelId }, messageId: { to: 'MSG-replay' } },
    })
    await sleep(400)
    const wakeKeysAfterReplay = await wakeKeysOf()
    const beforeReplay = wakeKeysBeforeReplay.length
    const afterReplay = wakeKeysAfterReplay.length
    result.steps.channelReplay = { matched: replayResult?.matched, triggered: replayResult?.triggered, replayedSeq, before: beforeReplay, after: afterReplay, keysBefore: wakeKeysBeforeReplay, keysAfter: wakeKeysAfterReplay }
    result.checks.duplicateFrameIdempotent = beforeReplay === afterReplay
      && beforeReplay >= 1
      && wakeKeysAfterReplay.includes(`automation:${channelRule.automationId}:event:channel:${String(replayedSeq)}`)

    // Idempotent post replay produced no second SSE event and no extra channel wake for the same message.
    const wakeKeys = (await outboxForAutomation())
      .filter(row => typeof row.idempotencyKey === 'string' && row.idempotencyKey.startsWith(`automation:${channelRule.automationId}:event:channel:`))
      .map(row => row.idempotencyKey)
    result.checks.duplicateWakeKeysUnique = new Set(wakeKeys).size === wakeKeys.length
    flush()

    // ── 6. Schedule authority: real ctx.schedule timed delivery + one ledger + manual receipt ──
    const marker = `R5-SCHEDULE-${runTag}`
    const scheduleRule = await dshBots.createAutomation({
      requestId: `r5-schedule-rule-${runTag}`,
      botId,
      title: 'R5 timed reminder',
      prompt: `${marker}: report current status`,
      trigger: { kind: 'schedule', timing: { kind: 'after', after_seconds: 3 } },
    })
    result.steps.scheduleRule = {
      automationId: scheduleRule.automationId, scheduleId: scheduleRule.scheduleId,
      scheduleAvailable: scheduleRule.scheduleAvailable, degradedReason: scheduleRule.degradedReason,
      prompt: scheduleRule.prompt,
    }
    result.checks.scheduleRuleRegistered = typeof scheduleRule.scheduleId === 'string'
      && scheduleRule.scheduleAvailable === true
      && scheduleRule.degradedReason === undefined
      && scheduleRule.prompt === `${marker}: report current status`
    const scheduleRow = await rowOf(scheduleRule.automationId)
    result.checks.scheduleRowThinned = scheduleRow !== undefined
      && !('prompt' in scheduleRow) && !('recentRuns' in scheduleRow) && !('webhookSecretHash' in scheduleRow)
      && scheduleRow.scheduleId === scheduleRule.scheduleId

    // The Bot Home session receives the real timed reminder delivered by ctx.schedule.
    const homeAgentResult = await sessionController.resolveAgent(homeSessionId)
    const homeAgent = homeAgentResult && homeAgentResult.agent ? homeAgentResult.agent : undefined
    result.checks.homeSessionLive = homeAgent !== undefined
    const reminder = await waitFor(async () => {
      const agentResult = await sessionController.resolveAgent(homeSessionId)
      const agent = agentResult && agentResult.agent ? agentResult.agent : undefined
      if (agent === undefined) return null
      const events = typeof agent.session?.snapshotEvents === 'function' ? agent.session.snapshotEvents() : []
      const hit = events.find(event => event.type === 'user/message'
        && typeof event.data?.content !== 'undefined'
        && textOfContent(event.data.content).includes(marker))
      return hit ?? null
    }, 40_000, 'ctx.schedule timed delivery to Bot Home')
    result.checks.scheduleTimedDelivered = reminder !== undefined
    result.steps.timedDelivery = {
      seq: reminder.seq, type: reminder.type, markerFound: true,
      text: textOfContent(reminder.data.content).slice(0, 240),
    }

    // One schedule ledger: delivery history comes from ctx.schedule.history, not the automation row.
    const history = await schedule.history({ id: scheduleRule.scheduleId, limit: 10 })
    const records = Array.isArray(history.records) ? history.records : []
    result.steps.scheduleHistory = {
      count: records.length,
      targets: records.map(record => record.targetSessionId),
      messageIds: records.map(record => record.messageId),
    }
    result.checks.scheduleHistorySingleLedger = records.length >= 1
      && records.some(record => record.targetSessionId === homeSessionId)
    const afterDeliveryRow = await rowOf(scheduleRule.automationId)
    result.checks.noRunMirrorAfterDelivery = afterDeliveryRow !== undefined && !('recentRuns' in afterDeliveryRow)
    const listed = await dshBots.listAutomations({ botId })
    result.checks.listAutomationsReadThrough = listed.some(item => item.automationId === scheduleRule.automationId
      && item.scheduleId === scheduleRule.scheduleId)

    // Manual run against a far-future `at` rule returns the ctx.schedule receipt reference only.
    const futureRule = await dshBots.createAutomation({
      requestId: `r5-future-rule-${runTag}`,
      botId,
      title: 'R5 future reminder',
      prompt: `R5-FUTURE-${runTag}: later`,
      trigger: { kind: 'schedule', timing: { kind: 'at', at: new Date(Date.now() + 86_400_000).toISOString() } },
    })
    const manual = await dshBots.runAutomation({ requestId: `r5-manual-run-${runTag}`, automationId: futureRule.automationId })
    result.steps.manualRun = {
      automationId: futureRule.automationId, scheduleId: futureRule.scheduleId,
      status: manual.status, scheduleMessageId: manual.scheduleMessageId ?? null, errorCode: manual.errorCode ?? null,
    }
    result.checks.manualRunReceipt = (manual.status === 'delivered' && typeof manual.scheduleMessageId === 'string')
      || (manual.status === 'scheduled' && manual.errorCode === 'schedule-execution-pending')
    result.checks.manualRunNoHistoryMirror = (await rowOf(futureRule.automationId)) !== undefined
      && !('recentRuns' in await rowOf(futureRule.automationId))
    // Cleanly delete the future rule (removes its ctx.schedule task too).
    const deletedFuture = await dshBots.deleteAutomation({ requestId: `r5-future-delete-${runTag}`, automationId: futureRule.automationId })
    result.checks.deleteAutomationCascadesSchedule = deletedFuture.deleted === true
    flush()

    // Legacy automation webhook URL is removed (W1): the old `POST /api/dsh-bots/automations/events`
    // route is not registered on the DSH webServer (no exact route matches the path, so requests fall
    // to the authenticated SPA fallback / deny instead of a webhook JSON envelope), and no anonymous
    // route exists. Probe both the live webServer route table and an unauthenticated HTTP POST.
    const webUrl = process.env['R5_WEB_URL'] || ''
    if (webUrl.length > 0) {
      let routeMatch = null
      try {
        const server = ctx.get('webServer')
        const matched = typeof server?.match === 'function' ? server.match('/api/dsh-bots/automations/events') : undefined
        routeMatch = {
          hasMatch: matched !== undefined,
          path: matched?.path ?? null,
          kind: matched?.kind ?? null,
          auth: matched?.auth ?? null,
          exactLegacyRoute: matched?.path === '/api/dsh-bots/automations/events',
        }
      } catch (error) { routeMatch = { error: String(error?.message ?? error).slice(0, 120) } }
      let anonymous = null
      try {
        const res = await fetch(`${webUrl}/api/dsh-bots/automations/events`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer not-a-real-token' },
          body: JSON.stringify({ subscriptionId: 'WHK-1', eventSeq: '1' }),
          signal: AbortSignal.timeout(5000),
        })
        const text = await res.text().catch(() => '')
        let body
        try { body = JSON.parse(text) } catch { body = undefined }
        anonymous = {
          status: res.status,
          contentType: res.headers.get('content-type'),
          legacyWebhookJson: body !== undefined && typeof body === 'object' && body.error !== undefined && String(body.error?.code ?? '').startsWith('webhook-'),
        }
      } catch (error) {
        anonymous = { status: error?.name === 'TimeoutError' ? 'timeout' : String(error?.message ?? error).slice(0, 80) }
      }
      result.steps.legacyWebhookUrl = { path: '/api/dsh-bots/automations/events', routeMatch, anonymous }
      // No exact route owns the legacy path anymore: a request either falls through to the generic
      // required-auth `/api` RPC prefix (or the SPA fallback), never to the Bots webhook JSON envelope.
      result.checks.legacyWebhookUrlRemoved = routeMatch?.exactLegacyRoute === false
        && anonymous.status !== 200
        && anonymous.legacyWebhookJson !== true
    } else {
      result.steps.legacyWebhookUrl = { skipped: 'R5_WEB_URL not provided' }
      result.checks.legacyWebhookUrlRemoved = false
    }

    // Final facts: frozen tables still empty after the whole flow; counters untouched.
    const finalCounts = await counts()
    result.steps.finalTableCounts = finalCounts
    result.checks.frozenTablesZeroAtEnd = finalCounts.group_messages === 0 && finalCounts.group_requests === 0
      && finalCounts.group_matter_links === 0 && finalCounts.counters === 0
    result.checks.ok = Object.entries(result.checks).every(([, value]) => value === true)
    result.finishedAt = new Date().toISOString()
    write(result)
  }
  void run().catch(error => write({
    ...(latest ?? {}),
    error: { name: error?.name, message: error?.message, stack: error?.stack, code: error?.code, details: error?.details },
  }))
}
