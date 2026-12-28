/**
 * Temporary Host probe plugin for isolated R6 verification (disposable profile only).
 *
 * Seeds the data the two-column sidebar UI screenshots need inside the
 * disposable DSH profile:
 *  1. Project + Issue + a second empty Issue via `matterProjects/create` /
 *     `matterIssues/create`;
 *  2. a Bot bound to the Matter agent member (`matterMemberId`) and assigned to
 *     the issue via the real `assignIssue` bridge;
 *  3. one Worker run through the real `dispatch_worker` tool → top-level
 *     `matter-worker` session → fixture model `todo_write` + terminal summary →
 *     timeline projection (`bots/step` / `bots/report`), so the ISS detail page
 *     shows the activity/Timeline and the `dsh-bots/workers` block;
 *  4. a room↔channel mapping through `matterBotsGroups.createRoom` so the
 *     Bots workspace's channel-links tab and the rail list summary are non-empty.
 *
 * Never contacts a real model or the real Matter service; credentials stay in
 * process memory (injected via env by the isolated runner, never written here).
 */
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

export const name = 'r6-probe'
export const inject = ['dshBots', 'llm', 'sessionController', 'matterBotsStore', 'matterBotsGroups', 'matterBotsToolkit', 'matterIssues', 'matterProjects', 'matterComments']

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

/** Minimal fixture LLM adapter: todo_write then a summary with a PR link; no network. */
class R6FixtureAdapter {
  constructor(log) { this.log = log; this.calls = new Map() }
  providerInfo(provider) { return { id: provider, name: 'R6 Fixture Adapter (no network)' } }
  providerRetryPolicy() { return undefined }
  async listModels(provider) { return [{ id: 'r6-fixture-model', name: 'R6 Fixture Model' }] }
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
    const scenario = /\[R6-HOLD\]/.test(promptText) ? 'hold' : 'normal'
    this.log.push({ sessionId, call: count, toolCount: toolNames.length, hasTodoWrite: toolNames.includes('todo_write'), scenario })
    if (scenario === 'hold') {
      await new Promise((resolve) => {
        if (options.signal?.aborted) { resolve(); return }
        options.signal?.addEventListener('abort', resolve, { once: true })
        const timer = setTimeout(resolve, 180_000)
        timer.unref?.()
      })
      yield { type: 'finish', reason: { kind: 'aborted' } }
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
    const text = 'R6 fixture worker finished: implemented the fix in the isolated worktree and verified with tests. https://example.invalid/pr/42'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export function apply(ctx) {
  const adapterLog = []
  ctx.llm.registerAdapter(['r6-fixture'], new R6FixtureAdapter(adapterLog))
  const outPath = process.env['R6_PROBE_OUT']
  if (!outPath) return
  let latest = null
  const write = (value) => writeFileSync(outPath, JSON.stringify(value, (_k, item) => (typeof item === 'bigint' ? String(item) : item), 2) + '\n')
  const run = async () => {
    await sleep(800)
    const result = { startedAt: new Date().toISOString(), checks: {}, steps: {} }
    latest = result
    const flush = () => write(result)
    const dshBots = ctx.get('dshBots')
    const workers = ctx.get('matterBotsWorkers')
    const groups = ctx.get('matterBotsGroups')
    const toolkit = ctx.get('matterBotsToolkit')
    const issueNs = ctx.get('matterIssues')
    const projectsNs = ctx.get('matterProjects')
    const commentsNs = ctx.get('matterComments')
    if (!dshBots || !workers || !groups || !toolkit || !issueNs || !projectsNs || !commentsNs) throw new Error('required R6 host services missing')
    const runTag = randomUUID().slice(0, 8)
    const botMemberId = process.env['R6_BOT_MEMBER_ID'] || 'USR-2'

    // ── Seed: project + issue + empty issue ───────────────────────────────────
    const project = await projectsNs.create({ requestId: `r6-project-${runTag}`, title: `R6 两列导航验证项目 ${runTag}`, key: `R6${runTag.slice(0, 2).toUpperCase()}`, status: 'active', summary: 'R6 两列侧栏与 Bots 面板隔离验收项目' })
    const issue = await issueNs.create({ requestId: `r6-issue-${runTag}`, title: `R6 两列导航验证工单 ${runTag}`, issueType: 'task', projectId: project.id, priority: 'p1', assignees: [] })
    const issueId = issue.id
    const emptyIssue = await issueNs.create({ requestId: `r6-empty-${runTag}`, title: `R6 空态工单 ${runTag}`, issueType: 'task', projectId: project.id })
    result.issueId = issueId
    result.issueTitle = issue.title
    result.projectId = project.id
    result.emptyIssueId = emptyIssue.id
    result.emptyIssueTitle = emptyIssue.title
    result.checks.projectAndIssueCreated = typeof project.id === 'string' && typeof issueId === 'string' && issueId.startsWith('ISS-') && emptyIssue.id !== issueId
    flush()

    // ── Bot + member binding + assign + room mapping ──────────────────────────
    const created = await dshBots.createBot({ requestId: `r6-bot-${runTag}`, name: `R6 Probe Bot ${runTag}` })
    const bot = await dshBots.updateBot({ requestId: `r6-bot-member-${runTag}`, botId: created.id, expectedRev: created.rev, patch: { matterMemberId: botMemberId, permissionMode: 'workspace-write' } })
    const botId = bot.id
    result.steps.bot = { id: bot.id, name: bot.name, matterMemberId: bot.matterMemberId, homeSessionId: bot.homeSessionId, permissionMode: bot.permissionMode }
    const beforeRev = (await issueNs.get(issueId)).issue.rev
    const assigned = await dshBots.assignIssue({ requestId: `r6-assign-${runTag}`, issueId, toBotId: botId, expectedRev: beforeRev })
    result.steps.assign = { issue: assigned.issue, intentState: assigned.intentState, duplicate: assigned.duplicate }
    result.checks.assignViaBridge = assigned.issue?.assignees?.includes(botMemberId) === true && assigned.duplicate === false
    const room = await groups.createRoom({ name: 'R6 Ops Room', memberBotIds: [botId], channelId: 'CHN-1', settings: { replyMode: 'mentions', maxRequestDepth: 3 } })
    const links = await dshBots.listChannelLinks()
    result.steps.channelLink = links.find(link => link.roomId === room.roomId) ?? null
    result.checks.channelMappingListed = links.some(link => link.roomId === room.roomId && link.channelId === 'CHN-1')
    flush()

    // ── Worker: real dispatch_worker tool → top-level worker → timeline rows ──
    const homeSessionId = bot.homeSessionId
    const dispatchTool = (toolkit?.homeTools ?? []).find(tool => tool.name === 'dispatch_worker')
    result.checks.dispatchWorkerSingleEntry = dispatchTool !== undefined
    if (dispatchTool === undefined) throw new Error('dispatch_worker tool missing')
    const exec = { agent: { id: homeSessionId, session: { id: homeSessionId } }, signal: new AbortController().signal, toolName: 'dispatch_worker' }
    const dispatched = await dispatchTool.execute({
      issueId,
      goal: 'R6 fixture goal: implement and verify the fix in the isolated worktree',
      acceptance: 'Tests pass and the summary carries the PR link',
      requestId: `r6-dispatch-${runTag}`,
    }, exec)
    result.steps.dispatched = { workerRunId: dispatched.workerRunId, status: dispatched.status, issueId: dispatched.issueId }
    result.checks.dispatchToolWorks = typeof dispatched.workerRunId === 'string' && dispatched.status === 'queued' && dispatched.issueId === issueId
    const workerRunId = dispatched.workerRunId
    flush()

    const settle = await waitFor(async () => {
      const current = await workers.getRun(workerRunId)
      if (!current) return null
      return ['succeeded', 'failed', 'canceled', 'dead'].includes(current.state) ? current : null
    }, 120_000, 'main worker settle')
    result.steps.workerSettled = {
      workerRunId: settle.workerRunId, state: settle.state, status: settle.status, attempt: settle.attempt,
      sessionId: settle.sessionId, worktree: settle.worktree, worktreeAdapter: settle.worktreeAdapter,
      summary: String(settle.result?.summary ?? '').slice(0, 240),
      prUrl: settle.prUrl, rev: settle.rev,
    }
    // The worker summary comes from the host usage projection; the terminal report is
    // asserted separately through the ISS Timeline. State success is the primary check.
    result.checks.workerSucceeded = settle.state === 'succeeded' && settle.status === 'succeeded'
      && typeof settle.result?.summary === 'string' && settle.result.summary.length > 0
    flush()

    // Wait until the TaskProjection has written both todo steps and the terminal report.
    const ourSteps = items => items.filter(item => item.eventType === 'bots/step').map(item => JSON.parse(item.payloadJson || '{}')).filter(step => step.workerRunId === workerRunId)
    const ourReports = items => items.filter(item => item.eventType === 'bots/report').map(item => JSON.parse(item.payloadJson || '{}')).filter(report => report.workerRunId === workerRunId)
    const page = await waitFor(async () => {
      const current = await issueNs.getActivity({ issueId, limit: 60 })
      const items = current.items ?? []
      return ourSteps(items).length >= 2 && ourReports(items).length >= 1 ? items : null
    }, 30_000, 'projected timeline rows for this run')
    result.steps.timeline = {
      totalItems: page.length,
      steps: ourSteps(page).length,
      reports: ourReports(page).map(r => ({ summary: String(r.summary ?? '').slice(0, 160), status: r.status })),
    }
    result.checks.timelineProjected = ourSteps(page).length >= 2 && ourReports(page).length >= 1

    // ── One running worker left for the UI workers-block evidence ────────────
    const runningRun = await workers.startRun({
      botId, issueId, goal: '[R6-HOLD] leave running for UI evidence', adapter: 'dsh-session', requestId: `r6-running-${runTag}`,
    })
    await waitFor(async () => (await workers.getRun(runningRun.workerRunId))?.state === 'running', 30_000, 'running worker')
    result.steps.runningWorker = { workerRunId: runningRun.workerRunId }
    result.checks.runningWorkerVisible = (await workers.getRun(runningRun.workerRunId))?.state === 'running'

    result.steps.workerLog = adapterLog
    result.checks.ok = Object.entries(result.checks).every(([, v]) => v === true)
    result.finishedAt = new Date().toISOString()
    write(result)
  }
  void run().catch(error => write({ ...(latest ?? {}), error: { name: error?.name, message: error?.message, stack: error?.stack, code: error?.code, details: error?.details } }))
}
