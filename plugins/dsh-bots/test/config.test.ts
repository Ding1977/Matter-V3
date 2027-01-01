import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Config, sidebarShellDefault } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'

function resolve(input: unknown = {}): BotsConfig {
  return (Config as unknown as (value: unknown) => BotsConfig)(input)
}

test('Config resolves the §16.11 defaults', () => {
  const config = resolve()
  assert.equal(config.enabled, true)
  assert.equal(config.botsRoot, '~/.dsh/bots')
  assert.equal(config.agentPreset, 'matter-bot')
  assert.equal(config.workerPreset, 'matter-worker')
  assert.deepEqual(config.workers, {
    defaultAdapter: 'dsh-session', commands: {}, timeoutMs: 600000, outputMaxBytes: 65536,
  })
  assert.equal(config.defaultPermissionMode, undefined)
  assert.deepEqual(config.defaultLaunch, { options: {} })
  assert.deepEqual(config.wake, { pollMs: 500, maxAttempts: 6, digestMaxItems: 20, digestMaxBytes: 4096 })
  assert.deepEqual(config.scheduler, {
    pollMs: 500,
    maxConcurrentWorkersPerHost: 4,
    maxConcurrentWorkersPerBot: 2,
    leaseMs: 30000,
    heartbeatMs: 10000,
    maxAttempts: 6,
  })
  assert.deepEqual(config.matter, {
    baseUrl: '',
    credentialRef: 'MATTER_BOT_PAT',
    ownerCredentialRef: 'MATTER_TOKEN',
    workspaceId: '',
    eventsPath: '/api/v1/events',
    pollFallbackMs: 30000,
    channelId: '',
    assigneeId: '',
    channelPollMs: 2000,
  })
  assert.deepEqual(config.orca, {
    mode: 'disabled',
    orcadUrl: 'http://127.0.0.1:6768',
    credentialRef: 'ORCA_ORCAD_TOKEN',
    channelId: '',
    assigneeId: '',
    pollMs: 2000,
    repo: '',
    agent: 'opencode',
    model: '',
    worktree: 'new-child',
    setup: 'skip',
    terminalHandle: '',
    taskTitlePrefix: 'Matter Bot',
    requestTimeoutMs: 15000,
    maxPollErrors: 5,
  })
  assert.deepEqual(config.worktree, {
    enabled: true,
    basePath: '~/.dsh/bots/worktrees',
    branchPrefix: 'bot/',
    keepRemovedNames: true,
    lockTtlMs: 300000,
  })
  assert.deepEqual(config.execHost, { enabled: false, aliases: [] })
  assert.deepEqual(config.groups, { replyMode: 'mentions', maxRequestDepth: 4, chainBudgets: {} })
  assert.deepEqual(config.retention, {
    eventsDays: 90, workerRunsDays: 90, outboxSentDays: 7, outboxDeadDays: 30, idempotencyDays: 7,
  })
  assert.deepEqual(config.ui.get(), { sidebarShell: 'two-column' })
})

test('sidebarShellDefault defaults to the two-column fork and honours the official fallback env opt-in', () => {
  assert.equal(sidebarShellDefault({}), 'two-column')
  assert.equal(sidebarShellDefault({ DSH_BOTS_SIDEBAR_SHELL: 'two-column' }), 'two-column')
  assert.equal(sidebarShellDefault({ DSH_BOTS_SIDEBAR_SHELL: 'official' }), 'official')
  assert.equal(sidebarShellDefault({ DSH_BOTS_SIDEBAR_SHELL: 'dsh-bots' }), 'two-column')
})

test('partial Config overrides merge with nested defaults', () => {
  const config = resolve({
    enabled: false,
    wake: { pollMs: 1000 },
    matter: { baseUrl: 'https://matter.example', workspaceId: 'WS-1' },
    orca: { mode: 'orcad' },
    ui: { sidebarShell: 'official' },
  })
  assert.equal(config.enabled, false)
  assert.equal(config.wake.pollMs, 1000)
  assert.equal(config.wake.digestMaxBytes, 4096)
  assert.equal(config.matter.baseUrl, 'https://matter.example')
  assert.equal(config.matter.credentialRef, 'MATTER_BOT_PAT')
  assert.equal(config.matter.ownerCredentialRef, 'MATTER_TOKEN')
  assert.equal(config.orca.mode, 'orcad')
  assert.equal(config.orca.orcadUrl, 'http://127.0.0.1:6768')
  assert.equal(config.ui.get()?.sidebarShell, 'official')
})
