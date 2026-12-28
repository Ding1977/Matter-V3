/**
 * Temporary Host probe plugin for the isolated R1 tool-surface verification.
 *
 * Copied into a disposable profile's node_modules for the duration of a probe
 * run and never part of the product plugin. It uses only Host services
 * (sessionController, sessions, agents, agentPresets, tools, llm, dshBots) and
 * a fixture model adapter that never contacts a real model.
 */
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

export const name = 'r1-probe'
export const inject = ['sessionController', 'sessions', 'agents', 'agentPresets', 'tools', 'llm']

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

function messageTexts(content) {
  if (!Array.isArray(content)) return []
  return content.flatMap(block => block && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])
}

function toolSnapshot(ctx, agent) {
  return ctx.tools.getAll(agent).map(tool => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    host: tool.host ?? 'local',
  }))
}

function heuristicSystemTokens(text) {
  const trimmed = String(text ?? '').trim()
  if (trimmed.length === 0) return 0
  return Math.ceil(trimmed.length / 4) + 4
}

function heuristicToolsTokens(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return 0
  return Math.ceil(JSON.stringify(tools).length / 4) + 4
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
  }

  providerInfo(provider) {
    return { id: provider, name: 'R1 Fixture Adapter (no network)' }
  }

  providerRetryPolicy() {
    return undefined
  }

  async listModels(provider) {
    return [{ id: 'r1-fixture-model', name: 'R1 Fixture Model' }]
  }

  async resolveModel(provider, model) {
    return { provider, id: model, name: model }
  }

  async prepareCall(provider, model) {
    return {
      model: await this.resolveModel(provider, model),
      stream: options => this.stream(options),
    }
  }

  async *stream(options) {
    const messages = options.messages ?? []
    const systemMessages = messages.filter(message => message.role === 'system')
    const systemText = systemMessages.map(message => messageTexts(message.content).join('')).join('\n\n')
    const tools = Array.isArray(options.tools) ? options.tools : []
    this.log.push({
      event: 'request',
      sessionId: options.sessionId,
      provider: options.provider,
      model: options.model,
      toolCount: tools.length,
      toolNames: tools.map(tool => tool.name),
      toolsJsonLength: JSON.stringify(tools).length,
      toolsTokens: heuristicToolsTokens(tools),
      systemTextLength: systemText.length,
      systemTokens: heuristicSystemTokens(systemText),
      systemTextTail: systemText.slice(-1500),
      systemText,
    })
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'R1 fixture response' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export function apply(ctx) {
  const adapterLog = []
  ctx.llm.registerAdapter(['r1-fixture'], new FixtureAdapter(adapterLog))
  const outPath = process.env['R1_PROBE_OUT']
  if (!outPath) return

  const write = (value) => {
    writeFileSync(outPath, JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? String(item) : item), 2) + '\n')
  }

  const run = async () => {
    await sleep(300)
    const result = { startedAt: new Date().toISOString(), checks: {} }
    const cwd = process.env['R1_CWD'] ?? process.cwd()

    // 1) Create a real Bot through the dshBots host Remote (owner principal in-process).
    const dshBots = ctx.get('dshBots')
    const created = await dshBots.createBot({
      requestId: `r1-create-${randomUUID()}`,
      name: 'R1 Probe Bot',
    })
    result.createdBot = {
      id: created.id,
      name: created.name,
      agentPreset: created.agentPreset,
      homeSessionId: created.homeSessionId,
      homeSessionState: created.homeSessionState,
    }
    result.botPresetDefaultedToMatterBot = created.agentPreset === 'matter-bot'
    const homeSessionId = created.homeSessionId
    if (homeSessionId === undefined) throw new Error('createBot did not create a Home session')

    // 2) Three non-Home top-level sessions: ordinary matter-bot, matter-worker, standard.
    const ordinaryPreset = process.env['R1_ORDINARY_PRESET'] ?? 'matter-bot'
    const ordinary = await ctx.sessionController.create({ cwd, agentPreset: ordinaryPreset })
    const worker = await ctx.sessionController.create({ cwd, agentPreset: 'matter-worker' })
    const standard = await ctx.sessionController.create({ cwd, agentPreset: 'standard' })
    result.sessions = {
      botHome: homeSessionId,
      ordinaryMatterBot: ordinary.sessionId,
      ordinaryPreset,
      matterWorker: worker.sessionId,
      standard: standard.sessionId,
    }

    const resolve = async (sessionId) => {
      const found = await ctx.sessionController.resolveAgent(sessionId)
      if ('error' in found) throw new Error(`resolveAgent(${sessionId}) failed: ${JSON.stringify(found.error)}`)
      return found.agent
    }
    const homeAgent = await resolve(homeSessionId)
    const ordinaryAgent = await resolve(ordinary.sessionId)
    const workerAgent = await resolve(worker.sessionId)
    const standardAgent = await resolve(standard.sessionId)

    // 3) Four-context visible tool snapshot.
    const snapshots = {
      botHome: toolSnapshot(ctx, homeAgent),
      ordinaryMatterBot: toolSnapshot(ctx, ordinaryAgent),
      matterWorker: toolSnapshot(ctx, workerAgent),
      standard: toolSnapshot(ctx, standardAgent),
    }
    result.toolSnapshotNames = Object.fromEntries(
      Object.entries(snapshots).map(([key, tools]) => [key, tools.map(tool => tool.name).sort()]),
    )
    result.toolSnapshotCounts = Object.fromEntries(
      Object.entries(snapshots).map(([key, tools]) => [key, tools.length]),
    )
    result.rootVisibleTools = ctx.tools.getAll().map(tool => tool.name)
    result.botHomeHasSubagent = snapshots.botHome.some(tool => tool.name === 'subagent' || tool.name === 'subagent_fork')

    const botToolPrefixes = ['activity_', 'worker_', 'bot_group_']
    result.botTools = snapshots.botHome.filter(tool => botToolPrefixes.some(prefix => tool.name.startsWith(prefix))).map(tool => tool.name)
    result.nonHomeBotTools = Object.fromEntries(
      ['ordinaryMatterBot', 'matterWorker', 'standard'].map(key => [
        key,
        snapshots[key].filter(tool => botToolPrefixes.some(prefix => tool.name.startsWith(prefix))).map(tool => tool.name),
      ]),
    )

    // 4) Ownership guard: Bot Home allowed, non-Home denied even with a matter-bot header.
    const guardOf = (agent, name, args) => {
      const denial = ctx.tools.checkGuards({ agent, name, arguments: args, callId: 'r1-guard', signal: AbortSignal.timeout(1000) })
      return denial === undefined ? null : { reason: denial.reason, code: denial.info?.code ?? null, detail: denial.info?.reason ?? null }
    }
    result.guards = {
      homeAllowedActivityList: guardOf(homeAgent, 'activity_list', {}),
      homeAllowedWorkerStart: guardOf(homeAgent, 'worker_start', { goal: 'probe' }),
      ordinaryDenied: guardOf(ordinaryAgent, 'activity_list', {}),
      workerDenied: guardOf(workerAgent, 'worker_start', { goal: 'probe' }),
      standardDenied: guardOf(standardAgent, 'activity_list', {}),
      unrelatedToolAllowed: guardOf(ordinaryAgent, 'read_file', {}),
    }

    // 5) First-turn prompt token measurement through the fixture adapter.
    const capture = (label, agent) => {
      const entry = adapterLog.find(item => item.sessionId === agent.id)
      if (entry === undefined) throw new Error(`no adapter call recorded for ${label}`)
      return {
        sessionId: agent.id,
        toolCount: entry.toolCount,
        toolNames: entry.toolNames,
        toolsJsonLength: entry.toolsJsonLength,
        toolsTokens: entry.toolsTokens,
        systemTextLength: entry.systemTextLength,
        systemTokens: entry.systemTokens,
        firstTurnPromptTokens: entry.toolsTokens + entry.systemTokens,
        systemTextTail: entry.systemTextTail,
      }
    }
    // One real first turn per context before any tool call results exist,
    // ordered so the Home session's own first request carries the initial prompt.
    const sendFirstTurn = async (agent) => {
      const message = Object.freeze({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: 'R1 first-turn prompt measurement' }],
        source: { kind: 'user' },
      })
      agent.followup(message)
      await waitFor(() => adapterLog.some(entry => entry.sessionId === agent.id), 15000, `first turn for ${agent.id}`)
      await agent.whenIdle().catch(() => undefined)
    }
    await sendFirstTurn(homeAgent)
    result.measurements = {
      botHome: capture('botHome', homeAgent),
    }
    await sendFirstTurn(ordinaryAgent)
    result.measurements.ordinaryMatterBot = capture('ordinaryMatterBot', ordinaryAgent)
    await sendFirstTurn(workerAgent)
    result.measurements.matterWorker = capture('matterWorker', workerAgent)
    await sendFirstTurn(standardAgent)
    result.measurements.standard = capture('standard', standardAgent)

    // 6) Facts are reported raw; the runner decides checks per phase (baseline vs R1).
    result.ok = true
    result.finishedAt = new Date().toISOString()
    write(result)
  }

  void run().catch(error => {
    write({ error: { name: error?.name, message: error?.message, stack: error?.stack, code: error?.code } })
  })
}
