/**
 * Reproducible isolated R1 runner for the Matter Bots tool-surface and preset
 * convergence (#180).
 *
 * Uses only a temporary HOME, DSH_HOME, Web profile, working directory, a
 * loopback fixture LLM adapter, and headless Chrome against the disposable
 * instance; never touches real ~/.dsh profiles, never calls a real model, and
 * never reads or prints credentials.
 *
 * Usage:
 *   node run-r1.mjs                 # run the R1 build (current worktree)
 *   R1_PHASE=baseline node run-r1.mjs   # run the pre-R1 baseline build for token before/after
 */
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const EVID = resolve(SCRIPTS, '..')
const DSH = process.env['R1_DSH_BIN'] ?? '/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const PROBE = join(SCRIPTS, 'probe-plugin.mjs')
const PHASE = process.env['R1_PHASE'] ?? 'r1'
const WORKTREE_PLUGIN = process.env['R1_PLUGIN_DIR'] ?? resolve(EVID, '..')
const BASELINE_PLUGIN = process.env['R1_BASELINE_PLUGIN_DIR'] ?? ''
const CHROME = process.env['R1_CHROME'] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), `r1-${PHASE}-`)))
const HOME = join(ROOT, 'home')
const DSH_HOME = join(ROOT, 'dsh-home')
const WS = join(ROOT, 'ws')
const PROFILE_NAME = `r1${PHASE}`
const PROFILE = join(DSH_HOME, 'profiles', PROFILE_NAME)
const PROBE_DIR = join(PROFILE, 'node_modules', '@r1', 'probe')
for (const dir of [HOME, DSH_HOME, WS]) mkdirSync(dir, { recursive: true })

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const redact = text => text.replace(/token=[^\s&'"`]+/g, 'token=<redacted>')

function baseEnv(extra = {}) {
  const env = { PATH: process.env.PATH ?? '', HOME, DSH_HOME, ...extra }
  if (process.env.LANG) env.LANG = process.env.LANG
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR
  return env
}

function runDsh(args, extraEnv = {}) {
  const result = spawnSync(DSH, args, { env: baseEnv(extraEnv), encoding: 'utf8', timeout: 60_000 })
  if (result.status !== 0) {
    throw new Error(`dsh ${args.join(' ')} failed (${result.status}): ${redact(result.stderr ?? '').slice(-2000)}`)
  }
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

const report = { phase: PHASE, startedAt: new Date().toISOString(), checks: {}, steps: {} }
let web = null
let failure = null

try {
  // ── Profile seed (isolated): base + web-app + @matter/dsh-bots (linked) ────
  mkdirSync(join(PROFILE, 'node_modules', '@matter'), { recursive: true })
  writeFileSync(join(PROFILE, 'package.json'), JSON.stringify({
    name: `dsh-profile-${PROFILE_NAME}`,
    private: true,
    dependencies: {},
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@matter/dsh-bots'],
      },
    },
  }, null, 2) + '\n')
  writeFileSync(join(PROFILE, 'cordis.yml'), '[]\n')
  writeFileSync(join(PROFILE, 'cordis.patch.yml'), '[]\n')
  const pluginDir = PHASE === 'baseline' && BASELINE_PLUGIN.length > 0 ? BASELINE_PLUGIN : WORKTREE_PLUGIN
  symlinkSync(pluginDir, join(PROFILE, 'node_modules', '@matter', 'dsh-bots'), 'dir')

  // Probe plugin copied into the disposable profile's node_modules.
  mkdirSync(PROBE_DIR, { recursive: true })
  cpSync(PROBE, join(PROBE_DIR, 'index.js'))
  writeFileSync(join(PROBE_DIR, 'package.json'), JSON.stringify({
    name: '@r1/probe', version: '0.0.0', private: true, type: 'module', main: 'index.js', exports: './index.js',
  }))

  // Overlay: fixture model route, enable the preset registry, mount the probe.
  const overlay = [
    '- id: agent-default-model',
    '  config:',
    '    provider: r1-fixture',
    '    model: r1-fixture-model',
    '- id: agent-preset-registry',
    '  disabled: false',
    '  config:',
    '    default: standard',
    '- insert:',
    '    - id: r1-probe',
    "      name: '@r1/probe'",
    '',
  ].join('\n')
  writeFileSync(join(ROOT, 'overlay.yml'), overlay)

  // ── dump-config (§6 R1 acceptance: no root tool row) ──────────────────────
  const dumpConfig = runDsh(['--profile', PROFILE_NAME, '--dump-config'])
  writeFileSync(join(ROOT, 'config-dump.txt'), dumpConfig)
  const presetNames = [...dumpConfig.matchAll(/^    id: ([a-z0-9-]+)$/gm)].map(match => match[1])
  report.steps.dumpConfig = {
    bytes: dumpConfig.length,
    hasPresetMatterBot: presetNames.includes('matter-bot'),
    hasPresetMatterWorker: presetNames.includes('matter-worker'),
    hasPresetMatterLegacyId: /^\s+id: matter$/m.test(dumpConfig),
    hasPresetToolsRow: dumpConfig.includes("'@matter/dsh-bots/preset-tools'"),
    // Match a child plugin row named tool-subagent/tool-subagent-fork (not tool-subagent-control).
    hasCoordinatorToolSubagent: /id: preset-matter-bot[\s\S]*?- id: preset-matter-worker/.exec(dumpConfig)?.[0]?.split('\n').some(line => /^\s+- id: tool-subagent(-fork)?\s*$/.test(line)) ?? false,
    hasNoRootBotToolRow: !/name: '@matter\/dsh-bots\/tool/.test(dumpConfig),
  }
  if (PHASE === 'r1') {
    report.checks.dumpConfig = report.steps.dumpConfig.hasPresetMatterBot
      && report.steps.dumpConfig.hasPresetMatterWorker
      && report.steps.dumpConfig.hasPresetToolsRow
      && report.steps.dumpConfig.hasCoordinatorToolSubagent === false
      && report.steps.dumpConfig.hasNoRootBotToolRow
  }

  // ── Start isolated Web profile with the probe overlay ─────────────────────
  const child = spawn(DSH, ['--profile', PROFILE_NAME, '--patch', join(ROOT, 'overlay.yml'), '--no-open', '--port', '0'], {
    env: baseEnv({
      R1_PROBE_OUT: join(ROOT, 'probe-out.json'),
      R1_CWD: WS,
      ...(PHASE === 'baseline' ? { R1_ORDINARY_PRESET: 'matter' } : {}),
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  const capture = chunk => { log += chunk.toString('utf8') }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  let exited = false
  child.once('exit', () => { exited = true })
  const url = await waitFor(() => {
    if (exited) throw new Error(`dsh web exited early: ${redact(log).slice(-2000)}`)
    const match = log.match(/http:\/\/127\.0\.0\.1:(\d+)\/\?token=([^\s]+)/)
    return match ? match[0] : null
  }, 90_000, 'dsh web url')
  const parsed = new URL(url)
  const base = `http://127.0.0.1:${parsed.port}`
  const token = parsed.searchParams.get('token')
  web = {
    base,
    token,
    async stop() {
      if (!exited) {
        child.kill('SIGTERM')
        const deadline = Date.now() + 5000
        while (!exited && Date.now() < deadline) await sleep(100)
        if (!exited) child.kill('SIGKILL')
      }
      return log
    },
  }

  // Probe result (Bot creation, four-context tool snapshots, guard, token measurement).
  const probeOut = await waitFor(() => {
    if (!existsSync(join(ROOT, 'probe-out.json'))) return null
    try {
      const parsedOut = JSON.parse(readFileSync(join(ROOT, 'probe-out.json'), 'utf8'))
      return parsedOut && (parsedOut.finishedAt || parsedOut.error) ? parsedOut : null
    } catch { return null }
  }, 120_000, 'probe output')
  if (probeOut.error) throw new Error(`probe error: ${JSON.stringify(probeOut.error)}`)
  report.steps.probe = probeOut

  // Headless Chrome check against the same isolated instance (no UI code changes in R1).
  let ui = { skipped: !existsSync(CHROME) }
  if (existsSync(CHROME)) {
    const uiRun = spawnSync('node', [join(SCRIPTS, 'ui-check.cjs')], {
      env: { ...process.env, R1_URL: `${base}/?token=${encodeURIComponent(token)}`, R1_UI_OUT: join(ROOT, 'ui-check.json') },
      encoding: 'utf8', timeout: 90_000,
    })
    writeFileSync(join(ROOT, 'ui-check.txt'), redact((uiRun.stdout ?? '') + (uiRun.stderr ?? '')))
    ui = existsSync(join(ROOT, 'ui-check.json'))
      ? JSON.parse(readFileSync(join(ROOT, 'ui-check.json'), 'utf8'))
      : { error: 'missing ui-check.json' }
  }
  report.steps.ui = ui

  const serverLog = await web.stop()
  web = null
  writeFileSync(join(ROOT, 'server.log'), redact(serverLog))
  report.steps.serverWarnings = redact(serverLog).split('\n')
    .filter(line => /dsh-bots|preset-tools|matter-bot/i.test(line) && /warn|error/i.test(line))

  // ── Checks (R1 phase) ─────────────────────────────────────────────────────
  const botPrefixes = ['activity_', 'worker_', 'bot_group_']
  const isBotTool = name => botPrefixes.some(prefix => name.startsWith(prefix))
  const probes = report.steps.probe
  if (PHASE === 'r1') {
    report.checks.botCreatedOnMatterBotPreset = probes.botPresetDefaultedToMatterBot
    report.checks.botHomeSees17BotTools = probes.botTools.length === 17
    report.checks.ordinaryMatterBotSeesNoBotTools = probes.nonHomeBotTools.ordinaryMatterBot.length === 0
    report.checks.matterWorkerSeesNoBotTools = probes.nonHomeBotTools.matterWorker.length === 0
    report.checks.standardSeesNoBotTools = probes.nonHomeBotTools.standard.length === 0
    report.checks.rootViewSeesNoBotTools = !probes.rootVisibleTools.some(isBotTool)
    report.checks.botHomeHasNoSubagentTools = probes.botHomeHasSubagent === false
    report.checks.guardAllowsBotHome = probes.guards.homeAllowedActivityList === null && probes.guards.homeAllowedWorkerStart === null
    report.checks.guardDeniesNonHome = probes.guards.ordinaryDenied?.code === 'bots/forbidden'
      && probes.guards.workerDenied?.code === 'bots/forbidden'
      && probes.guards.standardDenied?.code === 'bots/forbidden'
    report.checks.guardIgnoresUnrelatedTools = probes.guards.unrelatedToolAllowed === null
    report.checks.botHomeFirstTurnHas17Tools = probes.measurements.botHome.toolNames.filter(isBotTool).length === 17
    report.checks.nonHomeFirstTurnHasNoBotTools = ['ordinaryMatterBot', 'matterWorker', 'standard']
      .every(key => !probes.measurements[key].toolNames.some(isBotTool))
    report.checks.uiNoConsoleErrors = ui.error === undefined
      && ui.skipped !== true
      && Array.isArray(ui.consoleMessages) && ui.consoleMessages.length === 0
      && ui.slotErrors === 0
      && ui.slotCrashText === false
      && ui.botsShellPresent === true
    report.checks.noBotServerWarnings = report.steps.serverWarnings.length === 0
  } else {
    const baselineClauses = {
      botPresetIsLegacyMatter: probes.botPresetDefaultedToMatterBot === false,
      botHomeSees17: probes.botTools.length === 17,
      ordinarySees17BotTools: probes.nonHomeBotTools.ordinaryMatterBot.length === 17,
      ordinaryGuardNotDenied: probes.guards.ordinaryDenied === null,
      workerGuardDenied: probes.guards.workerDenied?.code === 'bots/forbidden',
      standardGuardDenied: probes.guards.standardDenied?.code === 'bots/forbidden',
      botHomeFirstTurn17: probes.measurements.botHome.toolNames.filter(isBotTool).length === 17,
    }
    report.steps.baselineClauses = baselineClauses
    report.checks.baselineCaptured = Object.values(baselineClauses).every(Boolean)
  }

  report.ok = Object.values(report.checks).every(Boolean)
  report.finishedAt = new Date().toISOString()
} catch (error) {
  failure = { name: error?.name, message: error?.message, stack: error?.stack }
  report.ok = false
  report.error = failure
  report.finishedAt = new Date().toISOString()
} finally {
  if (web) { try { const log = await web.stop(); writeFileSync(join(ROOT, 'server-last.log'), redact(log)) } catch {} }
}

if (failure) {
  console.error('R1 RUN FAILED:', JSON.stringify(failure, null, 2))
  console.error('Temporary root kept for inspection:', ROOT)
  process.exit(1)
}

// ── Copy evidence into the committed evidence directory ─────────────────────
const prefix = PHASE === 'r1' ? '' : 'baseline-'
const files = ['probe-out.json', 'config-dump.txt', 'overlay.yml', 'ui-check.json', 'ui-check.txt', 'server.log']
for (const name of files) {
  if (existsSync(join(ROOT, name))) cpSync(join(ROOT, name), join(EVID, `${prefix}${name}`))
}

const lines = []
const push = line => lines.push(line)
push(`# R1 isolated verification outputs (phase: ${PHASE})`)
push(`startedAt: ${report.startedAt}`)
push(`finishedAt: ${report.finishedAt}`)
push(`ok: ${report.ok}`)
push(`pluginDir: ${PHASE === 'baseline' && BASELINE_PLUGIN.length > 0 ? BASELINE_PLUGIN : WORKTREE_PLUGIN}`)
push(`tempRoot: ${ROOT} (cleaned after evidence copy)`)
push('')
push('## Checks')
for (const [name, pass] of Object.entries(report.checks)) push(`- ${pass ? 'PASS' : 'FAIL'} ${name}`)
push('')
push('## dump-config')
push(JSON.stringify(report.steps.dumpConfig, null, 2))
push('')
push('## Four-context tool snapshot names')
push(JSON.stringify(report.steps.probe.toolSnapshotNames, null, 2))
push('')
push('## Tool snapshot counts and Bot tool visibility')
push(JSON.stringify({ counts: report.steps.probe.toolSnapshotCounts, botTools: report.steps.probe.botTools, nonHomeBotTools: report.steps.probe.nonHomeBotTools, rootVisibleBotTools: report.steps.probe.rootVisibleTools.filter(n => ['activity_', 'worker_', 'bot_group_'].some(p => n.startsWith(p))) }, null, 2))
push('')
push('## Ownership guard checks')
push(JSON.stringify(report.steps.probe.guards, null, 2))
push('')
push('## First-turn prompt token measurement (heuristic ceil(chars/4); tools + system)')
for (const [key, value] of Object.entries(report.steps.probe.measurements)) {
  push(`${key}: toolCount=${value.toolCount} toolsJsonLength=${value.toolsJsonLength} toolsTokens=${value.toolsTokens} systemTextLength=${value.systemTextLength} systemTokens=${value.systemTokens} firstTurnPromptTokens=${value.firstTurnPromptTokens}`)
}
push('')
push('## UI check (isolated Web)')
push(JSON.stringify(report.steps.ui, null, 2))
push('')
push('## Server warnings mentioning dsh-bots/preset')
push(JSON.stringify(report.steps.serverWarnings, null, 2))
writeFileSync(join(EVID, `${prefix}outputs.txt`), lines.join('\n').trimEnd() + '\n')
writeFileSync(join(EVID, `${prefix}report.json`), JSON.stringify(report, null, 2) + '\n')

try { rmSync(ROOT, { recursive: true, force: true }) } catch (error) { console.error('cleanup warning:', String(error)) }

console.log(JSON.stringify({ phase: PHASE, ok: report.ok, checks: report.checks, evidenceDir: EVID }, null, 2))
if (!report.ok) process.exit(1)
