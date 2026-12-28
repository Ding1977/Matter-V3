/**
 * Reproducible isolated R2 runner (Bot & Home / Access / Context, #181).
 *
 * Uses only a temporary HOME, DSH_HOME, Web profile, working directory, seeded
 * v1 `dsh_bots` fixture, loopback fixture LLM adapter, and headless Chrome
 * against the disposable instance; never touches real ~/.dsh profiles, never
 * calls a real model, and never reads or prints credentials.
 *
 * Usage: node run-r2.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const EVID = resolve(SCRIPTS, '..')
const DSH = process.env['R2_DSH_BIN'] ?? '/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const PROBE = join(SCRIPTS, 'probe-plugin.mjs')
const WORKTREE_PLUGIN = process.env['R2_PLUGIN_DIR'] ?? resolve(EVID, '..')
const CHROME = process.env['R2_CHROME'] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PLAYWRIGHT = process.env['R2_PLAYWRIGHT'] ?? '/Users/dylan/.npm-global/lib/node_modules/playwright-core'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'r2-')))
const HOME = join(ROOT, 'home')
const DSH_HOME = join(ROOT, 'dsh-home')
const WS = join(ROOT, 'ws')
const PROFILE_NAME = 'r2iso'
const PROFILE = join(DSH_HOME, 'profiles', PROFILE_NAME)
const PROBE_DIR = join(PROFILE, 'node_modules', '@r2', 'probe')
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

function seedLegacyV1Unit() {
  const botsRoot = join(HOME, '.dsh', 'bots')
  const legacyHome = join(botsRoot, 'legacy-bot')
  mkdirSync(join(legacyHome, 'skills'), { recursive: true })
  writeFileSync(join(legacyHome, 'SOUL.md'), '# Soul\n\nLegacy placeholder purpose.\n', 'utf8')
  writeFileSync(join(legacyHome, 'MEMORY.md'), '# Memory\n\n## Placeholder\n', 'utf8')
  const unit = join(DSH_HOME, 'storages', 'dsh_bots')
  mkdirSync(unit, { recursive: true })
  const write = (table, key, record) => {
    mkdirSync(join(unit, table), { recursive: true })
    writeFileSync(join(unit, table, `${key}.json`), JSON.stringify({ version: 1, record }) + '\n', 'utf8')
  }
  writeFileSync(join(unit, 'global.json'), JSON.stringify({
    version: 1, record: { revision: 3, matterEventsCursor: 0, lastCleanupAt: 0 },
  }) + '\n', 'utf8')
  write('bots', 'bot_legacy', {
    id: 'bot_legacy', hostId: 'local', name: 'Legacy Bot', folder: 'legacy-bot', homeDir: legacyHome,
    agentPreset: 'matter', homeSessionId: 'legacy-session-001', homeSessionState: 'ready',
    whoCanAsk: [], matters: { memberId: 'USR-7' },
    importedFrom: { kind: 'orca', path: '/tmp/orca', at: 1 },
    paused: false, createdAt: 1, updatedAt: 1, rev: 1,
  })
  return { unit, legacyHome }
}

const report = { phase: 'r2', startedAt: new Date().toISOString(), checks: {}, steps: {} }
let web = null
let failure = null

try {
  seedLegacyV1Unit()

  // ── Profile seed (isolated): base + web-app + @matter/dsh-bots (linked) ──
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
  symlinkSync(WORKTREE_PLUGIN, join(PROFILE, 'node_modules', '@matter', 'dsh-bots'), 'dir')

  mkdirSync(PROBE_DIR, { recursive: true })
  cpSync(PROBE, join(PROBE_DIR, 'index.js'))
  writeFileSync(join(PROBE_DIR, 'package.json'), JSON.stringify({
    name: '@r2/probe', version: '0.0.0', private: true, type: 'module', main: 'index.js', exports: './index.js',
  }))

  const overlay = [
    '- id: agent-default-model',
    '  config:',
    '    provider: r2-fixture',
    '    model: r2-fixture-model',
    '- id: agent-preset-registry',
    '  disabled: false',
    '  config:',
    '    default: standard',
    '- insert:',
    '    - id: r2-probe',
    "      name: '@r2/probe'",
    '',
  ].join('\n')
  writeFileSync(join(ROOT, 'overlay.yml'), overlay)

  // ── dump-config: official ui-sidebar must be enabled by default now ──
  const dumpConfig = runDsh(['--profile', PROFILE_NAME, '--dump-config'])
  writeFileSync(join(ROOT, 'config-dump.txt'), dumpConfig)
  const dumpLines = dumpConfig.split('\n')
  const uiSidebarIndex = dumpLines.findIndex(line => /^- id: ui-sidebar$/.test(line))
  const uiSidebarBlock = uiSidebarIndex === -1 ? '' : dumpLines.slice(uiSidebarIndex, uiSidebarIndex + 6).join('\n')
  report.steps.dumpConfig = {
    bytes: dumpConfig.length,
    hasPresetMatterBot: dumpConfig.includes('id: matter-bot'),
    hasPresetToolsRow: dumpConfig.includes("'@matter/dsh-bots/preset-tools'"),
    hasUiSidebarRow: uiSidebarIndex !== -1,
    uiSidebarDisabledExpr: /disabled:\s*(.*)/.exec(uiSidebarBlock)?.[1] ?? null,
    uiSidebarDisabledByDefault: /disabled:\s*!!js\s+process\.env\.DSH_BOTS_SIDEBAR_SHELL === 'dsh-bots'/.test(uiSidebarBlock),
    hasBotsBundle: dumpConfig.includes("'@matter/dsh-bots'"),
  }

  // ── Start isolated Web profile with the probe overlay ──
  const child = spawn(DSH, ['--profile', PROFILE_NAME, '--patch', join(ROOT, 'overlay.yml'), '--no-open', '--port', '0'], {
    env: baseEnv({
      R2_PROBE_OUT: join(ROOT, 'probe-out.json'),
      R2_CWD: WS,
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

  const probeOut = await waitFor(() => {
    if (!existsSync(join(ROOT, 'probe-out.json'))) return null
    try {
      const parsedOut = JSON.parse(readFileSync(join(ROOT, 'probe-out.json'), 'utf8'))
      return parsedOut && (parsedOut.finishedAt || parsedOut.error) ? parsedOut : null
    } catch { return null }
  }, 150_000, 'probe output')
  if (probeOut.error) throw new Error(`probe error: ${JSON.stringify(probeOut.error)}`)
  report.steps.probe = probeOut

  // ── Headless Chrome UI check: screenshots + assertions in the official default shell ──
  let ui = { skipped: !existsSync(CHROME) || !existsSync(PLAYWRIGHT) }
  if (!ui.skipped) {
    const uiRun = spawnSync('node', [join(SCRIPTS, 'ui-check.cjs')], {
      env: {
        ...process.env,
        R2_URL: `${base}/?token=${encodeURIComponent(token)}`,
        R2_UI_OUT: join(ROOT, 'ui-check.json'),
        R2_SHOTS: EVID,
        R2_PLAYWRIGHT: PLAYWRIGHT,
        R2_CHROME: CHROME,
      },
      encoding: 'utf8', timeout: 180_000,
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
    .filter(line => /dsh-bots/i.test(line) && /warn|error/i.test(line))

  // ── Checks ────────────────────────────────────────────────────────────────
  const p = report.steps.probe
  report.checks.legacyHomeReadOnly = p.legacy.agentPreset === 'matter-bot'
    && p.legacy.legacyHomeSessionId === 'legacy-session-001'
    && p.legacy.matterMemberId === 'USR-7'
    && p.legacy.hasImportedFrom === false
  report.checks.legacyNewHomeCreated = p.legacyRepair.homeSessionState === 'ready'
    && p.legacyRepair.newSessionCreated === true
    && p.legacyRepair.oldSessionKept === true
  report.checks.settingsConflictAndUpdate = p.settingsConflict.rejected === true
    && p.settingsConflict.code === 'bots/conflict'
    && p.settingsUpdate.name === 'Legacy Bot R2'
    && p.settingsUpdate.model === 'r2-model'
    && p.settingsUpdate.paused === true
    && p.settingsUpdate.matterMemberId === 'USR-42'
    && p.resumedPaused === false
  report.checks.ensureHomeAndSkills = p.ensureHome.homeSessionState === 'ready'
    && p.ensureHome.skillsCount === 1
    && p.ensureHome.skills[0]?.name === 'probe-skill'
    && p.ensureHome.memoryTopicCount === 2
  report.checks.skillDiscovery = p.skills.listed.some(skill => skill.name === 'legacy-skill' && skill.provider === 'dsh-bots-home')
    && p.skills.loadedContent === true
  report.checks.whoCanAskDeniesUnauthorized = p.whoCanAskDeny.outboxCountAfterDeny === 0
    && p.whoCanAskDeny.messagesAfterDeny === 1
    && p.whoCanAskAllow.outboxCountAfterAllow === 1
  report.checks.archiveRestore = p.archiveRestore.archivedAt === true
    && p.archiveRestore.hiddenWhileArchived === true
    && p.archiveRestore.restoredVisible === true
  report.checks.boundedContextNotInPrefix = p.prompt.systemHasBoundedContext === false
    && p.prompt.anyHasBoundedContext === true
    && p.prompt.anyHasMemoryIndex === true
    && p.prompt.systemLeaksSoulSecret === false
    && p.prompt.systemLeaksMemorySecret === false
    && p.prompt.anyLeaksSoulSecret === false
    && p.prompt.anyLeaksMemorySecret === false
  report.checks.nativeInstructionsInjected = p.prompt.anyHasInstructionFrame === true
  report.checks.r1Preserved = p.r1Preserved.ordinaryBotToolCount === 0
  report.checks.dumpConfigOfficialDefault = report.steps.dumpConfig.hasUiSidebarRow === true
    && report.steps.dumpConfig.uiSidebarDisabledExpr === "!!js process.env.DSH_BOTS_SIDEBAR_SHELL === 'dsh-bots'"
    && report.steps.dumpConfig.hasBotsBundle === true
  report.checks.uiCheckPassed = ui.skipped !== true && ui.ok === true
    && ui.botsPanelVisible === true && ui.createDialogVisible === true && ui.detailVisible === true
    && ui.conflictAlert === true && ui.homeSessionOpened === true && ui.narrowPanelVisible === true
    && ui.hasCustomShell === false && ui.slotErrors === 0 && Array.isArray(ui.consoleMessages) && ui.consoleMessages.length === 0
  report.checks.noServerWarnings = report.steps.serverWarnings.length === 0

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
  console.error('R2 RUN FAILED:', JSON.stringify(failure, null, 2))
  console.error('Temporary root kept for inspection:', ROOT)
  process.exit(1)
}

const files = ['probe-out.json', 'config-dump.txt', 'overlay.yml', 'ui-check.json', 'ui-check.txt', 'server.log']
for (const name of files) {
  if (existsSync(join(ROOT, name))) cpSync(join(ROOT, name), join(EVID, name))
}

const lines = []
const push = line => lines.push(line)
push(`# R2 isolated verification outputs`)
push(`startedAt: ${report.startedAt}`)
push(`finishedAt: ${report.finishedAt}`)
push(`ok: ${report.ok}`)
push(`pluginDir: ${WORKTREE_PLUGIN}`)
push(`tempRoot: ${ROOT} (cleaned after evidence copy)`)
push('')
push('## Checks')
for (const [name, pass] of Object.entries(report.checks)) push(`- ${pass ? 'PASS' : 'FAIL'} ${name}`)
push('')
push('## dump-config')
push(JSON.stringify(report.steps.dumpConfig, null, 2))
push('')
push('## Probe: legacy, settings, Home, skills, whoCanAsk, archive, prompt')
push(JSON.stringify({
  legacy: report.steps.probe.legacy,
  legacyRepair: report.steps.probe.legacyRepair,
  settingsConflict: report.steps.probe.settingsConflict,
  settingsUpdate: report.steps.probe.settingsUpdate,
  resumedPaused: report.steps.probe.resumedPaused,
  ensureHome: report.steps.probe.ensureHome,
  skills: report.steps.probe.skills,
  whoCanAskDeny: report.steps.probe.whoCanAskDeny,
  whoCanAskAllow: report.steps.probe.whoCanAskAllow,
  archiveRestore: report.steps.probe.archiveRestore,
  prompt: report.steps.probe.prompt,
  r1Preserved: report.steps.probe.r1Preserved,
}, null, 2))
push('')
push('## UI check (isolated Web, official shell default)')
push(JSON.stringify(report.steps.ui, null, 2))
push('')
push('## Server warnings mentioning dsh-bots')
push(JSON.stringify(report.steps.serverWarnings, null, 2))
writeFileSync(join(EVID, 'outputs.txt'), lines.join('\n').trimEnd() + '\n')
writeFileSync(join(EVID, 'report.json'), JSON.stringify(report, null, 2) + '\n')

try { rmSync(ROOT, { recursive: true, force: true }) } catch (error) { console.error('cleanup warning:', String(error)) }

console.log(JSON.stringify({ phase: 'r2', ok: report.ok, checks: report.checks, evidenceDir: EVID }, null, 2))
if (!report.ok) process.exit(1)
