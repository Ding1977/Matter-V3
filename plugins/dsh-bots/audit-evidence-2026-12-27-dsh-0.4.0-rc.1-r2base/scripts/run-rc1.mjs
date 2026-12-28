/**
 * Reproducible isolated DSH 0.4.0-rc.1 / R2-base verification runner for
 * `@matter/dsh-bots` (Orca item 126).
 *
 * Uses only a temporary HOME, DSH_HOME, Web profile (bundles: dsh-base,
 * dsh-web-app, @matter/dsh-bots linked to this worktree), working directory,
 * and headless Chrome against the disposable instance; never touches real
 * ~/.dsh profiles, never calls a real model, and never reads or prints
 * credentials.
 *
 * Usage: node run-rc1.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const EVID = resolve(SCRIPTS, '..')
const DSH = process.env['RC1_DSH_BIN'] ?? '/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh'
const PROBE = join(SCRIPTS, 'probe-plugin.mjs')
const PLUGIN_DIR = process.env['RC1_PLUGIN_DIR'] ?? resolve(EVID, '..')
const CHROME = process.env['RC1_CHROME'] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PLAYWRIGHT = process.env['RC1_PLAYWRIGHT'] ?? '/Users/dylan/.npm-global/lib/node_modules/playwright-core'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'rc1-r2base-')))
const HOME = join(ROOT, 'home')
const DSH_HOME = join(ROOT, 'dsh-home')
const WS = join(ROOT, 'ws')
const PROFILE_NAME = 'rc1'
const PROFILE = join(DSH_HOME, 'profiles', PROFILE_NAME)
const PROBE_DIR = join(PROFILE, 'node_modules', '@rc1', 'probe')
for (const dir of [HOME, DSH_HOME, WS, join(ROOT, 'docs')]) mkdirSync(dir, { recursive: true })

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const redact = text => text.replace(/token=[^\s&'"`]+/g, 'token=<redacted>')

function baseEnv(extra = {}) {
  const env = { PATH: process.env.PATH ?? '', HOME, DSH_HOME, ...extra }
  if (process.env.LANG) env.LANG = process.env.LANG
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR
  return env
}

function runDsh(args, extraEnv = {}) {
  const result = spawnSync(DSH, args, { env: baseEnv(extraEnv), encoding: 'utf8', timeout: 90_000 })
  if (result.status !== 0) {
    throw new Error(`dsh ${args.join(' ')} failed (${result.status}): ${redact(result.stderr ?? '').slice(-2000)}`)
  }
  return { stdout: result.stdout, stderr: result.stderr }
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

const report = { phase: 'rc1-r2base', startedAt: new Date().toISOString(), checks: {}, steps: {} }
let web = null
let ui = { skipped: true }
let failure = null

try {
  // ── Version fact ───────────────────────────────────────────────────────────
  const versionRun = runDsh(['--version'])
  report.steps.version = versionRun.stdout.trim()
  report.checks.cliIsRc1 = report.steps.version === '0.4.0-rc.1'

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
  symlinkSync(PLUGIN_DIR, join(PROFILE, 'node_modules', '@matter', 'dsh-bots'), 'dir')

  mkdirSync(PROBE_DIR, { recursive: true })
  cpSync(PROBE, join(PROBE_DIR, 'index.js'))
  writeFileSync(join(PROBE_DIR, 'package.json'), JSON.stringify({
    name: '@rc1/probe', version: '0.0.0', private: true, type: 'module', main: 'index.js', exports: './index.js',
  }))

  const overlay = [
    '- id: workspace-controller',
    '  config:',
    `    documentsDirectory: ${join(ROOT, 'docs')}`,
    '- id: agent-preset-registry',
    '  disabled: false',
    '  config:',
    '    default: standard',
    '- insert:',
    '    - id: rc1-probe',
    "      name: '@rc1/probe'",
    '',
  ].join('\n')
  writeFileSync(join(ROOT, 'overlay.yml'), overlay)
  writeFileSync(join(ROOT, 'custom-overlay.yml'), [
    '- id: workspace-controller',
    '  config:',
    `    documentsDirectory: ${join(ROOT, 'docs')}`,
    '- id: agent-preset-registry',
    '  disabled: false',
    '  config:',
    '    default: standard',
    '',
  ].join('\n'))

  // ── dump-config: no compatibility preflight warnings, dsh-bots rows present ──
  const dump = runDsh(['--profile', PROFILE_NAME, '--dump-config'])
  const dumpConfig = dump.stdout
  const dumpStderr = redact(dump.stderr ?? '')
  writeFileSync(join(EVID, '01-rc1-dump-config.yml'), dumpConfig)
  writeFileSync(join(EVID, '01-rc1-dump-config.stderr.txt'), dumpStderr)
  const dumpLines = dumpConfig.split('\n')
  const uiSidebarIndex = dumpLines.findIndex(line => /^- id: ui-sidebar$/.test(line))
  const uiSidebarBlock = uiSidebarIndex === -1 ? '' : dumpLines.slice(uiSidebarIndex, uiSidebarIndex + 6).join('\n')
  report.steps.dumpConfig = {
    bytes: dumpConfig.length,
    stderr: dumpStderr.trim(),
    compatibilityWarning: /incompatible with dsh|engines\.dsh/i.test(dumpStderr),
    hasPresetMatterBot: dumpConfig.includes('id: matter-bot'),
    hasPresetMatterWorker: dumpConfig.includes('id: matter-worker'),
    hasPresetToolsRow: dumpConfig.includes("'@matter/dsh-bots/preset-tools'"),
    hasUiSidebarRow: uiSidebarIndex !== -1,
    uiSidebarDisabledExpr: /disabled:\s*(.*)/.exec(uiSidebarBlock)?.[1] ?? null,
    uiSidebarDisabledByDefault: /disabled:\s*!!js\s+process\.env\.DSH_BOTS_SIDEBAR_SHELL === 'dsh-bots'/.test(uiSidebarBlock),
    hasBotsBundle: dumpConfig.includes("'@matter/dsh-bots'"),
  }
  report.checks.dumpConfigClean = report.steps.dumpConfig.compatibilityWarning === false
    && report.steps.dumpConfig.stderr === ''
    && report.steps.dumpConfig.hasUiSidebarRow === true
    && report.steps.dumpConfig.uiSidebarDisabledByDefault === true
    && report.steps.dumpConfig.hasBotsBundle === true
    && report.steps.dumpConfig.hasPresetMatterBot === true
    && report.steps.dumpConfig.hasPresetMatterWorker === true
    && report.steps.dumpConfig.hasPresetToolsRow === true

  // ── Start isolated Web profile with the probe overlay (official shell default) ──
  const startWeb = async ({ dshHome, profileName, envExtra, overlayPath = join(ROOT, 'overlay.yml') }) => {
    const child = spawn(DSH, ['--profile', profileName, '--patch', overlayPath, '--no-open', '--port', '0'], {
      env: { PATH: process.env.PATH ?? '', HOME, DSH_HOME: dshHome, ...envExtra },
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
    return {
      base: `http://127.0.0.1:${parsed.port}`,
      token: parsed.searchParams.get('token'),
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
  }

  const seedProfile = (dshHome, profileName) => {
    const profile = join(dshHome, 'profiles', profileName)
    mkdirSync(join(profile, 'node_modules', '@matter'), { recursive: true })
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: `dsh-profile-${profileName}`,
      private: true,
      dependencies: {},
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@matter/dsh-bots'],
        },
      },
    }, null, 2) + '\n')
    writeFileSync(join(profile, 'cordis.yml'), '[]\n')
    writeFileSync(join(profile, 'cordis.patch.yml'), '[]\n')
    symlinkSync(PLUGIN_DIR, join(profile, 'node_modules', '@matter', 'dsh-bots'), 'dir')
  }

  web = await startWeb({
    dshHome: DSH_HOME,
    profileName: PROFILE_NAME,
    envExtra: { RC1_PROBE_OUT: join(ROOT, 'probe-out.json'), RC1_CWD: WS },
  })
  const base = web.base
  const token = web.token

  const probeOut = await waitFor(() => {
    if (!existsSync(join(ROOT, 'probe-out.json'))) return null
    try {
      const parsedOut = JSON.parse(readFileSync(join(ROOT, 'probe-out.json'), 'utf8'))
      return parsedOut && (parsedOut.finishedAt || parsedOut.error) ? parsedOut : null
    } catch { return null }
  }, 120_000, 'probe output')
  if (probeOut.error) throw new Error(`probe error: ${JSON.stringify(probeOut.error)}`)
  report.steps.probe = probeOut
  report.checks.probeOk = probeOut.ok === true

  // ── Second isolated instance: custom shell fallback (`DSH_BOTS_SIDEBAR_SHELL=dsh-bots`) ──
  // Uses a separate DSH_HOME + profile so the custom-shell run keeps its own storage.
  const CUSTOM_DSH_HOME = join(ROOT, 'dsh-home-custom')
  const CUSTOM_PROFILE = 'rc1custom'
  mkdirSync(CUSTOM_DSH_HOME, { recursive: true })
  seedProfile(CUSTOM_DSH_HOME, CUSTOM_PROFILE)
  let customWeb = null
  let customUrl
  try {
    customWeb = await startWeb({
      dshHome: CUSTOM_DSH_HOME,
      profileName: CUSTOM_PROFILE,
      envExtra: { RC1_CWD: WS, DSH_BOTS_SIDEBAR_SHELL: 'dsh-bots' },
      overlayPath: join(ROOT, 'custom-overlay.yml'),
    })
    customUrl = `${customWeb.base}/?token=${encodeURIComponent(customWeb.token)}`
    report.steps.customShellUrl = customUrl.replace(/token=[^&]+/, 'token=<redacted>')

    // ── Headless Chrome UI check: official shell default + Bots list/create/Home + custom shell collapsed ──
    ui = { skipped: !existsSync(CHROME) || !existsSync(PLAYWRIGHT) }
    if (!ui.skipped) {
      const uiRun = spawnSync('node', [join(SCRIPTS, 'ui-check.cjs')], {
        env: {
          ...process.env,
          RC1_URL: `${base}/?token=${encodeURIComponent(token)}`,
          RC1_CUSTOM_URL: customUrl,
          RC1_UI_OUT: join(ROOT, 'ui-check.json'),
          RC1_SHOTS: EVID,
          RC1_PLAYWRIGHT: PLAYWRIGHT,
          RC1_CHROME: CHROME,
          RC1_WS: WS,
        },
        encoding: 'utf8', timeout: 300_000,
      })
      writeFileSync(join(EVID, 'ui-check.txt'), redact((uiRun.stdout ?? '') + (uiRun.stderr ?? '')))
      ui = existsSync(join(ROOT, 'ui-check.json'))
        ? JSON.parse(readFileSync(join(ROOT, 'ui-check.json'), 'utf8'))
        : { error: 'missing ui-check.json' }
    }
    report.steps.ui = ui

    const customLog = await customWeb.stop()
    customWeb = null
    writeFileSync(join(EVID, '02-rc1-custom-shell-server.log'), redact(customLog))
    report.steps.customServerWarnings = redact(customLog).split('\n')
      .filter(line => /dsh-bots/i.test(line) && /warn|error/i.test(line))
  } finally {
    if (customWeb) { try { await customWeb.stop() } catch {} }
  }

  const serverLog = await web.stop()
  web = null
  writeFileSync(join(EVID, '02-rc1-web-server.log'), redact(serverLog))
  report.steps.serverWarnings = redact(serverLog).split('\n')
    .filter(line => /dsh-bots/i.test(line) && /warn|error/i.test(line))

  // ── Checks ────────────────────────────────────────────────────────────────
  const p = report.steps.probe
  report.checks.createBotRealWrite = p.snapshotAfterCreate?.botIds?.includes(p.createdBot?.id) === true
    && p.getBotMatchesCreate === true
    && String(p.createdBot?.homeDir ?? '').startsWith(ROOT)
  report.checks.searchStreamSurface = p.searchSurface?.hasSearchStream === true
    && p.searchSurface?.hasLegacySearch === false
    && p.searchStream?.done?.type === 'done'
    && typeof p.searchStream?.done?.available === 'boolean'
    && typeof p.searchStream?.done?.complete === 'boolean'
    && p.searchStream?.error === null
  report.checks.remotesRespond = p.remotes?.getBoardOk === true
    && p.remotes?.listAutomationsOk === true
    && p.remotes?.listWorkerRunsOk === true
  report.checks.uiCheckPassed = ui.skipped !== true && ui.ok === true
    && ui.botsPanelVisible === true && ui.createDialogVisible === true
    && ui.createdBotVisible === true && ui.detailVisible === true
    && ui.homeSessionOpened === true && ui.customShellCollapsedOwner === true
    && ui.hasCustomShell === false && ui.slotErrors === 0
    && Array.isArray(ui.consoleMessages) && ui.consoleMessages.length === 0
    && Array.isArray(ui.pageErrors) && ui.pageErrors.length === 0
  report.checks.noServerWarnings = report.steps.serverWarnings.length === 0
    && report.steps.customServerWarnings.length === 0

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
  console.error('RC1 RUN FAILED:', JSON.stringify(failure, null, 2))
  console.error('Temporary root kept for inspection:', ROOT)
  process.exit(1)
}

const files = ['probe-out.json', 'overlay.yml', 'ui-check.json', 'ui-check.txt', 'config-dump.txt']
for (const name of files) {
  if (existsSync(join(ROOT, name))) cpSync(join(ROOT, name), join(EVID, name))
}
writeFileSync(join(EVID, '02-rc1-overlay.yml'), readFileSync(join(ROOT, 'overlay.yml')))

const lines = []
const push = line => lines.push(line)
push('# DSH 0.4.0-rc.1 / R2-base isolated verification outputs')
push(`startedAt: ${report.startedAt}`)
push(`finishedAt: ${report.finishedAt}`)
push(`ok: ${report.ok}`)
push(`dshVersion: ${report.steps.version}`)
push(`pluginDir: ${PLUGIN_DIR}`)
push(`tempRoot: ${ROOT} (cleaned after evidence copy)`)
push(`rc1Cli: ${DSH} (installed from https://registry.npmjs.org, @deepseek-ai/dsh@0.4.0-rc.1)`)
push('')
push('## Checks')
for (const [name, pass] of Object.entries(report.checks)) push(`- ${pass ? 'PASS' : 'FAIL'} ${name}`)
push('')
push('## dump-config')
push(JSON.stringify(report.steps.dumpConfig, null, 2))
push('')
push('## Probe (rc.1 Host surface)')
push(JSON.stringify(report.steps.probe, null, 2))
push('')
push('## UI check (isolated Web, official shell default + custom shell fallback)')
push(JSON.stringify(report.steps.ui, null, 2))
push('')
push('## Server warnings mentioning dsh-bots')
push(JSON.stringify(report.steps.serverWarnings, null, 2))
writeFileSync(join(EVID, 'outputs.txt'), lines.join('\n').trimEnd() + '\n')
writeFileSync(join(EVID, 'report.json'), JSON.stringify(report, null, 2) + '\n')

if (process.env['RC1_KEEP'] !== '1') { try { rmSync(ROOT, { recursive: true, force: true }) } catch (error) { console.error('cleanup warning:', String(error)) } }

console.log(JSON.stringify({ phase: 'rc1-r2base', ok: report.ok, checks: report.checks, evidenceDir: EVID }, null, 2))
if (!report.ok) process.exit(1)
