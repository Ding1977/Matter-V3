/**
 * Real Matter CHN-2 write smoke (owner-approved 2026-12-26, tagged writes only).
 *
 * Runs the temporary `v0-probe` Host plugin in `v6real` mode against the real
 * Matter deployment (http://192.168.3.153:3211) inside an isolated DSH home /
 * temporary Web profile. The Bot credential is read directly from its 0600
 * secret file into memory; it is never echoed, logged, or written to evidence.
 *
 * Scope:
 *   - CHN-2 only, tagged message + tagged Handoff as the Bot participant (USR-3),
 *     read-back, cancel of our own Handoff (no independent channel.work worker
 *     identity exists for the assignee), SSE observation of our events, and Bot
 *     Home session delivery through the native Host path.
 *   - CHN-1 and other channels, tickets/issues, and historic messages untouched.
 *   - No launchd service, desktop DSH, gateway, or matter-server restart.
 */
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const EVID = resolve(SCRIPTS, '..')
const DSH = process.env['V0_DSH_BIN'] ?? '/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const REAL_MATTER = process.env['V0_MATTER_BASE'] ?? 'http://192.168.3.153:3211'
const CHANNEL_ID = process.env['V0_CHANNEL_ID'] ?? 'CHN-2'
const ASSIGNEE_ID = process.env['V0_ASSIGNEE_ID'] ?? 'USR-1'
const PROBE_TEMPLATE = join(SCRIPTS, 'probe-plugin.mjs')
const BOT_TOKEN_FILE = process.env['V0_MATTER_BOT_TOKEN_FILE'] ?? '/Users/dylan/.orca/bots/linmo/.secrets/matter-bridge.token'

if (process.env['V0_REAL_WRITE_APPROVED'] !== '1') {
  console.error('NOT RUNNING: real Matter CHN-2 write requires V0_REAL_WRITE_APPROVED=1 after owner approval.')
  process.exit(2)
}
if (!existsSync(BOT_TOKEN_FILE)) {
  console.error(`NOT RUNNING: Bot credential file not found: ${BOT_TOKEN_FILE}`)
  process.exit(2)
}
if (!process.env['V0_MARKER']) {
  console.error('NOT RUNNING: set V0_MARKER to the unique audit marker for this run.')
  process.exit(2)
}

const sleep = ms => new Promise(resolve2 => setTimeout(resolve2, ms))
const redact = text => String(text).replace(/token=[^\s&'"]+/g, 'token=<redacted>').replace(/\b(sk|vk)-[A-Za-z0-9_-]{8,}\b/g, '<redacted>')

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'v0-v6real-')))
const HOME = join(ROOT, 'home')
const DSH_HOME = join(ROOT, 'dsh-home')
const BOTHOME_CWD = join(ROOT, 'bot-home-ws')
for (const dir of [HOME, DSH_HOME, BOTHOME_CWD]) mkdirSync(dir, { recursive: true })
const PROFILE = join(DSH_HOME, 'profiles', 'v0probe')
const PROBE_DIR = join(PROFILE, 'node_modules', '@v0', 'probe')

function baseEnv(extra = {}) {
  const env = { PATH: process.env.PATH ?? '', HOME, DSH_HOME, ...extra }
  if (process.env.LANG) env.LANG = process.env.LANG
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR
  return env
}

function runDsh(args) {
  const result = spawnSync(DSH, args, { env: baseEnv(), encoding: 'utf8', timeout: 120_000 })
  if (result.status !== 0) throw new Error(`dsh ${args.join(' ')} failed (${result.status}): ${redact(result.stderr).slice(-2000)}`)
  return result.stdout
}

async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await predicate()
    if (value) return value
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function waitForJsonFile(path, timeoutMs, label) {
  return waitFor(() => {
    if (!existsSync(path)) return null
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      if (parsed && (parsed.finishedAt || parsed.error)) return parsed
      return null
    } catch { return null }
  }, timeoutMs, label)
}

const report = { startedAt: new Date().toISOString(), channelId: CHANNEL_ID, assigneeId: ASSIGNEE_ID, marker: process.env['V0_MARKER'], matterBase: REAL_MATTER, botTokenSource: { file: BOT_TOKEN_FILE, valueRecorded: false } }
let web = null
try {
  runDsh(['--profile', 'v0probe', '--from-default-profile', 'web', '--dump-config'])
  writeFileSync(join(PROFILE, 'cordis.patch.yml'), [
    '- id: tool-session-control',
    '  disabled: true',
    '- id: agent-default-model',
    '  name: \'@deepseek-ai/dsh-agent-default-model\'',
    '  config:',
    '    provider: v0-fixture',
    '    model: v0-fixture-model',
    '- insert:',
    '    - id: v0-probe',
    '      name: \'@v0/probe\'',
    '',
  ].join('\n'))
  mkdirSync(PROBE_DIR, { recursive: true })
  copyFileSync(PROBE_TEMPLATE, join(PROBE_DIR, 'index.js'))
  writeFileSync(join(PROBE_DIR, 'package.json'), JSON.stringify({ name: '@v0/probe', version: '0.0.0', private: true, type: 'module', main: 'index.js', exports: './index.js' }))

  const outPath = join(ROOT, 'v6real-out.json')
  const child = spawn(DSH, ['--profile', 'v0probe', '--no-open', '--port', '0'], {
    env: baseEnv({
      V0_PROBE_OUT: outPath,
      V0_PROBE_MODE: 'v6real',
      V0_REAL_WRITE_APPROVED: '1',
      V0_MATTER_BASE: REAL_MATTER,
      V0_CHANNEL_ID: CHANNEL_ID,
      V0_ASSIGNEE_ID: ASSIGNEE_ID,
      V0_MARKER: process.env['V0_MARKER'],
      V0_MATTER_BOT_TOKEN_FILE: BOT_TOKEN_FILE,
      V0_CWD: BOTHOME_CWD,
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  const capture = chunk => { log += chunk.toString('utf8') }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  let exited = false
  child.once('exit', () => { exited = true })
  const stopWeb = async () => {
    if (!exited) {
      child.kill('SIGTERM')
      const deadline = Date.now() + 5000
      while (!exited && Date.now() < deadline) await sleep(100)
      if (!exited) child.kill('SIGKILL')
    }
    return redact(log)
  }
  try {
    const out = await waitForJsonFile(outPath, 120_000, 'v6real host output')
    if (out.error) throw new Error(`v6real probe error: ${redact(JSON.stringify(out.error))}`)
    const webLog = await stopWeb()
    writeFileSync(join(ROOT, 'web-v6real.log'), webLog)
    report.probe = out
    report.hostLogWarnings = webLog.split('\n').filter(line => /warn|error|fail/i.test(line) && !/^dsh web:/.test(line)).slice(0, 20)
    report.ok = out.ok === true
  } catch (error) {
    report.ok = false
    report.error = { name: error?.name, message: redact(error?.message ?? String(error)), stack: redact(error?.stack ?? '') }
    try { writeFileSync(join(ROOT, 'web-v6real-error.log'), await stopWeb()) } catch { /* ignore */ }
  }
} catch (error) {
  report.ok = false
  report.error = { name: error?.name, message: redact(error?.message ?? String(error)), stack: redact(error?.stack ?? '') }
} finally {
  if (web) await web.stop().catch(() => undefined)
  report.finishedAt = new Date().toISOString()
  // Persist only sanitized evidence: the probe output and report never contain the token.
  const text = JSON.stringify(report, null, 2) + '\n'
  writeFileSync(join(EVID, 'real-matter-write.json'), text)
  try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
  const probe = report.probe ?? {}
  console.log(JSON.stringify({
    ok: report.ok,
    checks: probe.checks,
    error: report.error,
    marker: report.marker,
    ids: {
      postedMessageId: probe.postMessage?.id ?? null,
      requestMessageId: probe.requestHandoff?.message?.id ?? null,
      handoffId: probe.requestHandoff?.handoff?.id ?? null,
      botHomeSessionId: probe.botHome?.sessionId ?? null,
    },
    sseEventTypes: (probe.sseEvents ?? []).map(event => ({ type: event.type, seq: event.seq, channelId: event.channelId, payload: event.payload })),
  }, null, 2))
  if (!report.ok) process.exitCode = 1
}
