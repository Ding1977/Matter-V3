// Launcher service tests: every external effect (DSH Web child process, Orca CLI, workspace
// lookup, profile sync, state storage) is faked here.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import activateWorker, {
  createMatterV3Service,
  deactivate,
  loadPanelSettings,
  normalizeConfiguredSelector,
  parsePanelSettings,
  resolveConfig,
  resolveFocusedWorktree,
  resolveTargetWorktree,
  selectorForWorkspaceId,
  selectorFromWorktreeId,
  syncWebProfile,
  tabMatchesTarget,
  type CliResult,
  type DshExitInfo,
  type DshProcessHandle,
  type MatterV3Config,
  type ServiceDeps,
  type StateStore,
  type StoredState,
  type SyncOutcome,
  type TokenResolution,
  type WorktreeTarget
} from './worker'
import { DEFAULT_DSH_APP } from './worker'
import type { MatterLauncherStatus, MatterOpenResult } from './protocol'

const SECRET_URL_TOKEN = 'SECRET_TOKEN_123'
const TOKEN_URL = `http://127.0.0.1:59088/?token=${SECRET_URL_TOKEN}`
const BASE_URL = 'http://127.0.0.1:59088/'
const MATTER_SECRET = 'MATTER_SECRET_TOKEN_VALUE'

class FakeDsh implements DshProcessHandle {
  readonly pid: number
  readonly matterTokenResolved?: boolean
  readonly killSignals: string[] = []
  private outputListeners: ((text: string) => void)[] = []
  private exitListeners: ((info: DshExitInfo) => void)[] = []
  private errorListeners: ((error: Error) => void)[] = []

  constructor(pid: number, matterTokenResolved?: boolean) {
    this.pid = pid
    this.matterTokenResolved = matterTokenResolved
  }

  onOutput(listener: (text: string) => void): void {
    this.outputListeners.push(listener)
  }

  onExit(listener: (info: DshExitInfo) => void): void {
    this.exitListeners.push(listener)
  }

  onError(listener: (error: Error) => void): void {
    this.errorListeners.push(listener)
  }

  kill(signal?: string): void {
    this.killSignals.push(signal ?? 'SIGTERM')
  }

  emitOutput(text: string): void {
    for (const listener of this.outputListeners) listener(text)
  }

  emitExit(code = 0, signal: string | null = null): void {
    for (const listener of this.exitListeners) listener({ code, signal })
  }

  emitError(error: Error): void {
    for (const listener of this.errorListeners) listener(error)
  }
}

interface TabRecord {
  pageId: string
  title: string
  url: string
  worktreeId?: string
}

interface HarnessOptions {
  worktree?: WorktreeTarget | ((settings: Record<string, unknown>) => WorktreeTarget)
  sync?: boolean
  syncWarning?: string
  syncInfo?: string
  spawnError?: Error
  tokenResolved?: boolean
  token?: TokenResolution
  settings?: Record<string, unknown>
  /** Mimic the real CLI rejecting a scoped switch when the tab belongs to another worktree. */
  rejectScopedSwitch?: boolean
  cliResponder?: (args: string[]) => CliResult
}

interface Harness {
  deps: ServiceDeps
  spawned: FakeDsh[]
  spawnedTokens: (string | null)[]
  tabs: TabRecord[]
  createArgs: string[][]
  gotoArgs: string[][]
  switchArgs: string[][]
  cliCalls: string[][]
  logs: string[]
  published: MatterLauncherStatus[]
  waits: number[]
  alive: Set<number>
  commands: Map<number, string>
  killCalls: [number, string][]
  state(): StoredState | null
  setSyncWarning(warning: string | undefined): void
  setCliResponder(responder: (args: string[]) => CliResult): void
  waitForSpawn(): Promise<void>
}

function makeHarness(options: HarnessOptions = {}): Harness {
  const spawned: FakeDsh[] = []
  const spawnedTokens: (string | null)[] = []
  const tabs: TabRecord[] = []
  const createArgs: string[][] = []
  const gotoArgs: string[][] = []
  const switchArgs: string[][] = []
  const cliCalls: string[][] = []
  const logs: string[] = []
  const published: MatterLauncherStatus[] = []
  const waits: number[] = []
  const alive = new Set<number>()
  const commands = new Map<number, string>()
  const killCalls: [number, string][] = []
  const spawnWaiters: (() => void)[] = []
  let nextPage = 1
  let spawnSeq = 0
  let storedState: StoredState | null = null
  let currentSyncWarning = options.syncWarning
  const syncInfo = options.syncInfo

  const defaultCli = (args: string[]): CliResult => {
    if (args[0] === 'tab' && args[1] === 'list') {
      return {
        ok: true,
        data: {
          tabs: tabs.map((tab) => ({
            browserPageId: tab.pageId,
            title: tab.title,
            url: tab.url,
            worktreeId: tab.worktreeId
          }))
        }
      }
    }
    if (args[0] === 'tab' && args[1] === 'create') {
      createArgs.push([...args])
      const url = args[args.indexOf('--url') + 1] ?? ''
      const worktree = args[args.indexOf('--worktree') + 1] ?? 'work-id'
      const pageId = `page-${nextPage++}`
      tabs.push({ pageId, title: '', url, worktreeId: worktree })
      return { ok: true, data: { browserPageId: pageId } }
    }
    if (args[0] === 'tab' && args[1] === 'switch') {
      if (options.rejectScopedSwitch && args.includes('--worktree')) {
        const pageId = args[args.indexOf('--page') + 1]
        return {
          ok: false,
          code: 'browser_tab_not_found',
          error: `browser_tab_not_found: Browser page ${pageId} was not found in this worktree`
        }
      }
      switchArgs.push([...args])
      return { ok: true, data: {} }
    }
    if (args[0] === 'goto') {
      gotoArgs.push([...args])
      const pageId = args[args.indexOf('--page') + 1]
      const url = args[args.indexOf('--url') + 1]
      const tab = tabs.find((item) => item.pageId === pageId)
      if (!tab) return { ok: false, code: 'browser_tab_not_found', error: 'browser_tab_not_found: no such tab' }
      tab.url = url ?? tab.url
      return { ok: true, data: {} }
    }
    return { ok: false, error: `unexpected command: ${args.slice(0, 2).join(' ')}` }
  }
  let responder = options.cliResponder ?? defaultCli

  const stateStore: StateStore = {
    async read() {
      return storedState ? { ...storedState } : null
    },
    async write(state) {
      storedState = { ...state }
    },
    async remove(expectedPid) {
      if (expectedPid !== undefined && expectedPid !== null && storedState?.pid !== expectedPid) return
      storedState = null
    }
  }

  const defaultWorktree: WorktreeTarget = {
    selector: 'id:repo::/work',
    workspaceId: 'repo::/work',
    source: 'focused',
    origin: '当前聚焦工作区',
    label: '当前聚焦工作区',
    matchKeys: ['repo::/work', 'id:repo::/work', 'path:/work']
  }
  const resolveWorktree = (settings: Record<string, unknown>): WorktreeTarget => {
    const configured = options.worktree
    if (typeof configured === 'function') return configured(settings)
    if (configured) return configured
    return defaultWorktree
  }

  const deps: ServiceDeps = {
    env: { PATH: '/usr/bin:/bin' },
    home: '/tmp/matter-v3-home',
    settings: { syncProfile: options.sync === true, ...(options.settings ?? {}) },
    now: () => 1_000 + spawnSeq,
    spawnDsh: (config: MatterV3Config, token: string | null) => {
      if (options.spawnError) throw options.spawnError
      const fake = new FakeDsh(1_000 + spawnSeq, options.tokenResolved ?? Boolean(token))
      spawnSeq += 1
      spawned.push(fake)
      spawnedTokens.push(token)
      for (const waiter of spawnWaiters.splice(0)) waiter()
      return fake
    },
    runCli: async (args: string[]) => {
      cliCalls.push([...args])
      return responder(args)
    },
    getWorktree: async (settings) => resolveWorktree(settings as Record<string, unknown>),
    syncProfile: async (): Promise<SyncOutcome> => {
      if (currentSyncWarning) return { warning: currentSyncWarning }
      if (syncInfo) return { info: syncInfo }
      return {}
    },
    resolveToken: async (): Promise<TokenResolution> =>
      options.token ?? { token: MATTER_SECRET, source: 'secret' },
    stateStore,
    log: (message: string) => logs.push(message),
    publishStatus: (status: MatterLauncherStatus) => published.push(status),
    wait: async (ms: number) => {
      waits.push(ms)
    },
    isProcessAlive: (pid: number) => alive.has(pid),
    readProcessCommand: async (pid: number) => commands.get(pid) ?? null,
    killPid: (pid: number, signal?: string) => {
      killCalls.push([pid, signal ?? 'SIGTERM'])
      alive.delete(pid)
    }
  }

  return {
    deps,
    spawned,
    spawnedTokens,
    tabs,
    createArgs,
    gotoArgs,
    switchArgs,
    cliCalls,
    logs,
    published,
    waits,
    alive,
    commands,
    killCalls,
    state: () => storedState,
    setSyncWarning(warning: string | undefined) {
      currentSyncWarning = warning
    },
    setCliResponder(next) {
      responder = next
    },
    waitForSpawn() {
      return new Promise<void>((resolve) => {
        spawnWaiters.push(resolve)
      })
    }
  }
}

function assertNoSecrets(label: string, value: unknown): void {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  assert.ok(!text.includes(SECRET_URL_TOKEN), `${label} leaked the URL token`)
  assert.ok(!text.includes('http'), `${label} leaked a URL`)
  assert.ok(!text.includes(MATTER_SECRET), `${label} leaked the Matter secret`)
}

test('first open starts one DSH Web, opens a tab, and later opens reuse both', async () => {
  const h = makeHarness()
  const service = createMatterV3Service(h.deps)
  try {
    const pending = service.open()
    await h.waitForSpawn()
    assert.equal(h.spawned.length, 1)
    assert.equal(h.spawnedTokens[0], MATTER_SECRET)
    const fake = h.spawned[0]
    fake.emitOutput(`\u001b[32m[info]\u001b[0m booting...\r\ndsh web: ${TOKEN_URL}\r\n`)
    const first = await pending
    assert.equal(first.outcome, 'opened')
    assert.equal(first.code, null)
    assert.ok(first.message.includes('Matter v3 已在 Orca 内置浏览器中打开'))
    assert.equal(first.status.dsh, 'running')
    assert.equal(first.status.tab, 'open')
    assert.equal(first.status.error, null)
    assert.deepEqual(first.status.warnings, [])
    assert.equal(h.spawned.length, 1)
    assert.equal(h.createArgs.length, 1)
    const create = h.createArgs[0]
    assert.equal(create[0], 'tab')
    assert.equal(create[1], 'create')
    assert.equal(create[create.indexOf('--worktree') + 1], 'id:repo::/work')
    assert.equal(create[create.indexOf('--url') + 1], TOKEN_URL)
    assert.ok(create.includes('--split'))
    assert.equal(create[create.indexOf('--split') + 1], 'right')
    assert.ok(create.includes('--focus'))
    assert.equal(h.switchArgs.length, 0)
    assertNoSecrets('first result', first)
    const state = h.state()
    assert.equal(state?.pid, 1000)
    assert.equal(state?.port, 59088)
    assert.ok(!JSON.stringify(state).includes(SECRET_URL_TOKEN))
    assertNoSecrets('logs', h.logs)
    assertNoSecrets('published status', h.published)

    // Simulate the browser having loaded the app and replaced its URL with the logged-in root.
    h.tabs[0].title = 'Matter v3'
    h.tabs[0].url = BASE_URL

    const second = await service.open()
    assert.equal(second.outcome, 'reused')
    assert.equal(second.code, null)
    assert.ok(second.message.includes('已复用'))
    assert.equal(h.spawned.length, 1)
    assert.equal(h.createArgs.length, 1)
    assert.equal(h.gotoArgs.length, 0)
    assert.equal(h.switchArgs.length, 1)
    assert.equal(h.switchArgs[0][h.switchArgs[0].indexOf('--page') + 1], 'page-1')
    assert.ok(h.switchArgs[0].includes('--focus'))
    assert.equal(h.switchArgs[0][h.switchArgs[0].indexOf('--worktree') + 1], 'id:repo::/work')
    assertNoSecrets('second result', second)

    const [a, b] = await Promise.all([service.open(), service.open()])
    assert.equal(a.outcome, 'reused')
    assert.equal(b.outcome, 'reused')
    assert.equal(h.spawned.length, 1)
    assert.equal(h.createArgs.length, 1)

    const status = await service.status()
    assert.equal(status.dsh, 'running')
    assert.equal(status.tab, 'open')
    assert.equal(status.error, null)
    assert.equal(status.token.configured, true)
    assert.equal(status.token.source, 'secret')
    assert.equal(h.killCalls.length, 0)
  } finally {
    await service.dispose()
  }
})

test('does not reuse a Matter v3 tab in another worktree and opens one in the target instead', async () => {
  const h = makeHarness({
    worktree: {
      selector: 'folder:fixed',
      workspaceId: 'folder:fixed',
      source: 'configured',
      origin: '插件设置「固定目标工作区」',
      label: '固定工作区（Team）',
      matchKeys: ['folder:fixed']
    }
  })
  h.tabs.push({
    pageId: 'old-tab',
    title: 'Matter v3',
    url: BASE_URL,
    worktreeId: 'other-worktree'
  })
  const service = createMatterV3Service(h.deps)
  try {
    const pending = service.open()
    await h.waitForSpawn()
    h.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'opened')
    assert.equal(result.code, null)
    assert.ok(result.message.includes('Matter v3 已在 Orca 内置浏览器中打开（固定工作区（Team））'))
    assert.ok(result.message.includes('另有 1 个 Matter v3 标签页在其它工作区（未动它）'))
    assert.equal(h.createArgs.length, 1)
    assert.equal(h.createArgs[0][h.createArgs[0].indexOf('--worktree') + 1], 'folder:fixed')
    assert.equal(h.gotoArgs.length, 0)
    assert.equal(h.switchArgs.length, 0)
    // The other-worktree tab is still in the list untouched.
    assert.equal(h.tabs.some((tab) => tab.pageId === 'old-tab'), true)
    assert.ok(result.status.detail?.includes('另有 1 个 Matter v3 标签页在其它工作区'))
    assert.ok(result.status.warnings.some((warning) => warning.includes('另有 1 个 Matter v3 标签页')))
    assertNoSecrets('other-worktree result', result)
    assertNoSecrets('other-worktree published status', h.published)
  } finally {
    await service.dispose()
  }
})

test('reuses a Matter v3 tab only when it belongs to the target worktree', async () => {
  const h = makeHarness({
    worktree: {
      selector: 'folder:fixed',
      workspaceId: 'folder:fixed',
      source: 'configured',
      origin: '插件设置「固定目标工作区」',
      label: '固定工作区（Team）',
      matchKeys: ['folder:fixed']
    }
  })
  h.tabs.push({ pageId: 'target-tab', title: 'Matter v3', url: BASE_URL, worktreeId: 'folder:fixed' })
  h.tabs.push({ pageId: 'other-tab', title: 'Matter v3', url: BASE_URL, worktreeId: 'other-worktree' })
  const service = createMatterV3Service(h.deps)
  try {
    const pending = service.open()
    await h.waitForSpawn()
    h.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'reused')
    assert.equal(result.code, null)
    assert.ok(result.message.includes('已复用 固定工作区（Team） 的 Matter v3 标签页'))
    assert.ok(result.message.includes('另有 1 个 Matter v3 标签页在其它工作区（未动它）'))
    assert.equal(h.createArgs.length, 0)
    assert.equal(h.gotoArgs.length, 1)
    assert.equal(h.gotoArgs[0][h.gotoArgs[0].indexOf('--page') + 1], 'target-tab')
    assert.equal(h.switchArgs.length, 1)
    assert.equal(h.switchArgs[0][h.switchArgs[0].indexOf('--page') + 1], 'target-tab')
    assert.equal(h.switchArgs[0][h.switchArgs[0].indexOf('--worktree') + 1], 'folder:fixed')
    assertNoSecrets('target reuse result', result)
  } finally {
    await service.dispose()
  }
})

test('a closed tab is opened again with the logged-in root URL without restarting DSH Web', async () => {
  const h = makeHarness()
  const service = createMatterV3Service(h.deps)
  try {
    const pending = service.open()
    await h.waitForSpawn()
    h.spawned[0].emitOutput(TOKEN_URL)
    const first = await pending
    assert.equal(first.outcome, 'opened')
    h.tabs.length = 0
    const reopened = await service.open()
    assert.equal(reopened.outcome, 'opened')
    assert.ok(reopened.message.includes('新标签页'))
    assert.equal(h.spawned.length, 1)
    assert.equal(h.createArgs.length, 2)
    assert.equal(h.createArgs[1][h.createArgs[1].indexOf('--url') + 1], BASE_URL)
    assertNoSecrets('reopened result', reopened)
  } finally {
    await service.dispose()
  }
})

test('an unexpected DSH Web exit restarts it and reuses the existing Matter v3 tab', async () => {
  const h = makeHarness()
  const service = createMatterV3Service(h.deps)
  try {
    const pending = service.open()
    await h.waitForSpawn()
    h.spawned[0].emitOutput(TOKEN_URL)
    await pending
    h.tabs[0].title = 'Matter v3'
    h.tabs[0].url = BASE_URL

    h.spawned[0].emitExit(1)
    const failedStatus = await service.status()
    assert.equal(failedStatus.dsh, 'error')
    assert.equal(failedStatus.tab, 'open')
    assert.ok(failedStatus.error?.includes('DSH Web 已退出（退出码 1）'))
    assert.equal(h.state(), null)

    const TOKEN_URL_2 = 'http://127.0.0.1:59100/?token=SECRET_TOKEN_456'
    const retryPending = service.open()
    await h.waitForSpawn()
    assert.equal(h.spawned.length, 2)
    h.spawned[1].emitOutput(TOKEN_URL_2)
    const retry = await retryPending
    assert.equal(retry.outcome, 'reused')
    assert.ok(retry.message.includes('重新载入'))
    assert.equal(h.createArgs.length, 1)
    assert.equal(h.gotoArgs.length, 1)
    assert.equal(h.gotoArgs[0][h.gotoArgs[0].indexOf('--page') + 1], 'page-1')
    assert.equal(h.gotoArgs[0][h.gotoArgs[0].indexOf('--url') + 1], TOKEN_URL_2)
    assert.ok(h.switchArgs.length >= 1)
    assert.equal(
      h.switchArgs[h.switchArgs.length - 1][h.switchArgs[h.switchArgs.length - 1].indexOf('--page') + 1],
      'page-1'
    )
    assertNoSecrets('retry result', retry)
    assertNoSecrets('logs', h.logs)
    assertNoSecrets('published status', h.published)
    assert.equal(retry.status.dsh, 'running')
    assert.equal(retry.status.tab, 'open')
  } finally {
    await service.dispose()
  }
})

test('fails before starting DSH Web when there is no focused workspace or the CLI cannot list tabs', async () => {
  const noWorktree = makeHarness({
    worktree: {
      selector: null,
      error: '当前没有聚焦的 Orca 工作区（来源：当前聚焦工作区）。',
      errorCode: 'no_focused_workspace',
      source: 'focused',
      origin: '当前聚焦工作区'
    }
  })
  const serviceA = createMatterV3Service(noWorktree.deps)
  try {
    const result = await serviceA.open()
    assert.equal(result.outcome, 'error')
    assert.equal(result.code, 'no_focused_workspace')
    assert.ok(result.message.includes('当前没有聚焦的 Orca 工作区'))
    assert.ok(result.message.includes('来源：当前聚焦工作区'))
    assert.equal(noWorktree.spawned.length, 0)
    assert.equal(noWorktree.cliCalls.length, 0)
  } finally {
    await serviceA.dispose()
  }

  const cliBroken = makeHarness({
    cliResponder: (args) =>
      args[0] === 'tab' && args[1] === 'list'
        ? { ok: false, code: 'cli_unavailable', error: '找不到 Orca CLI' }
        : { ok: true, data: {} }
  })
  const serviceB = createMatterV3Service(cliBroken.deps)
  try {
    const result = await serviceB.open()
    assert.equal(result.outcome, 'error')
    assert.equal(result.code, 'cli_unavailable')
    assert.ok(result.message.includes('无法查询 Orca 内置浏览器标签页'))
    assert.ok(result.message.includes('cli_unavailable'))
    assert.ok(result.message.includes('选择器：id:repo::/work'))
    assert.equal(cliBroken.spawned.length, 0)
  } finally {
    await serviceB.dispose()
  }
})

test('startup failures and CLI errors stay redacted and return structured codes with actionable hints', async () => {
  const spawnFails = makeHarness({
    spawnError: new Error(`spawn ENOENT near ${TOKEN_URL}`)
  })
  const serviceA = createMatterV3Service(spawnFails.deps)
  try {
    const result = await serviceA.open()
    assert.equal(result.outcome, 'error')
    assert.equal(result.code, 'dsh_start_failed')
    assert.equal(result.status.dsh, 'error')
    assert.ok(result.message.includes('无法启动 DSH Web'))
    assert.ok(result.message.includes('spawn ENOENT'))
    assert.equal(spawnFails.spawned.length, 0)
    assertNoSecrets('spawn failure', result)
  } finally {
    await serviceA.dispose()
  }

  const earlyExit = makeHarness()
  const serviceC = createMatterV3Service(earlyExit.deps)
  try {
    const pending = serviceC.open()
    await earlyExit.waitForSpawn()
    earlyExit.spawned[0].emitOutput('stderr: failed to bind port 59088\n')
    earlyExit.spawned[0].emitExit(1)
    const result = await pending
    assert.equal(result.outcome, 'error')
    assert.equal(result.code, 'dsh_start_failed')
    assert.equal(result.status.dsh, 'error')
    assert.ok(result.message.includes('DSH Web 启动失败（退出码 1）'))
    assert.ok(result.message.includes('failed to bind port'))
    assertNoSecrets('early exit result', result)
    assertNoSecrets('early exit logs', earlyExit.logs)
  } finally {
    await serviceC.dispose()
  }

  const createFails = makeHarness({
    worktree: {
      selector: 'path:/gone',
      workspaceId: 'path:/gone',
      source: 'configured',
      origin: '插件设置「固定目标工作区」',
      label: '固定工作区（插件设置）',
      matchKeys: ['path:/gone']
    }
  })
  createFails.setCliResponder((args) => {
    if (args[0] === 'tab' && args[1] === 'list') return { ok: true, data: { tabs: [] } }
    if (args[0] === 'tab' && args[1] === 'create') {
      return { ok: false, code: 'selector_not_found', error: `selector_not_found: bad ${TOKEN_URL}` }
    }
    return { ok: true, data: {} }
  })
  const serviceD = createMatterV3Service(createFails.deps)
  try {
    const pending = serviceD.open()
    await createFails.waitForSpawn()
    createFails.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'error')
    assert.equal(result.code, 'selector_not_found')
    assert.ok(result.message.includes('无法在 Orca 内置浏览器中打开标签页'))
    assert.ok(result.message.includes('selector_not_found'))
    assert.ok(result.message.includes('选择器：path:/gone'))
    assert.ok(result.message.includes('来源：插件设置「固定目标工作区」'))
    assert.ok(result.message.includes('请在插件设置「固定目标工作区」重新选择工作区'))
    assertNoSecrets('create failure result', result)
    assertNoSecrets('create failure logs', createFails.logs)
    // DSH Web is still running after only the tab creation failed, so a retry reuses it.
    assert.equal(result.status.dsh, 'running')
    assert.equal(createFails.spawned.length, 1)
  } finally {
    await serviceD.dispose()
  }

  const switchFails = makeHarness({
    worktree: {
      selector: 'id:repo::/w',
      workspaceId: 'repo::/w',
      source: 'focused',
      origin: '当前聚焦工作区',
      label: '当前聚焦工作区',
      matchKeys: ['path:/w', 'id:repo::/w']
    }
  })
  switchFails.tabs.push({ pageId: 'target-tab', title: 'Matter v3', url: BASE_URL, worktreeId: 'repo::/w' })
  switchFails.setCliResponder((args) => {
    if (args[0] === 'tab' && args[1] === 'list') {
      return {
        ok: true,
        data: {
          tabs: switchFails.tabs.map((tab) => ({
            browserPageId: tab.pageId,
            title: tab.title,
            url: tab.url,
            worktreeId: tab.worktreeId
          }))
        }
      }
    }
    if (args[0] === 'goto') return { ok: true, data: {} }
    if (args[0] === 'tab' && args[1] === 'switch') {
      return { ok: false, code: 'browser_tab_not_found', error: 'browser_tab_not_found: missing' }
    }
    return { ok: true, data: {} }
  })
  const serviceE = createMatterV3Service(switchFails.deps)
  try {
    const pending = serviceE.open()
    await switchFails.waitForSpawn()
    switchFails.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'error')
    assert.equal(result.code, 'browser_tab_not_found')
    assert.ok(result.message.includes('无法聚焦目标工作区的 Matter v3 标签页'))
    assert.ok(result.message.includes('browser_tab_not_found'))
    assert.ok(result.message.includes('选择器：id:repo::/w'))
    assert.ok(result.message.includes('请重试'))
    // No global fallback: no tab switch without --worktree was attempted.
    assert.equal(switchFails.switchArgs.length, 0)
    assertNoSecrets('switch failure result', result)
  } finally {
    await serviceE.dispose()
  }

  const timeoutFails = makeHarness()
  timeoutFails.setCliResponder((args) => {
    if (args[0] === 'tab' && args[1] === 'list') return { ok: true, data: { tabs: [] } }
    if (args[0] === 'tab' && args[1] === 'create') {
      return { ok: false, code: 'timeout', error: 'Orca CLI 调用超时（20 秒）。' }
    }
    return { ok: true, data: {} }
  })
  const serviceF = createMatterV3Service(timeoutFails.deps)
  try {
    const pending = serviceF.open()
    await timeoutFails.waitForSpawn()
    timeoutFails.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'error')
    assert.equal(result.code, 'cli_timeout')
    assert.ok(result.message.includes('cli_timeout'))
    assert.ok(result.message.includes('Orca CLI 调用超时'))
    assert.ok(result.message.includes('选择器：id:repo::/work'))
  } finally {
    await serviceF.dispose()
  }
})

test('profile sync warning is logged and preserved in status detail and warnings after a later failure', async () => {
  const h = makeHarness({
    sync: true,
    syncWarning: '配置同步失败，已使用现有 Web 配置：missing package.json'
  })
  h.setCliResponder((args) => {
    if (args[0] === 'tab' && args[1] === 'list') return { ok: true, data: { tabs: [] } }
    if (args[0] === 'tab' && args[1] === 'create') {
      return { ok: false, code: 'selector_not_found', error: 'selector_not_found: bad selector' }
    }
    return { ok: true, data: {} }
  })
  const service = createMatterV3Service(h.deps)
  try {
    const pending = service.open()
    await h.waitForSpawn()
    h.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'error')
    assert.equal(result.code, 'selector_not_found')
    // recordFailure must not replace existing warnings.
    assert.ok(result.status.warnings.some((warning) => warning.includes('配置同步失败')))
    assert.ok(result.message.includes('selector_not_found'))
    assert.ok(!result.message.includes('配置同步失败'), 'error message stays the failure itself')
    assert.ok(result.status.detail?.includes('配置同步失败'))
    assert.ok(result.status.detail?.includes('selector_not_found'))
    assert.ok(result.status.error?.includes('selector_not_found'))
    assert.ok(h.logs.some((line) => line.includes('配置同步失败')))
    const status = await service.status()
    assert.ok(status.warnings.some((warning) => warning.includes('配置同步失败')))
    assert.ok(status.detail?.includes('配置同步失败'))
  } finally {
    await service.dispose()
  }
})

test('syncProfile defaults to off and only runs when explicitly enabled; placeholder skip is a warning', async () => {
  const off = makeHarness()
  let syncCalls = 0
  const originalSync = off.deps.syncProfile
  off.deps.syncProfile = async (config) => {
    syncCalls += 1
    return originalSync(config)
  }
  const serviceOff = createMatterV3Service(off.deps)
  try {
    const pending = serviceOff.open()
    await off.waitForSpawn()
    off.spawned[0].emitOutput(TOKEN_URL)
    await pending
    assert.equal(syncCalls, 0)
    assert.ok(off.logs.some((line) => line.includes('已跳过 profile 同步（syncProfile=false')))
  } finally {
    await serviceOff.dispose()
  }

  const placeholder = makeHarness({
    sync: true,
    syncWarning: '检测到 .bak-matter-v3 占位，已跳过 profile 同步，继续使用现有 Web 配置。'
  })
  const serviceOn = createMatterV3Service(placeholder.deps)
  try {
    const pending = serviceOn.open()
    await placeholder.waitForSpawn()
    placeholder.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'opened')
    assert.ok(result.status.warnings.some((warning) => warning.includes('.bak-matter-v3 占位')))
    assert.ok(placeholder.logs.some((line) => line.includes('.bak-matter-v3 占位')))
  } finally {
    await serviceOn.dispose()
  }
})

test('a leftover state entry from a hard worker restart is cleaned up only when it is our DSH Web', async () => {
  const stale = makeHarness()
  const originalWrite = stale.deps.stateStore.write
  const originalRemove = stale.deps.stateStore.remove
  let seeded: StoredState | null = { pid: 4242, port: 5555, startedAt: 1 }
  stale.deps.stateStore = {
    read: async () => seeded,
    write: async (state) => {
      seeded = state
      await originalWrite(state)
    },
    remove: async (expectedPid) => {
      if (expectedPid !== undefined && expectedPid !== null && seeded?.pid !== expectedPid) return
      seeded = null
      await originalRemove()
    }
  }
  stale.alive.add(4242)
  stale.commands.set(
    4242,
    '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness /x/dsh/lib/bin.js web --no-open --port 0'
  )
  const service = createMatterV3Service(stale.deps)
  try {
    const pending = service.open()
    await stale.waitForSpawn()
    assert.deepEqual(stale.killCalls, [[4242, 'SIGTERM']])
    assert.ok(stale.waits.includes(300))
    stale.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'opened')
    assert.equal(stale.state()?.pid, 1000)
    assert.equal(stale.state()?.port, 59088)
    assertNoSecrets('state after orphan cleanup', JSON.stringify(stale.state()))
  } finally {
    await service.dispose()
  }

  const other = makeHarness()
  let otherSeed: StoredState | null = { pid: 4343, port: 6000, startedAt: 1 }
  other.deps.stateStore = {
    read: async () => otherSeed,
    write: async (state) => {
      otherSeed = state
    },
    remove: async (expectedPid) => {
      if (expectedPid !== undefined && expectedPid !== null && otherSeed?.pid !== expectedPid) return
      otherSeed = null
    }
  }
  other.alive.add(4343)
  other.commands.set(4343, 'node some-unrelated-script.js')
  const serviceOther = createMatterV3Service(other.deps)
  try {
    const pending = serviceOther.open()
    await other.waitForSpawn()
    assert.deepEqual(other.killCalls, [])
    assert.equal(other.alive.has(4343), true)
    other.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'opened')
  } finally {
    await serviceOther.dispose()
  }
})

test('status works before any open and reports open tabs without spawning DSH Web', async () => {
  const h = makeHarness()
  h.tabs.push({
    pageId: 'existing',
    title: 'Matter v3',
    url: 'http://127.0.0.1:57000/',
    worktreeId: 'repo::/work'
  })
  const service = createMatterV3Service(h.deps)
  try {
    const status = await service.status()
    assert.equal(status.dsh, 'stopped')
    assert.equal(status.tab, 'open')
    assert.equal(status.error, null)
    assert.equal(status.token.configured, true)
    assert.equal(h.spawned.length, 0)
    assert.equal(h.cliCalls.length, 1)
    h.setCliResponder(() => ({ ok: false, error: 'boom' }))
    const unknown = await service.status()
    assert.equal(unknown.dsh, 'stopped')
    assert.equal(unknown.tab, 'unknown')
    assert.equal(unknown.error, null)
  } finally {
    await service.dispose()
  }
})

test('reports a warning when DSH Web could not get a Matter token', async () => {
  const h = makeHarness({ tokenResolved: false, token: { token: null, source: null } })
  const service = createMatterV3Service(h.deps)
  try {
    const pending = service.open()
    await h.waitForSpawn()
    h.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'opened')
    assert.equal(result.status.dsh, 'running')
    assert.equal(result.status.tab, 'open')
    assert.ok(result.status.warnings.some((warning) => warning.includes('需要配置 MATTER_TOKEN')))
    assert.ok(result.status.detail?.includes('需要配置 MATTER_TOKEN'))
    assert.equal(result.status.token.configured, false)
    assert.equal(result.status.token.source, null)
    assert.ok(h.spawnedTokens[0] === null)
    assertNoSecrets('missing token result', result)
    assertNoSecrets('missing token logs', h.logs)
    const status = await service.status()
    assert.ok(status.warnings.some((warning) => warning.includes('需要配置 MATTER_TOKEN')))
  } finally {
    await service.dispose()
  }
})

test('dispose stops DSH Web, removes the state entry and refuses further opens', async () => {
  const h = makeHarness()
  const service = createMatterV3Service(h.deps)
  const pending = service.open()
  await h.waitForSpawn()
  const fake = h.spawned[0]
  fake.emitOutput(TOKEN_URL)
  const opened = await pending
  assert.equal(opened.outcome, 'opened')
  assert.equal(h.state()?.pid, 1000)

  await service.dispose()
  assert.ok(fake.killSignals.includes('SIGTERM'))
  assert.equal(h.state(), null)
  const after = await service.open()
  assert.equal(after.outcome, 'error')
  assert.equal(after.code, 'disposed')
  assert.ok(after.message.includes('正在停止'))
  assert.equal(h.spawned.length, 1)
  assert.equal(h.createArgs.length, 1)
})

test('refresh re-resolves the target and publishes status for workspace changes', async () => {
  let target: WorktreeTarget = {
    selector: 'folder:a',
    workspaceId: 'folder:a',
    source: 'focused',
    origin: '当前聚焦工作区',
    label: '当前聚焦工作区',
    matchKeys: ['folder:a']
  }
  const h = makeHarness({ worktree: () => target })
  h.tabs.push({ pageId: 'tab-a', title: 'Matter v3', url: BASE_URL, worktreeId: 'folder:a' })
  const service = createMatterV3Service(h.deps)
  try {
    const first = await service.status()
    assert.equal(first.target?.selector, 'folder:a')
    assert.equal(first.tab, 'open')
    target = {
      selector: 'identity:wt2:local:abc',
      workspaceId: 'identity:wt2:local:abc',
      source: 'focused',
      origin: '当前聚焦工作区',
      label: '当前聚焦工作区',
      matchKeys: ['identity:wt2:local:abc', 'path:/new']
    }
    const refreshed = await service.refresh()
    assert.equal(refreshed.target?.selector, 'identity:wt2:local:abc')
    assert.equal(refreshed.tab, 'none')
    assert.ok(h.published.some((status) => status.target?.selector === 'identity:wt2:local:abc'))
  } finally {
    await service.dispose()
  }
})

test('activate registers handlers, command, workspace event and settings change listeners', async () => {
  const logs: string[] = []
  const handlers = new Map<string, unknown>()
  const commands = new Map<string, unknown>()
  const eventHandlers = new Map<string, () => void>()
  let settingsChanged: (() => void) | null = null
  const posted: { event: string; payload: unknown }[] = []
  const secrets = new Map<string, string>()
  const settingsState: Record<string, unknown> = { worktree: '', syncProfile: false }
  const storage = new Map<string, unknown>()
  const statusBarCalls: unknown[] = []
  const fakeOrca = {
    panels: {
      handle(name: string, handler: unknown) {
        handlers.set(name, handler)
        return { dispose() {} }
      },
      post(event: string, payload: unknown) {
        posted.push({ event, payload })
      }
    },
    commands: {
      register(id: string, handler: unknown) {
        commands.set(id, handler)
        return { dispose() {} }
      }
    },
    events: {
      on(name: string, handler: () => void) {
        eventHandlers.set(name, handler)
        return { dispose() {} }
      }
    },
    settings: {
      onDidChange(handler: () => void) {
        settingsChanged = handler
        return { dispose() {} }
      }
    },
    secrets: {
      async get(key: string) {
        return secrets.get(key) ?? null
      },
      async set(key: string, value: string) {
        secrets.set(key, value)
      },
      async delete(key: string) {
        secrets.delete(key)
      }
    },
    storage: {
      async get(key: string) {
        return storage.get(key) ?? null
      },
      async set(key: string, value: unknown) {
        storage.set(key, value)
      },
      async delete(key: string) {
        storage.delete(key)
      }
    },
    host: {
      has: () => true,
      call: async (method: string, params?: Record<string, unknown>) => {
        if (method === 'settings.get') return { settings: settingsState }
        if (method === 'workspace.readContext') return null
        if (method === 'workspace.list') return { workspaces: [], truncated: false }
        if (method === 'statusBar.update') {
          statusBarCalls.push(params)
          return { ok: true }
        }
        throw new Error(`unexpected method ${method}`)
      }
    },
    log: (message: string) => logs.push(message)
  } as unknown as OrcaWorkerApi
  await activateWorker(fakeOrca)
  try {
    assert.equal(handlers.has('matter.status'), true)
    assert.equal(handlers.has('matter.open'), true)
    assert.equal(handlers.has('matter.saveToken'), true)
    assert.equal(handlers.has('matter.clearToken'), true)
    assert.equal(handlers.has('matter.pinWorktree'), true)
    assert.equal(commands.has('matter.open'), true)
    assert.equal(eventHandlers.has('workspace.changed'), true)
    assert.equal(settingsChanged !== null, true)

    const saveToken = handlers.get('matter.saveToken') as (input: { token: string }) => Promise<{
      ok: boolean
      message: string
      status: MatterLauncherStatus
    }>
    const saved = await saveToken({ token: '  TOKEN_IN_SECRET  ' })
    assert.equal(saved.ok, true)
    assert.equal(secrets.get('MATTER_TOKEN'), 'TOKEN_IN_SECRET')
    assert.ok(!JSON.stringify(saved).includes('TOKEN_IN_SECRET'))
    assert.equal(saved.status.token.configured, true)
    assert.equal(saved.status.token.source, 'secret')
    assert.ok(logs.some((line) => line.includes('secrets:own')))
    assert.ok(!logs.join('\n').includes('TOKEN_IN_SECRET'))
    assert.ok(posted.some((entry) => entry.event === 'matter.status.changed'))
    assert.ok(statusBarCalls.length >= 1)

    const clearToken = handlers.get('matter.clearToken') as () => Promise<{
      ok: boolean
      status: MatterLauncherStatus
    }>
    const cleared = await clearToken()
    assert.equal(cleared.ok, true)
    assert.equal(secrets.has('MATTER_TOKEN'), false)
    assert.notEqual(cleared.status.token.source, 'secret')

    const pin = handlers.get('matter.pinWorktree') as () => Promise<{
      ok: boolean
      message: string
    }>
    const pinned = await pin()
    assert.equal(pinned.ok, false)
    assert.ok(pinned.message.includes('没有聚焦'))
  } finally {
    await deactivate()
  }
})

test('resolveFocusedWorktree maps canonical workspace ids to Orca CLI selectors', async () => {
  const makeOrca = (readContext: unknown, list: unknown | (() => unknown)): OrcaWorkerApi =>
    ({
      host: {
        call: async (method: string) => {
          if (method === 'workspace.readContext') return readContext
          if (method === 'workspace.list') {
            if (typeof list === 'function') return (list as () => unknown)()
            return list
          }
          throw new Error(`unexpected method ${method}`)
        }
      }
    }) as unknown as OrcaWorkerApi

  // Folder-kind repository workspace: id is <repoId>::<path>, kind is "folder".
  const folderKindRepo = await resolveFocusedWorktree(
    makeOrca(
      { workspaceId: 'c8621959-89b2-46c6-b514-9a401c013403::/tmp/work' },
      {
        workspaces: [
          {
            id: 'c8621959-89b2-46c6-b514-9a401c013403::/tmp/work',
            kind: 'folder',
            name: 'work',
            path: '/tmp/work',
            branch: null,
            hostId: null,
            projectId: 'c8621959-89b2-46c6-b514-9a401c013403'
          }
        ],
        truncated: false
      }
    )
  )
  assert.equal(folderKindRepo.selector, 'id:c8621959-89b2-46c6-b514-9a401c013403::/tmp/work')
  assert.equal(folderKindRepo.workspaceId, 'c8621959-89b2-46c6-b514-9a401c013403::/tmp/work')
  assert.equal(folderKindRepo.source, 'focused')
  assert.ok(folderKindRepo.matchKeys?.includes('path:/tmp/work'))

  // Git worktree identity id.
  const identityWorktree = await resolveFocusedWorktree(
    makeOrca(
      { workspaceId: 'identity:wt2:local:7de9d518-3c2a-493c-9f49-f00963a88bdd' },
      {
        workspaces: [
          {
            id: 'identity:wt2:local:7de9d518-3c2a-493c-9f49-f00963a88bdd',
            kind: 'worktree',
            name: 'main',
            path: '/private/tmp/gitws',
            branch: 'main',
            hostId: 'local',
            projectId: '43afb55c-1111'
          }
        ],
        truncated: false
      }
    )
  )
  assert.equal(identityWorktree.selector, 'identity:wt2:local:7de9d518-3c2a-493c-9f49-f00963a88bdd')
  assert.equal(identityWorktree.workspaceId, 'identity:wt2:local:7de9d518-3c2a-493c-9f49-f00963a88bdd')

  // Project-group folder workspace keeps folder:<uuid>.
  const folderWorkspace = await resolveFocusedWorktree(
    makeOrca(
      { workspaceId: 'folder:abc' },
      {
        workspaces: [
          {
            id: 'folder:abc',
            kind: 'folder',
            name: 'folder',
            path: '/tmp/folder',
            branch: null,
            hostId: null
          }
        ],
        truncated: false
      }
    )
  )
  assert.equal(folderWorkspace.selector, 'folder:abc')
  assert.equal(folderWorkspace.workspaceId, 'folder:abc')

  const noFocus = await resolveFocusedWorktree(makeOrca(null, { workspaces: [], truncated: false }))
  assert.equal(noFocus.selector, null)
  assert.equal(noFocus.errorCode, 'no_focused_workspace')
  assert.ok(noFocus.error?.includes('当前没有聚焦的 Orca 工作区'))

  const remote = await resolveFocusedWorktree(
    makeOrca(
      { workspaceId: 'identity:wt2:ssh%3Abox:abc' },
      {
        workspaces: [
          {
            id: 'identity:wt2:ssh%3Abox:abc',
            kind: 'worktree',
            name: 'remote',
            path: '/remote/work',
            branch: 'main',
            hostId: 'ssh:box'
          }
        ],
        truncated: false
      }
    )
  )
  assert.equal(remote.selector, null)
  assert.equal(remote.errorCode, 'unsupported_host')
  assert.ok(remote.error?.includes('暂只支持在本机工作区'))

  // workspace.list failing falls back to the id's own shape.
  const fallback = await resolveFocusedWorktree(
    makeOrca({ workspaceId: 'repo-2::/tmp/other' }, () => {
      throw new Error('list unavailable')
    })
  )
  assert.equal(fallback.selector, 'id:repo-2::/tmp/other')
  const fallbackIdentity = await resolveFocusedWorktree(
    makeOrca({ workspaceId: 'identity:wt2:local:abc' }, () => {
      throw new Error('list unavailable')
    })
  )
  assert.equal(fallbackIdentity.selector, 'identity:wt2:local:abc')
  const fallbackFolder = await resolveFocusedWorktree(
    makeOrca({ workspaceId: 'folder:xyz' }, () => {
      throw new Error('list unavailable')
    })
  )
  assert.equal(fallbackFolder.selector, 'folder:xyz')
})

test('selector helpers map workspace ids, worktree ids and configured selectors', () => {
  assert.equal(
    selectorFromWorktreeId('identity:wt2:local:abc'),
    'identity:wt2:local:abc'
  )
  assert.equal(selectorFromWorktreeId('folder:b80a143d-8774-4512-8d2b-0dd2bba65ccb'), 'folder:b80a143d-8774-4512-8d2b-0dd2bba65ccb')
  assert.equal(selectorFromWorktreeId('id:repo::/tmp/work'), 'id:repo::/tmp/work')
  assert.equal(selectorFromWorktreeId('repo::/tmp/work'), 'id:repo::/tmp/work')
  assert.equal(selectorFromWorktreeId('/tmp/folder'), 'path:/tmp/folder')
  assert.equal(selectorFromWorktreeId('bare-id'), null)
  assert.equal(selectorForWorkspaceId('repo::/tmp/work'), 'id:repo::/tmp/work')
  assert.equal(selectorForWorkspaceId('folder:abc'), 'folder:abc')
  assert.equal(selectorForWorkspaceId('identity:wt2:local:abc'), 'identity:wt2:local:abc')
  assert.equal(selectorForWorkspaceId('c862::/tmp/work', '/tmp/work'), 'id:c862::/tmp/work')
  assert.equal(normalizeConfiguredSelector('folder:abc'), 'folder:abc')
  assert.equal(normalizeConfiguredSelector('identity:wt2:local:abc'), 'identity:wt2:local:abc')
  assert.equal(normalizeConfiguredSelector('repo-1::/tmp/work'), 'id:repo-1::/tmp/work')
  assert.equal(normalizeConfiguredSelector('/tmp/work'), 'path:/tmp/work')
  assert.equal(normalizeConfiguredSelector('not-a-selector'), null)
})

test('tabMatchesTarget compares canonical workspace ids across identity, folder, id and path forms', () => {
  const identityTarget: WorktreeTarget = {
    selector: 'identity:wt2:local:abc',
    workspaceId: 'identity:wt2:local:abc',
    label: '当前聚焦工作区',
    matchKeys: ['identity:wt2:local:abc', 'path:/private/tmp/gitws', 'id:repo-1::/private/tmp/gitws']
  }
  assert.equal(tabMatchesTarget({ worktreeId: 'identity:wt2:local:abc' }, identityTarget), true)
  assert.equal(tabMatchesTarget({ worktreeId: 'repo-1::/private/tmp/gitws' }, identityTarget), true)
  assert.equal(tabMatchesTarget({ worktreeId: 'path:/private/tmp/gitws' }, identityTarget), true)
  assert.equal(tabMatchesTarget({ worktreeId: 'repo-1::/private/tmp/other' }, identityTarget), false)
  assert.equal(tabMatchesTarget({}, identityTarget), false)

  const folderTarget: WorktreeTarget = {
    selector: 'folder:abc',
    workspaceId: 'folder:abc',
    label: '固定工作区',
    matchKeys: ['folder:abc', 'path:/tmp/folder']
  }
  assert.equal(tabMatchesTarget({ worktreeId: 'folder:abc' }, folderTarget), true)
  assert.equal(tabMatchesTarget({ worktreeId: 'path:/tmp/folder' }, folderTarget), true)
  assert.equal(tabMatchesTarget({ worktreeId: 'folder:other' }, folderTarget), false)

  const repoFolderTarget: WorktreeTarget = {
    selector: 'id:c862::/tmp/work',
    workspaceId: 'c862::/tmp/work',
    label: '当前聚焦工作区',
    matchKeys: ['c862::/tmp/work', 'id:c862::/tmp/work', 'path:/tmp/work']
  }
  assert.equal(tabMatchesTarget({ worktreeId: 'c862::/tmp/work' }, repoFolderTarget), true)
  assert.equal(tabMatchesTarget({ worktreeId: 'path:/tmp/work' }, repoFolderTarget), true)
  assert.equal(tabMatchesTarget({ worktreeId: 'folder:c862::/tmp/work' }, repoFolderTarget), false)
})

test('resolveTargetWorktree defaults to the focused workspace and requires an explicit valid fixed target', async () => {
  const makeOrca = (readContext: unknown, list: unknown): OrcaWorkerApi =>
    ({
      host: {
        call: async (method: string) => {
          if (method === 'workspace.readContext') return readContext
          if (method === 'workspace.list') return list
          throw new Error(`unexpected method ${method}`)
        }
      }
    }) as unknown as OrcaWorkerApi
  const rows = {
    workspaces: [
      {
        id: 'c8621959-89b2-46c6-b514-9a401c013403::/tmp/focused',
        kind: 'folder',
        name: 'focused',
        path: '/tmp/focused',
        branch: null,
        hostId: null,
        projectId: 'c8621959-89b2-46c6-b514-9a401c013403'
      },
      {
        id: 'folder:fixed-uuid',
        kind: 'folder',
        name: 'Fixed Team',
        path: '/tmp/fixed',
        branch: null,
        hostId: null
      },
      {
        id: 'identity:wt2:local:git',
        kind: 'worktree',
        name: 'main',
        path: '/tmp/git',
        branch: 'main',
        hostId: 'local',
        projectId: 'repo-git'
      }
    ],
    truncated: false
  }
  const focusedOrca = makeOrca(
    { workspaceId: 'c8621959-89b2-46c6-b514-9a401c013403::/tmp/focused' },
    rows
  )

  // Default settings.worktree is empty -> follow the currently focused workspace.
  const defaulted = await resolveTargetWorktree(focusedOrca, {})
  assert.equal(defaulted.selector, 'id:c8621959-89b2-46c6-b514-9a401c013403::/tmp/focused')
  assert.equal(defaulted.source, 'focused')
  assert.equal(defaulted.label, '当前聚焦工作区')
  assert.equal(defaulted.origin, '当前聚焦工作区')

  const empty = await resolveTargetWorktree(focusedOrca, { settings: { worktree: '' } })
  assert.equal(empty.selector, defaulted.selector)
  assert.equal(empty.source, 'focused')

  // Fixed project-group folder workspace resolves to folder:<uuid>.
  const fixedFolder = await resolveTargetWorktree(focusedOrca, {
    settings: { worktree: 'folder:fixed-uuid' }
  })
  assert.equal(fixedFolder.selector, 'folder:fixed-uuid')
  assert.equal(fixedFolder.workspaceId, 'folder:fixed-uuid')
  assert.equal(fixedFolder.source, 'configured')
  assert.equal(fixedFolder.origin, '插件设置「固定目标工作区」')
  assert.ok(fixedFolder.label?.includes('Fixed Team'))

  // Fixed repo::path selector normalizes to id:<repo>::<path> by matching path/project.
  const fixedRepo = await resolveTargetWorktree(focusedOrca, {
    settings: { worktree: 'repo-git::/tmp/git' }
  })
  assert.equal(fixedRepo.selector, 'identity:wt2:local:git')
  assert.equal(fixedRepo.workspaceId, 'identity:wt2:local:git')
  assert.equal(fixedRepo.source, 'configured')

  const fixedPath = await resolveTargetWorktree(focusedOrca, {
    settings: { worktree: '/tmp/fixed' }
  })
  assert.equal(fixedPath.selector, 'folder:fixed-uuid')

  // Invalid selector returns an explicit error with selector and source; no fallback to focus.
  const invalid = await resolveTargetWorktree(focusedOrca, {
    settings: { worktree: 'bogus-selector' }
  })
  assert.equal(invalid.selector, null)
  assert.equal(invalid.errorCode, 'invalid_target')
  assert.ok(invalid.error?.includes('bogus-selector'))
  assert.ok(invalid.error?.includes('来源：插件设置「固定目标工作区」'))
  assert.ok(invalid.error?.includes('当前聚焦工作区'))

  // Valid shape but unknown workspace -> selector_not_found with selector and source, no fallback.
  const missing = await resolveTargetWorktree(focusedOrca, {
    settings: { worktree: 'folder:missing-uuid' }
  })
  assert.equal(missing.selector, null)
  assert.equal(missing.errorCode, 'selector_not_found')
  assert.ok(missing.error?.includes('folder:missing-uuid'))
  assert.ok(missing.error?.includes('来源：插件设置「固定目标工作区」'))
  assert.ok(missing.error?.includes('当前聚焦工作区'))

  // Old wrongly-converted folder:<repoId>::<path> is not accepted as folder workspace.
  const wrongFolder = await resolveTargetWorktree(focusedOrca, {
    settings: { worktree: 'folder:c8621959-89b2-46c6-b514-9a401c013403::/tmp/focused' }
  })
  assert.equal(wrongFolder.selector, null)
  assert.equal(wrongFolder.errorCode, 'selector_not_found')

  // Focused resolution failure returns explicit error with source.
  const noFocus = await resolveTargetWorktree(makeOrca(null, rows), {})
  assert.equal(noFocus.selector, null)
  assert.equal(noFocus.errorCode, 'no_focused_workspace')
  assert.ok(noFocus.error?.includes('来源：当前聚焦工作区'))
  assert.ok(noFocus.error?.includes('插件设置「固定目标工作区」'))
})

test('parsePanelSettings keeps only known fields with the declared types', () => {
  assert.deepEqual(
    parsePanelSettings({
      worktree: '  folder:a  ',
      dshApp: '/x',
      dshBin: '/y',
      dshHome: '/z',
      tokenFile: '  ~/matter.token ',
      syncProfile: false,
      unknown: 'ignored'
    }),
    {
      worktree: 'folder:a',
      dshApp: '/x',
      dshBin: '/y',
      dshHome: '/z',
      tokenFile: '~/matter.token',
      syncProfile: false
    }
  )
  assert.deepEqual(parsePanelSettings({ worktree: 3, syncProfile: 'no' }), {})
  assert.deepEqual(parsePanelSettings({ bot: 'linmo' }), {})
  assert.deepEqual(parsePanelSettings(null), {})
})

test('resolveConfig takes settings and defaults syncProfile to false', () => {
  const home = '/tmp/home-test'
  const defaults = resolveConfig({}, home)
  assert.equal(defaults.dshApp, DEFAULT_DSH_APP)
  assert.equal(defaults.syncProfile, false)
  assert.equal(defaults.tokenFile, '')

  const fromSettings = resolveConfig(
    {},
    home,
    {
      dshApp: '/Applications/From Settings.app/Contents/MacOS/DeepSeek Harness',
      dshBin: '/tmp/settings-bin.js',
      dshHome: '~/settings-dsh',
      tokenFile: '~/settings.token',
      syncProfile: true
    }
  )
  assert.equal(fromSettings.dshApp, '/Applications/From Settings.app/Contents/MacOS/DeepSeek Harness')
  assert.equal(fromSettings.dshBin, '/tmp/settings-bin.js')
  assert.equal(fromSettings.dshHome, '/tmp/home-test/settings-dsh')
  assert.equal(fromSettings.tokenFile, '/tmp/home-test/settings.token')
  assert.equal(fromSettings.syncProfile, true)
})

test('syncWebProfile skips writing when the web profile keeps a .bak-matter-v3 placeholder', () => {
  const root = mkdtempSync(join(tmpdir(), 'matter-v3-placeholder-'))
  try {
    const desktop = join(root, 'profiles', 'desktop')
    const web = join(root, 'profiles', 'web')
    mkdirSync(desktop, { recursive: true })
    mkdirSync(web, { recursive: true })
    writeFileSync(join(desktop, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: [] } } }))
    writeFileSync(join(desktop, 'cordis.patch.yml'), 'patch: desktop\n')
    const webBefore = 'patch: keep-me\n'
    writeFileSync(join(web, 'cordis.patch.yml'), webBefore)
    writeFileSync(join(web, 'package.json'), '{"keep":true}\n')
    mkdirSync(join(web, 'package.json.bak-matter-v3'))
    const result = syncWebProfile({ dshHome: root })
    assert.equal(result.skipped, true)
    assert.equal(result.webDir, web)
    assert.equal(readFileSync(join(web, 'cordis.patch.yml'), 'utf8'), webBefore)
    assert.equal(readFileSync(join(web, 'package.json'), 'utf8'), '{"keep":true}\n')
    assert.equal(existsSync(join(web, 'node_modules')), false)
    // Removing the placeholder lets the sync run again.
    rmSync(join(web, 'package.json.bak-matter-v3'), { recursive: true, force: true })
    const again = syncWebProfile({ dshHome: root })
    assert.equal(again.skipped, undefined)
    assert.equal(readFileSync(join(web, 'cordis.patch.yml'), 'utf8'), 'patch: desktop\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('status reports the resolved target workspace label and token state', async () => {
  const h = makeHarness({
    worktree: {
      selector: 'folder:target',
      workspaceId: 'folder:target',
      source: 'configured',
      origin: '插件设置「固定目标工作区」',
      label: '固定工作区（插件设置）',
      matchKeys: ['folder:target']
    }
  })
  const service = createMatterV3Service(h.deps)
  try {
    const status = await service.status()
    assert.equal(status.target?.label, '固定工作区（插件设置）')
    assert.equal(status.target?.selector, 'folder:target')
    assert.equal(status.tab, 'none')
    assert.equal(status.token.configured, true)
    assert.equal(status.token.source, 'secret')
    assert.deepEqual(status.warnings, [])
    assert.equal(status.error, null)
  } finally {
    await service.dispose()
  }
})

test('loadPanelSettings reads settings.get, falls back to defaults on failure or absence and logs', async () => {
  const logs: string[] = []
  const makeOrca = (call: (method: string) => Promise<unknown>, hasValue = true): OrcaWorkerApi =>
    ({
      host: {
        has: () => hasValue,
        call: (method: string) => call(method)
      },
      log: (message: string) => logs.push(message)
    }) as unknown as OrcaWorkerApi

  const fromHost = await loadPanelSettings(
    makeOrca(async () => ({
      settings: { worktree: 'folder:from-host', syncProfile: false, tokenFile: '/tmp/token' }
    }))
  )
  assert.equal(fromHost.worktree, 'folder:from-host')
  assert.equal(fromHost.syncProfile, false)
  assert.equal(fromHost.tokenFile, '/tmp/token')
  assert.equal('bot' in fromHost, false)

  const failed = await loadPanelSettings(
    makeOrca(async () => {
      throw new Error('capability_denied: settings:own')
    })
  )
  assert.equal(failed.worktree, '')
  assert.equal(failed.syncProfile, false)
  assert.ok(logs.some((line) => line.includes('读取插件设置失败')))

  const absent = await loadPanelSettings(makeOrca(async () => ({}), false))
  assert.equal(absent.worktree, '')
  assert.equal(absent.syncProfile, false)
  assert.ok(logs.some((line) => line.includes('不提供 settings.get')))
})
