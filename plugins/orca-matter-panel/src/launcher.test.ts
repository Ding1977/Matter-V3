// Launcher service tests: every external effect (DSH Web child process, Orca CLI, workspace
// lookup, profile sync, state file) is faked here.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import activateWorker, {
  DEFAULT_DSH_APP,
  DEFAULT_TARGET_WORKTREE,
  createMatterV3Service,
  deactivate,
  normalizeConfiguredSelector,
  resolveFocusedWorktree,
  resolveTargetWorktree,
  selectorFromWorktreeId,
  type CliResult,
  type DshExitInfo,
  type DshProcessHandle,
  type MatterV3Config,
  type ServiceDeps,
  syncWebProfile,
  type SyncOutcome,
  type WorktreeTarget
} from './worker'

const SECRET = 'SECRET_TOKEN_123'
const TOKEN_URL = `http://127.0.0.1:59088/?token=${SECRET}`
const BASE_URL = 'http://127.0.0.1:59088/'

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
  worktree?: WorktreeTarget
  sync?: boolean
  syncWarning?: string
  spawnError?: Error
  tokenResolved?: boolean
  /** Mimic the real CLI rejecting a scoped switch when the tab belongs to another worktree. */
  rejectScopedSwitch?: boolean
  cliResponder?: (args: string[]) => CliResult
}

interface Harness {
  dir: string
  deps: ServiceDeps
  spawned: FakeDsh[]
  tabs: TabRecord[]
  createArgs: string[][]
  gotoArgs: string[][]
  switchArgs: string[][]
  cliCalls: string[][]
  logs: string[]
  statusBars: unknown[]
  waits: number[]
  alive: Set<number>
  commands: Map<number, string>
  killCalls: [number, string][]
  setCliResponder(responder: (args: string[]) => CliResult): void
  waitForSpawn(): Promise<void>
  cleanup(): void
}

function makeHarness(options: HarnessOptions = {}): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'matter-v3-launcher-'))
  const spawned: FakeDsh[] = []
  const tabs: TabRecord[] = []
  const createArgs: string[][] = []
  const gotoArgs: string[][] = []
  const switchArgs: string[][] = []
  const cliCalls: string[][] = []
  const logs: string[] = []
  const statusBars: unknown[] = []
  const waits: number[] = []
  const alive = new Set<number>()
  const commands = new Map<number, string>()
  const killCalls: [number, string][] = []
  const spawnWaiters: (() => void)[] = []
  let nextPage = 1
  let spawnSeq = 0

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
      const pageId = `page-${nextPage++}`
      tabs.push({ pageId, title: '', url, worktreeId: 'work-id' })
      return { ok: true, data: { browserPageId: pageId } }
    }
    if (args[0] === 'tab' && args[1] === 'switch') {
      if (options.rejectScopedSwitch && args.includes('--worktree')) {
        const pageId = args[args.indexOf('--page') + 1]
        return {
          ok: false,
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
      if (!tab) return { ok: false, error: 'browser_tab_not_found: no such tab' }
      tab.url = url ?? tab.url
      return { ok: true, data: {} }
    }
    return { ok: false, error: `unexpected command: ${args.slice(0, 2).join(' ')}` }
  }
  let responder = options.cliResponder ?? defaultCli

  const deps: ServiceDeps = {
    env: {
      MATTER_PANEL_STATE_DIR: dir,
      MATTER_PANEL_SYNC_PROFILE: options.sync ? '1' : '0'
    },
    home: dir,
    now: () => 1_000 + spawnSeq,
    spawnDsh: (config: MatterV3Config) => {
      if (options.spawnError) throw options.spawnError
      const fake = new FakeDsh(1_000 + spawnSeq, options.tokenResolved)
      spawnSeq += 1
      spawned.push(fake)
      for (const waiter of spawnWaiters.splice(0)) waiter()
      return fake
    },
    runCli: async (args: string[]) => {
      cliCalls.push([...args])
      return responder(args)
    },
    getWorktree: async () => options.worktree ?? { selector: 'path:/work', workspaceId: 'work-id' },
    syncProfile: async (): Promise<SyncOutcome> =>
      options.syncWarning ? { warning: options.syncWarning } : {},
    log: (message: string) => logs.push(message),
    setStatusBar: (status) => statusBars.push(status),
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
    dir,
    deps,
    spawned,
    tabs,
    createArgs,
    gotoArgs,
    switchArgs,
    cliCalls,
    logs,
    statusBars,
    waits,
    alive,
    commands,
    killCalls,
    setCliResponder(next) {
      responder = next
    },
    waitForSpawn() {
      return new Promise<void>((resolve) => {
        spawnWaiters.push(resolve)
      })
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

function assertNoSecrets(label: string, value: unknown): void {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  assert.ok(!text.includes(SECRET), `${label} leaked the token`)
  assert.ok(!text.includes('http'), `${label} leaked a URL`)
}

test('first open starts one DSH Web, opens a tab, and later opens reuse both', async () => {
  const h = makeHarness()
  const service = createMatterV3Service(h.deps)
  try {
    const pending = service.open()
    await h.waitForSpawn()
    assert.equal(h.spawned.length, 1)
    const fake = h.spawned[0]
    fake.emitOutput(`\u001b[32m[info]\u001b[0m booting...\r\ndsh web: ${TOKEN_URL}\r\n`)
    const first = await pending
    assert.equal(first.outcome, 'opened')
    assert.ok(first.message.includes('Matter v3 已在 Orca 内置浏览器中打开'))
    assert.deepEqual(first.status, { dsh: 'running', tab: 'open', detail: null })
    assert.equal(h.spawned.length, 1)
    assert.equal(h.createArgs.length, 1)
    const create = h.createArgs[0]
    assert.equal(create[0], 'tab')
    assert.equal(create[1], 'create')
    assert.equal(create[create.indexOf('--worktree') + 1], 'path:/work')
    assert.equal(create[create.indexOf('--url') + 1], TOKEN_URL)
    assert.ok(create.includes('--split'))
    assert.equal(create[create.indexOf('--split') + 1], 'right')
    assert.ok(create.includes('--focus'))
    assert.equal(h.switchArgs.length, 0)
    assertNoSecrets('first result', first)
    const stateText = readFileSync(join(h.dir, 'dsh-web.json'), 'utf8')
    assertNoSecrets('state file', stateText)
    assert.ok(stateText.includes('"port":59088'))
    assertNoSecrets('logs', h.logs)
    assertNoSecrets('status bar', h.statusBars)

    // Simulate the browser having loaded the app and replaced its URL with the logged-in root.
    h.tabs[0].title = 'Matter v3'
    h.tabs[0].url = BASE_URL

    const second = await service.open()
    assert.equal(second.outcome, 'reused')
    assert.ok(second.message.includes('已复用'))
    assert.equal(h.spawned.length, 1)
    assert.equal(h.createArgs.length, 1)
    assert.equal(h.gotoArgs.length, 0)
    assert.equal(h.switchArgs.length, 1)
    assert.equal(h.switchArgs[0][h.switchArgs[0].indexOf('--page') + 1], 'page-1')
    assert.ok(h.switchArgs[0].includes('--focus'))
    assert.equal(h.switchArgs[0][h.switchArgs[0].indexOf('--worktree') + 1], 'path:/work')
    assertNoSecrets('second result', second)

    const [a, b] = await Promise.all([service.open(), service.open()])
    assert.equal(a.outcome, 'reused')
    assert.equal(b.outcome, 'reused')
    assert.equal(h.spawned.length, 1)
    assert.equal(h.createArgs.length, 1)

    const status = await service.status()
    assert.deepEqual(status, { dsh: 'running', tab: 'open', detail: null })
    assert.deepEqual(h.killCalls, [])
  } finally {
    await service.dispose()
    h.cleanup()
  }
})

test('does not reuse a Matter v3 tab in another worktree and opens one in the target instead', async () => {
  const h = makeHarness({
    worktree: {
      selector: 'folder:fixed',
      workspaceId: 'folder:fixed',
      source: 'configured',
      label: '固定工作区（Matter team）'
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
    assert.ok(result.message.includes('Matter v3 已在 Orca 内置浏览器中打开（固定工作区（Matter team））'))
    assert.ok(result.message.includes('另有 1 个 Matter v3 标签页在其它工作区（未动它）'))
    assert.equal(h.createArgs.length, 1)
    assert.equal(h.createArgs[0][h.createArgs[0].indexOf('--worktree') + 1], 'folder:fixed')
    assert.equal(h.gotoArgs.length, 0)
    assert.equal(h.switchArgs.length, 0)
    // The other-worktree tab is still in the list untouched.
    assert.equal(h.tabs.some((tab) => tab.pageId === 'old-tab'), true)
    assert.ok(result.status.detail?.includes('另有 1 个 Matter v3 标签页在其它工作区'))
    assertNoSecrets('other-worktree result', result)
    assertNoSecrets('other-worktree status bar', h.statusBars)
  } finally {
    await service.dispose()
    h.cleanup()
  }
})

test('reuses a Matter v3 tab only when it belongs to the target worktree', async () => {
  const h = makeHarness({
    worktree: {
      selector: 'folder:fixed',
      workspaceId: 'folder:fixed',
      source: 'configured',
      label: '固定工作区（Matter team）'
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
    assert.ok(result.message.includes('已复用 固定工作区（Matter team） 的 Matter v3 标签页'))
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
    h.cleanup()
  }
})

test('surfaces the Chinese fallback notice when the fixed target cannot be located', async () => {
  const notice =
    '无法定位 linmo 的固定工作区（Home Chat）：未找到 linmo 的 Home Chat 工作区；已回退到当前聚焦工作区打开 Matter v3。可在插件设置「固定目标工作区」或环境变量 MATTER_PANEL_WORKTREE 中配置固定工作区选择器。'
  const h = makeHarness({
    worktree: {
      selector: 'path:/focused',
      workspaceId: 'focused',
      source: 'focused',
      label: '当前聚焦工作区',
      notice
    }
  })
  const service = createMatterV3Service(h.deps)
  try {
    const pending = service.open()
    await h.waitForSpawn()
    h.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'opened')
    assert.ok(result.message.includes('当前聚焦工作区'))
    assert.ok(result.message.includes('已回退到当前聚焦工作区'))
    assert.ok(result.status.detail?.includes('已回退到当前聚焦工作区'))
    assert.ok(result.status.detail?.includes('MATTER_PANEL_WORKTREE'))
    assert.equal(h.createArgs[0][h.createArgs[0].indexOf('--worktree') + 1], 'path:/focused')
    assertNoSecrets('fallback notice result', result)
    assertNoSecrets('fallback notice logs', h.logs)
    assertNoSecrets('fallback notice status bar', h.statusBars)
  } finally {
    await service.dispose()
    h.cleanup()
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
    h.cleanup()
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
    assert.ok(failedStatus.detail?.includes('DSH Web 已退出（退出码 1）'))
    assert.equal(existsSync(join(h.dir, 'dsh-web.json')), false)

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
    assert.equal(h.switchArgs[h.switchArgs.length - 1][h.switchArgs[h.switchArgs.length - 1].indexOf('--page') + 1], 'page-1')
    assertNoSecrets('retry result', retry)
    assertNoSecrets('logs', h.logs)
    assertNoSecrets('status bar', h.statusBars)
    assert.equal(retry.status.dsh, 'running')
    assert.equal(retry.status.tab, 'open')
  } finally {
    await service.dispose()
    h.cleanup()
  }
})

test('fails before starting DSH Web when there is no focused workspace or the CLI cannot list tabs', async () => {
  const noWorktree = makeHarness({
    worktree: { selector: null, error: '当前没有聚焦的 Orca 工作区；请先打开一个工作区再试。' }
  })
  const serviceA = createMatterV3Service(noWorktree.deps)
  try {
    const result = await serviceA.open()
    assert.equal(result.outcome, 'error')
    assert.ok(result.message.includes('当前没有聚焦的 Orca 工作区'))
    assert.equal(noWorktree.spawned.length, 0)
    assert.equal(noWorktree.cliCalls.length, 0)
  } finally {
    await serviceA.dispose()
    noWorktree.cleanup()
  }

  const cliBroken = makeHarness({
    cliResponder: (args) =>
      args[0] === 'tab' && args[1] === 'list'
        ? { ok: false, error: '找不到 Orca CLI' }
        : { ok: true, data: {} }
  })
  const serviceB = createMatterV3Service(cliBroken.deps)
  try {
    const result = await serviceB.open()
    assert.equal(result.outcome, 'error')
    assert.ok(result.message.includes('无法查询 Orca 内置浏览器标签页'))
    assert.ok(result.message.includes('找不到 Orca CLI'))
    assert.equal(cliBroken.spawned.length, 0)
  } finally {
    await serviceB.dispose()
    cliBroken.cleanup()
  }
})

test('startup failures and CLI errors stay redacted and never leak the token URL', async () => {
  const spawnFails = makeHarness({
    spawnError: new Error(`spawn ENOENT near ${TOKEN_URL}`)
  })
  const serviceA = createMatterV3Service(spawnFails.deps)
  try {
    const result = await serviceA.open()
    assert.equal(result.outcome, 'error')
    assert.equal(result.status.dsh, 'error')
    assert.ok(result.message.includes('无法启动 DSH Web'))
    assert.ok(result.message.includes('spawn ENOENT'))
    assert.equal(spawnFails.spawned.length, 0)
    assertNoSecrets('spawn failure', result)
  } finally {
    await serviceA.dispose()
    spawnFails.cleanup()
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
    assert.equal(result.status.dsh, 'error')
    assert.ok(result.message.includes('DSH Web 启动失败（退出码 1）'))
    assert.ok(result.message.includes('failed to bind port'))
    assertNoSecrets('early exit result', result)
    assertNoSecrets('early exit logs', earlyExit.logs)
    assertNoSecrets('early exit status bar', earlyExit.statusBars)
  } finally {
    await serviceC.dispose()
    earlyExit.cleanup()
  }

  const createFails = makeHarness()
  createFails.setCliResponder((args) => {
    if (args[0] === 'tab' && args[1] === 'list') return { ok: true, data: { tabs: [] } }
    if (args[0] === 'tab' && args[1] === 'create') {
      return { ok: false, error: `selector_not_found: bad ${TOKEN_URL}` }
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
    assert.ok(result.message.includes('无法在 Orca 内置浏览器中打开标签页'))
    assertNoSecrets('create failure result', result)
    assertNoSecrets('create failure logs', createFails.logs)
    assertNoSecrets('create failure status bar', createFails.statusBars)
    // DSH Web is still running after only the tab creation failed, so a retry reuses it.
    assert.equal(result.status.dsh, 'running')
    assert.equal(createFails.spawned.length, 1)
  } finally {
    await serviceD.dispose()
    createFails.cleanup()
  }
})

test('profile sync warnings surface in status and successful results', async () => {
  const h = makeHarness({ sync: true, syncWarning: '配置同步失败，已使用现有 Web 配置：missing package.json' })
  const service = createMatterV3Service(h.deps)
  try {
    const pending = service.open()
    await h.waitForSpawn()
    h.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'opened')
    assert.ok(result.status.detail?.includes('配置同步失败'))
    const status = await service.status()
    assert.ok(status.detail?.includes('配置同步失败'))
  } finally {
    await service.dispose()
    h.cleanup()
  }
})

test('a leftover state file from a hard worker restart is cleaned up only when it is our DSH Web', async () => {
  const h = makeHarness()
  writeFileSync(
    join(h.dir, 'dsh-web.json'),
    JSON.stringify({ pid: 4242, port: 5555, startedAt: 1 }),
    { mode: 0o600 }
  )
  h.alive.add(4242)
  h.commands.set(4242, '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness /x/dsh/lib/bin.js web --no-open --port 0')
  const service = createMatterV3Service(h.deps)
  try {
    const pending = service.open()
    await h.waitForSpawn()
    assert.deepEqual(h.killCalls, [[4242, 'SIGTERM']])
    assert.ok(h.waits.includes(300))
    h.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'opened')
    const state = JSON.parse(readFileSync(join(h.dir, 'dsh-web.json'), 'utf8')) as { pid: number; port: number }
    assert.equal(state.pid, 1000)
    assert.equal(state.port, 59088)
    assertNoSecrets('state after orphan cleanup', JSON.stringify(state))
  } finally {
    await service.dispose()
    h.cleanup()
  }

  const other = makeHarness()
  writeFileSync(
    join(other.dir, 'dsh-web.json'),
    JSON.stringify({ pid: 4343, port: 6000, startedAt: 1 }),
    { mode: 0o600 }
  )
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
    other.cleanup()
  }
})

test('status works before any open and reports open tabs without spawning DSH Web', async () => {
  const h = makeHarness()
  h.tabs.push({ pageId: 'existing', title: 'Matter v3', url: 'http://127.0.0.1:57000/', worktreeId: 'work-id' })
  const service = createMatterV3Service(h.deps)
  try {
    const status = await service.status()
    assert.deepEqual(status, { dsh: 'stopped', tab: 'open', detail: null })
    assert.equal(h.spawned.length, 0)
    assert.equal(h.cliCalls.length, 1)
    h.setCliResponder(() => ({ ok: false, error: 'boom' }))
    const unknown = await service.status()
    assert.deepEqual(unknown, { dsh: 'stopped', tab: 'unknown', detail: null })
  } finally {
    await service.dispose()
    h.cleanup()
  }
})

test('reports a warning when DSH Web could not get a Matter token', async () => {
  const h = makeHarness({ tokenResolved: false })
  const service = createMatterV3Service(h.deps)
  try {
    const pending = service.open()
    await h.waitForSpawn()
    h.spawned[0].emitOutput(TOKEN_URL)
    const result = await pending
    assert.equal(result.outcome, 'opened')
    assert.equal(result.status.dsh, 'running')
    assert.equal(result.status.tab, 'open')
    assert.ok(result.status.detail?.includes('未取得 MATTER_TOKEN'))
    assertNoSecrets('missing token result', result)
    assertNoSecrets('missing token logs', h.logs)
    assertNoSecrets('missing token status bar', h.statusBars)
    const status = await service.status()
    assert.ok(status.detail?.includes('未取得 MATTER_TOKEN'))
  } finally {
    await service.dispose()
    h.cleanup()
  }
})

test('dispose stops DSH Web, removes the state file and refuses further opens', async () => {
  const h = makeHarness()
  const service = createMatterV3Service(h.deps)
  const pending = service.open()
  await h.waitForSpawn()
  const fake = h.spawned[0]
  fake.emitOutput(TOKEN_URL)
  const opened = await pending
  assert.equal(opened.outcome, 'opened')
  assert.equal(existsSync(join(h.dir, 'dsh-web.json')), true)

  await service.dispose()
  assert.ok(fake.killSignals.includes('SIGTERM'))
  assert.equal(existsSync(join(h.dir, 'dsh-web.json')), false)
  const after = await service.open()
  assert.equal(after.outcome, 'error')
  assert.ok(after.message.includes('正在停止'))
  assert.equal(h.spawned.length, 1)
  assert.equal(h.createArgs.length, 1)
  h.cleanup()
})

test('activate registers both panel requests and the Matter v3 command', async () => {
  const handlers = new Map<string, unknown>()
  const commands = new Map<string, unknown>()
  const fakeOrca = {
    panels: {
      handle(name: string, handler: unknown) {
        handlers.set(name, handler)
        return { dispose() {} }
      }
    },
    commands: {
      register(id: string, handler: unknown) {
        commands.set(id, handler)
        return { dispose() {} }
      }
    },
    host: { call: async () => ({}) },
    log: () => {}
  } as unknown as OrcaWorkerApi
  await activateWorker(fakeOrca)
  assert.equal(handlers.has('matter.status'), true)
  assert.equal(handlers.has('matter.open'), true)
  assert.equal(commands.has('matter.open'), true)
  await deactivate()
})

test('resolveFocusedWorktree maps focused workspace ids to Orca CLI selectors', async () => {
  const makeOrca = (
    readContext: unknown,
    list: unknown | (() => unknown)
  ): OrcaWorkerApi =>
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

  const worktreeTarget = await resolveFocusedWorktree(
    makeOrca(
      { workspaceId: 'repo-1::/tmp/work' },
      {
        workspaces: [
          {
            id: 'repo-1::/tmp/work',
            kind: 'worktree',
            name: 'work',
            path: '/tmp/work',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }
    )
  )
  assert.deepEqual(worktreeTarget, { selector: 'id:repo-1::/tmp/work', workspaceId: 'repo-1::/tmp/work' })

  const folderTarget = await resolveFocusedWorktree(
    makeOrca(
      { workspaceId: 'folder:abc' },
      {
        workspaces: [
          { id: 'folder:abc', kind: 'folder', name: 'folder', path: '/tmp/folder', branch: null, hostId: 'local' }
        ],
        truncated: false
      }
    )
  )
  assert.deepEqual(folderTarget, { selector: 'folder:abc', workspaceId: 'folder:abc' })

  const noFocus = await resolveFocusedWorktree(makeOrca(null, { workspaces: [], truncated: false }))
  assert.equal(noFocus.selector, null)
  assert.ok(noFocus.error?.includes('当前没有聚焦的 Orca 工作区'))

  const remote = await resolveFocusedWorktree(
    makeOrca(
      { workspaceId: 'repo-1::/remote/work' },
      {
        workspaces: [
          {
            id: 'repo-1::/remote/work',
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
  assert.ok(remote.error?.includes('暂只支持在本机工作区'))

  // workspace.list failing falls back to the id's own shape.
  const fallback = await resolveFocusedWorktree(
    makeOrca(
      { workspaceId: 'repo-2::/tmp/other' },
      () => {
        throw new Error('list unavailable')
      }
    )
  )
  assert.equal(fallback.selector, 'id:repo-2::/tmp/other')
  const fallbackFolder = await resolveFocusedWorktree(
    makeOrca(
      { workspaceId: 'folder:xyz' },
      () => {
        throw new Error('list unavailable')
      }
    )
  )
  assert.equal(fallbackFolder.selector, 'folder:xyz')
})

test('selector helpers map Orca worktree ids and configured selectors', () => {
  assert.equal(selectorFromWorktreeId('folder:b80a143d-8774-4512-8d2b-0dd2bba65ccb'), 'folder:b80a143d-8774-4512-8d2b-0dd2bba65ccb')
  assert.equal(selectorFromWorktreeId('id:repo::/tmp/work'), 'id:repo::/tmp/work')
  assert.equal(selectorFromWorktreeId('repo::/tmp/work'), 'id:repo::/tmp/work')
  assert.equal(selectorFromWorktreeId('/tmp/folder'), 'path:/tmp/folder')
  assert.equal(selectorFromWorktreeId('bare-id'), null)
  assert.equal(normalizeConfiguredSelector('folder:abc'), 'folder:abc')
  assert.equal(normalizeConfiguredSelector('/Users/dylan/.orca/bots/linmo'), 'path:/Users/dylan/.orca/bots/linmo')
  assert.equal(normalizeConfiguredSelector('not-a-selector'), null)
})

test('resolveTargetWorktree prefers MATTER_PANEL_WORKTREE, then discovers the bot Home Chat, then falls back to focus', async () => {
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
  const focusedOrca = makeOrca(
    { workspaceId: 'folder:focused' },
    {
      workspaces: [
        { id: 'folder:focused', kind: 'folder', name: 'focused', path: '/tmp/focused', branch: null, hostId: 'local' }
      ],
      truncated: false
    }
  )

  const configuredCalls: string[][] = []
  const configured = await resolveTargetWorktree(focusedOrca, {
    env: { MATTER_PANEL_WORKTREE: 'folder:fixed' },
    runCli: async (args) => {
      configuredCalls.push(args)
      return { ok: true, data: {} }
    }
  })
  assert.equal(configured.selector, 'folder:fixed')
  assert.equal(configured.source, 'configured')
  assert.equal(configuredCalls.length, 0)
  const configuredPath = await resolveTargetWorktree(focusedOrca, {
    env: { MATTER_PANEL_WORKTREE: '/Users/dylan/.orca/bots/linmo' },
    runCli: async () => ({ ok: true, data: {} })
  })
  assert.equal(configuredPath.selector, 'path:/Users/dylan/.orca/bots/linmo')

  const discoveredCalls: string[][] = []
  const discovered = await resolveTargetWorktree(focusedOrca, {
    env: {},
    settings: { worktree: '' },
    runCli: async (args) => {
      discoveredCalls.push(args)
      if (args[0] === 'bot' && args[1] === 'chats') {
        return {
          ok: true,
          data: {
            bot: 'linmo',
            chats: [
              { id: 'other-chat', home: false, closed: false },
              { id: 'home-chat', home: true, homeOf: 'owner', closed: false }
            ]
          }
        }
      }
      if (args[0] === 'agent' && args[1] === 'list') {
        return {
          ok: true,
          data: {
            agents: [
              { orcaSessionId: 'other-chat', worktreeId: 'folder:other' },
              { orcaSessionId: 'home-chat', worktreeId: 'folder:folder-b80a' }
            ]
          }
        }
      }
      return { ok: false, error: `unexpected ${args.slice(0, 2).join(' ')}` }
    }
  })
  assert.equal(discovered.selector, 'folder:folder-b80a')
  assert.equal(discovered.workspaceId, 'folder:folder-b80a')
  assert.equal(discovered.source, 'bot-home')
  assert.ok(discovered.label?.includes('linmo 工作区'))
  assert.ok(discovered.label?.includes('Home Chat'))
  assert.deepEqual(discoveredCalls, [
    ['bot', 'chats', '--bot', 'linmo', '--json'],
    ['agent', 'list', '--json']
  ])

  const botCalls: string[][] = []
  const vela = await resolveTargetWorktree(focusedOrca, {
    env: { MATTER_PANEL_BOT: 'vela' },
    settings: { worktree: '' },
    runCli: async (args) => {
      botCalls.push(args)
      if (args[0] === 'bot') {
        return { ok: true, data: { chats: [{ id: 'vela-home', home: true, closed: false }] } }
      }
      return {
        ok: true,
        data: { agents: [{ orcaSessionId: 'vela-home', worktreeId: 'repo-1::/tmp/vela' }] }
      }
    }
  })
  assert.equal(vela.selector, 'id:repo-1::/tmp/vela')
  assert.equal(vela.workspaceId, 'repo-1::/tmp/vela')
  assert.equal(vela.source, 'bot-home')
  assert.ok(vela.label?.startsWith('vela 工作区'))
  assert.deepEqual(botCalls[0], ['bot', 'chats', '--bot', 'vela', '--json'])

  const noHomeCalls: string[][] = []
  const fallback = await resolveTargetWorktree(focusedOrca, {
    env: {},
    settings: { worktree: '' },
    runCli: async (args) => {
      noHomeCalls.push(args)
      if (args[0] === 'bot') return { ok: true, data: { chats: [] } }
      return { ok: true, data: { agents: [] } }
    }
  })
  assert.equal(fallback.selector, 'folder:focused')
  assert.equal(fallback.source, 'focused')
  assert.equal(fallback.label, '当前聚焦工作区')
  assert.ok(fallback.notice?.includes('无法定位 linmo 的固定工作区'))
  assert.ok(fallback.notice?.includes('已回退到当前聚焦工作区'))
  assert.ok(fallback.notice?.includes('MATTER_PANEL_WORKTREE'))
  assert.ok(noHomeCalls.some((args) => args.includes('--all')))

  const invalid = await resolveTargetWorktree(focusedOrca, {
    env: { MATTER_PANEL_WORKTREE: 'bogus-selector' },
    settings: { worktree: '' },
    runCli: async () => {
      throw new Error('CLI should not be called for an invalid configured selector')
    }
  })
  assert.equal(invalid.selector, 'folder:focused')
  assert.equal(invalid.source, 'focused')
  assert.ok(invalid.notice?.includes('不是有效的 Orca 工作区选择器'))

  const none = await resolveTargetWorktree(makeOrca(null, { workspaces: [], truncated: false }), {
    env: {},
    settings: { worktree: '' },
    runCli: async (args) => {
      if (args[0] === 'bot') return { ok: true, data: { chats: [] } }
      return { ok: true, data: { agents: [] } }
    }
  })
  assert.equal(none.selector, null)
  assert.ok(none.error?.includes('当前没有聚焦的 Orca 工作区'))
  assert.ok(none.notice?.includes('无法定位 linmo 的固定工作区'))

  const redacted = await resolveTargetWorktree(focusedOrca, {
    env: {},
    settings: { worktree: '' },
    runCli: async () => ({ ok: false, error: `failed ${TOKEN_URL}` })
  })
  assert.ok(redacted.notice?.includes('已回退到当前聚焦工作区'))
  assert.ok(!redacted.notice?.includes(SECRET))
  assert.ok(!redacted.notice?.includes('http'))
})


test('resolveTargetWorktree uses the fixed settings.worktree by default and lets env override it', async () => {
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
  const focusedOrca = makeOrca(
    { workspaceId: 'folder:focused' },
    {
      workspaces: [
        { id: 'folder:focused', kind: 'folder', name: 'focused', path: '/tmp/focused', branch: null, hostId: 'local' }
      ],
      truncated: false
    }
  )
  const noCli = async (): Promise<CliResult> => {
    throw new Error('CLI should not be called when a configured worktree is set')
  }

  // Defaults from settings.get when no env override exists.
  const defaulted = await resolveTargetWorktree(focusedOrca, { env: {}, runCli: noCli })
  assert.equal(defaulted.selector, DEFAULT_TARGET_WORKTREE)
  assert.equal(defaulted.source, 'configured')
  assert.equal(defaulted.label, '固定工作区（Matter team）')

  // An explicit settings.worktree wins over the default.
  const fromSettings = await resolveTargetWorktree(focusedOrca, {
    env: {},
    settings: { worktree: 'folder:from-settings' },
    runCli: noCli
  })
  assert.equal(fromSettings.selector, 'folder:from-settings')
  assert.equal(fromSettings.label, '固定工作区（插件设置）')

  // An env override still beats settings.
  const fromEnv = await resolveTargetWorktree(focusedOrca, {
    env: { MATTER_PANEL_WORKTREE: 'folder:from-env' },
    settings: { worktree: 'folder:from-settings' },
    runCli: noCli
  })
  assert.equal(fromEnv.selector, 'folder:from-env')
  assert.equal(fromEnv.label, '固定工作区（MATTER_PANEL_WORKTREE 指定）')

  // settings.worktree empty falls back to the legacy bot Home Chat discovery.
  const discovered = await resolveTargetWorktree(focusedOrca, {
    env: {},
    settings: { worktree: '', bot: 'vela' },
    runCli: async (args) => {
      if (args[0] === 'bot') return { ok: true, data: { chats: [{ id: 'vela-home', home: true, closed: false }] } }
      return {
        ok: true,
        data: { agents: [{ orcaSessionId: 'vela-home', worktreeId: 'folder:vela-home' }] }
      }
    }
  })
  assert.equal(discovered.selector, 'folder:vela-home')
  assert.equal(discovered.source, 'bot-home')
  assert.ok(discovered.label?.startsWith('vela 工作区'))
})

test('parsePanelSettings keeps only known fields with the declared types', async () => {
  const { parsePanelSettings } = await import('./worker')
  assert.deepEqual(
    parsePanelSettings({
      worktree: '  folder:a  ',
      bot: 'vela',
      dshApp: '/x',
      dshBin: '/y',
      dshHome: '/z',
      syncProfile: false,
      unknown: 'ignored'
    }),
    { worktree: 'folder:a', bot: 'vela', dshApp: '/x', dshBin: '/y', dshHome: '/z', syncProfile: false }
  )
  assert.deepEqual(parsePanelSettings({ worktree: 3, syncProfile: 'no' }), {})
  assert.deepEqual(parsePanelSettings(null), {})
})

test('resolveConfig takes settings for unset fields but env wins over settings', async () => {
  const { resolveConfig } = await import('./worker')
  const home = '/tmp/home-test'
  const defaults = resolveConfig({}, home)
  assert.equal(defaults.dshApp, DEFAULT_DSH_APP)
  assert.equal(defaults.syncProfile, true)

  const fromSettings = resolveConfig(
    {},
    home,
    {
      dshApp: '/Applications/From Settings.app/Contents/MacOS/DeepSeek Harness',
      dshBin: '/tmp/settings-bin.js',
      dshHome: '~/settings-dsh',
      syncProfile: false
    }
  )
  assert.equal(fromSettings.dshApp, '/Applications/From Settings.app/Contents/MacOS/DeepSeek Harness')
  assert.equal(fromSettings.dshBin, '/tmp/settings-bin.js')
  assert.equal(fromSettings.dshHome, '/tmp/home-test/settings-dsh')
  assert.equal(fromSettings.syncProfile, false)

  const envWins = resolveConfig(
    {
      MATTER_PANEL_DSH_APP: '/Applications/Env.app/Contents/MacOS/DeepSeek Harness',
      MATTER_PANEL_DSH_BIN: '/tmp/env-bin.js',
      MATTER_PANEL_DSH_HOME: '/tmp/env-dsh',
      MATTER_PANEL_SYNC_PROFILE: 'yes'
    },
    home,
    { dshApp: '/x', dshBin: '/y', dshHome: '/z', syncProfile: false }
  )
  assert.equal(envWins.dshApp, '/Applications/Env.app/Contents/MacOS/DeepSeek Harness')
  assert.equal(envWins.dshBin, '/tmp/env-bin.js')
  assert.equal(envWins.dshHome, '/tmp/env-dsh')
  assert.equal(envWins.syncProfile, true)
})

test('syncWebProfile skips writing when the web profile keeps a .bak-matter-v3 placeholder', async () => {
  const { mkdirSync, rmSync, existsSync } = await import('node:fs')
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


test('status reports the resolved target workspace label', async () => {
  const h = makeHarness({
    worktree: {
      selector: 'folder:c7a869ef-7d44-4371-84f0-c95966918fce',
      workspaceId: 'folder:c7a869ef-7d44-4371-84f0-c95966918fce',
      source: 'configured',
      label: '固定工作区（Matter team）'
    }
  })
  const service = createMatterV3Service(h.deps)
  try {
    const status = await service.status()
    assert.deepEqual(status.target, {
      label: '固定工作区（Matter team）',
      selector: 'folder:c7a869ef-7d44-4371-84f0-c95966918fce'
    })
    assert.equal(status.tab, 'none')
  } finally {
    await service.dispose()
    h.cleanup()
  }
})


test('loadPanelSettings reads settings.get, falls back to defaults on failure or absence and logs', async () => {
  const { loadPanelSettings } = await import('./worker')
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
    makeOrca(async () => ({ settings: { worktree: 'folder:from-host', syncProfile: false } }))
  )
  assert.equal(fromHost.worktree, 'folder:from-host')
  assert.equal(fromHost.syncProfile, false)
  assert.equal(fromHost.bot, 'linmo')

  const failed = await loadPanelSettings(
    makeOrca(async () => {
      throw new Error('capability_denied: settings:own')
    })
  )
  assert.equal(failed.worktree, DEFAULT_TARGET_WORKTREE)
  assert.equal(failed.syncProfile, true)
  assert.ok(logs.some((line) => line.includes('读取插件设置失败')))

  const absent = await loadPanelSettings(makeOrca(async () => ({}), false))
  assert.equal(absent.worktree, DEFAULT_TARGET_WORKTREE)
  assert.ok(logs.some((line) => line.includes('不提供 settings.get')))
})
