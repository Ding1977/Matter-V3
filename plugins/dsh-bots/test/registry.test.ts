import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { dshBotsDomain, type DshBotsDomain } from '../src/host/domain.ts'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { BotRegistry } from '../src/host/registry.ts'
import { BotAdminService } from '../src/host/remote.ts'
import { REQUIRED_STUB_SERVICES, createStorageHarness, provide, type StorageHarness } from './support.ts'

interface FakeAgent {
  id: string
  session: { id: string; append(type: string, data: unknown): void }
  model: { select(selection: Record<string, unknown>): void }
  inject?(message: { readonly content?: readonly { readonly text?: string }[] }): void
  ctx: {
    effect(callback: () => () => void, label?: string): () => void
    get(name: string): unknown
  }
}

interface FakeController {
  sessions: Map<string, FakeAgent>
  created: Array<Record<string, unknown>>
  failCreate: boolean
  createDelayMs: number
  create(request: { cwd: string; agentPreset?: string; sessionId?: string }): Promise<{ sessionId: string; agent: FakeAgent }>
  resolveAgent(sessionId: string): Promise<{ agent: FakeAgent } | { error: { code: string } }>
}

function createFakes(ctx: Context, options: { provider?: string; permissionMode?: string } = {}): {
  readonly controller: FakeController
  readonly state: {
    modelSelections: Array<Record<string, unknown>>
    permissionSets: Array<{ readonly sessionId: string; readonly mode: string }>
    promptSections: Array<{ readonly name: string; readonly text: string | (() => string); readonly required?: boolean }>
    disposedSections: number
    injectedContext: string[]
    skillProviders: boolean[]
  }
} {
  const state = {
    modelSelections: [] as Array<Record<string, unknown>>,
    permissionSets: [] as Array<{ readonly sessionId: string; readonly mode: string }>,
    promptSections: [] as Array<{ readonly name: string; readonly text: string | (() => string); readonly required?: boolean }>,
    disposedSections: 0,
    injectedContext: [] as string[],
    skillProviders: [] as boolean[],
  }
  const systemPrompt = {
    section(section: { name: string; text: string | (() => string) }) {
      state.promptSections.push(section)
      return () => { state.disposedSections += 1 }
    },
    context(entry: { name: string; text: string | (() => string); required?: boolean }) {
      state.promptSections.push(entry)
      return () => { state.disposedSections += 1 }
    },
  }
  const skillsRegistry = {
    registerProvider(create: (control: { signal: AbortSignal; invalidate: () => void }) => { name: string; list(): Promise<unknown[]>; get(): Promise<undefined> }) {
      const controller = new AbortController()
      create({ signal: controller.signal, invalidate: () => {} })
      state.skillProviders.push(true)
      return () => { state.skillProviders.length = 0; controller.abort() }
    },
  }
  const controller: FakeController = {
    sessions: new Map(),
    created: [],
    failCreate: false,
    createDelayMs: 0,
    async create(request) {
      this.created.push(request)
      if (this.createDelayMs > 0) await new Promise(resolve => setTimeout(resolve, this.createDelayMs))
      if (this.failCreate) throw new Error('session controller unavailable')
      const sessionId = request.sessionId ?? `session-fake-${this.created.length}`
      const agent: FakeAgent = {
        id: sessionId,
        session: { id: sessionId, append() {} },
        model: { select(selection) { state.modelSelections.push(selection) } },
        inject(message: { content?: Array<{ text?: string }> }) {
          state.injectedContext.push((message.content ?? []).map(block => block.text ?? '').join(''))
        },
        ctx: {
          effect(callback) { return callback() },
          get(name) {
            if (name === 'systemPrompt') return systemPrompt
            if (name === 'skills') return skillsRegistry
            return undefined
          },
        },
      }
      this.sessions.set(sessionId, agent)
      return { sessionId, agent }
    },
    async resolveAgent(sessionId) {
      const agent = this.sessions.get(sessionId)
      return agent === undefined ? { error: { code: 'session/not-found' } } : { agent }
    },
  }
  provide(ctx, 'sessionController', controller)
  provide(ctx, 'permissionPresets', {
    set(session: { id?: string }, mode: string) {
      state.permissionSets.push({ sessionId: session.id ?? 'unknown', mode })
    },
  })
  provide(ctx, 'agentDefaultModel', {
    currentSelection: () => ({ provider: options.provider ?? 'test-provider', model: 'default-model', reasoningEffort: 'medium' }),
  })
  return { controller, state }
}

interface Harness {
  readonly storage: StorageHarness
  readonly botsRoot: string
  readonly domain: DshBotsDomain
  readonly ctx: Context
  readonly registry: BotRegistry
  close(): Promise<void>
}

async function createRegistryHarness(
  configOverrides: Partial<BotsConfig> = {},
  options: { withController?: boolean; provider?: string } = {},
): Promise<Harness & { readonly controller?: FakeController; readonly fakeState?: ReturnType<typeof createFakes>['state'] }> {
  const storage = await createStorageHarness()
  const botsRoot = mkdtempSync(join(tmpdir(), 'dsh-bots-root-'))
  const domain = await storage.facility.open(dshBotsDomain)
  const ctx = storage.ctx
  for (const service of REQUIRED_STUB_SERVICES) provide(ctx, service, {})
  let fakes: ReturnType<typeof createFakes> | undefined
  if (options.withController !== false) {
    fakes = createFakes(ctx, { provider: options.provider })
  }
  const config = Config({
    botsRoot,
    ...configOverrides,
  } as BotsConfig) as BotsConfig
  const registry = new BotRegistry(ctx, { ready: Promise.resolve(domain), now: () => Date.now(), config })
  return {
    storage,
    botsRoot,
    domain,
    ctx,
    registry,
    controller: fakes?.controller,
    fakeState: fakes?.state,
    async close() {
      registry.disposeHostResources()
      await domain.close().catch(() => undefined)
      await storage.dispose()
      rmSync(botsRoot, { recursive: true, force: true })
    },
  }
}

async function expectCode(promise: Promise<unknown>, code: string, details?: Record<string, unknown>): Promise<void> {
  try {
    await promise
    assert.fail(`expected rejection ${code}`)
  } catch (error) {
    assert.equal((error as { code?: unknown }).code, code)
    if (details !== undefined) assert.deepEqual((error as { details?: unknown }).details, details)
  }
}

test('createBot creates the Orca-compatible home layout, projects files, and is idempotent', async () => {
  const h = await createRegistryHarness()
  try {
    const created = await h.registry.createBot({
      requestId: 'req-create-1',
      name: 'Research Bot',
      avatar: 'avatar.png',
      avatarColor: '#3366ff',
      launch: { model: 'test-model', options: { reasoningEffort: 'high' } },
      permissionMode: 'workspace-write',
    })
    assert.equal(created.name, 'Research Bot')
    assert.equal(created.homeSessionState, 'ready')
    assert.ok(created.homeSessionId)
    assert.equal(created.model, 'test-model')
    assert.equal(created.avatar, 'avatar.png')
    assert.equal(created.permissionMode, 'workspace-write')
    assert.deepEqual(created.counts, { needsYou: 0, waiting: 0, inProgress: 0, total: 0, runningWorkers: 0 })

    const record = h.domain.table('bots').get(created.id)
    assert.ok(record)
    assert.equal(record.folder, 'research-bot')
    assert.equal(record.hostId, 'local')
    assert.equal(record.agentPreset, 'matter-bot')
    assert.equal(record.homeSessionState, 'ready')
    assert.equal(statSync(record.homeDir).mode & 0o777, 0o700)
    for (const name of ['AGENTS.md', 'SOUL.md', 'MEMORY.md', 'skills', 'memory']) {
      assert.equal(statSync(join(record.homeDir, name)).isFile() || statSync(join(record.homeDir, name)).isDirectory(), true)
    }
    assert.equal(statSync(join(record.homeDir, 'AGENTS.md')).mode & 0o777, 0o600)
    assert.equal(statSync(join(record.homeDir, 'SOUL.md')).mode & 0o777, 0o600)
    assert.equal(statSync(join(record.homeDir, 'MEMORY.md')).mode & 0o777, 0o600)

    assert.deepEqual(h.fakeState?.modelSelections, [{ provider: 'test-provider', model: 'test-model', reasoningEffort: 'high' }])
    assert.deepEqual(h.fakeState?.permissionSets, [{ sessionId: created.homeSessionId, mode: 'workspace-write' }])
    assert.equal(h.fakeState?.promptSections.length, 1)
    assert.match(h.fakeState?.promptSections[0]?.name ?? '', /dsh-bots:bot:/)
    assert.equal(h.fakeState?.promptSections[0]?.required, false)
    assert.equal(typeof h.fakeState?.promptSections[0]?.text, 'function')
    assert.equal(h.fakeState?.skillProviders.length, 1)
    // Default placeholder files carry no summary or headings, so no context message is pushed yet.
    assert.equal(h.fakeState?.injectedContext.length, 0)
    assert.equal((h.fakeState?.promptSections[0]?.text as () => string)(), '')
    // With real home files, the bounded context is attached to the context provider and injected once on repair;
    // full SOUL/MEMORY bodies never enter either channel.
    writeFileSync(join(record.homeDir, 'SOUL.md'), '# Soul\n\nDesign concise bot assistants.\n\nSECRET-BODY-NOT-IN-PREFIX' + 'x'.repeat(4000) + '\n', 'utf8')
    writeFileSync(join(record.homeDir, 'MEMORY.md'), '# Memory\n\n## Topic one\n\n## Topic two\n\nMEMORY-BODY-NOT-IN-PREFIX ' + 'y'.repeat(4000) + '\n', 'utf8')
    h.controller?.sessions.delete(created.homeSessionId as string)
    const repaired = await h.registry.ensureHomeSession(created.id)
    assert.equal(repaired.homeSessionState, 'ready')
    const lastSection = h.fakeState?.promptSections.at(-1)
    const contextText = typeof lastSection?.text === 'function' ? lastSection.text() : String(lastSection?.text ?? '')
    assert.match(contextText, /<bot-soul-summary>/)
    assert.match(contextText, /Design concise bot assistants\./)
    assert.match(contextText, /<bot-memory-index>/)
    assert.match(contextText, /## Topic one/)
    assert.equal(contextText.includes('SECRET-BODY-NOT-IN-PREFIX'), false)
    assert.equal(contextText.includes('MEMORY-BODY-NOT-IN-PREFIX'), false)
    assert.equal(h.fakeState?.injectedContext.length, 1)
    assert.match(h.fakeState?.injectedContext[0] ?? '', /<bot-context>/)
    assert.equal((h.fakeState?.injectedContext[0] ?? '').includes('HEAVY-BODY'), false)

    const replay = await h.registry.createBot({
      requestId: 'req-create-1',
      name: 'Research Bot',
      avatar: 'avatar.png',
      avatarColor: '#3366ff',
      launch: { model: 'test-model', options: { reasoningEffort: 'high' } },
      permissionMode: 'workspace-write',
    })
    assert.deepEqual(replay, created)
    assert.equal(h.domain.table('bots').size, 1)
    await expectCode(
      h.registry.createBot({ requestId: 'req-create-1', name: 'Different Bot' }),
      'bots/conflict',
      { requestId: 'req-create-1', entity: 'createBot' },
    )

    const events = [...h.domain.table('bot_events').entries()].map(([, event]) => event.kind)
    assert.deepEqual(events, ['bot/created', 'home-session/created', 'home-session/repaired'])
    const botEvents = [...h.domain.table('bot_events').entries()]
    assert.ok(botEvents.every(([, event]) => (event.summary?.length ?? 0) <= 1024))
  } finally {
    await h.close()
  }
})

test('derives unique folders and preserves pre-existing home files and projections', async () => {
  const h = await createRegistryHarness()
  try {
    const first = await h.registry.createBot({ requestId: 'r1', name: '中文 Bot' })
    const second = await h.registry.createBot({ requestId: 'r2', name: '中文 Bot' })
    assert.equal(h.domain.table('bots').get(first.id)?.folder, 'bot')
    assert.equal(h.domain.table('bots').get(second.id)?.folder, 'bot-2')

    const shared = join(h.botsRoot, 'shared-assets')
    mkdirSync(join(shared, 'skills'), { recursive: true })
    writeFileSync(join(shared, 'SOUL.md'), '# 标题\n\n帮我看 CI 失败。\n\n第二段不进入 purpose。\n', 'utf8')
    writeFileSync(join(shared, 'MEMORY.md'), '# Memory\n\n## Topic one\n\n## Topic two\n', 'utf8')
    writeFileSync(join(shared, 'skills', 'ci-triage.md'), '---\nname: ci-triage\ndescription: Triage CI failures\n---\n# skill\n', 'utf8')
    writeFileSync(join(shared, 'skills', 'release.md'), '---\nname: release\ndescription: Prepare releases\n---\n# skill\n', 'utf8')
    const imported = await h.registry.createBot({ requestId: 'r3', name: 'Shared', folder: 'shared-assets' })
    assert.equal(readFileSync(join(shared, 'SOUL.md'), 'utf8'), '# 标题\n\n帮我看 CI 失败。\n\n第二段不进入 purpose。\n')
    assert.equal(imported.purpose, '帮我看 CI 失败。')
    assert.equal(imported.skillsCount, 2)
    const detail = await h.registry.getBot(imported.id)
    assert.equal(detail.purpose, '帮我看 CI 失败。')
    assert.equal(detail.memoryTopicCount, 2)
    assert.deepEqual(detail.skills, [
      { name: 'ci-triage', description: 'Triage CI failures', source: 'dsh-bots-home' },
      { name: 'release', description: 'Prepare releases', source: 'dsh-bots-home' },
    ])
    assert.match(detail.soulPreview ?? '', /帮我看 CI 失败/)
    await expectCode(
      h.registry.createBot({ requestId: 'r4', name: 'Dup', folder: 'shared-assets' }),
      'bots/invalid',
      { field: 'folder', reason: 'already-in-use' },
    )
  } finally {
    await h.close()
  }
})

test('validates names, folders, avatars, and symlink escape', async () => {
  const h = await createRegistryHarness()
  try {
    await expectCode(h.registry.createBot({ requestId: 'v1', name: '   ' }), 'bots/invalid', { field: 'name', reason: 'empty' })
    await expectCode(h.registry.createBot({ requestId: 'v2', name: 'bad\u0007name' }), 'bots/invalid', { field: 'name', reason: 'control-characters' })
    await expectCode(h.registry.createBot({ requestId: 'v3', name: 'x'.repeat(65) }), 'bots/invalid', { field: 'name', reason: 'too-long' })
    await expectCode(h.registry.createBot({ requestId: 'v4', name: 'Bad Folder', folder: '../evil' }), 'bots/invalid', { field: 'folder', reason: 'pattern' })
    await expectCode(h.registry.createBot({ requestId: 'v5', name: 'Bad Avatar', avatar: '../x.png' }), 'bots/invalid', { field: 'avatar', reason: 'not-a-filename' })
    await expectCode(h.registry.createBot({ requestId: 'v6', name: 'Bad Avatar', avatar: '/tmp/x.png' }), 'bots/invalid', { field: 'avatar', reason: 'not-a-filename' })
    await expectCode(h.registry.createBot({ requestId: 'v7', name: 'Bad Avatar', avatar: '..' }), 'bots/invalid', { field: 'avatar', reason: 'path-traversal' })

    const outside = mkdtempSync(join(tmpdir(), 'dsh-bots-outside-'))
    try {
      symlinkSync(outside, join(h.botsRoot, 'escaped'))
      await expectCode(h.registry.createBot({ requestId: 'v8', name: 'Escaped', folder: 'escaped' }), 'bots/invalid', { field: 'folder', reason: 'symlink-outside-root' })
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  } finally {
    await h.close()
  }
})

test('updateBot enforces expectedRev, supports pause/resume, and replays requestId results', async () => {
  const h = await createRegistryHarness()
  try {
    const created = await h.registry.createBot({ requestId: 'u-create', name: 'Planner' })
    const before = await h.registry.getBot(created.id)
    assert.equal(before.rev, 2)
    await expectCode(
      h.registry.updateBot({
        requestId: 'u-conflict',
        botId: created.id,
        expectedRev: before.rev - 1,
        patch: { name: 'Nope' },
      }),
      'bots/conflict',
      { rev: before.rev, entity: 'bot' },
    )
    const updated = await h.registry.updateBot({
      requestId: 'u-1',
      botId: created.id,
      expectedRev: before.rev,
      patch: { name: 'Planner 2', avatar: null, sidebarOrder: 3, whoCanAsk: [{ kind: 'member', id: 'USR-1', name: 'Lin' }], paused: true },
    })
    assert.equal(updated.name, 'Planner 2')
    assert.equal(updated.rev, before.rev + 1)
    assert.equal(updated.paused, true)
    assert.equal(updated.whoCanAsk?.length, 1)
    assert.equal(updated.whoCanAsk?.[0]?.name, 'Lin')
    assert.equal(updated.avatar, null)

    await expectCode(
      h.registry.updateBot({
        requestId: 'u-1',
        botId: created.id,
        expectedRev: before.rev + 999,
        patch: { name: 'Different Replay Args' },
      }),
      'bots/conflict',
      { requestId: 'u-1', entity: 'updateBot' },
    )

    // Resuming with a fresh requestId writes a bot/resumed audit event.
    const resumed = await h.registry.updateBot({
      requestId: 'u-2',
      botId: created.id,
      expectedRev: updated.rev,
      patch: { paused: false },
    })
    assert.equal(resumed.paused, false)
    const events = [...h.domain.table('bot_events').entries()].map(([, event]) => event.kind)
    assert.ok(events.includes('bot/updated'))
    assert.ok(events.includes('bot/paused'))
    assert.ok(events.includes('bot/resumed'))
  } finally {
    await h.close()
  }
})

test('updateBot replay with same parameters returns the first result even after later edits', async () => {
  const h = await createRegistryHarness()
  try {
    const created = await h.registry.createBot({ requestId: 'replay-create', name: 'Replay' })
    const detail = await h.registry.getBot(created.id)
    const req = {
      requestId: 'replay-update',
      botId: created.id,
      expectedRev: detail.rev,
      patch: { name: 'First Update' },
    }
    const first = await h.registry.updateBot(req)
    const second = await h.registry.updateBot(req)
    assert.deepEqual(second, first)
    await h.registry.updateBot({
      requestId: 'replay-update-later',
      botId: created.id,
      expectedRev: first.rev,
      patch: { name: 'Second Update' },
    })
    const replay = await h.registry.updateBot(req)
    assert.equal(replay.name, 'First Update')
    assert.equal(replay.rev, first.rev)
  } finally {
    await h.close()
  }
})

test('Home session binding degrades to missing without services and repairs shared concurrent tasks', async () => {
  const h = await createRegistryHarness({}, { withController: false })
  try {
    const created = await h.registry.createBot({ requestId: 'h-create', name: 'No Services' })
    assert.equal(created.homeSessionState, 'missing')
    assert.equal(created.homeSessionId, undefined)
    const detail = await h.registry.getBot(created.id)
    assert.equal(detail.homeSessionState, 'missing')
    await expectCode(h.registry.ensureHomeSession(created.id), 'bots/not-ready', {
      service: 'sessionController',
      reason: 'session-controller-unavailable',
    })

    const fakes = createFakes(h.ctx)
    fakes.controller.failCreate = true
    // The first ensure still fails, keeping the Bot in missing state.
    await expectCode(h.registry.ensureHomeSession(created.id), 'bots/not-ready')
    fakes.controller.failCreate = false
    fakes.controller.createDelayMs = 5
    const createsBefore = fakes.controller.created.length
    const [a, b] = await Promise.all([
      h.registry.ensureHomeSession(created.id),
      h.registry.ensureHomeSession(created.id),
    ])
    assert.equal(a.homeSessionState, 'ready')
    assert.ok(a.homeSessionId)
    assert.equal(b.homeSessionId, a.homeSessionId)
    assert.equal(fakes.controller.created.length - createsBefore, 1, 'concurrent ensureHomeSession calls share one create')

    // Removing the session makes the next ensure repair it with a new session id.
    fakes.controller.sessions.delete(a.homeSessionId as string)
    const repaired = await h.registry.ensureHomeSession(created.id)
    assert.equal(repaired.homeSessionState, 'ready')
    assert.notEqual(repaired.homeSessionId, a.homeSessionId)
    const events = [...h.domain.table('bot_events').entries()].map(([, event]) => event.kind)
    assert.ok(events.includes('home-session/created'))
    assert.ok(events.includes('home-session/repaired'))

    // An archived session is treated as missing and repaired with a fresh Home session.
    const archivedIds: string[] = []
    provide(h.ctx, 'workspaceRegistry', { archivedSessionIds: archivedIds })
    archivedIds.push(repaired.homeSessionId as string)
    const afterArchive = await h.registry.ensureHomeSession(created.id)
    assert.equal(afterArchive.homeSessionState, 'ready')
    assert.notEqual(afterArchive.homeSessionId, repaired.homeSessionId)
  } finally {
    await h.close()
  }
})

test('archived Bots are hidden from snapshots but recoverable and revisioned', async () => {
  const h = await createRegistryHarness()
  try {
    const created = await h.registry.createBot({ requestId: 'a-create', name: 'Archive Me' })
    await h.registry.createBot({ requestId: 'a-create-2', name: 'Keep Me' })
    const archived = await h.registry.archiveBot({ requestId: 'a-archive', botId: created.id })
    assert.equal(typeof archived.archivedAt, 'number')
    const snapshot = await h.registry.getSnapshot()
    assert.equal(snapshot.bots.length, 1)
    assert.equal(snapshot.bots[0]?.name, 'Keep Me')
    assert.ok(snapshot.revision > 0)
    const archivedReplay = await h.registry.archiveBot({ requestId: 'a-archive', botId: created.id })
    assert.deepEqual(archivedReplay, archived)
    const restored = await h.registry.restoreBot({ requestId: 'a-restore', botId: created.id })
    assert.equal(restored.archivedAt, undefined)
    assert.equal((await h.registry.getSnapshot()).bots.length, 2)
    const details = [...h.domain.table('bot_events').entries()].map(([, event]) => event.kind)
    assert.ok(details.includes('bot/archived'))
    assert.ok(details.includes('bot/restored'))
  } finally {
    await h.close()
  }
})

test('records and audit events survive closing and reopening the domain', async () => {
  const storage = await createStorageHarness()
  const botsRoot = mkdtempSync(join(tmpdir(), 'dsh-bots-restart-'))
  try {
    const ctx = storage.ctx
    for (const service of REQUIRED_STUB_SERVICES) provide(ctx, service, {})
    createFakes(ctx)
    const config = Config({ botsRoot } as BotsConfig) as BotsConfig
    let domain = await storage.facility.open(dshBotsDomain)
    let registry = new BotRegistry(ctx, { ready: Promise.resolve(domain), now: () => 1000, config })
    const created = await registry.createBot({ requestId: 'restart-create', name: 'Persisted' })
    registry.disposeHostResources()
    await domain.close()

    domain = await storage.facility.open(dshBotsDomain)
    const ctx2 = storage.ctx.extend()
    registry = new BotRegistry(ctx2, { ready: Promise.resolve(domain), now: () => 2000, config })
    const snapshot = await registry.getSnapshot()
    assert.equal(snapshot.bots.length, 1)
    assert.equal(snapshot.bots[0]?.id, created.id)
    const detail = await registry.getBot(created.id)
    assert.equal(detail.homeSessionId, created.homeSessionId)
    assert.equal(detail.homeSessionState, 'ready')
    const events = [...domain.table('bot_events').entries()].map(([, event]) => event.kind)
    assert.ok(events.includes('bot/created'))
    assert.ok(events.includes('home-session/created'))
    registry.disposeHostResources()
    await domain.close()
  } finally {
    await storage.dispose()
    rmSync(botsRoot, { recursive: true, force: true })
  }
})

test('dshBots Remote serves real Bots, events, owner-only checks, and projection reads', async () => {
  const h = await createRegistryHarness()
  try {
    const ctx = h.ctx
    const service = new BotAdminService(ctx, {
      ready: Promise.resolve(h.domain),
      now: () => 1234,
      config: Config({ botsRoot: h.botsRoot } as BotsConfig) as BotsConfig,
      optionalServices: { isAvailable: () => false },
      registry: h.registry,
    })
    const created = await service.createBot({ requestId: 'remote-create', name: 'Remote Bot' })
    assert.equal(created.name, 'Remote Bot')
    const snapshot = await service.getBotsSnapshot()
    assert.equal(snapshot.bots.length, 1)
    assert.equal(snapshot.bots[0]?.id, created.id)
    const detail = await service.getBot(created.id)
    assert.equal(detail.rev > 0, true)
    const updated = await service.updateBot({ requestId: 'remote-update', botId: created.id, patch: { name: 'Remote Bot 2' } })
    assert.equal(updated.name, 'Remote Bot 2')
    const archived = await service.archiveBot({ requestId: 'remote-archive', botId: created.id })
    assert.equal(typeof archived.archivedAt, 'number')
    assert.equal((await service.getBotsSnapshot()).bots.length, 0)
    await expectCode(service.ensureHomeSession('missing'), 'bots/not-found', { botId: 'missing' })

    const invocation = {
      request: { namespace: 'dshBots', method: 'createBot', args: {} },
      service: 'dshBots',
      peer: { id: 'peer_1', principal: { kind: 'member' }, ctx: undefined, signal: new AbortController().signal },
      signal: new AbortController().signal,
    }
    const nonOwnerCtx = new (ctx.constructor as new () => Context)()
    const child = nonOwnerCtx.extend({ invocation })
    const denied = new BotAdminService(child, {
      ready: Promise.resolve(h.domain),
      now: () => 1234,
      config: Config({ botsRoot: h.botsRoot } as BotsConfig) as BotsConfig,
      optionalServices: { isAvailable: () => false },
      registry: h.registry,
    })
    await expectCode(denied.createBot({ requestId: 'denied', name: 'No' }), 'bots/forbidden', { reason: 'not-owner' })
    await expectCode(denied.updateBot({ requestId: 'denied', botId: created.id, patch: {} }), 'bots/forbidden', { reason: 'not-owner' })
    await expectCode(denied.ensureHomeSession(created.id), 'bots/forbidden', { reason: 'not-owner' })

  } finally {
    await h.close()
  }
})


test('legacy matter-preset Home records keep their session read-only under legacyHomeSessionId and create a new matter-bot Home', async () => {
  const h = await createRegistryHarness()
  try {
    const { writeFileSync } = await import('node:fs')
    const { realpathSync } = await import('node:fs')
    const botsRoot = realpathSync(h.botsRoot)
    const legacyDir = join(botsRoot, 'legacy-bot')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(legacyDir, 'skills'), { recursive: true })
    writeFileSync(join(legacyDir, 'AGENTS.md'), '# Instructions\n', 'utf8')
    writeFileSync(join(legacyDir, 'SOUL.md'), '# Soul\n\nLegacy coordinator.\n', 'utf8')
    writeFileSync(join(legacyDir, 'MEMORY.md'), '# Memory\n\n## Decisions\n', 'utf8')
    writeFileSync(join(legacyDir, 'skills', 'deploy.md'), '---\nname: deploy\ndescription: Deploy the service\n---\nbody\n', 'utf8')
    await h.domain.table('bots').put('bot_legacy', {
      id: 'bot_legacy', hostId: 'local', name: 'Legacy Bot', folder: 'legacy-bot', homeDir: legacyDir,
      agentPreset: 'matter', homeSessionId: 'legacy-session-1', homeSessionState: 'ready',
      whoCanAsk: [{ kind: 'member', id: 'USR-1', name: 'Lin' }], matters: { memberId: 'USR-7' },
      importedFrom: { kind: 'orca', path: '/tmp/orca', at: 1 }, paused: false, createdAt: 1, updatedAt: 1, rev: 1,
    } as never)
    const before = await h.registry.getBot('bot_legacy')
    assert.equal(before.agentPreset, 'matter-bot')
    assert.equal(before.homeSessionId, 'legacy-session-1')
    assert.equal(before.legacyHomeSessionId, 'legacy-session-1')
    assert.equal(before.matterMemberId, 'USR-7')
    assert.deepEqual(before.skills, [{ name: 'deploy', description: 'Deploy the service', source: 'dsh-bots-home' }])

    const ensured = await h.registry.ensureHomeSession('bot_legacy')
    assert.equal(ensured.homeSessionState, 'ready')
    assert.notEqual(ensured.homeSessionId, 'legacy-session-1')
    assert.equal(ensured.legacyHomeSessionId, 'legacy-session-1')
    assert.equal(ensured.agentPreset, 'matter-bot')
    const stored = h.domain.table('bots').get('bot_legacy')
    assert.equal(stored?.homeSessionId, ensured.homeSessionId)
    assert.equal(stored?.legacyHomeSessionId, 'legacy-session-1')
    // The legacy session id is never repointed or archived by the plugin; the stored record still has the old id only as legacy.
    assert.equal((h.fakeState?.injectedContext.length ?? 0) >= 1, true)
    const kinds = [...h.domain.table('bot_events').entries()].map(([, event]) => event.kind)
    // A legacy session is replaced by a newly created `matter-bot` Home; it is not mutated in place.
    assert.ok(kinds.includes('home-session/created'))
    assert.equal(kinds.includes('home-session/repaired'), false)
  } finally {
    await h.close()
  }
})

test('updateBot binds and clears matterMemberId and validates its shape; importedFrom write path stays gone', async () => {
  const h = await createRegistryHarness()
  try {
    const created = await h.registry.createBot({ requestId: 'member-create', name: 'Member Bot' })
    const detail = await h.registry.getBot(created.id)
    assert.equal('importedFrom' in detail, false)
    const bound = await h.registry.updateBot({
      requestId: 'member-bind',
      botId: created.id,
      expectedRev: detail.rev,
      patch: { matterMemberId: ' USR-42 ' },
    })
    assert.equal(bound.matterMemberId, 'USR-42')
    const cleared = await h.registry.updateBot({
      requestId: 'member-clear',
      botId: created.id,
      expectedRev: bound.rev,
      patch: { matterMemberId: null },
    })
    assert.equal(cleared.matterMemberId, undefined)
    await expectCode(
      h.registry.updateBot({ requestId: 'member-bad', botId: created.id, patch: { matterMemberId: '' } }),
      'bots/invalid',
      { field: 'matterMemberId', reason: 'invalid' },
    )
    await expectCode(
      h.registry.createBot({ requestId: 'import-bad', name: 'X', importedFrom: { kind: 'orca' } }),
      'bots/invalid',
    ) === undefined
  } finally {
    await h.close()
  }
})

interface FakeWorkspace {
  readonly id: string
  readonly title: string
  readonly path: string
  readonly sessionIds: string[]
  attachSession(sessionId: string): Promise<void>
}

/** In-memory mirror of the DSH WorkspaceRegistry membership surface (resolveByPath/resolveBySession/create/attach). */
function createFakeWorkspaceRegistry(knownSessions: () => ReadonlySet<string>): {
  readonly registry: Record<string, unknown>
  readonly workspaces: FakeWorkspace[]
} {
  const workspaces: FakeWorkspace[] = []
  let seq = 0
  const makeWorkspace = (path: string, title: string): FakeWorkspace => {
    const workspace: FakeWorkspace = {
      id: `ws-${++seq}`,
      title,
      path,
      sessionIds: [],
      async attachSession(sessionId: string) {
        if (workspace.sessionIds.includes(sessionId)) return
        if (!knownSessions().has(sessionId)) throw new Error(`cannot validate session '${sessionId}': session persistence holds no such session`)
        for (const other of workspaces) {
          if (other !== workspace && other.sessionIds.includes(sessionId)) {
            const error = new Error(`cannot attach session '${sessionId}': workspace '${other.id}' already accounts it`) as Error & { code: string; sessionId: string; ownerId: string }
            error.code = 'WORKSPACE_SESSION_OWNED'
            error.sessionId = sessionId
            error.ownerId = other.id
            throw error
          }
        }
        workspace.sessionIds.unshift(sessionId)
      },
    }
    workspaces.push(workspace)
    return workspace
  }
  const registry = {
    archivedSessionIds: [] as string[],
    async resolveByPath(path: string) {
      return workspaces.find(workspace => workspace.path === path)
    },
    resolveBySession(sessionId: string) {
      return workspaces.find(workspace => workspace.sessionIds.includes(sessionId))
    },
    async create(path: string, title?: string) {
      const existing = workspaces.find(workspace => workspace.path === path)
      if (existing !== undefined) return existing
      return makeWorkspace(path, title ?? path.split('/').filter(Boolean).at(-1) ?? path)
    },
  }
  return { registry, workspaces }
}

test('new Bot Home session is attached to a shared Bots workspace rooted at botsRoot', async () => {
  const h = await createRegistryHarness()
  try {
    const botsRoot = (await import('node:fs')).realpathSync(h.botsRoot)
    const fakes = createFakeWorkspaceRegistry(() => new Set(h.controller?.sessions.keys() ?? []))
    provide(h.ctx, 'workspaceRegistry', fakes.registry)
    const created = await h.registry.createBot({ requestId: 'ws-create', name: 'Workspace Bot' })
    assert.equal(created.homeSessionState, 'ready')
    const botsWorkspace = fakes.workspaces.find(workspace => workspace.path === botsRoot)
    assert.ok(botsWorkspace, 'a Bots workspace was created at the canonical botsRoot')
    assert.equal(botsWorkspace.title, 'Bots')
    assert.ok(botsWorkspace.sessionIds.includes(created.homeSessionId as string))
    assert.equal(created.workspaceId, botsWorkspace.id)

    // A second Bot shares the same Bots Workspace; it is never created twice.
    const second = await h.registry.createBot({ requestId: 'ws-create-2', name: 'Second Workspace Bot' })
    assert.equal(fakes.workspaces.filter(workspace => workspace.path === botsRoot).length, 1)
    assert.equal(fakes.workspaces.length, 1)
    assert.equal(second.workspaceId, botsWorkspace.id)
    assert.ok(botsWorkspace.sessionIds.includes(second.homeSessionId as string))

    // Repairing an existing, remembered Home session keeps it attached (idempotent).
    const repaired = await h.registry.ensureHomeSession(created.id)
    assert.equal(repaired.workspaceId, botsWorkspace.id)
    assert.equal(fakes.workspaces.length, 1)
    assert.ok(fakes.workspaces[0]?.sessionIds.includes(repaired.homeSessionId as string))
  } finally {
    await h.close()
  }
})

test('reconcileHomeWorkspaces attaches existing unattached Home sessions and is idempotent', async () => {
  const h = await createRegistryHarness()
  try {
    const botsRoot = (await import('node:fs')).realpathSync(h.botsRoot)
    const fakes = createFakeWorkspaceRegistry(() => new Set(h.controller?.sessions.keys() ?? []))
    provide(h.ctx, 'workspaceRegistry', fakes.registry)
    // Seed a Bot whose Home session exists in the controller but belongs to no workspace.
    const sessionId = 'session-unattached-1'
    h.controller?.sessions.set(sessionId, {
      id: sessionId,
      session: { id: sessionId, append() {} },
      model: { select() {} },
      ctx: { effect(callback) { return callback() }, get() { return undefined } },
    })
    await h.domain.table('bots').put('bot_unattached', {
      id: 'bot_unattached', hostId: 'local', name: 'Unattached', folder: 'unattached',
      homeDir: join(h.botsRoot, 'unattached'), agentPreset: 'matter-bot',
      homeSessionId: sessionId, homeSessionState: 'ready',
      whoCanAsk: [], paused: false, createdAt: 1, updatedAt: 1, rev: 1,
    } as never)

    const before = await h.registry.getBot('bot_unattached')
    assert.equal(before.workspaceId, undefined)

    const first = await h.registry.reconcileHomeWorkspaces()
    assert.deepEqual(first, { scanned: 1, attached: 1, alreadyOwned: 0, skipped: 0, failed: 0 })
    const botsWorkspace = fakes.workspaces.find(workspace => workspace.path === botsRoot)
    assert.ok(botsWorkspace?.sessionIds.includes(sessionId))
    assert.equal((await h.registry.getBot('bot_unattached')).workspaceId, botsWorkspace?.id)

    // Second pass is a no-op.
    const second = await h.registry.reconcileHomeWorkspaces()
    assert.deepEqual(second, { scanned: 1, attached: 0, alreadyOwned: 1, skipped: 0, failed: 0 })
    assert.equal(fakes.workspaces.length, 1)

    // ensureHomeSession on a still-unattached existing session also attaches it.
    const lateSession = 'session-unattached-2'
    h.controller?.sessions.set(lateSession, {
      id: lateSession,
      session: { id: lateSession, append() {} },
      model: { select() {} },
      ctx: { effect(callback) { return callback() }, get() { return undefined } },
    })
    await h.domain.table('bots').put('bot_late', {
      id: 'bot_late', hostId: 'local', name: 'Late', folder: 'late',
      homeDir: join(h.botsRoot, 'late'), agentPreset: 'matter-bot',
      homeSessionId: lateSession, homeSessionState: 'ready',
      whoCanAsk: [], paused: false, createdAt: 2, updatedAt: 2, rev: 1,
    } as never)
    const ensured = await h.registry.ensureHomeSession('bot_late')
    assert.equal(ensured.homeSessionId, lateSession)
    assert.equal(ensured.workspaceId, botsWorkspace?.id)
    assert.ok(botsWorkspace?.sessionIds.includes(lateSession))
  } finally {
    await h.close()
  }
})

test('a Home session owned by another workspace is never stolen; legacy and remote sessions are skipped', async () => {
  const h = await createRegistryHarness()
  try {
    const botsRoot = (await import('node:fs')).realpathSync(h.botsRoot)
    const fakes = createFakeWorkspaceRegistry(() => new Set(h.controller?.sessions.keys() ?? []))
    provide(h.ctx, 'workspaceRegistry', fakes.registry)
    const ownedSession = 'session-owned-elsewhere'
    const legacySession = 'session-legacy-owned'
    for (const id of [ownedSession, legacySession]) {
      h.controller?.sessions.set(id, {
        id,
        session: { id, append() {} },
        model: { select() {} },
        ctx: { effect(callback) { return callback() }, get() { return undefined } },
      })
    }
    // Another project workspace already accounts `ownedSession`.
    const ownerBefore = await (fakes.registry.create as (path: string, title?: string) => Promise<FakeWorkspace>)(
      '/tmp/some-other-project', 'Other Project',
    )
    await ownerBefore.attachSession(ownedSession)

    await h.domain.table('bots').put('bot_foreign', {
      id: 'bot_foreign', hostId: 'local', name: 'Foreign Owned', folder: 'foreign-owned',
      homeDir: join(h.botsRoot, 'foreign-owned'), agentPreset: 'matter-bot',
      homeSessionId: ownedSession, homeSessionState: 'ready',
      whoCanAsk: [], paused: false, createdAt: 1, updatedAt: 1, rev: 1,
    } as never)
    await h.domain.table('bots').put('bot_legacy_ws', {
      id: 'bot_legacy_ws', hostId: 'local', name: 'Legacy', folder: 'legacy-ws',
      homeDir: join(h.botsRoot, 'legacy-ws'), agentPreset: 'matter',
      homeSessionId: legacySession, legacyHomeSessionId: legacySession, homeSessionState: 'ready',
      whoCanAsk: [], paused: false, createdAt: 2, updatedAt: 2, rev: 1,
    } as never)
    await h.domain.table('bots').put('bot_remote_ws', {
      id: 'bot_remote_ws', hostId: 'ssh:dev', name: 'Remote', folder: 'remote-ws',
      homeDir: '/home/dev/bots/remote-ws', agentPreset: 'matter-bot',
      homeSessionId: 'session-remote', homeSessionState: 'ready',
      whoCanAsk: [], paused: false, createdAt: 3, updatedAt: 3, rev: 1,
    } as never)

    const summary = await h.registry.reconcileHomeWorkspaces()
    assert.equal(summary.failed, 1, 'ownership conflict is reported as a failure outcome, not a steal')
    assert.equal(summary.skipped, 2, 'legacy and remote-host Home sessions are skipped')
    assert.equal((fakes.registry.resolveBySession as (id: string) => FakeWorkspace | undefined)(ownedSession)?.id, ownerBefore.id)
    assert.equal(ownerBefore.sessionIds.includes(ownedSession), true)
    const botsWorkspace = fakes.workspaces.find(workspace => workspace.path === botsRoot && workspace.title === 'Bots')
    assert.equal(botsWorkspace?.sessionIds.includes(ownedSession) ?? false, false)
    assert.equal((fakes.registry.resolveBySession as (id: string) => FakeWorkspace | undefined)(legacySession), undefined)
    assert.equal((await h.registry.getBot('bot_foreign')).workspaceId, ownerBefore.id)

    // ensureHomeSession on an existing foreign-owned session leaves ownership untouched.
    const ensured = await h.registry.ensureHomeSession('bot_foreign')
    assert.equal(ensured.homeSessionId, ownedSession)
    assert.equal(ensured.workspaceId, ownerBefore.id)
    assert.equal((fakes.registry.resolveBySession as (id: string) => FakeWorkspace | undefined)(ownedSession)?.id, ownerBefore.id)
  } finally {
    await h.close()
  }
})

test('workspace attribution degrades silently without the optional workspaceRegistry service', async () => {
  const h = await createRegistryHarness()
  try {
    // Only the legacy read-only shape (archivedSessionIds) is present; no create/resolveByPath.
    provide(h.ctx, 'workspaceRegistry', { archivedSessionIds: [] as string[] })
    const created = await h.registry.createBot({ requestId: 'ws-degrade', name: 'Degrade Bot' })
    assert.equal(created.homeSessionState, 'ready')
    assert.equal(created.workspaceId, undefined)
    const summary = await h.registry.reconcileHomeWorkspaces()
    assert.deepEqual(summary, { scanned: 0, attached: 0, alreadyOwned: 0, skipped: 0, failed: 0 })
    const ensured = await h.registry.ensureHomeSession(created.id)
    assert.equal(ensured.homeSessionState, 'ready')
    assert.equal(ensured.workspaceId, undefined)
  } finally {
    await h.close()
  }
})
