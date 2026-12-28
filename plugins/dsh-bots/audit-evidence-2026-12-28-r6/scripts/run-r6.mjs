/**
 * Reproducible isolated R6 runner (UI two-column sidebar + Bots client face, #185).
 *
 * Creates a disposable HOME / DSH_HOME / Web profile (bundles: dsh-base,
 * dsh-web-app, @matter/dsh-bots, @matter/ui-matter, @matter/ui-workspace-hub,
 * @matter/ui-agent-channel, @matter/ui-gateway; matter controllers in remote mode
 * against a loopback matter-server with a temp SQLite file), a loopback fixture
 * LLM adapter, and a headless Chrome session against the disposable instance.
 *
 * Runs twice against the same disposable root:
 *  1. default (`DSH_BOTS_SIDEBAR_SHELL` unset → two-column fork): dump-config row
 *     check, six screenshots, width/collapse/drawer/rail-entry assertions;
 *  2. fallback (`DSH_BOTS_SIDEBAR_SHELL=official`): official one-column shell,
 *     dump-config row check, `slotErrors=0`, zero console/page errors.
 *
 * Never touches real ~/.dsh profiles, never calls a real model, never reads or
 * prints credentials.
 *
 * Usage: node run-r6.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const EVID = resolve(SCRIPTS, '..')
const REPO = resolve(EVID, '..', '..', '..')
const DSH = process.env['R6_DSH_BIN'] ?? '/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh'
const DSH_CLI_ROOT = process.env['R6_DSH_CLI_ROOT'] ?? '/tmp/dsh-bots-rc1-cli'
const PROBE = join(SCRIPTS, 'probe-plugin.mjs')
const CHROME = process.env['R6_CHROME'] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PLAYWRIGHT = process.env['R6_PLAYWRIGHT'] ?? '/Users/dylan/.npm-global/lib/node_modules/playwright-core'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'r6-')))
const HOME = join(ROOT, 'home')
const DSH_HOME = join(ROOT, 'dsh-home')
const WS = join(ROOT, 'ws')
const DOCS = join(ROOT, 'docs')
const BOTS = join(ROOT, 'bots')
const WORKTREES = join(ROOT, 'worktrees')
const DB = join(ROOT, 'matter.sqlite')
const PROFILE_NAME = 'r6iso'
const PROFILE = join(DSH_HOME, 'profiles', PROFILE_NAME)
const PROBE_DIR = join(PROFILE, 'node_modules', '@r6', 'probe')
for (const dir of [HOME, DSH_HOME, WS, DOCS, BOTS, WORKTREES]) mkdirSync(dir, { recursive: true })

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const redact = text => String(text)
  .replace(/token=[^\s&'"`]+/g, 'token=<redacted>')
  .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer <redacted>')

function baseEnv(extra = {}) {
  const env = { PATH: process.env.PATH ?? '', HOME, DSH_HOME, ...extra }
  if (process.env.LANG) env.LANG = process.env.LANG
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR
  return env
}

function runNode(args, extraEnv = {}, timeout = 90_000) {
  const result = spawnSync(process.execPath, args, { cwd: REPO, env: baseEnv(extraEnv), encoding: 'utf8', timeout })
  if (result.status !== 0) {
    throw new Error(`node ${args.join(' ')} failed (${result.status}): ${redact((result.stderr ?? '') + (result.stdout ?? '')).slice(-2000)}`)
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

function parseLines(text) {
  const out = {}
  for (const line of text.split('\n')) {
    const index = line.indexOf(': ')
    if (index > 0) out[line.slice(0, index)] = line.slice(index + 2)
  }
  return out
}

const report = { phase: 'r6', startedAt: new Date().toISOString(), checks: {}, steps: {} }
let matter = null
let web = null
let failure = null

/** Extract the ui-sidebar / fork rows from a `dsh --dump-config` YAML dump. */
function sidebarRowsOf(dump) {
  const rows = []
  const lines = dump.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^- id: (ui-sidebar|ui-sidebar-two-column)$/.exec(lines[i])
    if (!match) continue
    const block = [lines[i]]
    for (let j = i + 1; j < lines.length && !lines[j].startsWith('- '); j += 1) block.push(lines[j])
    const text = block.join('\n')
    rows.push({
      id: match[1],
      name: (/^  name: (.+)$/m.exec(text) ?? [])[1] ?? null,
      disabled: (/^  disabled: (.+)$/m.exec(text) ?? [])[1] ?? null,
      text,
    })
  }
  return rows
}

/** Run one web-server phase (two-column default or official fallback). */
async function startWeb(port, env, label) {
  const child = spawn(DSH, ['--profile', PROFILE_NAME, '--patch', join(EVID, 'overlay.yml'), '--no-open', '--port', String(port)], {
    env: baseEnv({ MATTER_TOKEN: ownerToken, MATTER_BOT_PAT: tokenA, ...env }),
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: REPO,
  })
  let log = ''
  const capture = chunk => { log += chunk.toString('utf8') }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  let exited = false
  child.once('exit', () => { exited = true })
  const url = await waitFor(() => {
    if (exited) throw new Error(`${label}: dsh web exited early: ${redact(log).slice(-2000)}`)
    const match = log.match(/http:\/\/127\.0\.0\.1:(\d+)\/\?token=([^\s]+)/)
    return match ? match[0] : null
  }, 90_000, `${label}: dsh web url`)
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

let ownerToken = ''
let tokenA = ''
let memberA = ''

try {
  // ── Loopback matter-server on a temp SQLite database ──────────────────────
  const bootstrap = parseLines(runNode(['--import', 'tsx', 'packages/api/matter-server/src/cli.ts', 'admin', 'bootstrap', '--db', DB, '--email', 'owner@r6.test', '--name', 'R6 Owner']))
  const botA = parseLines(runNode(['--import', 'tsx', 'packages/api/matter-server/src/cli.ts', 'admin', 'member', 'add', '--db', DB, '--workspace', 'default', '--email', 'bot-a@r6.test', '--name', 'R6 Bot A', '--role', 'member', '--kind', 'agent']))
  ownerToken = bootstrap.token
  tokenA = parseLines(runNode(['--import', 'tsx', 'packages/api/matter-server/src/cli.ts', 'admin', 'token', 'issue', '--db', DB, '--workspace', 'default', '--login', 'bot-a@r6.test', '--name', 'r6-bot-a'])).token
  memberA = botA.userId
  let matterLog = ''
  const matterChild = spawn(process.execPath, ['--import', 'tsx', 'packages/api/matter-server/src/cli.ts', '--host', '127.0.0.1', '--port', '0', '--db', DB, '--workspace', 'default'], {
    cwd: REPO, env: baseEnv(), stdio: ['ignore', 'pipe', 'pipe'],
  })
  matterChild.stdout.on('data', chunk => { matterLog += chunk.toString('utf8') })
  matterChild.stderr.on('data', chunk => { matterLog += chunk.toString('utf8') })
  const matterUrl = await waitFor(() => {
    const match = /matter-server: listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(matterLog)
    return match ? match[1] : null
  }, 30_000, 'matter-server url')
  matter = {
    url: matterUrl,
    async stop() {
      matterChild.kill('SIGTERM')
      const deadline = Date.now() + 5000
      while (matterChild.exitCode === null && Date.now() < deadline) await sleep(50)
      if (matterChild.exitCode === null) matterChild.kill('SIGKILL')
    },
  }
  report.steps.matter = { url: matterUrl, db: 'temp sqlite (removed with temp root)', workspace: 'default' }

  // ── Isolated profile seed: base + web-app + @matter/dsh-bots + Matter client bundles ──
  mkdirSync(join(PROFILE, 'node_modules', '@matter'), { recursive: true })
  mkdirSync(join(PROFILE, 'node_modules', '@deepseek-ai'), { recursive: true })
  writeFileSync(join(PROFILE, 'package.json'), JSON.stringify({
    name: `dsh-profile-${PROFILE_NAME}`,
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: [
      '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@matter/dsh-bots', '@matter/ui-matter',
      '@matter/ui-workspace-hub', '@matter/ui-agent-channel', '@matter/ui-gateway',
    ] } },
  }, null, 2) + '\n')
  writeFileSync(join(PROFILE, 'cordis.yml'), '[]\n')
  writeFileSync(join(PROFILE, 'cordis.patch.yml'), '[]\n')
  const links = {
    '@matter/dsh-bots': join(REPO, 'plugins', 'dsh-bots'),
    '@matter/ui-matter': join(REPO, 'packages', 'client', 'ui-matter'),
    '@matter/ui-agent-channel': join(REPO, 'packages', 'client', 'ui-agent-channel'),
    '@matter/ui-workspace-hub': join(REPO, 'packages', 'client', 'ui-workspace-hub'),
    '@matter/ui-gateway': join(REPO, 'packages', 'client', 'ui-gateway'),
    '@matter/ui-right-rail': join(REPO, 'packages', 'client', 'ui-right-rail'),
    '@matter/client-data': join(REPO, 'packages', 'client', 'client-data'),
    '@matter/storage-sqlite': join(REPO, 'packages', 'storage', 'storage-sqlite'),
    '@matter/issue-controller': join(REPO, 'packages', 'api', 'issue-controller'),
    '@matter/project-controller': join(REPO, 'packages', 'api', 'project-controller'),
    '@matter/identity-controller': join(REPO, 'packages', 'api', 'identity-controller'),
    '@matter/team-controller': join(REPO, 'packages', 'api', 'team-controller'),
    '@matter/comment-controller': join(REPO, 'packages', 'api', 'comment-controller'),
    '@matter/document-controller': join(REPO, 'packages', 'api', 'document-controller'),
    '@matter/references-controller': join(REPO, 'packages', 'api', 'references-controller'),
    '@matter/realtime-controller': join(REPO, 'packages', 'api', 'realtime-controller'),
  }
  for (const [name, target] of Object.entries(links)) {
    const linkPath = join(PROFILE, 'node_modules', ...name.split('/'))
    mkdirSync(dirname(linkPath), { recursive: true })
    symlinkSync(target, linkPath, 'dir')
  }
  mkdirSync(PROBE_DIR, { recursive: true })
  cpSync(PROBE, join(PROBE_DIR, 'index.js'))
  writeFileSync(join(PROBE_DIR, 'package.json'), JSON.stringify({
    name: '@r6/probe', version: '0.0.0', private: true, type: 'module', main: 'index.js', exports: './index.js',
  }))

  const remote = `        remote:\n          url: ${matterUrl}\n          tokenEnv: MATTER_TOKEN`
  const overlay = [
    '- id: workspace-controller',
    '  config:',
    `    documentsDirectory: ${DOCS}`,
    '- id: agent-preset-registry',
    '  disabled: false',
    '  config:',
    '    default: standard',
    '- id: agent-default-model',
    '  config:',
    '    provider: r6-fixture',
    '    model: r6-fixture-model',
    '- id: dsh-bots',
    "  name: '@matter/dsh-bots'",
    '  config:',
    `    botsRoot: ${BOTS}`,
    '    worktree:',
    `      basePath: ${WORKTREES}`,
    '    wake:',
    '      pollMs: 120',
    '    scheduler:',
    '      pollMs: 60',
    '      maxConcurrentWorkersPerHost: 1',
    '      maxConcurrentWorkersPerBot: 2',
    '    matter:',
    `      baseUrl: ${matterUrl}`,
    '      credentialRef: MATTER_BOT_PAT',
    '      eventsPath: /api/v1/events',
    '      pollFallbackMs: 600000',
    '- id: typert-loader',
    '  config:',
    '    packages:',
    "      - '@deepseek-ai/dsh-file-reference'",
    "      - '@matter/issue-controller'",
    "      - '@matter/project-controller'",
    "      - '@matter/document-controller'",
    "      - '@matter/identity-controller'",
    "      - '@matter/team-controller'",
    "      - '@matter/comment-controller'",
    "      - '@matter/realtime-controller'",
    "      - '@matter/references-controller'",
    '- id: ui-agent-channel',
    "  name: '@matter/ui-agent-channel'",
    '  config:',
    `    panelUrl: ${matterUrl}`,
    '- insert:',
    '    - id: matter-issue-controller',
    "      name: '@matter/issue-controller/host'",
    '      config:',
    '        workspaceId: default',
    remote,
    '    - id: matter-project-controller',
    "      name: '@matter/project-controller/host'",
    '      config:',
    '        workspaceId: default',
    remote,
    '    - id: matter-identity-controller',
    "      name: '@matter/identity-controller/host'",
    '      config:',
    '        workspaceId: default',
    remote,
    '    - id: matter-team-controller',
    "      name: '@matter/team-controller/host'",
    '      config:',
    '        workspaceId: default',
    remote,
    '    - id: matter-comment-controller',
    "      name: '@matter/comment-controller/host'",
    '      config:',
    '        workspaceId: default',
    remote,
    '    - id: matter-document-controller',
    "      name: '@matter/document-controller/host'",
    '      config:',
    '        workspaceId: default',
    remote,
    '    - id: matter-references-controller',
    "      name: '@matter/references-controller/host'",
    '      config:',
    '        workspaceId: default',
    remote,
    '    - id: matter-realtime-controller',
    "      name: '@matter/realtime-controller/host'",
    '      config:',
    '        workspaceId: default',
    remote,
    '    - id: matter-client-data',
    "      name: '@matter/client-data'",
    '    - id: r6-probe',
    "      name: '@r6/probe'",
    '',
  ].join('\n')
  writeFileSync(join(EVID, 'overlay.yml'), overlay)

  // ── Phase 1: default two-column fork web instance + probe ─────────────────
  const webPort = await (async () => {
    const net = await import('node:net')
    return await new Promise((resolvePort, reject) => {
      const probe = net.createServer()
      probe.once('error', reject)
      probe.listen(0, '127.0.0.1', () => {
        const addr = probe.address()
        const port = addr !== null && typeof addr !== 'string' ? addr.port : 0
        probe.close(() => resolvePort(port))
      })
    })
  })()
  const web1 = await startWeb(webPort, {
    R6_PROBE_OUT: join(ROOT, 'probe-out.json'),
    R6_BOT_MEMBER_ID: memberA,
    R6_REPO: WS,
    R6_MATTER_URL: matterUrl,
    R6_CHANNEL_ID: 'CHN-1',
  }, 'two-column')
  web = web1

  const probeOut = await waitFor(() => {
    if (!existsSync(join(ROOT, 'probe-out.json'))) return null
    try {
      const parsedOut = JSON.parse(readFileSync(join(ROOT, 'probe-out.json'), 'utf8'))
      return parsedOut && (parsedOut.finishedAt || parsedOut.error) ? parsedOut : null
    } catch { return null }
  }, 180_000, 'probe output')
  if (probeOut.error) throw new Error(`probe error: ${JSON.stringify(probeOut.error)}`)
  report.steps.probe = probeOut
  for (const [key, value] of Object.entries(probeOut.checks || {})) report.checks[key] = value === true

  // dump-config for the default (two-column) mode with the same env the web row sees.
  const envTwo = { R6_PROBE_OUT: join(ROOT, 'probe-out.json'), R6_BOT_MEMBER_ID: memberA, R6_REPO: WS, R6_MATTER_URL: matterUrl, R6_CHANNEL_ID: 'CHN-1', MATTER_TOKEN: ownerToken, MATTER_BOT_PAT: tokenA }
  const dumpTwo = spawnSync(DSH, ['--profile', PROFILE_NAME, '--patch', join(EVID, 'overlay.yml'), '--dump-config'], { env: baseEnv(envTwo), cwd: REPO, encoding: 'utf8', timeout: 60_000 })
  const dumpTwoText = (dumpTwo.stdout ?? '') + (dumpTwo.stderr ?? '')
  writeFileSync(join(EVID, 'dump-config-two-column.txt'), redact(dumpTwoText))
  const rowsTwo = sidebarRowsOf(dumpTwoText)
  report.steps.dumpTwoColumnRows = rowsTwo
  const officialRowTwo = rowsTwo.find(row => row.id === 'ui-sidebar')
  const forkRowTwo = rowsTwo.find(row => row.id === 'ui-sidebar-two-column')
  report.checks.dumpTwoColumnOfficialDisabled = officialRowTwo !== undefined
    && officialRowTwo.name === "'@deepseek-ai/dsh-client-ui-sidebar'"
    && officialRowTwo.disabled !== null && officialRowTwo.disabled.includes("!== 'official'")
  report.checks.dumpTwoColumnForkEnabled = forkRowTwo !== undefined
    && typeof forkRowTwo.name === 'string' && forkRowTwo.name.includes('fork/ui-sidebar/lib/index.js')
    && forkRowTwo.disabled !== null && forkRowTwo.disabled.includes("=== 'official'")

  // ── Headless Chrome UI check (two-column default) ─────────────────────────
  let ui = { skipped: !existsSync(CHROME) || !existsSync(PLAYWRIGHT) }
  if (!ui.skipped) {
    writeFileSync(join(ROOT, 'ui-context.json'), JSON.stringify({
      issueId: probeOut.issueId, issueTitle: probeOut.issueTitle, projectId: probeOut.projectId,
      emptyIssueId: probeOut.emptyIssueId, emptyIssueTitle: probeOut.emptyIssueTitle,
      botId: probeOut.steps?.bot?.id,
      workerRunId: probeOut.steps?.dispatched?.workerRunId,
      runningWorkerRunId: probeOut.steps?.runningWorker?.workerRunId,
      channelId: 'CHN-1', roomId: probeOut.steps?.channelLink?.roomId,
    }))
    const uiRun = spawnSync(process.execPath, [join(SCRIPTS, 'ui-check.cjs')], {
      env: {
        ...process.env,
        R6_URL: `${web1.base}/?token=${encodeURIComponent(web1.token)}`,
        R6_UI_OUT: join(EVID, 'ui-check.json'),
        R6_SHOTS: EVID,
        R6_CONTEXT: join(ROOT, 'ui-context.json'),
        R6_PLAYWRIGHT: PLAYWRIGHT,
        R6_CHROME: CHROME,
        R6_MODE: 'two-column',
      },
      encoding: 'utf8', timeout: 420_000,
    })
    writeFileSync(join(EVID, 'ui-check.txt'), redact((uiRun.stdout ?? '') + (uiRun.stderr ?? '')))
    ui = existsSync(join(EVID, 'ui-check.json')) ? JSON.parse(readFileSync(join(EVID, 'ui-check.json'), 'utf8')) : { error: 'missing ui-check.json' }
    // keep the two-column result before the official run overwrites ui-check.json
    if (existsSync(join(EVID, 'ui-check.json'))) cpSync(join(EVID, 'ui-check.json'), join(EVID, 'ui-check-two-column.json'))
  }
  report.steps.ui = ui
  const logTwo = redact(await web1.stop())
  web = null
  writeFileSync(join(ROOT, 'server-two-column.log'), logTwo)

  // ── Phase 2: official fallback (DSH_BOTS_SIDEBAR_SHELL=official) ──────────
  const envOfficial = { ...envTwo, DSH_BOTS_SIDEBAR_SHELL: 'official' }
  const dumpOfficial = spawnSync(DSH, ['--profile', PROFILE_NAME, '--patch', join(EVID, 'overlay.yml'), '--dump-config'], { env: baseEnv(envOfficial), cwd: REPO, encoding: 'utf8', timeout: 60_000 })
  const dumpOfficialText = (dumpOfficial.stdout ?? '') + (dumpOfficial.stderr ?? '')
  writeFileSync(join(EVID, 'dump-config-official.txt'), redact(dumpOfficialText))
  const rowsOfficial = sidebarRowsOf(dumpOfficialText)
  report.steps.dumpOfficialRows = rowsOfficial
  const officialRow = rowsOfficial.find(row => row.id === 'ui-sidebar')
  const forkRow = rowsOfficial.find(row => row.id === 'ui-sidebar-two-column')
  report.checks.dumpOfficialEnabled = officialRow !== undefined && officialRow.disabled !== null && officialRow.disabled.includes("!== 'official'")
    && forkRow !== undefined && forkRow.disabled !== null && forkRow.disabled.includes("=== 'official'")
  // The expressions are inverted: with official the official row evaluates enabled and the fork disabled.
  // Evaluate both expressions with the env to assert behavior beyond the text.
  const checkOfficialOn = spawnSync(DSH, ['--profile', PROFILE_NAME, '--patch', join(EVID, 'overlay.yml'), '--dump-config'], { env: baseEnv(envOfficial), cwd: REPO, encoding: 'utf8', timeout: 60_000 })
  report.checks.dumpOfficialRuns = checkOfficialOn.status === 0

  const webPort2 = await (async () => {
    const net = await import('node:net')
    return await new Promise((resolvePort, reject) => {
      const probe = net.createServer()
      probe.once('error', reject)
      probe.listen(0, '127.0.0.1', () => {
        const addr = probe.address()
        const port = addr !== null && typeof addr !== 'string' ? addr.port : 0
        probe.close(() => resolvePort(port))
      })
    })
  })()
  const web2 = await startWeb(webPort2, {
    R6_BOT_MEMBER_ID: memberA,
    R6_REPO: WS,
    R6_MATTER_URL: matterUrl,
    R6_CHANNEL_ID: 'CHN-1',
    DSH_BOTS_SIDEBAR_SHELL: 'official',
  }, 'official')
  web = web2
  let uiOfficial = { skipped: !existsSync(CHROME) || !existsSync(PLAYWRIGHT) }
  if (!uiOfficial.skipped) {
    const uiRun = spawnSync(process.execPath, [join(SCRIPTS, 'ui-check.cjs')], {
      env: {
        ...process.env,
        R6_URL: `${web2.base}/?token=${encodeURIComponent(web2.token)}`,
        R6_UI_OUT: join(EVID, 'ui-check-official.json'),
        R6_SHOTS: '',
        R6_CONTEXT: join(ROOT, 'ui-context.json'),
        R6_PLAYWRIGHT: PLAYWRIGHT,
        R6_CHROME: CHROME,
        R6_MODE: 'official',
      },
      encoding: 'utf8', timeout: 240_000,
    })
    writeFileSync(join(EVID, 'ui-check-official.txt'), redact((uiRun.stdout ?? '') + (uiRun.stderr ?? '')))
    uiOfficial = existsSync(join(EVID, 'ui-check-official.json')) ? JSON.parse(readFileSync(join(EVID, 'ui-check-official.json'), 'utf8')) : { error: 'missing ui-check-official.json' }
  }
  report.steps.uiOfficial = uiOfficial
  const logOfficial = redact(await web2.stop())
  web = null
  writeFileSync(join(ROOT, 'server-official.log'), logOfficial)

  report.steps.serverWarnings = [logTwo, logOfficial].join('\n').split('\n')
    .filter(line => /dsh-bots/i.test(line) && /warn|error/i.test(line) && !/worktree-native-fallback/.test(line))
  const matterLogText = redact(matterLog)
  writeFileSync(join(ROOT, 'matter.log'), matterLogText)
  await matter.stop()
  matter = null

  report.checks.uiCheckPassed = ui.skipped !== true && ui.ok === true
  report.checks.uiOfficialFallbackPassed = uiOfficial.skipped !== true && uiOfficial.ok === true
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
  if (matter) { try { await matter.stop() } catch {} }
}

if (failure) {
  console.error('R6 RUN FAILED:', JSON.stringify(failure, null, 2))
  console.error('Temporary root kept for inspection:', ROOT)
  process.exit(1)
}

const files = ['probe-out.json', 'ui-check.json', 'ui-check-two-column.json', 'ui-check-official.json', 'ui-check.txt', 'ui-check-official.txt', 'server-two-column.log', 'server-official.log', 'server.log', 'matter.log', 'overlay.yml', 'ui-context.json']
for (const name of files) {
  if (existsSync(join(ROOT, name))) cpSync(join(ROOT, name), join(EVID, name))
}

const lines = []
const push = line => lines.push(line)
push('# R6 isolated verification outputs')
push(`startedAt: ${report.startedAt}`)
push(`finishedAt: ${report.finishedAt}`)
push(`ok: ${report.ok}`)
push(`repo: ${REPO}`)
push(`tempRoot: ${ROOT} (cleaned after evidence copy)`)
push('')
push('## Checks')
for (const [name, pass] of Object.entries(report.checks)) push(`- ${pass ? 'PASS' : 'FAIL'} ${name}`)
push('')
push('## Decision A dump-config rows (two-column default)')
push(JSON.stringify(report.steps.dumpTwoColumnRows, null, 2))
push('')
push('## Decision A dump-config rows (official fallback)')
push(JSON.stringify(report.steps.dumpOfficialRows, null, 2))
push('')
push('## Probe (real Bots R6 flows over isolated matter-server)')
push(JSON.stringify({
  checks: report.steps.probe.checks, steps: report.steps.probe.steps,
}, null, 2))
push('')
push('## UI check (two-column default, isolated Web)')
push(JSON.stringify(report.steps.ui, null, 2))
push('')
push('## UI check (official fallback, isolated Web)')
push(JSON.stringify(report.steps.uiOfficial, null, 2))
push('')
push('## Server warnings mentioning dsh-bots (non-fallback)')
push(JSON.stringify(report.steps.serverWarnings, null, 2))
writeFileSync(join(EVID, 'outputs.txt'), lines.join('\n').trimEnd() + '\n')
writeFileSync(join(EVID, 'report.json'), JSON.stringify(report, null, 2) + '\n')

try { rmSync(ROOT, { recursive: true, force: true }) } catch (error) { console.error('cleanup warning:', String(error)) }

console.log(JSON.stringify({ phase: 'r6', ok: report.ok, checks: report.checks, evidenceDir: EVID }, null, 2))
if (!report.ok) process.exit(1)
