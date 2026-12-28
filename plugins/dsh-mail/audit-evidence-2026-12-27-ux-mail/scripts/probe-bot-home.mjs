/**
 * Disposable DSH probe: is the dsh-mail tool surface visible to a matter-bot
 * preset session (a Bot Home session)?
 *
 * Mounted as a temporary plugin in an isolated rc.1 profile that has
 * @local/dsh-mail + @matter/dsh-bots linked. It creates a session with
 * `sessionController.create({ cwd, agentPreset: 'matter-bot' })` and asks
 * `ctx.tools.getAll(agent)` / `get(name, agent)` what tools that agent's scope
 * resolves. It also creates a `standard` session as the control. Never calls
 * a model, never reads the real ~/.dsh.
 */
import { writeFileSync } from 'node:fs'

export const name = 'mail-bot-home-probe'
export const inject = ['sessionController', 'agents', 'agentPresets', 'tools']

const sleep = ms => new Promise(r => setTimeout(r, ms))

export function apply(ctx) {
  const outPath = process.env['UX_BOT_PROBE_OUT']
  if (!outPath) return
  let written = false
  const write = value => {
    try { writeFileSync(outPath, JSON.stringify(value, (_k, v) => typeof v === 'bigint' ? String(v) : v, 2) + '\n') } catch (e) { writeFileSync(outPath, JSON.stringify({ writeError: String(e) }) + '\n') }
  }
  const names = (scope) => {
    try { return { ok: true, tools: ctx.tools.getAll(scope).map(t => t.name) } }
    catch (e) { return { ok: false, code: e?.code, message: String(e?.message ?? e).slice(0, 400) } }
  }
  const describe = (scope, name) => {
    try {
      const def = ctx.tools.get(name, scope)
      return def ? { ok: true, name: def.name, description: String(def.description ?? '').slice(0, 220), parameters: JSON.stringify(def.parameters ?? {}).length } : { ok: false, missing: true }
    } catch (e) { return { ok: false, code: e?.code, message: String(e?.message ?? e).slice(0, 300) } }
  }
  const run = async () => {
    await sleep(1200)
    const report = { startedAt: new Date().toISOString(), checks: {}, sessions: {} }
    const controller = ctx.get('sessionController') ?? ctx.sessionController
    const agents = ctx.get('agents') ?? ctx.agents
    report.surface = {
      hasSessionController: !!controller,
      hasAgents: !!agents,
      hasPresets: !!ctx.get('agentPresets'),
      presetIds: (() => { try { return ctx.get('agentPresets')?.list?.().map?.(p => p.id ?? p.config?.id) ?? null } catch { return null } })(),
    }
    // Root (unscoped) view first.
    report.root = names(undefined)
    const cwdA = process.env['UX_BOT_PROBE_CWD'] || '/tmp'
    let standardId = null, botId = null
    try {
      const created = await controller.create({ cwd: cwdA, agentPreset: 'matter-bot' })
      botId = created.sessionId
      report.sessions.bot = { sessionId: botId, agentPreset: created.agentPreset }
    } catch (e) { report.sessions.botError = { message: String(e?.message ?? e).slice(0, 600), code: e?.code } }
    try {
      const created = await controller.create({ cwd: cwdA, agentPreset: 'standard' })
      standardId = created.sessionId
      report.sessions.standard = { sessionId: standardId, agentPreset: created.agentPreset }
    } catch (e) { report.sessions.standardError = { message: String(e?.message ?? e).slice(0, 600), code: e?.code } }
    await sleep(1500)
    const list = agents?.list?.() ?? []
    report.liveAgents = list.map(a => ({
      id: a.id, preset: a.session?.header?.agentPreset ?? null,
      composed: (() => { try { return ctx.get('agentPresets')?.composedPreset?.(a.ctx) ?? null } catch { return null } })(),
      hasCtx: !!a.ctx,
    }))
    const botAgent = list.find(a => a.id === botId) ?? null
    const standardAgent = list.find(a => a.id === standardId) ?? null
    if (botAgent) {
      report.botAgentTools = names(botAgent)
      report.botAgentMailTools = report.botAgentTools.ok ? report.botAgentTools.tools.filter(n => n.startsWith('mail_')) : []
      report.botAgentMailListAccounts = describe(botAgent, 'mail_list_accounts')
      report.botAgentSample = describe(botAgent, 'mail_search_messages')
      report.botAgentBotTools = report.botAgentTools.ok ? report.botAgentTools.tools.filter(n => /^(worker_|bot_group_)/.test(n)) : []
    }
    if (standardAgent) {
      report.standardAgentTools = names(standardAgent)
      report.standardAgentMailTools = report.standardAgentTools.ok ? report.standardAgentTools.tools.filter(n => n.startsWith('mail_')) : []
    }
    report.checks.botHomeSeesMailTools = (report.botAgentMailTools?.length ?? 0) > 0
    report.checks.standardSeesMailTools = (report.standardAgentMailTools?.length ?? 0) > 0
    report.finishedAt = new Date().toISOString()
    write(report)
    written = true
  }
  void run().catch((error) => { write({ error: { name: error?.name, message: String(error?.message ?? error), stack: String(error?.stack ?? '').slice(0, 2000), code: error?.code } }); written = true })
  ctx.effect?.(() => () => {}, 'mail-bot-home-probe')
}
