/**
 * Temporary Host probe plugin for isolated R4 verification (disposable profile only).
 *
 * Drives the real Bots Worker loop inside the disposable DSH profile:
 *  1. create Project + Issue + Bot (Matter member binding + assign via bridge);
 *  2. dispatch a Worker through the real `dispatch_worker` tool (Bot Home scope)
 *     → worker_runs row → scheduler → DshAdapter → independent top-level
 *     `matter-worker` DSH session in a DSH native worktree (`ctx.worktrees`)
 *     → fixture model calls real `todo_write` + finishes with a PR link;
 *  3. verify the `dsh-bots-worker` projection registration drives status,
 *     `bots/step`/`bots/report` land in ISS Timeline, and `listWorkerRuns` carries
 *     the §2.2 fields;
 *  4. cancel / restart reconcile / capacity / budget scenarios;
 *  5. dispatch a long-running worker left in `running` for the UI screenshot.
 *
 * Never contacts a real model or the real Matter service; credentials stay in
 * process memory (injected via env by the isolated runner, never written here).
 */
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

export const name = 'r4-probe'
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

/** Text of every user message in the request, joined (the task prompt plus runtime context). */
function allUserText(messages) {
  if (!Array.isArray(messages)) return ''
  const parts = []
  for (const message of messages) {
    if (message === null || typeof message !== 'object' || message.role !== 'user') continue
    const content = message.content
    if (typeof content === 'string') parts.push(content)
    else if (Array.isArray(content)) {
      parts.push(content.filter(block => block && block.type === 'text' && typeof block.text === 'string').map(block => block.text).join(''))
    }
  }
  return parts.join('\n')
}

class R4FixtureAdapter {
  constructor(log) { this.log = log; this.calls = new Map() }
  providerInfo(provider) { return { id: provider, name: 'R4 Fixture Adapter (no network)' } }
  providerRetryPolicy() { return undefined }
  async listModels(provider) { return [{ id: 'r4-fixture-model', name: 'R4 Fixture Model' }] }
  async resolveModel(provider, model) { return { provider, id: model, name: model } }
  async prepareCall(provider, model) {
    return { model: await this.resolveModel(provider, model), stream: options => this.stream(options) }
  }
  async *stream(options) {
    const sessionId = options.sessionId ?? 'unknown'
    const count = (this.calls.get(sessionId) ?? 0) + 1
    this.calls.set(sessionId, count)
    const toolNames = Array.isArray(options.tools) ? options.tools.map(tool => tool.name) : []
    const promptText = allUserText(options.messages)
    const scenario = /\[R4-HOLD\]/.test(promptText) ? 'hold'
      : /\[R4-BUDGET\]/.test(promptText) ? 'budget'
      : /\[R4-CANCEL-LATER\]/.test(promptText) ? 'cancel-later'
      : /\[R4-INSPECT-WORKDIR\]/.test(promptText) ? 'inspect-workdir'
      : 'normal'
    this.log.push({ sessionId, call: count, toolCount: toolNames.length, hasTodoWrite: toolNames.includes('todo_write'), scenario })
    if (scenario === 'hold') {
      // Hold the turn open until the session is cancelled (abort signal) so the
      // Worker stays running for cancel / capacity / UI-running evidence.
      await new Promise((resolve) => {
        if (options.signal?.aborted) { resolve(); return }
        options.signal?.addEventListener('abort', resolve, { once: true })
        // Safety net: never truly hang a disposable run.
        const timer = setTimeout(resolve, 180_000)
        timer.unref?.()
      })
      yield { type: 'finish', reason: { kind: 'aborted' } }
      return
    }
    if (scenario === 'budget') {
      // Emit a usage chunk over the run's token cap, then finish normally.
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'R4 budget fixture finished quickly.' } }
      yield { type: 'usage', usage: { inputTokens: 5000, outputTokens: 120, totalTokens: 5120 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (scenario === 'inspect-workdir') {
      // Run real bash inside the worker worktree to prove the cwd is the native worktree.
      const callId = `call_${randomUUID()}`
      const args = JSON.stringify({ command: 'pwd; git rev-parse --abbrev-ref HEAD' })
      if (count === 1 && toolNames.length > 0) {
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: callId, name: toolNames.includes('bash') ? 'bash' : toolNames[0], argumentsDelta: args }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name: toolNames.includes('bash') ? 'bash' : toolNames[0], arguments: args } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      const text = 'R4 workdir inspection complete.'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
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
    const text = 'R4 fixture worker finished: implemented the fix in the isolated worktree and verified with tests. https://example.invalid/pr/42'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export function apply(ctx) {
  const adapterLog = []
  ctx.llm.registerAdapter(['r4-fixture'], new R4FixtureAdapter(adapterLog))
  const outPath = process.env['R4_PROBE_OUT']
  if (!outPath) return
  let latest = null
  const write = (value) => writeFileSync(outPath, JSON.stringify(value, (_k, item) => (typeof item === 'bigint' ? String(item) : item), 2) + '\n')
  const run = async () => {
    await sleep(500)
    const result = { startedAt: new Date().toISOString(), checks: {}, steps: {} }
    latest = result
    const flush = () => write(result)
    const dshBots = ctx.get('dshBots')
    const workers = ctx.get('matterBotsWorkers')
    const projection = ctx.get('matterBotsProjection')
    const matter = ctx.get('matterBotsMatter')
    const toolkit = ctx.get('matterBotsToolkit')
    const issueNs = ctx.get('matterIssues')
    const docsNs = ctx.get('matterDocuments')
    const projectsNs = ctx.get('matterProjects')
    const commentsNs = ctx.get('matterComments')
    const worktrees = ctx.get('worktrees')
    const sessionProjections = ctx.get('sessionProjections')
    if (!dshBots || !workers || !projection || !matter || !issueNs || !projectsNs || !commentsNs) throw new Error('required R4 host services missing')
    const runTag = randomUUID().slice(0, 8)
    const botMemberId = process.env['R4_BOT_MEMBER_ID'] || 'USR-2'
    const repo = process.env['R4_REPO'] || ''

    // ── Environment facts: ctx.worktrees mounted, projection API readable ──
    result.steps.env = {
      worktreesService: worktrees !== undefined && typeof worktrees.create === 'function',
      sessionProjectionsService: sessionProjections !== undefined,
      repo,
    }
    result.checks.worktreesServiceAvailable = worktrees !== undefined && typeof worktrees.create === 'function'
    flush()

    // ── Seed: project + issues ────────────────────────────────────────────────
    const project = await projectsNs.create({ requestId: `r4-project-${runTag}`, title: `R4 Worker 验证项目 ${runTag}`, key: `R4${runTag.slice(0, 2).toUpperCase()}`, status: 'active', summary: 'R4 Worker/Dispatch 隔离验收项目' })
    const issue = await issueNs.create({ requestId: `r4-issue-${runTag}`, title: `R4 Worker 闭环工单 ${runTag}`, issueType: 'task', projectId: project.id, priority: 'p1', assignees: [] })
    const issueId = issue.id
    const emptyIssue = await issueNs.create({ requestId: `r4-empty-${runTag}`, title: `R4 空态工单 ${runTag}`, issueType: 'task', projectId: project.id })
    result.issueId = issueId
    result.issueTitle = issue.title
    result.projectId = project.id
    result.emptyIssueId = emptyIssue.id
    result.emptyIssueTitle = emptyIssue.title
    result.checks.projectAndIssueCreated = typeof project.id === 'string' && typeof issueId === 'string' && issueId.startsWith('ISS-') && emptyIssue.id !== issueId
    flush()

    // ── Bot + member binding + assign ─────────────────────────────────────────
    const created = await dshBots.createBot({ requestId: `r4-bot-${runTag}`, name: `R4 Probe Bot ${runTag}` })
    const bot = await dshBots.updateBot({ requestId: `r4-bot-member-${runTag}`, botId: created.id, expectedRev: created.rev, patch: { matterMemberId: botMemberId, permissionMode: 'workspace-write' } })
    const botId = bot.id
    result.steps.bot = { id: bot.id, name: bot.name, matterMemberId: bot.matterMemberId, homeSessionId: bot.homeSessionId, permissionMode: bot.permissionMode }
    const beforeRev = (await issueNs.get(issueId)).issue.rev
    const assigned = await dshBots.assignIssue({ requestId: `r4-assign-${runTag}`, issueId, toBotId: botId, expectedRev: beforeRev })
    result.steps.assign = { issue: assigned.issue, intentState: assigned.intentState, duplicate: assigned.duplicate }
    result.checks.assignViaBridge = assigned.issue?.assignees?.includes(botMemberId) === true && assigned.duplicate === false
    flush()

    // ── dispatch_worker tool surface: single worker entry in Bot Home scope ──
    const homeNames = (toolkit?.homeTools ?? []).map(tool => tool.name)
    const presetNames = (toolkit?.presetTools ?? []).map(tool => tool.name)
    result.steps.toolSurface = { homeTools: homeNames, presetTools: presetNames }
    const dispatchTool = (toolkit?.homeTools ?? []).find(tool => tool.name === 'dispatch_worker')
    result.checks.dispatchWorkerSingleEntry = dispatchTool !== undefined
      && homeNames.filter(name => name.startsWith('worker_')).length === 0
      && ['worker_start', 'worker_status', 'worker_stop', 'worker_send'].every(name => !homeNames.includes(name))
      && presetNames.length === 0
    flush()

    // ── Main closed loop: dispatch_worker tool → top-level Worker → native worktree → Timeline ──
    const homeSessionId = bot.homeSessionId
    const exec = { agent: { id: homeSessionId, session: { id: homeSessionId } }, signal: new AbortController().signal, toolName: 'dispatch_worker' }
    const dispatchArgs = {
      issueId,
      goal: 'R4 fixture goal: implement and verify the fix in the isolated worktree',
      acceptance: 'Tests pass and the summary carries the PR link',
      repo,
      requestId: `r4-dispatch-${runTag}`,
    }
    const dispatched = await dispatchTool.execute(dispatchArgs, exec)
    result.steps.dispatched = { workerRunId: dispatched.workerRunId, status: dispatched.status, issueId: dispatched.issueId }
    result.checks.dispatchToolWorks = typeof dispatched.workerRunId === 'string' && dispatched.status === 'queued' && dispatched.issueId === issueId
    const replayDispatch = await dispatchTool.execute(dispatchArgs, exec)
    result.checks.dispatchIdempotent = replayDispatch.workerRunId === dispatched.workerRunId
    flush()

    const workerRunId = dispatched.workerRunId
    const settle = await waitFor(async () => {
      const current = await workers.getRun(workerRunId)
      if (!current) return null
      return ['succeeded', 'failed', 'canceled', 'dead'].includes(current.state) ? current : null
    }, 120_000, 'main worker settle')
    result.steps.workerSettled = {
      workerRunId: settle.workerRunId, state: settle.state, status: settle.status, attempt: settle.attempt,
      maxAttempts: settle.maxAttempts, sessionId: settle.sessionId, worktree: settle.worktree, worktreeAdapter: settle.worktreeAdapter,
      summary: String(settle.result?.summary ?? '').slice(0, 240),
      evidence: settle.result?.evidence?.map(item => item.kind) ?? [],
      links: settle.result?.links?.map(item => item.kind) ?? [],
      prUrl: settle.prUrl,
      startedAt: settle.startedAt, finishedAt: settle.finishedAt, rev: settle.rev,
    }
    const realWorktree = settle.worktree ?? ''
    result.checks.workerSucceeded = settle.state === 'succeeded' && settle.status === 'succeeded' && String(settle.result?.summary ?? '').includes('R4 fixture worker')
    result.checks.workerRunsFields = settle.status === 'succeeded' && settle.prUrl === 'https://example.invalid/pr/42'
      && typeof settle.sessionId === 'string' && typeof settle.startedAt === 'number' && typeof settle.finishedAt === 'number'
      && typeof settle.maxAttempts === 'number' && typeof settle.summary === 'string'
    flush()

    // Worker is an independent top-level DSH session created through sessionController, not a subagent.
    const agentResult = await ctx.get('sessionController').resolveAgent(settle.sessionId)
    const workerAgent = agentResult && agentResult.agent ? agentResult.agent : undefined
    const workerHeader = workerAgent?.session?.header
    result.steps.workerSession = {
      sessionId: settle.sessionId,
      headerAgentPreset: workerHeader?.agentPreset ?? null,
      headerCwd: workerHeader?.cwd ?? null,
      headerOrigin: workerHeader?.origin ?? null,
      live: workerAgent !== undefined,
    }
    result.checks.workerIndependentTopLevel = workerAgent !== undefined
      && workerHeader?.agentPreset === 'matter-worker'
      && Number(workerHeader?.delegationDepth ?? 0) === 0
      && settle.sessionId !== homeSessionId
    // The native worktree: created under <repo>/.agents/worktrees/<name> by ctx.worktrees (DshAdapter).
    const nativeWorktreeOk = settle.worktreeAdapter === 'dsh-worktrees' && typeof settle.worktree === 'string'
      && settle.worktree.includes('/.agents/worktrees/')
      && settle.worktree !== repo
    let worktreeExists = false
    try {
      const { existsSync } = await import('node:fs')
      worktreeExists = realWorktree.length > 0 && existsSync(realWorktree)
    } catch { worktreeExists = false }
    result.checks.nativeWorktreeUsed = nativeWorktreeOk && worktreeExists && settle.worktree !== repo
    result.steps.nativeWorktree = {
      path: settle.worktree,
      adapter: settle.worktreeAdapter,
      expectedPool: `${repo.replace(/\/$/, '')}/.agents/worktrees/`,
      exists: worktreeExists,
    }
    flush()

    // Projection: the host-only `dsh-bots-worker` unit is registered and drives the session state.
    let projectionMeta = null
    try {
      if (sessionProjections !== undefined && workerAgent !== undefined && typeof sessionProjections.getProjections === 'function') {
        const snap = sessionProjections.getProjections(workerAgent.session, ['dsh-bots-worker'])
        projectionMeta = { meta: snap?.meta ?? null, values: snap?.values ?? null, asOfSeq: snap?.asOfSeq ?? null }
      }
    } catch (error) {
      projectionMeta = { error: errorCode(error) }
    }
    // Several units register a host-only key: read the projection's meta entry from the snapshot.
    const workerProjectionState = workerAgent !== undefined
      ? (() => { try { return sessionProjections?.getProjections?.(workerAgent.session, ['dsh-bots-worker'])?.meta?.['dsh-bots-worker'] ?? null } catch { return null } })()
      : null
    result.steps.workerProjection = { meta: projectionMeta, entry: workerProjectionState }
    result.checks.workerProjectionRegistered = workerProjectionState !== null && workerProjectionState !== undefined
      && workerProjectionState.registered === true
    flush()

    // Timeline: todo/write → bots/step and terminal → bots/report (R3 projection kept).
    const ourSteps = items => items.filter(item => item.eventType === 'bots/step').map(item => JSON.parse(item.payloadJson || '{}')).filter(step => step.workerRunId === workerRunId)
    const ourReports = items => items.filter(item => item.eventType === 'bots/report').map(item => JSON.parse(item.payloadJson || '{}')).filter(report => report.workerRunId === workerRunId)
    const page = await waitFor(async () => {
      const current = await issueNs.getActivity({ issueId, limit: 60 })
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
    result.checks.timelineReportProjected = reports.length === 1 && reports[0].status === 'succeeded' && String(reports[0].summary).includes('R4 fixture worker')
    result.checks.reportLinksCarried = Array.isArray(reports[0]?.links) && reports[0].links.some(l => l.kind === 'pr')
    flush()

    // listWorkerRuns DTO carries §2.2 fields.
    const listed = (await dshBots.listWorkerRuns({ issueId })).find(run => run.workerRunId === workerRunId)
    result.steps.listWorkerRuns = listed ?? null
    result.checks.listWorkerRunsFields = listed !== undefined && listed.status === 'succeeded'
      && typeof listed.sessionId === 'string' && listed.prUrl === 'https://example.invalid/pr/42'
      && typeof listed.worktree === 'string' && typeof listed.summary === 'string'
      && Array.isArray(listed.links) && listed.links.some(link => link.kind === 'pr')
    flush()

    // ── Budget: WorkerSpec token cap trips against the DSH usage projection ──
    const budgetRun = await workers.startRun({
      botId, issueId, goal: '[R4-BUDGET] spend more tokens than the cap', adapter: 'dsh-session',
      budgets: { maxTokens: 100 }, requestId: `r4-budget-${runTag}`,
    })
    const budgetSettled = await waitFor(async () => {
      const current = await workers.getRun(budgetRun.workerRunId)
      return current && ['succeeded', 'failed', 'canceled', 'dead'].includes(current.state) ? current : null
    }, 60_000, 'budget worker settle')
    result.steps.budget = { workerRunId: budgetRun.workerRunId, state: budgetSettled.state, errorCode: budgetSettled.error?.code ?? null, errorMessage: budgetSettled.error?.message ?? null }
    result.checks.budgetExceeded = budgetSettled.state === 'dead' && budgetSettled.error?.code === 'budget-exceeded'
    flush()

    // ── Cancel: stop a held worker run → canceled ──────────────────────────
    const cancelRun = await workers.startRun({
      botId, issueId, goal: '[R4-HOLD] hold until canceled', adapter: 'dsh-session', requestId: `r4-cancel-${runTag}`,
    })
    await waitFor(async () => {
      const current = await workers.getRun(cancelRun.workerRunId)
      return current?.state === 'running' ? current : null
    }, 30_000, 'cancel worker running')
    const stopped = await workers.stopRun(botId, cancelRun.workerRunId, 'R4 evidence cancel')
    await waitFor(async () => {
      const current = await workers.getRun(cancelRun.workerRunId)
      return current && ['succeeded', 'failed', 'canceled', 'dead'].includes(current.state) ? current : null
    }, 30_000, 'cancel worker settle')
    const cancelSettled = await workers.getRun(cancelRun.workerRunId)
    result.steps.cancel = { workerRunId: cancelRun.workerRunId, returnedState: stopped.state, state: cancelSettled?.state, errorCode: cancelSettled?.error?.code ?? null }
    result.checks.cancelSettled = cancelSettled?.state === 'canceled' && cancelSettled?.error?.code === 'canceled'
    flush()

    // ── Capacity: host concurrency 1 → second dispatch stays queued while first runs ──
    const capFirst = await workers.startRun({ botId, issueId, goal: '[R4-HOLD] capacity first', adapter: 'dsh-session', requestId: `r4-cap1-${runTag}` })
    await waitFor(async () => (await workers.getRun(capFirst.workerRunId))?.state === 'running', 30_000, 'capacity first running')
    const capSecond = await workers.startRun({ botId, issueId, goal: 'capacity second', adapter: 'dsh-session', requestId: `r4-cap2-${runTag}` })
    await sleep(600)
    const capFirstState = (await workers.getRun(capFirst.workerRunId))?.state
    const capSecondState = (await workers.getRun(capSecond.workerRunId))?.state
    result.steps.capacity = { first: capFirstState, second: capSecondState }
    result.checks.capacityQueuesSecond = capFirstState === 'running' && capSecondState === 'queued'
    await workers.stopRun(botId, capFirst.workerRunId, 'capacity release')
    const capSecondSettled = await waitFor(async () => {
      const current = await workers.getRun(capSecond.workerRunId)
      return current && ['succeeded', 'failed', 'canceled', 'dead'].includes(current.state) ? current : null
    }, 60_000, 'capacity second settle')
    result.checks.capacitySecondRuns = capSecondSettled.state === 'succeeded'
    flush()

    // ── Restart reconcile: a persisted running row re-attaches via sessionController + projection ──
    // Simulate a Host restart: rewrite the settled main run as running (no live driver),
    // then call reconcile(); it resolves the cold session through sessionController, reads
    // the `dsh-bots-worker` projection (terminal succeeded), and settles idempotently.
    const store = ctx.get('matterBotsStore')
    await store.openDomainForWrite().then(async (openDomain) => {
      const row = openDomain.table('worker_runs').get(workerRunId)
      if (row !== undefined) {
        await openDomain.table('worker_runs').put(workerRunId, {
          ...row, state: 'running', status: 'running', finishedAt: undefined, updatedAt: Date.now(), rev: (row.rev ?? 1) + 1,
        })
      }
    })
    const beforeReconcile = await workers.getRun(workerRunId)
    await workers.reconcile()
    const afterReconcile = await workers.getRun(workerRunId)
    result.steps.restart = {
      beforeState: beforeReconcile?.state, afterState: afterReconcile?.state, afterStatus: afterReconcile?.status,
      afterErrorCode: afterReconcile?.error?.code ?? null,
      activityItemsAfter: (await issueNs.getActivity({ issueId, limit: 60 })).items.length,
    }
    result.checks.restartReconciled = beforeReconcile?.state === 'running' && afterReconcile?.state === 'succeeded' && afterReconcile?.status === 'succeeded'
    flush()

    // ── Native worktree rejection → gap adapter fallback ──
    // The temp repo pre-creates a file at `.agents/worktrees/r4-fallback-branch`, so
    // `ctx.worktrees.create({ name: 'r4-fallback-branch' })` fails with
    // WORKTREE_ALREADY_EXISTS and the WorkerRuns orchestrator retries once through
    // `WorktreeManager` (the gap adapter, under the configured basePath).
    const fallbackRun = await workers.startRun({
      botId, issueId, goal: 'R4 fallback: blocked native worktree routes to the gap adapter', adapter: 'dsh-session', repo,
      worktree: { branch: 'r4-fallback-branch' }, requestId: `r4-fallback-${runTag}`,
    })
    const fallbackSettled = await waitFor(async () => {
      const current = await workers.getRun(fallbackRun.workerRunId)
      return current && ['succeeded', 'failed', 'canceled', 'dead'].includes(current.state) ? current : null
    }, 60_000, 'fallback worker settle')
    result.steps.fallback = { workerRunId: fallbackRun.workerRunId, state: fallbackSettled.state, worktree: fallbackSettled.worktree, worktreeAdapter: fallbackSettled.worktreeAdapter }
    result.checks.fallbackAdapterUsed = fallbackSettled.state === 'succeeded' && fallbackSettled.worktreeAdapter === 'worktree-adapter'
      && typeof fallbackSettled.worktree === 'string' && fallbackSettled.worktree.includes('worktrees')
    flush()

    // ── Leave one running worker for the UI screenshot (dispatched last, capacity free) ──
    const runningRun = await workers.startRun({ botId, issueId, goal: '[R4-HOLD] leave running for UI evidence', adapter: 'dsh-session', requestId: `r4-running-${runTag}` })
    await waitFor(async () => (await workers.getRun(runningRun.workerRunId))?.state === 'running', 30_000, 'running worker')
    result.steps.runningWorker = { workerRunId: runningRun.workerRunId }
    result.checks.runningWorkerVisible = (await workers.getRun(runningRun.workerRunId))?.state === 'running'

    const serialized = JSON.stringify(result.steps.timeline)
    result.checks.noTranscriptKeys = !/(transcript|toolArgs|blocksJson|messages\s*":)/i.test(serialized)
    result.steps.workerLog = adapterLog
    result.checks.ok = Object.entries(result.checks).every(([, v]) => v === true)
    result.finishedAt = new Date().toISOString()
    write(result)
  }
  void run().catch(error => write({ ...(latest ?? {}), error: { name: error?.name, message: error?.message, stack: error?.stack, code: error?.code, details: error?.details } }))
}
