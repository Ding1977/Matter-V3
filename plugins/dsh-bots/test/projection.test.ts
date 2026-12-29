import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Config as BotsConfig } from '../src/host/config.ts'
import * as BotsPlugin from '../src/host/index.ts'
import { REQUIRED_STUB_SERVICES, createStorageHarness, provide, settle, type StorageHarness } from './support.ts'

interface MountedFork {
  dispose(): Promise<void> | void
}

async function mount(harness: StorageHarness, config: Partial<BotsConfig>): Promise<MountedFork> {
  provide(harness.ctx, 'storageDomain', harness.facility)
  for (const service of REQUIRED_STUB_SERVICES) {
    if (service === 'agents') continue
    provide(harness.ctx, service, {})
  }
  const fork = await harness.ctx.plugin(BotsPlugin as never, config as never)
  return fork as unknown as MountedFork
}

test('apply exposes matterBotProjection with ui-matter-compatible fields and emits dshBots/changed', async () => {
  const harness = await createStorageHarness()
  const botsRoot = mkdtempSync(join(tmpdir(), 'dsh-bots-projection-'))
  const changed: Array<Record<string, unknown>> = []
  try {
    provide(harness.ctx, 'sessionController', {
      async create() {
        return {
          sessionId: 'session-projection-1',
          agent: {
            id: 'session-projection-1',
            session: { id: 'session-projection-1', append() {} },
            model: { select() {} },
            ctx: {
              effect(callback: () => () => void) { return callback() },
              get(name: string) {
                return name === 'systemPrompt'
                  ? { section() { return () => {} } }
                  : undefined
              },
            },
          },
        }
      },
      async resolveAgent() {
        return { error: { code: 'session/not-found' } }
      },
    })
    provide(harness.ctx, 'agents', {
      async create(request: { sessionId?: string; meta?: Record<string, unknown> }) {
        const sessionId = request.sessionId ?? 'session-projection-1'
        return {
          sessionId,
          agent: {
            id: sessionId,
            session: { id: sessionId, header: { origin: request.meta?.origin }, append() {} },
            model: { select() {} },
            ctx: {
              effect(callback: () => () => void) { return callback() },
              get(name: string) {
                return name === 'systemPrompt'
                  ? { section() { return () => {} } }
                  : undefined
              },
            },
          },
        }
      },
      get() { return undefined },
    })
    ;(harness.ctx as unknown as { on(name: string, listener: (payload: unknown) => void): void }).on('dshBots/changed', (payload) => {
      changed.push(payload as Record<string, unknown>)
    })
    const fork = await mount(harness, { botsRoot })
    await settle()
    const service = harness.ctx.get('dshBots')
    const projection = harness.ctx.get('matterBotProjection')
    assert.ok(service)
    assert.ok(projection)
    const created = await service.createBot({ requestId: 'p-create', name: 'Projected Bot' })
    assert.equal(created.homeSessionState, 'ready')
    await service.updateBot({
      requestId: 'p-update',
      botId: created.id,
      patch: {
        permissionMode: 'workspace-write',
        whoCanAsk: [{ kind: 'member', id: 'USR-1', name: 'Lin' }],
        launch: { model: 'deepseek-chat', options: { reasoning: 'high' } },
      },
    })
    const record = (await service.getBot(created.id)) as unknown as Record<string, unknown>
    const homeDir = record.homeDir as string
    writeFileSync(join(homeDir, 'SOUL.md'), '# Soul\n\n帮我看 CI 失败并总结。\n', 'utf8')
    writeFileSync(join(homeDir, 'MEMORY.md'), '# Memory\n\n## CI\n## Flaky tests\n', 'utf8')
    writeFileSync(join(homeDir, 'AGENTS.md'), '# Instructions\n\nAlways include tests.\n', 'utf8')
    writeFileSync(join(homeDir, 'skills', 'ci-triage.md'), '---\nname: ci-triage\ndescription: Triage CI failures\n---\n# skill\n', 'utf8')

    const list = await projection.listBots()
    assert.equal(list.length, 1)
    const summary = list[0]
    assert.equal(summary?.id, created.id)
    assert.equal(summary?.name, 'Projected Bot')
    assert.equal(summary?.purpose, '帮我看 CI 失败并总结。')
    assert.equal(summary?.homeSessionId, created.homeSessionId)
    assert.equal(summary?.homeDir, homeDir)
    assert.equal(summary?.whoCanAskCount, 1)
    assert.equal(summary?.skillsCount, 1)
    assert.equal(summary?.paused, false)
    assert.equal(summary?.permissionMode, 'workspace-write')
    assert.equal(summary?.model, 'deepseek-chat')
    assert.equal(typeof summary?.lastActiveAt, 'number')
    assert.deepEqual(summary?.counts, { needsYou: 0, waiting: 0, inProgress: 0, total: 0, runningWorkers: 0 })

    const detail = await projection.getBot(created.id)
    assert.equal(detail.agentPreset, 'matter-bot')
    assert.equal(detail.purpose, '帮我看 CI 失败并总结。')
    assert.match(detail.soulPreview ?? '', /帮我看 CI 失败/)
    assert.equal(detail.memoryTopicCount, 2)
    assert.deepEqual(detail.skills, [{ name: 'ci-triage', description: 'Triage CI failures', source: 'dsh-bots-home' }])
    assert.deepEqual(detail.whoCanAsk?.map(entry => ({ kind: entry.kind, name: entry.name })), [{ kind: 'member', name: 'Lin' }])
    assert.deepEqual(detail.launch, { model: 'deepseek-chat', options: { reasoning: 'high' } })
    assert.equal(detail.rev, 3)

    assert.ok(changed.length > 0)
    assert.ok(changed.every(payload => payload.scope === 'bot' && typeof payload.revision === 'number'))
    assert.ok(changed.some(payload => payload.botId === created.id))

    await fork.dispose()
    await settle()
    assert.equal(harness.ctx.get('matterBotProjection'), undefined)
    assert.equal(harness.ctx.get('dshBots'), undefined)
  } finally {
    await harness.dispose()
    rmSync(botsRoot, { recursive: true, force: true })
  }
})
