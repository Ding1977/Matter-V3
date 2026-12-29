import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { BotRegistry } from '../src/host/registry.ts'
import { BotAdminService } from '../src/host/remote.ts'
import { Config, validateExecHostConfig } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { dshBotsDomain, type DshBotsDomain } from '../src/host/domain.ts'
import { DshAdapter } from '../src/host/worker-dsh.ts'
import { WorkerFailure } from '../src/host/worker-types.ts'
import { WorktreeError, WorktreeManager } from '../src/host/worktree.ts'
import { botHostKey, normalizeHostId, parseHostId, worktreeHostKey, worktreeIdentityKey } from '../src/shared/host-identity.ts'
import {
  provideFakeExecHostOption,
  provideFakeExecHostPolicy,
  provideFakeExecHosts,
  type FakeExecHostOptionState,
  type FakeExecHostPolicyState,
  type FakeExecHosts,
} from './exec-host-support.ts'
import { REQUIRED_STUB_SERVICES, createStorageHarness, provide, type StorageHarness } from './support.ts'
import { createWorkerEnv } from './worker-support.ts'

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  }).trim()
}

interface RemoteBotEnv {
  readonly root: string
  readonly localBotsRoot: string
  readonly remoteHome: string
  readonly placeholderStore: string
  readonly storage: StorageHarness
  readonly ctx: Context
  readonly domain: DshBotsDomain
  readonly config: BotsConfig
  readonly registry: BotRegistry
  readonly execHosts?: FakeExecHosts
  readonly policy?: FakeExecHostPolicyState
  readonly option?: FakeExecHostOptionState
  readonly controller: {
    readonly created: Array<Record<string, unknown>>
    readonly agents: Map<string, { readonly id: string; readonly session: { readonly id: string }; readonly status?: string }>
  }
  dispose(): Promise<void>
}

async function createRemoteBotEnv(options: {
  readonly execHost?: Partial<BotsConfig['execHost']>
  readonly registerHost?: boolean
  readonly withPolicy?: boolean
  readonly withOption?: boolean
  readonly failOpen?: string
  readonly withController?: boolean
} = {}): Promise<RemoteBotEnv> {
  const storage = await createStorageHarness()
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-bots-exec-host-')))
  const localBotsRoot = join(root, 'local-bots')
  mkdirSync(localBotsRoot, { recursive: true })
  const remoteHome = join(root, 'remote-home')
  mkdirSync(remoteHome, { recursive: true })
  const placeholderStore = join(root, 'placeholders')
  mkdirSync(placeholderStore, { recursive: true })
  const domain = await storage.facility.open(dshBotsDomain)
  const ctx = storage.ctx
  for (const service of REQUIRED_STUB_SERVICES) {
    if (service === 'agents') continue
    provide(ctx, service, {})
  }
  const controllerState = {
    created: [] as Array<Record<string, unknown>>,
    agents: new Map<string, { readonly id: string; readonly session: { readonly id: string; readonly header?: { readonly origin?: string } }; readonly status?: string }>(),
  }
  if (options.withController !== false) {
    // Home sessions are created through `ctx.agents.create` (origin: 'side');
    // record the request in `controllerState.created` like before.
    provide(ctx, 'agents', {
      create: async (request: Record<string, unknown>) => {
        controllerState.created.push(request)
        const sessionId = typeof request.sessionId === 'string' ? request.sessionId : `session-${controllerState.created.length}`
        const meta = (request.meta ?? {}) as { readonly origin?: string }
        const session = { id: sessionId, ...(meta.origin === undefined ? {} : { header: { origin: meta.origin } }) }
        const agent = {
          id: sessionId,
          status: 'idle',
          session,
          model: { select() {} },
          ctx: {
            effect(callback: () => () => void) { return callback() },
            get() { return undefined },
          },
          followup() {},
          steer() {},
          cancel() {},
        }
        controllerState.agents.set(sessionId, agent)
        return { sessionId, agent }
      },
      get: (sessionId: string) => controllerState.agents.get(sessionId),
    })
    provide(ctx, 'sessionController', {
      create: async (request: Record<string, unknown>) => {
        controllerState.created.push(request)
        const sessionId = typeof request.sessionId === 'string' ? request.sessionId : `session-${controllerState.created.length}`
        const session = { id: sessionId }
        const agent = {
          id: sessionId,
          status: 'idle',
          session,
          model: { select() {} },
          ctx: {
            effect(callback: () => () => void) { return callback() },
            get() { return undefined },
          },
          followup() {},
          steer() {},
          cancel() {},
        }
        controllerState.agents.set(sessionId, agent)
        return { sessionId, agent }
      },
      resolveAgent: async (sessionId: string) => {
        const agent = controllerState.agents.get(sessionId)
        return agent === undefined ? { error: { code: 'session/not-found' } } : { agent }
      },
    })
    provide(ctx, 'permissionPresets', {
      resolve: () => ({ sandbox: 'workspace-write', approval: 'ask' }),
      set() {},
    })
    provide(ctx, 'agentDefaultModel', { currentSelection: () => ({ provider: 'test-provider', model: 'default-model' }) })
  }
  const execHosts = provideFakeExecHosts(ctx, options.registerHost === false ? [] : [{ alias: 'dev', home: remoteHome }])
  if (options.failOpen !== undefined) execHosts.setFailOpen('ssh-dev', options.failOpen)
  const policy = options.withPolicy === false ? undefined : provideFakeExecHostPolicy(ctx)
  const option = options.withOption === false ? undefined : provideFakeExecHostOption(ctx, execHosts, placeholderStore)
  const config = Config({
    botsRoot: localBotsRoot,
    execHost: options.execHost ?? { enabled: true, aliases: ['dev'] },
  } as BotsConfig) as BotsConfig
  const registry = new BotRegistry(ctx, { ready: Promise.resolve(domain), now: () => 1000, config })
  return {
    root,
    localBotsRoot,
    remoteHome,
    placeholderStore,
    storage,
    ctx,
    domain,
    config,
    registry,
    execHosts,
    policy,
    option,
    controller: controllerState,
    async dispose() {
      registry.disposeHostResources()
      await storage.dispose()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

function makeRemoteRepo(remoteHome: string, name = 'repo'): string {
  const repo = join(remoteHome, name)
  mkdirSync(repo, { recursive: true })
  git(repo, ['init', '-b', 'main'])
  git(repo, ['config', 'user.email', 'bots@test.local'])
  git(repo, ['config', 'user.name', 'Bots Test'])
  writeFileSync(join(repo, 'README.md'), 'remote repo\n')
  writeFileSync(join(repo, '.gitignore'), '.env.local\n*.secret.txt\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-m', 'initial'])
  return repo
}

test('host identity helpers validate hostIds and produce host-qualified keys', () => {
  assert.deepEqual(parseHostId('local'), { ok: true, parsed: { kind: 'local' }, hostId: 'local' })
  assert.deepEqual(parseHostId('ssh:build-box'), {
    ok: true,
    parsed: { kind: 'ssh', alias: 'build-box', handle: 'ssh-build-box' },
    hostId: 'ssh:build-box',
  })
  assert.equal(parseHostId('ssh:').ok, false)
  assert.equal(parseHostId('ssh:-bad').ok, false)
  assert.equal(parseHostId('ssh:bad host').ok, false)
  assert.equal(parseHostId('runtime:env1').ok, false)
  assert.equal(normalizeHostId(undefined), 'local')
  assert.equal(botHostKey('local', 'bot_1'), 'local|bot_1')
  assert.notEqual(botHostKey('local', 'bot_1'), botHostKey('ssh:dev', 'bot_1'))
  assert.notEqual(worktreeHostKey('local', '/repo::/wt'), worktreeHostKey('ssh:dev', '/repo::/wt'))
  assert.notEqual(worktreeIdentityKey('local', 'wt_a'), worktreeIdentityKey('ssh:dev', 'wt_a'))
  assert.deepEqual(validateExecHostConfig({ enabled: false, aliases: [] }), [])
  assert.equal(validateExecHostConfig({ enabled: true, aliases: ['ok', 'ok'] }).length, 1)
  assert.equal(validateExecHostConfig({ enabled: true, aliases: ['bad alias'] }).length, 1)
})

test('remote Bot creation rejects disabled, invalid, unregistered, unreachable hosts explicitly without local fallback', async () => {
  const disabled = await createRemoteBotEnv({ execHost: { enabled: false, aliases: [] } })
  try {
    await assert.rejects(disabled.registry.createBot({ requestId: 'r1', name: 'Remote', hostId: 'ssh:dev' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      assert.deepEqual((error as { details?: unknown }).details, { field: 'hostId', reason: 'exec-host-disabled' })
      return true
    })
    assert.equal([...disabled.domain.table('bots').entries()].length, 0)
    assert.equal(existsSync(join(disabled.localBotsRoot, 'remote')), false)
    assert.equal(existsSync(join(disabled.remoteHome, '.dsh', 'bots', 'remote')), false)
  } finally {
    await disabled.dispose()
  }

  const invalid = await createRemoteBotEnv()
  try {
    await assert.rejects(invalid.registry.createBot({ requestId: 'r2', name: 'Remote', hostId: 'runtime:env1' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      assert.deepEqual((error as { details?: unknown }).details, { field: 'hostId', reason: 'unsupported-host' })
      return true
    })
    invalid.config.execHost.aliases = ['other']
    await assert.rejects(invalid.registry.createBot({ requestId: 'r3', name: 'Remote', hostId: 'ssh:dev' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      assert.deepEqual((error as { details?: unknown }).details, { field: 'hostId', reason: 'alias-not-allowed' })
      return true
    })
  } finally {
    await invalid.dispose()
  }

  const unregistered = await createRemoteBotEnv({ registerHost: false })
  try {
    await assert.rejects(unregistered.registry.createBot({ requestId: 'r4', name: 'Remote', hostId: 'ssh:dev' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-ready')
      assert.equal((error as { details?: { service?: string } }).details?.service, 'execHosts')
      assert.equal((error as { details?: { reason?: string } }).details?.reason, 'host-not-registered')
      return true
    })
  } finally {
    await unregistered.dispose()
  }

  const noPolicy = await createRemoteBotEnv({ withPolicy: false })
  try {
    await assert.rejects(noPolicy.registry.createBot({ requestId: 'r5', name: 'Remote', hostId: 'ssh:dev' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-ready')
      assert.equal((error as { details?: { service?: string } }).details?.service, 'execHostPolicy')
      assert.equal((error as { details?: { reason?: string } }).details?.reason, 'exec-host-policy-unavailable')
      return true
    })
    assert.equal(existsSync(join(noPolicy.localBotsRoot, 'remote')), false)
  } finally {
    await noPolicy.dispose()
  }

  const unreachable = await createRemoteBotEnv({ failOpen: 'EXEC_HOST_UNREACHABLE' })
  try {
    await assert.rejects(unreachable.registry.createBot({ requestId: 'r6', name: 'Remote', hostId: 'ssh:dev' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/upstream-unavailable')
      assert.equal((error as { details?: { causeCode?: string } }).details?.causeCode, 'EXEC_HOST_UNREACHABLE')
      return true
    })
    assert.equal([...unreachable.domain.table('bots').entries()].length, 0)
    assert.equal(existsSync(join(unreachable.localBotsRoot, 'remote')), false)
  } finally {
    await unreachable.dispose()
  }
})

test('createBot on ssh host prepares remote home, places Home session on that host, and isolates host identities', async () => {
  const env = await createRemoteBotEnv()
  try {
    const remote = await env.registry.createBot({ requestId: 'remote-1', name: 'Remote Bot', hostId: 'ssh:dev' })
    assert.equal(remote.hostId, 'ssh:dev')
    assert.equal(remote.homeSessionState, 'ready')
    const remoteHomeDir = join(env.remoteHome, '.dsh', 'bots', 'remote-bot')
    assert.equal(remote.homeDir, remoteHomeDir)
    assert.equal(readFileSync(join(remoteHomeDir, 'SOUL.md'), 'utf8'), '# Soul\n')
    assert.equal(readFileSync(join(remoteHomeDir, 'MEMORY.md'), 'utf8'), '# Memory\n')
    assert.equal(existsSync(join(remoteHomeDir, 'skills')), true)
    assert.equal(existsSync(join(env.localBotsRoot, 'remote-bot')), false)
    assert.equal(readdirSync(env.localBotsRoot).length, 0)

    const detail = await env.registry.getBot(remote.id)
    assert.equal(detail.hostId, 'ssh:dev')
    assert.equal(detail.homeDir, remoteHomeDir)
    assert.equal(detail.homeSessionState, 'ready')
    assert.ok(detail.homeSessionId)
    assert.equal(env.controller.created.length, 1)
    const createdMeta = (env.controller.created[0]?.meta ?? {}) as { readonly cwd?: string; readonly origin?: string }
    const sessionCwd = createdMeta.cwd
    assert.equal(typeof sessionCwd, 'string')
    assert.equal((sessionCwd as string).startsWith(env.placeholderStore), true)
    assert.equal(createdMeta.origin, 'side')
    const agent = env.controller.agents.get(detail.homeSessionId as string)
    assert.ok(agent)
    assert.deepEqual(env.policy?.currentOf(agent.session), { kind: 'exec-host', id: 'ssh-dev', cwd: remoteHomeDir })
    assert.deepEqual(env.policy?.setAllowedCalls.at(-1)?.hosts, [{ kind: 'exec-host', id: 'ssh-dev', cwd: remoteHomeDir }])
    assert.deepEqual(env.option?.created[0], { handle: 'ssh-dev', cwd: remoteHomeDir, path: sessionCwd })

    // Remote SOUL/MEMORY are read live from the remote workspace projection.
    writeFileSync(join(remoteHomeDir, 'SOUL.md'), '# Soul\n\nCoordinate remote builds.\n')
    const refreshed = await env.registry.getBot(remote.id)
    assert.match(refreshed.soulPreview ?? '', /Coordinate remote builds/)
    assert.equal(refreshed.purpose, 'Coordinate remote builds.')

    // Host-qualified lookup does not cross hosts.
    assert.equal((await env.registry.getBotByHost('ssh:dev', remote.id)).id, remote.id)
    await assert.rejects(env.registry.getBotByHost('local', remote.id), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-found')
      return true
    })

    // A local Bot may reuse the same folder slug; host-qualified storage keeps both.
    const local = await env.registry.createBot({ requestId: 'local-1', name: 'Remote Bot' })
    assert.equal(local.hostId, 'local')
    assert.equal(local.homeDir?.startsWith(realpathSync(env.localBotsRoot)), true)
    assert.equal(existsSync(join(realpathSync(env.localBotsRoot), 'remote-bot', 'SOUL.md')), true)
    await assert.rejects(env.registry.getBotByHost('ssh:dev', local.id), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-found')
      return true
    })
    const snapshot = await env.registry.getSnapshot()
    assert.equal(snapshot.bots.length, 2)
    assert.deepEqual(new Set(snapshot.bots.map(bot => bot.hostId)), new Set(['local', 'ssh:dev']))

    // Legacy records without hostId read as local.
    await env.domain.table('bots').put('bot_legacy', {
      id: 'bot_legacy', name: 'Legacy', folder: 'legacy', homeDir: join(env.localBotsRoot, 'legacy'),
      agentPreset: 'matter', homeSessionState: 'pending', whoCanAsk: [], paused: false,
      createdAt: 1, updatedAt: 1, rev: 1,
    } as never)
    const legacy = await env.registry.getBot('bot_legacy')
    assert.equal(legacy.hostId, 'local')
    assert.equal((await env.registry.getBotByHost('local', 'bot_legacy')).hostId, 'local')

    // The Remote facade carries hostId through createBot/getBot and keeps validation codes.
    const service = new BotAdminService(env.ctx, {
      ready: Promise.resolve(env.domain),
      now: () => 1000,
      config: env.config,
      optionalServices: { isAvailable: () => false },
      registry: env.registry,
    })
    const viaRemote = await service.createBot({ requestId: 'remote-2', name: 'Via Remote', hostId: 'ssh:dev' })
    assert.equal(viaRemote.hostId, 'ssh:dev')
    assert.equal((await service.getBot(viaRemote.id)).hostId, 'ssh:dev')
    await assert.rejects(service.createBot({ requestId: 'remote-3', name: 'Bad', hostId: 'ssh:missing' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      assert.deepEqual((error as { details?: unknown }).details, { field: 'hostId', reason: 'alias-not-allowed' })
      return true
    })
  } finally {
    await env.dispose()
  }
})

test('WorktreeManager creates, preflights, and removes remote worktrees through exec-host with host-qualified identity', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-bots-remote-wt-')))
  const storage = await createStorageHarness()
  try {
    const remoteHome = join(root, 'remote-home')
    mkdirSync(remoteHome, { recursive: true })
    const localRepo = join(root, 'local-repo')
    mkdirSync(localRepo)
    git(localRepo, ['init', '-b', 'main'])
    git(localRepo, ['config', 'user.email', 'bots@test.local'])
    git(localRepo, ['config', 'user.name', 'Bots Test'])
    writeFileSync(join(localRepo, 'README.md'), 'local\n')
    git(localRepo, ['add', '.'])
    git(localRepo, ['commit', '-m', 'initial'])
    const remoteRepo = makeRemoteRepo(remoteHome, 'remote-repo')
    const worktreeBase = join(root, 'worktrees')
    const config = Config({
      botsRoot: join(root, 'bots'),
      worktree: { basePath: worktreeBase },
      execHost: { enabled: true, aliases: ['dev'] },
    } as BotsConfig) as BotsConfig
    const domain = await storage.facility.open(dshBotsDomain)
    const ctx = storage.ctx
    const execHosts = provideFakeExecHosts(ctx, [{ alias: 'dev', home: remoteHome }])
    const manager = new WorktreeManager(ctx, { ready: Promise.resolve(domain), now: () => 5000, config })

    const localWt = await manager.create({ repoPath: localRepo, name: 'same' })
    assert.equal(localWt.hostId, 'local')
    assert.equal(localWt.identity, `wt2:local:${localWt.instanceId}`)
    assert.equal(localWt.path, join(worktreeBase, 'local-repo', 'same'))

    const remoteWt = await manager.create({ repoPath: remoteRepo, name: 'same', hostId: 'ssh:dev' })
    assert.equal(remoteWt.hostId, 'ssh:dev')
    assert.equal(remoteWt.identity, `wt2:ssh:dev:${remoteWt.instanceId}`)
    assert.equal(remoteWt.identity !== localWt.identity, true)
    assert.equal(remoteWt.path.startsWith(join(worktreeBase, 'remote-repo', 'same')), true)
    assert.equal(remoteWt.worktreeId, `${remoteRepo}::${remoteWt.path}`)
    assert.equal(git(remoteWt.path, ['rev-parse', '--abbrev-ref', 'HEAD']), 'bot/same')
    assert.equal(execHosts.calls.define > 0, true)
    assert.equal(execHosts.calls.capabilities.includes('ssh-dev'), true)

    const listedRemote = await manager.list(remoteRepo, { hostId: 'ssh:dev' })
    const linkedRemote = listedRemote.find(item => !item.isMain)
    assert.equal(linkedRemote?.hostId, 'ssh:dev')
    assert.equal(linkedRemote?.identity, remoteWt.identity)
    const listedLocal = await manager.list(localRepo)
    assert.equal(listedLocal.some(item => item.hostId === 'ssh:dev'), false)

    // #186: the legacy `worktrees` table declaration is gone — the gap adapter keeps no rows.
    assert.throws(() => domain.table('worktrees' as never), /declares no table/)

    writeFileSync(join(remoteWt.path, 'dirty.txt'), 'dirty\n')
    const dirty = await manager.preflightRemove(remoteWt.worktreeId, { hostId: 'ssh:dev' })
    assert.equal(dirty.clean, false)
    assert.ok(dirty.reasons.includes('dirty-worktree'))

    // Removing without the host-qualified target must not touch the remote host row.
    await assert.rejects(manager.remove({ worktreeId: remoteWt.worktreeId, force: true }), (error: unknown) => {
      assert.equal((error as WorktreeError).code, 'worktree/not-found')
      return true
    })
    await assert.rejects(manager.preflightRemove(remoteWt.worktreeId), (error: unknown) => {
      assert.equal((error as WorktreeError).code, 'worktree/not-found')
      return true
    })

    const removed = await manager.remove({ worktreeId: remoteWt.worktreeId, hostId: 'ssh:dev', force: true })
    assert.equal(removed.removed, true)
    assert.equal(existsSync(remoteWt.path), false)
    assert.throws(() => domain.table('worktrees' as never), /declares no table/)

    // Disabled execHost rejects remote worktree creation explicitly.
    config.execHost.enabled = false
    await assert.rejects(manager.create({ repoPath: remoteRepo, name: 'blocked', hostId: 'ssh:dev' }), (error: unknown) => {
      assert.equal((error as WorktreeError).code, 'worktree/host-unavailable')
      return true
    })
    config.execHost.enabled = true

    // Windows remote hosts are explicitly unsupported for managed worktrees.
    execHosts.hosts.get('ssh-dev')!.platform = 'win32'
    const winManager = new WorktreeManager(ctx, { ready: Promise.resolve(domain), now: () => 5000, config })
    await assert.rejects(winManager.create({ repoPath: remoteRepo, name: 'win', hostId: 'ssh:dev' }), (error: unknown) => {
      assert.equal((error as WorktreeError).code, 'worktree/host-unsupported')
      return true
    })
  } finally {
    await storage.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('remote DshAdapter Worker session selects the execution host and never falls back to local', async () => {
  const harness = await (async () => {
    const ctx = new Context()
    const config = Config({ execHost: { enabled: true, aliases: ['dev'] } } as BotsConfig) as BotsConfig
    const agents = new Map<string, {
      readonly id: string
      readonly session: { readonly id: string }
      status: 'idle' | 'running'
      followup(message: unknown): void
      cancel(): void
      readonly model: { select(): void; current(): { provider: string; model: string } }
    }>()
    provide(ctx, 'agents', { get: (id: string) => agents.get(id), resume: async () => { throw new Error('no resume') } })
    provide(ctx, 'sessionController', {
      create: async (request: { readonly cwd: string; readonly agentPreset?: string }) => {
        const sessionId = `session-remote-${agents.size + 1}`
        const agent = {
          id: sessionId,
          status: 'idle' as 'idle' | 'running',
          session: { id: sessionId },
          followup() {},
          cancel() {},
          model: {
            select() {},
            current: () => ({ provider: 'test', model: 'm' }),
          },
        }
        agents.set(sessionId, agent)
        void request
        return { sessionId, agent }
      },
      resolveAgent: async (sessionId: string) => {
        const agent = agents.get(sessionId)
        return agent === undefined ? { error: { code: 'session/not-found' } } : { agent }
      },
    })
    provide(ctx, 'agentPresets', { resolve: async (id?: string) => ({ id: id ?? config.workerPreset }), list: async () => [{ id: config.workerPreset }] })
    provide(ctx, 'permissionPresets', { resolve: () => ({ sandbox: 'workspace-write', approval: 'ask' }), set() {} })
    const policy = provideFakeExecHostPolicy(ctx)
    const adapter = new DshAdapter({ ctx, config })
    return { ctx, config, policy, adapter, agents, dispose: () => adapter.dispose() }
  })()
  try {
    const session = await harness.adapter.start({
      issueId: 'ISS-1',
      goal: 'remote work',
      adapter: 'dsh-session',
    }, {
      workerRunId: 'wr_1',
      botId: 'bot_1',
      signal: new AbortController().signal,
      worktree: '/local/placeholder',
      hostId: 'ssh:dev',
      execHostHandle: 'ssh-dev',
      remoteCwd: '/remote/home/.dsh/bots/bot',
    })
    const agent = harness.agents.get(session.sessionId as string)
    assert.ok(agent)
    assert.deepEqual(harness.policy.currentOf(agent.session), {
      kind: 'exec-host',
      id: 'ssh-dev',
      cwd: '/remote/home/.dsh/bots/bot',
    })
    assert.equal(session.worktree, '/remote/home/.dsh/bots/bot')

    // Without exec-host-policy the adapter fails explicitly instead of running locally.
    const localCtx = new Context()
    const localConfig = Config({} as BotsConfig) as BotsConfig
    const sessionId = 'session-no-policy'
    const noPolicyAgent = {
      id: sessionId,
      status: 'idle',
      session: { id: sessionId },
      followup() {},
      cancel() {},
      model: { select() {}, current: () => ({ provider: 'test', model: 'm' }) },
    }
    provide(localCtx, 'agents', { get: () => noPolicyAgent, resume: async () => { throw new Error('no resume') } })
    provide(localCtx, 'sessionController', {
      create: async () => ({ sessionId, agent: noPolicyAgent }),
      resolveAgent: async () => ({ agent: noPolicyAgent }),
    })
    provide(localCtx, 'agentPresets', { resolve: async (id?: string) => ({ id: id ?? localConfig.workerPreset }) })
    const noPolicyAdapter = new DshAdapter({ ctx: localCtx, config: localConfig })
    try {
      await assert.rejects(noPolicyAdapter.start({
        issueId: 'ISS-1', goal: 'remote work', adapter: 'dsh-session',
      }, {
        workerRunId: 'wr_2',
        botId: 'bot_1',
        signal: new AbortController().signal,
        worktree: '/local/placeholder',
        hostId: 'ssh:dev',
        execHostHandle: 'ssh-dev',
        remoteCwd: '/remote/home/.dsh/bots/bot',
      }), (error: unknown) => {
        assert.ok(error instanceof WorkerFailure)
        assert.equal(error.code, 'exec_host_unavailable')
        return true
      })
    } finally {
      noPolicyAdapter.dispose()
    }
  } finally {
    harness.dispose()
  }
})

test('remote Worker uses remote worktree and keeps worker_runs/outbox state on the origin host', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-bots-remote-worker-')))
  const remoteHome = join(root, 'remote-home')
  mkdirSync(remoteHome, { recursive: true })
  const remoteRepo = makeRemoteRepo(remoteHome, 'repo')
  const worktreeBase = join(root, 'worktrees')
  const env = await createWorkerEnv({
    worktree: { basePath: worktreeBase },
    execHost: { enabled: true, aliases: ['dev'] },
    graceMs: 50,
  })
  try {
    const execHosts = provideFakeExecHosts(env.ctx, [{ alias: 'dev', home: remoteHome }])
    provideFakeExecHostPolicy(env.ctx)
    const placeholderStore = join(root, 'placeholders')
    mkdirSync(placeholderStore, { recursive: true })
    const option = provideFakeExecHostOption(env.ctx, execHosts, placeholderStore)
    const remoteHomeDir = join(remoteHome, '.dsh', 'bots', 'remote-bot')
    await env.seedBot('bot_remote', {
      hostId: 'ssh:dev',
      folder: 'remote-bot',
      homeDir: remoteHomeDir,
      homeSessionId: 'session-home-bot_remote',
    })
    mkdirSync(remoteHomeDir, { recursive: true })
    await env.domain.table('bot_links').put('bl_bot_remote_ISS-1', {
      linkId: 'bl_bot_remote_ISS-1', botId: 'bot_remote', issueId: 'ISS-1', kind: 'issue', value: 'ISS-1', createdAt: env.clock.value,
    } as never)
    env.fake.overrides.wait = () => ({
      state: 'succeeded',
      result: { status: 'succeeded', summary: 'remote work done', evidence: [{ kind: 'command', ref: 'git diff --stat' }] },
    })
    const run = await env.workers.startRun({
      botId: 'bot_remote',
      issueId: 'ISS-1',
      goal: 'Work in remote repo',
      repo: remoteRepo,
    })
    assert.equal(run.hostId, 'ssh:dev')
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    const settled = await env.workers.getRun(run.workerRunId)
    assert.equal(settled?.state, 'succeeded')
    assert.equal(settled?.hostId, 'ssh:dev')
    assert.ok(settled?.worktree)
    assert.equal(settled?.worktree?.startsWith(join(worktreeBase, 'repo', 'worker-')), true)
    assert.ok(existsSync(settled?.worktree as string))

    const startCtx = env.fake.starts[0]?.ctx
    assert.equal(startCtx?.hostId, 'ssh:dev')
    assert.equal(startCtx?.execHostHandle, 'ssh-dev')
    assert.equal(startCtx?.remoteCwd, settled?.worktree)
    assert.equal(startCtx?.worktree?.startsWith(placeholderStore), true)
    assert.deepEqual(option.created.at(-1), { handle: 'ssh-dev', cwd: settled?.worktree, path: startCtx?.worktree })

    // Origin state stays local: worker_runs row and outbox are in this domain.
    const row = env.domain.table('worker_runs').get(run.workerRunId) as unknown as Record<string, unknown>
    assert.equal(row.hostId, 'ssh:dev')
    assert.equal(row.state, 'succeeded')
    assert.equal(row.worktree, settled?.worktree)
    assert.equal(env.outbox().some(item => item.kind === 'worker-settled'), true)
    // #186: remote workers use the gap adapter; the legacy `worktrees` declaration is gone.
    assert.throws(() => env.domain.table('worktrees' as never), /declares no table/)
    const listedRemote = await env.worktree.list(remoteRepo, { hostId: 'ssh:dev' })
    assert.equal(listedRemote.find(item => !item.isMain)?.hostId, 'ssh:dev')
  } finally {
    await env.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})

test('remote Worker rejects unsupported external adapters and disabled execHost at startRun', async () => {
  const remoteHome = mkdtempSync(join(tmpdir(), 'dsh-bots-remote-worker-reject-'))
  const env = await createWorkerEnv({
    execHost: { enabled: true, aliases: ['dev'] },
    graceMs: 20,
  })
  try {
    const execHosts = provideFakeExecHosts(env.ctx, [{ alias: 'dev', home: remoteHome }])
    provideFakeExecHostPolicy(env.ctx)
    const placeholderStore = mkdtempSync(join(tmpdir(), 'dsh-bots-remote-worker-store-'))
    try {
      provideFakeExecHostOption(env.ctx, execHosts, placeholderStore)
      await env.seedBot('bot_remote', { hostId: 'ssh:dev', homeDir: remoteHome })
      await env.domain.table('bot_links').put('bl_bot_remote_ISS-1', {
        linkId: 'bl_bot_remote_ISS-1', botId: 'bot_remote', issueId: 'ISS-1', kind: 'issue', value: 'ISS-1', createdAt: env.clock.value,
      } as never)
      await assert.rejects(env.workers.startRun({
        botId: 'bot_remote', issueId: 'ISS-1', goal: 'External remote', adapter: 'opencode2',
      }), (error: unknown) => {
        assert.equal((error as { code?: unknown }).code, 'exec_host_unsupported')
        return true
      })
      env.config.execHost.enabled = false
      await assert.rejects(env.workers.startRun({
        botId: 'bot_remote', issueId: 'ISS-1', goal: 'Disabled host',
      }), (error: unknown) => {
        assert.equal((error as { code?: unknown }).code, 'bots/invalid')
        assert.equal((error as { details?: { reason?: string } }).details?.reason, 'exec-host-disabled')
        return true
      })
      // Ensure the generic helper branch stays type-safe with local host identity normalization.
      assert.equal(normalizeHostId('local'), 'local')
    } finally {
      rmSync(placeholderStore, { recursive: true, force: true })
    }
  } finally {
    await env.dispose()
    rmSync(remoteHome, { recursive: true, force: true })
  }
})
