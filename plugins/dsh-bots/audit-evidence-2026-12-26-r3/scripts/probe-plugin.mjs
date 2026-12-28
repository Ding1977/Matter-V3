/**
 * Temporary Host probe plugin for isolated R3 verification (disposable profile only).
 *
 * Drives the real Bots→Matter loop inside the disposable DSH profile:
 *  1. create Project + Issue through `matterProjects/create` + `matterIssues/create`;
 *  2. create Bot + bind `matterMemberId`, `assignIssue` → Matter `setAssignees`,
 *     cross-Bot ownership guard;
 *  3. run a Worker through the real WorkerRuns scheduler: the fake adapter proxies
 *     the plugin's real DshAdapter so the worker session is a real top-level
 *     `matter-worker` DSH session; the loopback fixture model calls the real
 *     `todo_write` tool (→ real `todo/write` session event → TaskProjection →
 *     `bots/step` rows) and finishes with a summary containing a PR link
 *     (→ WorkerRun settle → TaskProjection → `bots/report` row);
 *  4. `addIssueComment`; deliverable document link; `setIssueStatus(done)` with
 *     stale `baseRev` conflict first; timeline uid idempotent replay.
 *
 * Never contacts a real model or the real Matter service; credentials stay in
 * process memory (injected via env by the isolated runner, never written here).
 */
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

export const name = 'r3-probe'
export const inject = ['dshBots', 'llm', 'matterIssues', 'matterProjects', 'matterDocuments', 'matterComments']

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
function errorDetails(error) {
  return error && typeof error === 'object' && 'details' in error ? error.details : undefined
}

class R3FixtureAdapter {
  constructor(log) { this.log = log; this.calls = new Map() }
  providerInfo(provider) { return { id: provider, name: 'R3 Fixture Adapter (no network)' } }
  providerRetryPolicy() { return undefined }
  async listModels(provider) { return [{ id: 'r3-fixture-model', name: 'R3 Fixture Model' }] }
  async resolveModel(provider, model) { return { provider, id: model, name: model } }
  async prepareCall(provider, model) {
    return { model: await this.resolveModel(provider, model), stream: options => this.stream(options) }
  }
  async *stream(options) {
    const sessionId = options.sessionId ?? 'unknown'
    const count = (this.calls.get(sessionId) ?? 0) + 1
    this.calls.set(sessionId, count)
    const toolNames = Array.isArray(options.tools) ? options.tools.map(tool => tool.name) : []
    this.log.push({ sessionId, call: count, toolCount: toolNames.length, hasTodoWrite: toolNames.includes('todo_write') })
    if (count === 1 && toolNames.includes('todo_write')) {
      const callId = `call_${randomUUID()}`
      const args = JSON.stringify({ todos: [
        { content: 'Read the issue and plan', status: 'completed' },
        { content: 'Implement the fix', status: 'in_progress' },
      ] })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: callId, name: 'todo_write', argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name: 'todo_write', arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    const text = 'R3 fixture worker finished: implemented the fix in the isolated worktree and verified with tests. https://example.invalid/pr/42'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export function apply(ctx) {
  const adapterLog = []
  ctx.llm.registerAdapter(['r3-fixture'], new R3FixtureAdapter(adapterLog))
  const outPath = process.env['R3_PROBE_OUT']
  if (!outPath) return
  let latest = null
  const write = (value) => writeFileSync(outPath, JSON.stringify(value, (_k, item) => (typeof item === 'bigint' ? String(item) : item), 2) + '\n')
  const run = async () => {
    await sleep(400)
    const result = { startedAt: new Date().toISOString(), checks: {}, steps: {} }
    latest = result
    const flush = () => write(result)
    const dshBots = ctx.get('dshBots')
    const workers = ctx.get('matterBotsWorkers')
    const projection = ctx.get('matterBotsProjection')
    const matter = ctx.get('matterBotsMatter')
    const issueNs = ctx.get('matterIssues')
    const docsNs = ctx.get('matterDocuments')
    const projectsNs = ctx.get('matterProjects')
    const commentsNs = ctx.get('matterComments')
    if (!dshBots || !workers || !projection || !matter || !issueNs || !projectsNs || !commentsNs) throw new Error('required R3 host services missing')
    const runTag = randomUUID().slice(0, 8)
    const botMemberId = process.env['R3_BOT_MEMBER_ID'] || 'USR-2'

    // Seed: project + issue via the same Matter Remote namespaces the UI reads.
    const project = await projectsNs.create({ requestId: `r3-project-${runTag}`, title: `R3 闭环验证项目 ${runTag}`, key: `R3${runTag.slice(0, 2).toUpperCase()}`, status: 'active', summary: 'R3 任务融合隔离验收项目' })
    result.steps.project = { id: project.id, key: project.key, title: project.title }
    const issue = await issueNs.create({ requestId: `r3-issue-${runTag}`, title: `R3 闭环验证工单 ${runTag}`, issueType: 'task', projectId: project.id, priority: 'p1', assignees: [] })
    const issueId = issue.id
    const emptyIssue = await issueNs.create({ requestId: `r3-empty-${runTag}`, title: `R3 空态工单 ${runTag}`, issueType: 'task', projectId: project.id })
    result.issueId = issueId
    result.issueTitle = issue.title
    result.projectId = project.id
    result.emptyIssueId = emptyIssue.id
    result.emptyIssueTitle = emptyIssue.title
    result.checks.projectAndIssueCreated = typeof project.id === 'string' && typeof issueId === 'string' && issueId.startsWith('ISS-') && emptyIssue.id !== issueId
    flush()

    // Bot identity mapping: create Bot via owner-only Remote, bind matterMemberId, assign issue via bridge.
    const created = await dshBots.createBot({ requestId: `r3-bot-${runTag}`, name: `R3 Probe Bot ${runTag}` })
    const bot = await dshBots.updateBot({ requestId: `r3-bot-member-${runTag}`, botId: created.id, expectedRev: created.rev, patch: { matterMemberId: botMemberId } })
    const botId = bot.id
    result.steps.bot = { id: bot.id, name: bot.name, matterMemberId: bot.matterMemberId, homeSessionId: bot.homeSessionId }
    result.checks.botsLoaded = bot.id === botId && bot.matterMemberId === botMemberId
    const beforeRev = (await issueNs.get(issueId)).issue.rev
    const assigned = await dshBots.assignIssue({ requestId: `r3-assign-${runTag}`, issueId, toBotId: botId, expectedRev: beforeRev })
    const assignedReplay = await dshBots.assignIssue({ requestId: `r3-assign-${runTag}`, issueId, toBotId: botId, expectedRev: beforeRev })
    result.steps.assign = { issue: assigned.issue, intentState: assigned.intentState, duplicate: assigned.duplicate, replayDuplicate: assignedReplay.duplicate }
    result.checks.assignViaBridge = assigned.issue?.assignees?.includes(botMemberId) === true && assigned.duplicate === false && assignedReplay.duplicate === true
    const foreignBot = await dshBots.createBot({ requestId: `r3-bot2-${runTag}`, name: `R3 Foreign Bot ${runTag}` })
    const forbidden = await dshBots.assignIssue({ requestId: `r3-assign-foreign-${runTag}`, issueId, toBotId: foreignBot.id, botId: foreignBot.id })
      .then(v => ({ ok: true, value: v }), e => ({ ok: false, code: errorCode(e), details: errorDetails(e) }))
    result.steps.ownershipForbidden = forbidden
    result.checks.ownershipGuard = forbidden.ok === false && forbidden.code === 'bots/forbidden'
    flush()

    // Worker run through the real WorkerRuns scheduler + real DshAdapter (proxy only for method delegation).
    const realDsh = workers.adapters.get('dsh-session')
    if (!realDsh) throw new Error('dsh-session adapter missing')
    const proxy = {
      kind: 'dsh-session',
      detect: () => realDsh.detect(),
      start: (spec, startCtx) => realDsh.start(spec, startCtx),
      wait: (handle, options) => realDsh.wait(handle, options),
      status: handle => realDsh.status(handle),
      stop: (handle, reason) => realDsh.stop?.(handle, reason),
      send: (handle, input) => realDsh.send?.(handle, input),
    }
    const disposeProxy = workers.registerAdapter(proxy)
    let run
    try {
      run = await workers.startRun({ botId, issueId, goal: 'R3 fixture goal: implement and verify the fix in the isolated workspace', adapter: 'dsh-session', requestId: `r3-worker-${runTag}` })
      result.steps.workerStarted = { workerRunId: run.workerRunId, issueId: run.issueId, state: run.state }
      const settle = await waitFor(async () => {
        const current = await workers.getRun(run.workerRunId)
        if (!current) return null
        return ['succeeded', 'failed', 'canceled', 'dead'].includes(current.state) ? current : null
      }, 120_000, 'worker settle')
      result.steps.workerSettled = {
        workerRunId: settle.workerRunId, state: settle.state, attempt: settle.attempt, sessionId: settle.sessionId,
        summary: String(settle.result?.summary ?? '').slice(0, 240),
        evidence: settle.result?.evidence?.map(item => item.kind) ?? [],
        links: settle.result?.links?.map(item => item.kind) ?? [],
      }
      result.checks.workerSucceeded = settle.state === 'succeeded' && String(settle.result?.summary ?? '').includes('R3 fixture worker')
    } finally {
      disposeProxy()
    }
    const workerRunId = result.steps.workerSettled.workerRunId
    flush()

    // Wait until the TaskProjection writes both todo steps and the terminal report for THIS run.
    const ourSteps = items => items.filter(item => item.eventType === 'bots/step').map(item => JSON.parse(item.payloadJson || '{}')).filter(step => step.workerRunId === workerRunId)
    const ourReports = items => items.filter(item => item.eventType === 'bots/report').map(item => JSON.parse(item.payloadJson || '{}')).filter(report => report.workerRunId === workerRunId)
    const page = await waitFor(async () => {
      const current = await issueNs.getActivity({ issueId, limit: 50 })
      const items = current.items ?? []
      return ourSteps(items).length >= 2 && ourReports(items).length >= 1 ? items : null
    }, 30_000, 'projected timeline rows for this run')
    const steps = ourSteps(page)
    const reports = ourReports(page)
    result.steps.timeline = {
      eventTypes: page.map(item => item.eventType),
      totalItems: page.length,
      steps: steps.map(s => ({ content: s.content, status: s.status, progress: s.progress, sourceId: s.sourceId, sessionId: s.sessionId, workerRunId: s.workerRunId, index: s.index })),
      reports: reports.map(r => ({ summary: String(r.summary ?? '').slice(0, 200), status: r.status, workerRunId: r.workerRunId, sourceId: r.sourceId, evidence: r.evidence ?? [], links: r.links ?? [] })),
    }
    result.checks.timelineStepProjected = steps.length === 2 && steps.some(s => s.status === 'done') && steps.some(s => s.status === 'active')
    result.checks.timelineStepProgress = steps.every(s => s.progress && s.progress.total === 2 && s.progress.done === 1)
    result.checks.timelineReportProjected = reports.length === 1 && reports[0].status === 'succeeded' && String(reports[0].summary).includes('R3 fixture worker')
    result.checks.reportLinksCarried = Array.isArray(reports[0]?.links) && reports[0].links.some(l => l.kind === 'pr')
    // Last-wins: the batch rows carry the same writeSeq (session seq 17) and index 0/1.
    result.checks.batchSourceIds = steps.every(s => s.sourceId.startsWith(`${s.sessionId}:`) && s.sourceId.endsWith(`:${String(s.index)}`))
    const timelineIntents = async () => (await projection.listIntents({ issueId })).filter(i => i.kind === 'timeline-step' || i.kind === 'timeline-report')
    const intents = await waitFor(async () => {
      const current = await timelineIntents()
      return current.length >= 3 && current.every(i => i.state === 'confirmed') ? current : null
    }, 20_000, 'projection intents confirmed').catch(() => null)
      ?? await timelineIntents()
    result.steps.projectionIntents = intents.map(i => ({ intentId: i.intentId, kind: i.kind, state: i.state, attempts: i.attempts, sourceId: i.sourceId, requestId: i.requestId }))
    result.checks.projectionIntentsConfirmed = intents.length === 3 && intents.every(i => i.state === 'confirmed' && i.attempts === 1)
    const links = await dshBots.listWorkerRuns({ issueId })
    result.steps.listWorkerRuns = links.map(r => ({ workerRunId: r.workerRunId, issueId: r.issueId, botId: r.botId, status: r.status, attempt: r.attempt, sessionId: r.sessionId, summary: String(r.summary ?? '').slice(0, 100), evidence: r.evidence ?? [], links: r.links ?? [] }))
    result.checks.workerRunsReadable = links.some(r => r.workerRunId === workerRunId && r.issueId === issueId && r.botId === botId)
    flush()

    // Comment via bridge → Matter comments.
    const comment = await dshBots.addIssueComment({ requestId: `r3-comment-${runTag}`, issueId, md: `R3 loop comment ${runTag}: worker steps and report projected to the Timeline.`, botId })
    result.steps.comment = { intentState: comment.intentState, intentId: comment.intent?.intentId }
    const listedComments = await commentsNs.list('issue', issueId)
    result.checks.commentCreated = Array.isArray(listedComments) && listedComments.some(c => String(c.md ?? '').includes(`R3 loop comment ${runTag}`))
    flush()

    // Deliverable link + close with stale baseRev first (conflict no overwrite), then done.
    const doc = await docsNs.create({ requestId: `r3-doc-${runTag}`, kind: 'doc', source: 'matter', title: `R3 deliverable ${runTag}`, md: '# R3 deliverable\n\nProof of work.' })
    result.steps.doc = { id: doc.id }
    await issueNs.linkDocument({ issueId, documentId: doc.id, role: 'deliverable' })
    const beforeClose = await issueNs.get(issueId)
    const stale = await dshBots.setIssueStatus({ requestId: `r3-close-stale-${runTag}`, issueId, status: 'in_progress', baseRev: beforeClose.issue.rev - 1, botId })
      .then(v => ({ ok: true, status: v.issue.status }), e => ({ ok: false, code: errorCode(e), details: errorDetails(e) }))
    const afterStale = await issueNs.get(issueId)
    result.steps.staleConflict = { stale, afterStatus: afterStale.issue.status, afterRev: afterStale.issue.rev, baseRevBefore: beforeClose.issue.rev }
    result.checks.staleConflictNoOverwrite = stale.ok === false && stale.code === 'bots/conflict' && stale.details?.rev === afterStale.issue.rev && afterStale.issue.status !== 'in_progress'
    const closed = await dshBots.setIssueStatus({ requestId: `r3-close-${runTag}`, issueId, status: 'done', baseRev: afterStale.issue.rev, botId })
    result.steps.close = { status: closed.issue.status, rev: closed.issue.rev, gate: closed.gate, intentState: closed.intentState }
    result.checks.closedDone = closed.issue.status === 'done'
    flush()

    // Uid/requestId idempotent replay of the report row through the bridge client.
    const beforeReplay = (await issueNs.getActivity({ issueId, limit: 50 })).items.length
    const client = await matter.getClient()
    const reportPayload = reports[0]
    const replayResult = await client.appendBotTimeline({
      requestId: `bot-timeline:bots/report:${reportPayload.sourceId}`, issueId, sourceKind: 'dsh-report', sourceId: reportPayload.sourceId,
      event: 'bots/report', payload: reportPayload, actorId: `dsh:${reportPayload.sessionId ?? workerRunId}`,
    })
    const afterReplay = (await issueNs.getActivity({ issueId, limit: 50 })).items.length
    result.steps.replay = { duplicate: replayResult.duplicate, beforeReplay, afterReplay }
    result.checks.timelineIdempotent = replayResult.duplicate === true && afterReplay === beforeReplay

    const serialized = JSON.stringify(result.steps.timeline) + JSON.stringify(result.steps.projectionIntents)
    result.checks.noTranscriptKeys = !/(transcript|toolArgs|blocksJson)/i.test(serialized)
    result.steps.workerLog = adapterLog
    result.checks.ok = Object.entries(result.checks).every(([, v]) => v === true)
    result.finishedAt = new Date().toISOString()
    write(result)
  }
  void run().catch(error => write({ ...(latest ?? {}), error: { name: error?.name, message: error?.message, stack: error?.stack, code: error?.code, details: error?.details } }))
}
