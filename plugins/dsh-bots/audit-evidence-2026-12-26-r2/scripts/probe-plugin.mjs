/**
 * Temporary Host probe plugin for isolated R2 verification (disposable profile only).
 *
 * Exercises Bot creation/repair, legacy Home read-only mapping, bounded
 * SOUL/MEMORY context, native AGENTS.md instructions and skills, whoCanAsk
 * external refusal, settings/archive/restore, and first-turn prompt capture
 * through a loopback fixture model adapter (never contacts a real model).
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const name = 'r2-probe'
export const inject = ['sessionController', 'sessions', 'agents', 'agentPresets', 'tools', 'llm', 'skills']

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

function messageTexts(content) {
  if (!Array.isArray(content)) return []
  return content.flatMap(block => block && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])
}

function heuristicSystemTokens(text) {
  const trimmed = String(text ?? '').trim()
  return trimmed.length === 0 ? 0 : Math.ceil(trimmed.length / 4) + 4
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
  constructor(log) { this.log = log }

  providerInfo(provider) { return { id: provider, name: 'R2 Fixture Adapter (no network)' } }
  providerRetryPolicy() { return undefined }
  async listModels(provider) { return [{ id: 'r2-fixture-model', name: 'R2 Fixture Model' }] }
  async resolveModel(provider, model) { return { provider, id: model, name: model } }
  async prepareCall(provider, model) {
    return { model: await this.resolveModel(provider, model), stream: options => this.stream(options) }
  }

  async *stream(options) {
    const messages = options.messages ?? []
    const systemText = messages.filter(m => m.role === 'system').map(m => messageTexts(m.content).join('')).join('\n\n')
    const allText = messages.map(m => messageTexts(m.content).join('')).join('\n\n---\n\n')
    const tools = Array.isArray(options.tools) ? options.tools : []
    this.log.push({
      event: 'request',
      sessionId: options.sessionId,
      toolCount: tools.length,
      toolNames: tools.map(tool => tool.name),
      toolsTokens: heuristicToolsTokens(tools),
      systemTextLength: systemText.length,
      systemTokens: heuristicSystemTokens(systemText),
      systemText,
      allText,
    })
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'R2 fixture response' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function firstErrorCode(error) {
  if (typeof error === 'object' && error !== null && typeof error.code === 'string') return error.code
  return error instanceof Error ? error.message : String(error)
}

async function captureRejection(promise) {
  try {
    await promise
    return { rejected: false }
  } catch (error) {
    return { rejected: true, code: firstErrorCode(error), details: typeof error === 'object' && error !== null ? error.details : undefined }
  }
}

export function apply(ctx) {
  const adapterLog = []
  ctx.llm.registerAdapter(['r2-fixture'], new FixtureAdapter(adapterLog))
  const outPath = process.env['R2_PROBE_OUT']
  if (!outPath) return

  const write = (value) => {
    writeFileSync(outPath, JSON.stringify(value, (_k, item) => (typeof item === 'bigint' ? String(item) : item), 2) + '\n')
  }

  const run = async () => {
    await sleep(300)
    const result = { startedAt: new Date().toISOString() }
    const dshBots = ctx.get('dshBots')
    const wake = ctx.get('matterBotsWake')
    const groups = ctx.get('matterBotsGroups')
    if (!dshBots || !wake || !groups) throw new Error('required R2 host services missing')

    // 1) Legacy v1 record seeded before startup: displayed as matter-bot with read-only legacyHomeSessionId.
    const legacyBefore = await dshBots.getBot('bot_legacy')
    result.legacy = {
      agentPreset: legacyBefore.agentPreset,
      legacyHomeSessionId: legacyBefore.legacyHomeSessionId,
      homeSessionId: legacyBefore.homeSessionId,
      matterMemberId: legacyBefore.matterMemberId,
      hasImportedFrom: 'importedFrom' in legacyBefore,
    }
    const legacyHomeDir = legacyBefore.homeDir

    // 2) Settings conflict + update + member binding + whoCanAsk on the legacy Bot.
    const conflict = await captureRejection(dshBots.updateBot({
      requestId: 'r2-conflict', botId: 'bot_legacy', expectedRev: 999, patch: { name: 'Nope' },
    }))
    result.settingsConflict = conflict
    const updated = await dshBots.updateBot({
      requestId: 'r2-update-legacy', botId: 'bot_legacy', expectedRev: legacyBefore.rev,
      patch: { name: 'Legacy Bot R2', launch: { model: 'r2-model' }, permissionMode: 'workspace-write', paused: true, matterMemberId: 'USR-42' },
    })
    result.settingsUpdate = {
      name: updated.name, model: updated.model, permissionMode: updated.permissionMode,
      paused: updated.paused, matterMemberId: updated.matterMemberId, rev: updated.rev,
    }
    const resumed = await dshBots.updateBot({
      requestId: 'r2-resume-legacy', botId: 'bot_legacy', expectedRev: updated.rev, patch: { paused: false },
    })
    result.resumedPaused = resumed.paused

    // 3) Repair legacy Home: new matter-bot Home created; old session stays read-only under legacyHomeSessionId.
    const repairedLegacy = await dshBots.ensureHomeSession('bot_legacy')
    result.legacyRepair = {
      homeSessionId: repairedLegacy.homeSessionId,
      legacyHomeSessionId: repairedLegacy.legacyHomeSessionId,
      homeSessionState: repairedLegacy.homeSessionState,
      oldSessionKept: repairedLegacy.legacyHomeSessionId === 'legacy-session-001',
      newSessionCreated: repairedLegacy.homeSessionId !== 'legacy-session-001',
    }

    // 4) Create a fresh Bot.
    const created = await dshBots.createBot({ requestId: `r2-create-${randomUUID()}`, name: 'R2 Probe Bot' })
    result.createdBot = {
      id: created.id, name: created.name, agentPreset: created.agentPreset,
      homeSessionId: created.homeSessionId, homeSessionState: created.homeSessionState,
    }
    const botDir = created.homeDir
    // Write home files: native instructions, bounded SOUL/MEMORY, native skill bundle + flat skill.
    mkdirSync(join(botDir, 'skills', 'probe-skill'), { recursive: true })
    writeFileSync(join(botDir, 'AGENTS.md'), '# Agent Instructions\n\nR2-INSTRUCTION-MARKER: keep replies brief.\n', 'utf8')
    writeFileSync(join(botDir, 'SOUL.md'), '# Soul\n\nProbe coordinator purpose line.\n\nSOUL-BODY-SECRET-START ' + 'x'.repeat(5000) + '\n', 'utf8')
    writeFileSync(join(botDir, 'MEMORY.md'), '# Memory\n\n## Probe Topic One\n\n## Probe Topic Two\n\nMEMORY-BODY-SECRET-START ' + 'y'.repeat(5000) + '\n', 'utf8')
    writeFileSync(join(botDir, 'skills', 'probe-skill', 'SKILL.md'), '---\nname: probe-skill\ndescription: Probe skill for R2 discovery\n---\n# Probe Skill\n\nSKILL-BODY-MARKER r2-skill-content\n', 'utf8')

    // Also give the legacy Bot home the same bounded context files before repair so agent.inject carries real context.
    mkdirSync(join(legacyHomeDir, 'skills'), { recursive: true })
    writeFileSync(join(legacyHomeDir, 'AGENTS.md'), '# Agent Instructions\n\nR2-LEGACY-INSTRUCTION-MARKER.\n', 'utf8')
    writeFileSync(join(legacyHomeDir, 'SOUL.md'), '# Soul\n\nLegacy coordinator purpose.\n\nLEGACY-SOUL-SECRET ' + 's'.repeat(4000) + '\n', 'utf8')
    writeFileSync(join(legacyHomeDir, 'MEMORY.md'), '# Memory\n\n## Legacy Topic\n\nLEGACY-MEMORY-SECRET ' + 'm'.repeat(4000) + '\n', 'utf8')
    writeFileSync(join(legacyHomeDir, 'skills', 'legacy-skill.md'), '---\nname: legacy-skill\ndescription: Legacy flat skill\n---\n# Legacy\nLEGACY-SKILL-BODY\n', 'utf8')

    // 4b) Repair after home files exist: ensureHomeSession on created Bot (removing live session is not
    // needed; just call ensure and read DTO projections refreshed from disk).
    const ensured = await dshBots.ensureHomeSession(created.id)
    result.ensureHome = {
      homeSessionId: ensured.homeSessionId, homeSessionState: ensured.homeSessionState,
      skillsCount: ensured.skillsCount, skills: ensured.skills,
      memoryTopicCount: ensured.memoryTopicCount,
      soulPreviewTruncated: String(ensured.soulPreview ?? '').length <= 500 && String(ensured.soulPreview ?? '').length > 0,
    }

    // 5) Skill discovery through the real per-agent `ctx.skills` registry (same source model catalog uses).
    const resolveAgent = async (sessionId) => {
      const found = await ctx.sessionController.resolveAgent(sessionId)
      if (found && typeof found === 'object' && 'error' in found) throw new Error(`resolveAgent failed: ${JSON.stringify(found.error)}`)
      return found.agent
    }
    const legacyAgent = await resolveAgent(repairedLegacy.homeSessionId)
    const legacySkills = await ctx.skills.list({ scope: legacyAgent, cwd: legacyHomeDir })
    const probeSkillDef = await ctx.skills.get('legacy-skill', { scope: legacyAgent, cwd: legacyHomeDir })
    result.skills = {
      listed: legacySkills.map(skill => ({ name: skill.name, description: skill.description, source: skill.source, provider: skill.provider })),
      loadedContent: probeSkillDef ? String(probeSkillDef.content).includes('LEGACY-SKILL-BODY') : false,
    }

    // 6) whoCanAsk: external Matter asker not listed must not wake; listed member does.
    const room = await groups.createRoom({ name: 'R2 Room', memberBotIds: [created.id], channelId: 'CHN-1', createdBy: 'owner' })
    const deniedInput = {
      roomId: room.roomId, channelId: 'CHN-1', matterMessageId: 'MSG-R2-DENY', matterSeq: 1,
      senderId: 'USR-stranger', bodyMd: '@R2 Probe Bot stranger question',
    }
    await groups.ingestInboundMessage(deniedInput)
    const outboxAfterDeny = await wake.listOutbox({ botId: created.id })
    result.whoCanAskDeny = {
      roomId: room.roomId,
      outboxCountAfterDeny: outboxAfterDeny.length,
      messagesAfterDeny: (await groups.listMessages({ roomId: room.roomId })).length,
    }
    // Authorize USR-1 (member) and USR-42 bound via matterMemberId on legacy? Use probe Bot's whoCanAsk update.
    const bound = await dshBots.updateBot({
      requestId: 'r2-probe-who', botId: created.id, expectedRev: ensured.rev,
      patch: { whoCanAsk: [{ kind: 'member', id: 'USR-1', name: 'Lin' }] },
    })
    result.whoCanAskUpdateRev = bound.rev
    await groups.ingestInboundMessage({
      roomId: room.roomId, channelId: 'CHN-1', matterMessageId: 'MSG-R2-ALLOW', matterSeq: 2,
      senderId: 'USR-1', bodyMd: '@R2 Probe Bot listed question',
    })
    const outboxAfterAllow = await wake.listOutbox({ botId: created.id })
    result.whoCanAskAllow = {
      outboxCountAfterAllow: outboxAfterAllow.length,
      outboxKinds: outboxAfterAllow.map(row => row.kind),
    }

    // 7) Archive / restore hides and restores the Bot.
    const archived = await dshBots.archiveBot({ requestId: 'r2-archive', botId: created.id, expectedRev: bound.rev })
    const snapshotArchived = await dshBots.getBotsSnapshot()
    const restored = await dshBots.restoreBot({ requestId: 'r2-restore', botId: created.id, expectedRev: archived.rev })
    const snapshotRestored = await dshBots.getBotsSnapshot()
    result.archiveRestore = {
      archivedAt: typeof archived.archivedAt === 'number',
      hiddenWhileArchived: !snapshotArchived.bots.some(bot => bot.id === created.id),
      restoredVisible: snapshotRestored.bots.some(bot => bot.id === created.id),
      restoredRev: restored.rev,
    }

    // 8) First turn on the repaired legacy Home: prompt captures (native AGENTS.md, bounded context, no full bodies).
    const sendFirstTurn = async (agent, text) => {
      const message = Object.freeze({
        id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' },
      })
      agent.followup(message)
      await waitFor(() => adapterLog.some(entry => entry.sessionId === agent.id), 20000, `first turn ${agent.id}`)
      await agent.whenIdle().catch(() => undefined)
      return adapterLog.find(entry => entry.sessionId === agent.id)
    }
    const firstTurn = await sendFirstTurn(legacyAgent, 'R2 first-turn probe')
    const allText = String(firstTurn.allText ?? '')
    const systemText = String(firstTurn.systemText ?? '')
    result.prompt = {
      toolCount: firstTurn.toolCount,
      toolNames: firstTurn.toolNames,
      systemTokens: firstTurn.systemTokens,
      toolsTokens: firstTurn.toolsTokens,
      systemHasBoundedContext: systemText.includes('<bot-context>'),
      anyHasBoundedContext: allText.includes('<bot-context>'),
      anyHasMemoryIndex: allText.includes('<bot-memory-index>') && allText.includes('## Legacy Topic'),
      systemLeaksSoulSecret: systemText.includes('LEGACY-SOUL-SECRET'),
      systemLeaksMemorySecret: systemText.includes('LEGACY-MEMORY-SECRET'),
      anyLeaksSoulSecret: allText.includes('LEGACY-SOUL-SECRET'),
      anyLeaksMemorySecret: allText.includes('LEGACY-MEMORY-SECRET'),
      anyHasInstructionMarker: allText.includes('R2-LEGACY-INSTRUCTION-MARKER'),
      anyHasInstructionFrame: allText.includes('R2-LEGACY-INSTRUCTION-MARKER') && /Instructions from: .*AGENTS\.md/.test(allText),
      systemHasInstructionMarker: systemText.includes('R2-LEGACY-INSTRUCTION-MARKER'),
    }

    // 9) Ordinary (non-Home) matter-bot session still has no Bot tools (R1 preserved).
    const ordinary = await ctx.sessionController.create({ cwd: process.env['R2_CWD'] ?? process.cwd(), agentPreset: 'matter-bot' })
    const ordinaryAgent = await resolveAgent(ordinary.sessionId)
    const ordinaryTools = ctx.tools.getAll(ordinaryAgent).map(tool => tool.name)
    result.r1Preserved = {
      ordinaryBotToolCount: ordinaryTools.filter(n => n.startsWith('activity_') || n.startsWith('worker_') || n.startsWith('bot_group_')).length,
    }

    result.ok = true
    result.finishedAt = new Date().toISOString()
    write(result)
  }

  void run().catch(error => {
    write({ error: { name: error?.name, message: error?.message, stack: error?.stack, code: error?.code, details: error?.details } })
  })
}
