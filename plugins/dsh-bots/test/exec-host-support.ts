/**
 * Test doubles for the DSH execution-host services used by S8b tests.
 *
 * The fake registry executes defined remote functions against a temporary
 * local directory, exercising the real `dsh-fs-exec-host` `ExecHostFiles` and
 * exec-host integration code without spawning ssh or touching real hosts.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ExecHostCapabilities, ExecHostContext, ExecHostRegistry } from '@deepseek-ai/dsh-exec-host'
import type { AllowedHostLike, ExecHostPolicyLike } from '../src/host/exec-host.ts'
import { provide } from './support.ts'

export interface FakeHostSpec {
  readonly alias: string
  readonly home: string
  readonly cwd?: string
  readonly displayName?: string
}

interface FakeHostState {
  readonly alias: string
  readonly handle: string
  readonly displayName: string
  readonly home: string
  readonly cwd: string
  platform: string
  failOpen?: string
}

export interface FakeExecHosts {
  readonly registry: ExecHostRegistry
  readonly hosts: Map<string, FakeHostState>
  readonly calls: {
    readonly handles: string[]
    readonly capabilities: string[]
    readonly define: number
  }
  setFailOpen(handle: string, code?: string): void
  removeHost(handle: string): void
  addHost(spec: FakeHostSpec): void
  handleOf(alias: string): string
}

function remoteError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}

function mapThrown(error: unknown): unknown {
  if (typeof error === 'object' && error !== null && typeof (error as { readonly code?: unknown }).code === 'string') {
    const code = (error as { readonly code: string }).code
    const message = error instanceof Error ? error.message : 'fake remote failure'
    return Object.assign(new Error(message), { code: 'EXEC_HOST_RUN_FAILED', remote: { name: 'Error', message, code } })
  }
  return error
}

function fakeExec(argv: readonly string[], options: { readonly cwd?: string; readonly input?: string } | undefined, host: FakeHostState): Promise<{
  readonly exitCode: number | null
  readonly signal: string | null
  readonly stdout: string
  readonly stderr: string
  readonly stdoutTruncated: boolean
  readonly stderrTruncated: boolean
}> {
  return new Promise((resolve, reject) => {
    const child = execFile(argv[0] ?? '', argv.slice(1), {
      cwd: options?.cwd ?? host.cwd,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      env: process.env,
    }, (error, stdout, stderr) => {
      if (error !== null) {
        const code = (error as NodeJS.ErrnoException).code
        if (typeof code === 'string') {
          reject(error)
          return
        }
        resolve({
          exitCode: typeof code === 'number' ? code : null,
          signal: null,
          stdout: String(stdout),
          stderr: String(stderr),
          stdoutTruncated: false,
          stderrTruncated: false,
        })
        return
      }
      resolve({
        exitCode: 0,
        signal: null,
        stdout: String(stdout),
        stderr: String(stderr),
        stdoutTruncated: false,
        stderrTruncated: false,
      })
    })
    if (options?.input !== undefined) {
      child.stdin?.end(options.input)
    }
  })
}

/**
 * Create and provide a fake `execHosts` registry with one host per spec.
 * @param ctx - plugin context to provide `execHosts` on.
 * @param specs - hosts to register (`handle = ssh-<alias>`).
 * @returns handle to inspect calls and adjust host state.
 */
export function provideFakeExecHosts(ctx: Context, specs: readonly FakeHostSpec[]): FakeExecHosts {
  const hosts = new Map<string, FakeHostState>()
  const calls = { handles: [] as string[], capabilities: [] as string[], define: 0 }
  const addHost = (spec: FakeHostSpec): void => {
    const handle = `ssh-${spec.alias}`
    hosts.set(handle, {
      alias: spec.alias,
      handle,
      displayName: spec.displayName ?? spec.alias,
      home: spec.home,
      cwd: spec.cwd ?? spec.home,
      platform: process.platform,
    })
  }
  for (const spec of specs) addHost(spec)
  const registry = {
    limits: { maxMessageBytes: 1_048_576 },
    handle(value: string) {
      return value as never
    },
    list() {
      return [...hosts.values()].map(host => ({ handle: host.handle as never, displayName: host.displayName }))
    },
    get(handle: string) {
      calls.handles.push(handle)
      const host = hosts.get(handle)
      if (host === undefined) throw remoteError('EXEC_HOST_UNREACHABLE', `unknown fake host ${handle}`)
      return { handle: host.handle as never, displayName: host.displayName }
    },
    async capabilities(handle: string, options: { readonly signal?: AbortSignal } = {}): Promise<ExecHostCapabilities> {
      calls.capabilities.push(handle)
      if (options.signal?.aborted === true) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      const host = hosts.get(handle)
      if (host === undefined) throw remoteError('EXEC_HOST_UNREACHABLE', `unknown fake host ${handle}`)
      if (host.failOpen !== undefined) throw remoteError(host.failOpen, `fake host ${handle} open failed`)
      return {
        platform: host.platform,
        cwd: host.cwd,
        home: host.home,
        sandbox: { runners: [], enforcement: 'none' },
      }
    },
    define(fn: (args: unknown, host: ExecHostContext) => unknown, options: { readonly result?: { parse(value: unknown): unknown } } = {}) {
      calls.define += 1
      return async (handle: string, args: unknown, callOptions: { readonly signal?: AbortSignal } = {}) => {
        calls.handles.push(handle)
        const host = hosts.get(handle)
        if (host === undefined) throw remoteError('EXEC_HOST_UNREACHABLE', `unknown fake host ${handle}`)
        if (host.failOpen !== undefined) throw remoteError(host.failOpen, `fake host ${handle} open failed`)
        const env = {
          fs,
          path,
          cwd: host.cwd,
          platform: host.platform,
          signal: callOptions.signal ?? new AbortController().signal,
          limits: { maxMessageBytes: 1_048_576 },
          sandbox: {
            mode: 'danger-full-access',
            enforcement: 'none',
            workspaceRoot: host.home,
            additionalWritableRoots: [],
            canWrite: async () => true,
          },
          exec: async (argv: readonly string[], execOptions?: { readonly cwd?: string; readonly input?: string }) =>
            await fakeExec(argv, execOptions, host),
          origin: {},
        } as unknown as ExecHostContext
        try {
          const result = await fn(args, env)
          return options.result === undefined ? result : options.result.parse(result)
        } catch (error) {
          throw mapThrown(error)
        }
      }
    },
    register() {
      return () => {}
    },
    copy() {
      throw remoteError('EXEC_HOST_UNREACHABLE', 'fake copy unsupported')
    },
  } as unknown as ExecHostRegistry
  provide(ctx, 'execHosts', registry)
  return {
    registry,
    hosts,
    calls,
    setFailOpen(handle, code) {
      const host = hosts.get(handle)
      if (host === undefined) throw new Error(`unknown fake host ${handle}`)
      if (code === undefined) delete host.failOpen
      else host.failOpen = code
    },
    removeHost(handle) {
      hosts.delete(handle)
    },
    addHost,
    handleOf(alias) {
      return `ssh-${alias}`
    },
  }
}

export interface FakeExecHostPolicyState {
  readonly allowed: WeakMap<object, readonly AllowedHostLike[]>
  readonly current: WeakMap<object, AllowedHostLike>
  readonly setAllowedCalls: Array<{ readonly session: unknown; readonly hosts: readonly AllowedHostLike[] }>
  readonly setCurrentCalls: Array<{ readonly agent: unknown; readonly host: AllowedHostLike }>
  currentOf(session: object): AllowedHostLike | undefined
}

/** Provide an in-memory `execHostPolicy` service recording placements. */
export function provideFakeExecHostPolicy(ctx: Context): FakeExecHostPolicyState {
  const allowed = new WeakMap<object, readonly AllowedHostLike[]>()
  const current = new WeakMap<object, AllowedHostLike>()
  const setAllowedCalls: FakeExecHostPolicyState['setAllowedCalls'] = []
  const setCurrentCalls: FakeExecHostPolicyState['setCurrentCalls'] = []
  const service: ExecHostPolicyLike = {
    localAlias: 'local',
    allowedHosts(session) {
      return typeof session === 'object' && session !== null ? allowed.get(session) ?? [{ kind: 'local' }] : [{ kind: 'local' }]
    },
    currentHost(session) {
      if (typeof session === 'object' && session !== null) {
        return current.get(session) ?? { kind: 'local' }
      }
      return { kind: 'local' }
    },
    setAllowedHosts(session, hosts) {
      if (typeof session === 'object' && session !== null) allowed.set(session, hosts)
      setAllowedCalls.push({ session, hosts })
    },
    async setCurrentHost(agent, host) {
      const session = (agent as { readonly session?: unknown } | null)?.session
      if (typeof session !== 'object' || session === null) throw new Error('agent has no session')
      const list = allowed.get(session) ?? []
      if (!list.some(entry => entry.kind === host.kind && (entry.kind === 'local' || (host.kind === 'exec-host' && entry.id === host.id && entry.cwd === host.cwd)))) {
        throw new Error('host is not allowed for this session')
      }
      current.set(session, host)
      setCurrentCalls.push({ agent, host })
    },
  }
  provide(ctx, 'execHostPolicy', service)
  return {
    allowed,
    current,
    setAllowedCalls,
    setCurrentCalls,
    currentOf(session) {
      return current.get(session)
    },
  }
}

export interface FakeExecHostOptionState {
  readonly created: Array<{ readonly handle: string; readonly cwd: string; readonly path: string }>
  readonly store: string
  readonly placeholders: string[]
}

/** Provide an `execHostOption` service creating local placeholders for existing remote directories. */
export function provideFakeExecHostOption(ctx: Context, execHosts: FakeExecHosts, store: string): FakeExecHostOptionState {
  const created: FakeExecHostOptionState['created'] = []
  const placeholders: string[] = []
  provide(ctx, 'execHostOption', {
    async createWorkspace(handle: string, cwd: string, signal?: AbortSignal) {
      if (signal?.aborted === true) throw signal.reason ?? new Error('aborted')
      if (!execHosts.hosts.has(handle)) {
        throw remoteError('execHostOption/unknown-host', `unknown host ${JSON.stringify(handle)}`)
      }
      let isDirectory = false
      try {
        isDirectory = (await fs.stat(cwd)).isDirectory()
      } catch {
        isDirectory = false
      }
      if (!isDirectory) {
        throw remoteError('execHostOption/not-a-directory', `${JSON.stringify(cwd)} is not a directory on host ${JSON.stringify(handle)}`)
      }
      const id = createHash('sha256').update(JSON.stringify([handle, cwd])).digest('hex').slice(0, 16)
      const title = path.basename(cwd) === '' ? handle : path.basename(cwd)
      const placeholder = path.join(store, id, title)
      await fs.mkdir(placeholder, { recursive: true })
      await fs.mkdir(store, { recursive: true })
      await fs.writeFile(path.join(store, `${id}.json`), `${JSON.stringify({ host: handle, cwd, directory: title })}\n`, { mode: 0o600 })
      created.push({ handle, cwd, path: placeholder })
      placeholders.push(placeholder)
      return { path: placeholder }
    },
  })
  return { created, store, placeholders }
}
