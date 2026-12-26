import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import {
  ExternalCliAdapter,
  FORBIDDEN_CLI_FLAGS,
  MINIMAL_ENV_KEYS,
  allowsAutoApprove,
  buildCliArgv,
  buildMinimalCliEnv,
  classifyCliFailure,
  parseCliOutput,
  resolveExecutable,
  safeClaudePermissionMode,
} from '../src/host/worker-cli.ts'
import type { WorkerSpec } from '../src/host/worker-types.ts'
import { provide } from './support.ts'

const baseSpec: WorkerSpec = {
  activityId: 'act_1',
  goal: 'Fix the bug',
  instructions: 'Be careful',
  acceptance: 'Tests pass',
}

const safeSnapshot = { preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' }
const wideSnapshot = { preset: 'danger-full-access', sandbox: 'danger-full-access', approval: 'never' }

function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bots-cli-'))
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }))
}

function writeScript(dir: string, name: string, body: string): string {
  const path = join(dir, name)
  writeFileSync(path, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 })
  chmodSync(path, 0o755)
  return path
}

function makeConfig(dir: string, commands: Record<string, string>, workers: Partial<BotsConfig['workers']> = {}): BotsConfig {
  return Config({
    botsRoot: join(dir, 'bots'),
    workers: { commands, ...workers },
  } as BotsConfig) as BotsConfig
}

const startCtx = (worktree: string, signal = new AbortController().signal, snapshot = safeSnapshot) => ({
  workerRunId: 'wr_1',
  botId: 'bot_1',
  signal,
  worktree,
  permissionSnapshot: snapshot,
})

test('buildCliArgv keeps argv shell-free and never emits implicit permission bypass flags', () => {
  const weirdGoal = 'Fix "; rm -rf / $(whoami) `id` now'
  const spec: WorkerSpec = { ...baseSpec, goal: weirdGoal, model: { provider: 'p', model: 'm', reasoningEffort: 'high' } }
  const opencode = buildCliArgv('opencode2', '/bin/opencode2', spec, 'PROMPT', safeSnapshot)
  assert.equal(opencode[0], '/bin/opencode2')
  assert.equal(opencode[1], 'run')
  assert.ok(opencode.includes('--format') && opencode.includes('json'))
  assert.ok(opencode.includes('--model'))
  assert.ok(opencode.includes('p/m#high'))
  assert.equal(opencode.includes('--auto'), false)
  assert.equal(opencode[opencode.length - 1], 'PROMPT')
  assert.equal(opencode.some(arg => arg.includes('; rm')), false)
  assert.equal(allowsAutoApprove(safeSnapshot), false)
  assert.equal(allowsAutoApprove(wideSnapshot), true)
  assert.equal(buildCliArgv('opencode2', 'oc', spec, 'P', wideSnapshot).includes('--auto'), true)
  const continued = buildCliArgv('opencode2', 'oc', spec, 'P', safeSnapshot, 'sess_1')
  assert.ok(continued.includes('--session') && continued.includes('sess_1'))

  // Claude permission mapping clamps bypassPermissions to dontAsk.
  const bypassSpec: WorkerSpec = { ...baseSpec, permissionMode: 'bypassPermissions' }
  assert.equal(safeClaudePermissionMode(bypassSpec.permissionMode, wideSnapshot), 'dontAsk')
  assert.equal(safeClaudePermissionMode('plan', safeSnapshot), 'plan')
  assert.equal(safeClaudePermissionMode('acceptEdits', safeSnapshot), 'acceptEdits')
  assert.equal(safeClaudePermissionMode('acceptEdits', { preset: 'read-only', sandbox: 'read-only', approval: 'ask' }), 'dontAsk')
  const claude = buildCliArgv('claude-acp', '/bin/claude', bypassSpec, 'P', wideSnapshot)
  const modeIndex = claude.indexOf('--permission-mode')
  assert.equal(claude[modeIndex + 1], 'dontAsk')
  assert.equal(claude.some(arg => /bypass/i.test(arg)), false)
  assert.ok(claude.includes('-p'))
  assert.ok(claude.includes('--output-format') && claude.includes('json'))
  for (const forbidden of FORBIDDEN_CLI_FLAGS) {
    assert.equal(claude.includes(forbidden), false)
    assert.equal(opencode.includes(forbidden), false)
  }

  const codex = buildCliArgv('codex-acp', '/bin/codex', { ...baseSpec, permissionMode: 'dangerously-bypass-approvals-and-sandbox', model: { model: 'gpt' } }, 'P', wideSnapshot)
  assert.deepEqual(codex, ['/bin/codex', 'exec', '--sandbox', 'read-only', '--json', '--model', 'gpt', 'P'])
  assert.equal(codex.includes('--dangerously-bypass-approvals-and-sandbox'), false)
  for (const forbidden of FORBIDDEN_CLI_FLAGS) assert.equal(codex.includes(forbidden), false)
})

test('detect probes executable availability and version; missing commands report unavailable', async () => {
  await withTempDir(async (dir) => {
    const fake = writeScript(dir, 'fake-cli', 'if (process.argv.includes("--version")) { console.log("fake-cli 1.2.3"); process.exit(0) } console.log("ok")')
    const ctx = new Context()
    provide(ctx, 'subagents', { getProvider: () => undefined })
    const missing = new ExternalCliAdapter({ ctx, config: makeConfig(dir, { opencode2: 'missing-opencode-xyz' }), kind: 'opencode2' })
    const missingResult = await missing.detect()
    assert.equal(missingResult.available, false)
    assert.match(missingResult.detail ?? '', /command-not-found/)
    await assert.rejects(missing.start(baseSpec, startCtx(dir)), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'agent_unavailable')
      return true
    })

    const available = new ExternalCliAdapter({ ctx, config: makeConfig(dir, { opencode2: fake }), kind: 'opencode2' })
    const availableResult = await available.detect()
    assert.equal(availableResult.available, true)
    assert.equal(availableResult.command, fake)
    assert.equal(availableResult.version, 'fake-cli 1.2.3')

    assert.equal(resolveExecutable(fake, process.env), fake)
    const env = buildMinimalCliEnv({ PATH: '/bin', HOME: '/home/u', SECRET_TOKEN: 'nope', ANTHROPIC_API_KEY: 'nope' })
    assert.deepEqual(Object.keys(env).sort(), ['HOME', 'PATH'])
    assert.ok(Object.keys(env).every(key => MINIMAL_ENV_KEYS.includes(key)))
  })
})

test('opencode2 spawns argv with minimal env and cwd, parses JSON result, and supports --session continuation', async () => {
  await withTempDir(async (dir) => {
    const logPath = join(dir, 'calls.jsonl')
    const script = writeScript(dir, 'fake-opencode2', `
const fs = require('node:fs')
const argv = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({
  args: argv,
  cwd: process.cwd(),
  envKeys: Object.keys(process.env).sort(),
  secretPresent: Boolean(process.env.TEST_SECRET_TOKEN),
}) + '\\n')
if (argv.includes('--session')) {
  console.log(JSON.stringify({ sessionId: 'sess_123', result: 'Continued result' }))
} else {
  console.log(JSON.stringify({ sessionId: 'sess_123', result: 'Done work' }))
}
`)
    process.env.TEST_SECRET_TOKEN = 'super-secret'
    try {
      const ctx = new Context()
      const config = makeConfig(dir, { opencode2: script })
      const adapter = new ExternalCliAdapter({ ctx, config, kind: 'opencode2' })
      const goal = 'Fix "; echo pwned $(whoami) `id`'
      const handle = await adapter.start({ ...baseSpec, goal }, startCtx(dir))
      assert.ok(handle.pid !== undefined && handle.pid > 0)
      assert.equal(handle.worktree, dir)
      const status = await adapter.wait(handle, { signal: new AbortController().signal, timeoutMs: 5000 })
      assert.equal(status.state, 'succeeded')
      assert.equal(status.result?.summary, 'Done work')
      const calls = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as {
        args: string[]; cwd: string; envKeys: string[]; secretPresent: boolean
      })
      assert.equal(calls.length, 1)
      assert.equal(calls[0]?.cwd, realpathSync(dir))
      assert.equal(calls[0]?.secretPresent, false)
      assert.ok(calls[0]?.envKeys.every(key => MINIMAL_ENV_KEYS.includes(key) || key === '__CF_USER_TEXT_ENCODING'))
      assert.equal(calls[0]?.args[0], 'run')
      assert.ok(calls[0]?.args.includes('--format'))
      assert.equal(calls[0]?.args.includes('--auto'), false)
      assert.equal(calls[0]?.args[calls[0].args.length - 1]?.includes(goal), true)
      assert.equal(calls[0]?.args.filter(arg => arg.includes('echo pwned')).length, 1)
      assert.equal(calls[0]?.args.some(arg => arg === 'pwned'), false)

      await adapter.send(handle, { kind: 'steer', text: 'More please' })
      const after = await adapter.status(handle)
      assert.equal(after.state, 'succeeded')
      assert.equal(after.result?.summary, 'Continued result')
      const callsAfter = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { args: string[] })
      assert.equal(callsAfter.length, 2)
      assert.ok(callsAfter[1]?.args.includes('--session'))
      assert.ok(callsAfter[1]?.args.includes('sess_123'))
      assert.equal(callsAfter[1]?.args[callsAfter[1].args.length - 1], 'More please')
    } finally {
      delete process.env.TEST_SECRET_TOKEN
    }
  })
})

test('claude and codex adapters parse structured results and keep strict permission flags', async () => {
  await withTempDir(async (dir) => {
    const argsLog = join(dir, 'claude-args.json')
    const claudeScript = writeScript(dir, 'fake-claude', `
const fs = require('node:fs')
fs.writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)))
if (process.argv.includes('--json-error')) {
  console.log(JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: 'model refused' }))
} else {
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Claude says hi', session_id: 'c1' }))
}
`)
    const ctx = new Context()
    const claudeAdapter = new ExternalCliAdapter({ ctx, config: makeConfig(dir, { 'claude-acp': claudeScript }), kind: 'claude-acp' })
    const handle = await claudeAdapter.start({ ...baseSpec, permissionMode: 'bypassPermissions', model: { model: 'sonnet' } }, startCtx(dir, new AbortController().signal, wideSnapshot))
    const status = await claudeAdapter.wait(handle, { signal: new AbortController().signal, timeoutMs: 5000 })
    assert.equal(status.state, 'succeeded')
    assert.equal(status.result?.summary, 'Claude says hi')
    const args = JSON.parse(readFileSync(argsLog, 'utf8')) as string[]
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk')
    assert.equal(args.some(arg => /bypass/i.test(arg)), false)
    assert.ok(args.includes('--model') && args.includes('sonnet'))

    const codexScript = writeScript(dir, 'fake-codex', `
console.log(JSON.stringify({ type: 'thread.started', thread_id: 't1' }))
console.log(JSON.stringify({ item: { type: 'agent_message', text: 'Codex done' } }))
`)
    const codexAdapter = new ExternalCliAdapter({ ctx, config: makeConfig(dir, { 'codex-acp': codexScript }), kind: 'codex-acp' })
    const codexHandle = await codexAdapter.start({ ...baseSpec, permissionMode: 'dangerously-bypass-approvals-and-sandbox' }, startCtx(dir, new AbortController().signal, wideSnapshot))
    const codexStatus = await codexAdapter.wait(codexHandle, { signal: new AbortController().signal, timeoutMs: 5000 })
    assert.equal(codexStatus.state, 'succeeded')
    assert.equal(codexStatus.result?.summary, 'Codex done')

    // Structured parser units.
    assert.deepEqual(parseCliOutput('claude-acp', '{"is_error":true,"result":"bad"}'), { summary: 'bad', isError: true })
    assert.equal(parseCliOutput('opencode2', '{"sessionId":"s1","result":"R"}').summary, 'R')
    assert.equal(parseCliOutput('codex-acp', '{"type":"agent_message","text":"A"}\n{"item":{"type":"agent_message","text":"B"}}').summary, 'B')
  })
})

test('external CLI timeout escalates SIGTERM and stop cancels a running process', async () => {
  await withTempDir(async (dir) => {
    const termLog = join(dir, 'term.txt')
    const script = writeScript(dir, 'slow-cli', `
const fs = require('node:fs')
if (process.argv.includes('--version')) { console.log('slow 1'); process.exit(0) }
process.on('SIGTERM', () => {
  fs.writeFileSync(${JSON.stringify(termLog)}, 'term')
  process.exit(143)
})
setTimeout(() => {}, 60000)
`)
    const ctx = new Context()
    const config = makeConfig(dir, { opencode2: script }, { timeoutMs: 1500, outputMaxBytes: 1024 })
    const adapter = new ExternalCliAdapter({ ctx, config, kind: 'opencode2', killGraceMs: 500 })
    const started = Date.now()
    const handle = await adapter.start(baseSpec, startCtx(dir))
    const status = await adapter.wait(handle, { signal: new AbortController().signal, timeoutMs: 1500 })
    assert.equal(status.state, 'failed')
    assert.equal(status.error?.code, 'timeout')
    assert.equal(status.error?.retryable, true)
    assert.ok(Date.now() - started < 5000)
    const deadline = Date.now() + 2000
    while (!existsSync(termLog) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(readFileSync(termLog, 'utf8'), 'term')

    const stopScript = writeScript(dir, 'stop-cli', 'setTimeout(() => {}, 60000)')
    const stopAdapter = new ExternalCliAdapter({ ctx, config: makeConfig(dir, { opencode2: stopScript }, { timeoutMs: 60000 }), kind: 'opencode2', killGraceMs: 100 })
    const stopHandle = await stopAdapter.start(baseSpec, startCtx(dir))
    const waitPromise = stopAdapter.wait(stopHandle, { signal: new AbortController().signal, timeoutMs: 60000 })
    await stopAdapter.stop(stopHandle, 'user requested')
    const canceled = await waitPromise
    assert.equal(canceled.state, 'canceled')
  })
})

test('external CLI output is bounded and failures classify per §16.14', async () => {
  await withTempDir(async (dir) => {
    const noisy = writeScript(dir, 'noisy-cli', 'process.stdout.write("A".repeat(20000))')
    const ctx = new Context()
    const config = makeConfig(dir, { opencode2: noisy }, { outputMaxBytes: 256 })
    const adapter = new ExternalCliAdapter({ ctx, config, kind: 'opencode2' })
    const handle = await adapter.start(baseSpec, startCtx(dir))
    const status = await adapter.wait(handle, { signal: new AbortController().signal, timeoutMs: 5000 })
    assert.equal(status.state, 'succeeded')
    assert.ok((status.result?.summary.length ?? 0) <= 256)

    const failing = writeScript(dir, 'failing-cli', 'process.stderr.write("401 Unauthorized\\n"); process.exit(1)')
    const failAdapter = new ExternalCliAdapter({ ctx, config: makeConfig(dir, { opencode2: failing }), kind: 'opencode2' })
    const failHandle = await failAdapter.start(baseSpec, startCtx(dir))
    const failStatus = await failAdapter.wait(failHandle, { signal: new AbortController().signal, timeoutMs: 5000 })
    assert.equal(failStatus.state, 'failed')
    assert.equal(failStatus.error?.code, 'auth_failed')
    assert.equal(failStatus.error?.retryable, false)

    assert.deepEqual(classifyCliFailure(127, '', '').code, 'command_not_found')
    assert.equal(classifyCliFailure(1, 'permission denied', '').code, 'approval_rejected')
    assert.equal(classifyCliFailure(1, 'unknown option --x', '').code, 'worker_invalid_args')
    assert.equal(classifyCliFailure(1, 'HTTP 503 overloaded', '').retryable, true)
    assert.equal(classifyCliFailure(2, 'boom', '').code, 'worker_exit_2')
    assert.equal(classifyCliFailure(2, 'boom', '').retryable, false)
  })
})

test('claude-acp and codex-acp prefer DSH subagent providers when registered', async () => {
  const ctx = new Context()
  let disposed = 0
  let activationSpec: Record<string, unknown> | undefined
  provide(ctx, 'subagents', {
    getProvider: (name: string) => (name === 'claude-code' || name === 'codex' ? { name } : undefined),
    startActivation: async (spec: Record<string, unknown>) => {
      activationSpec = spec
      return {
        childId: 'child-1',
        result: Promise.resolve({ output: [{ type: 'text', text: 'Provider output' }], stopReason: 'completed' }),
        dispose: async () => { disposed += 1 },
      }
    },
  })
  const config = makeConfig('/tmp', {})
  const adapter = new ExternalCliAdapter({
    ctx,
    config,
    kind: 'claude-acp',
    resolveParentAgent: async () => ({ id: 'parent-agent' }),
  })
  const detected = await adapter.detect()
  assert.equal(detected.available, true)
  assert.equal(detected.command, 'subagent:claude-code')
  const handle = await adapter.start(baseSpec, startCtx('/tmp/worktree'))
  assert.equal(handle.externalId, 'child-1')
  assert.equal(handle.command, 'subagent:claude-code')
  const status = await adapter.wait(handle, { signal: new AbortController().signal, timeoutMs: 5000 })
  assert.equal(status.state, 'succeeded')
  assert.equal(status.result?.summary, 'Provider output')
  assert.equal(activationSpec?.provider, 'claude-code')
  assert.deepEqual(activationSpec?.cwd, '/tmp/worktree')
  assert.equal(activationSpec?.delivery, 'caller')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(disposed, 1)
})

test('external CLI attach tracks live pid handles and reports lost processes', async () => {
  await withTempDir(async (dir) => {
    const script = writeScript(dir, 'sleep-cli', 'setTimeout(() => {}, 60000)')
    const ctx = new Context()
    const config = makeConfig(dir, { opencode2: script }, { timeoutMs: 5000 })
    const adapter = new ExternalCliAdapter({ ctx, config, kind: 'opencode2', killGraceMs: 100 })
    const handle = await adapter.start(baseSpec, startCtx(dir))
    assert.ok(handle.pid !== undefined)
    const attached = await adapter.attach({ workerId: handle.externalId })
    assert.equal(attached?.pid, handle.pid)
    const waitPromise = adapter.wait(handle, { signal: new AbortController().signal, timeoutMs: 5000 })
    await adapter.stop(handle, 'done')
    const canceled = await waitPromise
    assert.equal(canceled.state, 'canceled')
    await new Promise(resolve => setTimeout(resolve, 150))
    const lost = await adapter.status({ externalId: 'pid:999999', pid: 999999 })
    assert.equal(lost.state, 'failed')
    assert.equal(lost.error?.code, 'worker_process_lost')
    assert.equal(lost.error?.retryable, true)
    assert.equal(await adapter.attach({ workerId: 'pid:999999' }), undefined)
  })
})
