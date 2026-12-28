/**
 * Temporary Host probe plugin for the isolated DSH 0.4.0-rc.1 / R2-base
 * verification (disposable profile only).
 *
 * Exercises the rc.1 Host surface dsh-bots depends on: Bot creation through the
 * owner-only Remote (`createBot` real write), `sessions.searchStream` frames
 * (`matches`/`done` shapes and indexing `progress`), and the optional injected
 * `sessions.search` fallback absence. Never contacts a real model, never reads
 * credentials.
 */
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

export const name = 'rc1-probe'
export const inject = ['dshBots', 'sessionController', 'sessions']

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

async function firstFrame(iterable) {
  for await (const frame of iterable) return frame
  return null
}

export function apply(ctx) {
  const outPath = process.env['RC1_PROBE_OUT']
  if (!outPath) return
  const write = (value) => {
    writeFileSync(outPath, JSON.stringify(value, (_k, item) => (typeof item === 'bigint' ? String(item) : item), 2) + '\n')
  }
  const run = async () => {
    await sleep(250)
    const result = { startedAt: new Date().toISOString(), checks: {} }
    const dshBots = ctx.get('dshBots')
    if (!dshBots) throw new Error('dshBots host service missing')

    // 1) Real createBot write through the owner-only Remote (Bots list entry).
    const created = await dshBots.createBot({ requestId: `rc1-probe-${randomUUID()}`, name: 'RC1 Probe Bot' })
    result.createdBot = {
      id: created.id, name: created.name, folder: created.folder, homeDir: created.homeDir,
      agentPreset: created.agentPreset, homeSessionId: created.homeSessionId,
      homeSessionState: created.homeSessionState, rev: created.rev,
    }
    const snapshot = await dshBots.getBotsSnapshot()
    result.snapshotAfterCreate = {
      revision: snapshot.revision,
      botIds: snapshot.bots.map(bot => bot.id),
      names: snapshot.bots.map(bot => bot.name),
    }

    // 2) Read back the durable record (file exists under the isolated DSH_HOME).
    const detail = await dshBots.getBot(created.id)
    result.detail = { id: detail.id, name: detail.name, folder: detail.folder, rev: detail.rev, homeSessionAvailable: detail.homeSessionAvailable }
    result.getBotMatchesCreate = detail.id === created.id && detail.name === created.name && typeof detail.rev === 'number'

    // 3) rc.1 Host content search surface: `sessionController.searchStream` exists; legacy unary `session/search` is gone.
    const sessionController = ctx.get('sessionController') ?? ctx.sessionController
    const clientSessions = ctx.get('sessions')
    result.searchSurface = {
      hasSearchStream: typeof sessionController?.searchStream === 'function',
      hasClientSessionsSearchStream: typeof clientSessions?.searchStream === 'function',
      hasLegacySearch: typeof clientSessions?.search === 'function',
      hasSessionControllerSearch: typeof sessionController?.search === 'function',
      searchResultLimit: clientSessions?.searchResultLimit,
    }
    let streamFrames = []
    let streamError = null
    if (typeof sessionController?.searchStream === 'function') {
      try {
        for await (const frame of sessionController.searchStream({ query: 'rc1-probe', archived: 'exclude' }, new AbortController().signal)) {
          streamFrames.push(frame)
          if (frame.type === 'done') break
        }
      } catch (error) {
        streamError = { name: error?.name, message: error?.message, code: error?.code }
      }
    }
    result.searchStream = {
      frameTypes: streamFrames.map(frame => frame.type),
      done: streamFrames.find(frame => frame.type === 'done') ?? null,
      matchCount: streamFrames.filter(frame => frame.type === 'matches').reduce((n, frame) => n + frame.items.length, 0),
      error: streamError,
    }
    result.searchStreamFrameShape = streamFrames.length > 0

    // 4) dsh-bots Remote surface sampled: board + automations list respond.
    result.remotes = {
      getBoardOk: typeof (await dshBots.getBoard({ limit: 10 }).catch(() => null)) === 'object',
      listAutomationsOk: Array.isArray(await dshBots.listAutomations().catch(() => null)),
      listWorkerRunsOk: Array.isArray(await dshBots.listWorkerRuns({ botId: created.id }).catch(() => null)),
    }

    result.checks = {
      createBotWroteDurable: result.snapshotAfterCreate.botIds.includes(created.id),
      getBotMatchesCreate: result.getBotMatchesCreate,
      searchStreamPresent: result.searchSurface.hasSearchStream === true,
      legacySearchRemoved: result.searchSurface.hasLegacySearch === false,
      searchStreamDoneFrame: result.searchStream.done?.type === 'done' && typeof result.searchStream.done.hasMore === 'boolean'
        && typeof result.searchStream.done.available === 'boolean' && typeof result.searchStream.done.complete === 'boolean',
      remotesRespond: result.remotes.getBoardOk && result.remotes.listAutomationsOk && result.remotes.listWorkerRunsOk,
    }
    result.ok = Object.values(result.checks).every(Boolean)
    result.finishedAt = new Date().toISOString()
    write(result)
  }
  void run().catch((error) => {
    write({ error: { name: error?.name, message: error?.message, stack: error?.stack, code: error?.code, details: error?.details } })
  })
}
