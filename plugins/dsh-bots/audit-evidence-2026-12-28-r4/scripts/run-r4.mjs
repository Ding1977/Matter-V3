/**
 * Reproducible isolated R4 runner (Worker / Dispatch: independent top-level
 * worker session + host-only projection + native ctx.worktrees + Agent Channel
 * seams, #183).
 *
 * Creates a disposable HOME / DSH_HOME / Web profile (bundles: dsh-base,
 * dsh-web-app, @matter/dsh-bots, @matter/ui-matter; overlay inserts
 * `@deepseek-ai/dsh-experimental-worktree` for ctx.worktrees; matter
 * controllers in remote mode against a loopback matter-server with a temp
 * SQLite file), a temp git repository (R4_REPO) for native worktrees, a
 * loopback fixture LLM adapter, and a headless Chrome session against the
 * disposable instance. Never touches real ~/.dsh profiles, never calls a real
 * model, never reads or prints credentials.
 *
 * Usage: node run-r4.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const EVID = resolve(SCRIPTS, '..')
const REPO = resolve(EVID, '..', '..', '..')
const DSH = process.env['R4_DSH_BIN'] ?? '/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh'
const DSH_CLI_ROOT = process.env['R4_DSH_CLI_ROOT'] ?? '/tmp/dsh-bots-rc1-cli'
const PROBE = join(SCRIPTS, 'probe-plugin.mjs')
const CHROME = process.env['R4_CHROME'] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PLAYWRIGHT = process.env['R4_PLAYWRIGHT'] ?? '/Users/dylan/.npm-global/lib/node_modules/playwright-core'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'r4-')))
const HOME = join(ROOT, 'home')
const DSH_HOME = join(ROOT, 'dsh-home')
const WS = join(ROOT, 'ws')
const DOCS = join(ROOT, 'docs')
const BOTS = join(ROOT, 'bots')
const WORKTREES = join(ROOT, 'worktrees')
const DB = join(ROOT, 'matter.sqlite')
const GIT_REPO = join(ROOT, 'repo')
const PROFILE_NAME = 'r4iso'
const PROFILE = join(DSH_HOME, 'profiles', PROFILE_NAME)
const PROBE_DIR = join(PROFILE, 'node_modules', '@r4', 'probe')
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

function makeGitRepo(dir) {
  mkdirSync(dir, { recursive: true })
  const run = (args) => {
    const result = spawnSync('git', ['-C', dir, ...args], {
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
      encoding: 'utf8',
    })
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  }
  run(['init', '-b', 'main'])
  run(['config', 'user.email', 'r4@test.local'])
  run(['config', 'user.name', 'R4 Test'])
  writeFileSync(join(dir, 'README.md'), '# R4 fixture repo\n\nIsolated repo for the R4 native worktree run.\n')
  writeFileSync(join(dir, 'src.txt'), 'fixture\n')
  run(['add', '.'])
  run(['commit', '-m', 'initial'])
  // Pre-create a pool path that collides with the fallback scenario's explicit
  // branch name, so `ctx.worktrees.create({ name: 'r4-fallback-branch' })` fails
  // with WORKTREE_ALREADY_EXISTS and the action routes through the gap adapter.
  mkdirSync(join(dir, '.agents', 'worktrees', 'r4-fallback-branch'), { recursive: true })
  writeFileSync(join(dir, '.agents', 'worktrees', '.gitignore'), '*\n')
  return dir
}

const report = { phase: 'r4', startedAt: new Date().toISOString(), checks: {}, steps: {} }
let matter = null
let web = null
let failure = null

try {
  // ── Temp git repo (source checkout for native ctx.worktrees) ─────────────
  makeGitRepo(GIT_REPO)
  report.steps.repo = { path: GIT_REPO }

  // ── Loopback matter-server on a temp SQLite database ──────────────────────
  const bootstrap = parseLines(runNode(['--import', 'tsx', 'packages/api/matter-server/src/cli.ts', 'admin', 'bootstrap', '--db', DB, '--email', 'owner@r4.test', '--name', 'R4 Owner']))
  runNode(['--import', 'tsx', 'packages/api/matter-server/src/cli.ts', 'admin', 'member', 'add', '--db', DB, '--workspace', 'default', '--email', 'bot@r4.test', '--name', 'R4 Bot', '--role', 'member', '--kind', 'agent'])
  const botToken = parseLines(runNode(['--import', 'tsx', 'packages/api/matter-server/src/cli.ts', 'admin', 'token', 'issue', '--db', DB, '--workspace', 'default', '--login', 'bot@r4.test', '--name', 'r4-probe']))
  const ownerToken = bootstrap.token
  const botTokenValue = botToken.token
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

  // ── Isolated profile seed: base + web-app + @matter/dsh-bots + @matter/ui-matter ──
  mkdirSync(join(PROFILE, 'node_modules', '@matter'), { recursive: true })
  mkdirSync(join(PROFILE, 'node_modules', '@deepseek-ai'), { recursive: true })
  writeFileSync(join(PROFILE, 'package.json'), JSON.stringify({
    name: `dsh-profile-${PROFILE_NAME}`,
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@matter/dsh-bots', '@matter/ui-matter'] } },
  }, null, 2) + '\n')
  writeFileSync(join(PROFILE, 'cordis.yml'), '[]\n')
  writeFileSync(join(PROFILE, 'cordis.patch.yml'), '[]\n')
  const links = {
    '@matter/dsh-bots': join(REPO, 'plugins', 'dsh-bots'),
    '@matter/ui-matter': join(REPO, 'packages', 'client', 'ui-matter'),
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
    '@deepseek-ai/dsh-experimental-worktree': join(DSH_CLI_ROOT, 'node_modules', '@deepseek-ai', 'dsh-experimental-worktree'),
  }
  for (const [name, target] of Object.entries(links)) {
    const linkPath = join(PROFILE, 'node_modules', ...name.split('/'))
    mkdirSync(dirname(linkPath), { recursive: true })
    symlinkSync(target, linkPath, 'dir')
  }
  mkdirSync(PROBE_DIR, { recursive: true })
  cpSync(PROBE, join(PROBE_DIR, 'index.js'))
  writeFileSync(join(PROBE_DIR, 'package.json'), JSON.stringify({
    name: '@r4/probe', version: '0.0.0', private: true, type: 'module', main: 'index.js', exports: './index.js',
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
    '    provider: r4-fixture',
    '    model: r4-fixture-model',
    '- id: dsh-bots',
    "  name: '@matter/dsh-bots'",
    '  config:',
    `    botsRoot: ${BOTS}`,
    '    worktree:',
    `      basePath: ${WORKTREES}`,
    '    wake:',
    '      pollMs: 3600000',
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
    '- insert:',
    '    - id: worktree',
    "      name: '@deepseek-ai/dsh-experimental-worktree'",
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
    '    - id: r4-probe',
    "      name: '@r4/probe'",
    '',
  ].join('\n')
  writeFileSync(join(EVID, 'overlay.yml'), overlay)

  // ── Start isolated Web profile with the probe overlay (official shell default) ──
  const child = spawn(DSH, ['--profile', PROFILE_NAME, '--patch', join(EVID, 'overlay.yml'), '--no-open', '--port', '0'], {
    env: baseEnv({
      MATTER_TOKEN: ownerToken,
      MATTER_BOT_PAT: botTokenValue,
      R4_PROBE_OUT: join(ROOT, 'probe-out.json'),
      R4_BOT_MEMBER_ID: 'USR-2',
      R4_REPO: GIT_REPO,
      R4_CWD: GIT_REPO,
      R4_WORKTREES: WORKTREES,
    }),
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
  }, 300_000, 'probe output')
  if (probeOut.error) throw new Error(`probe error: ${JSON.stringify(probeOut.error)}`)
  report.steps.probe = probeOut
  report.checks.probeOk = probeOut.checks?.ok === true

  // ── Headless Chrome UI check against the disposable instance ──
  let ui = { skipped: !existsSync(CHROME) || !existsSync(PLAYWRIGHT) }
  if (!ui.skipped) {
    writeFileSync(join(ROOT, 'ui-context.json'), JSON.stringify({
      issueId: probeOut.issueId, issueTitle: probeOut.issueTitle, projectId: probeOut.projectId,
      emptyIssueId: probeOut.emptyIssueId, emptyIssueTitle: probeOut.emptyIssueTitle,
      botId: probeOut.steps?.bot?.id,
      workerRunId: probeOut.steps?.dispatched?.workerRunId,
      runningWorkerRunId: probeOut.steps?.runningWorker?.workerRunId,
    }))
    const uiRun = spawnSync(process.execPath, [join(SCRIPTS, 'ui-check.cjs')], {
      env: {
        ...process.env,
        R4_URL: `${base}/?token=${encodeURIComponent(token)}`,
        R4_UI_OUT: join(EVID, 'ui-check.json'),
        R4_SHOTS: EVID,
        R4_CONTEXT: join(ROOT, 'ui-context.json'),
        R4_PLAYWRIGHT: PLAYWRIGHT,
        R4_CHROME: CHROME,
      },
      encoding: 'utf8', timeout: 300_000,
    })
    writeFileSync(join(EVID, 'ui-check.txt'), redact((uiRun.stdout ?? '') + (uiRun.stderr ?? '')))
    ui = existsSync(join(EVID, 'ui-check.json')) ? JSON.parse(readFileSync(join(EVID, 'ui-check.json'), 'utf8')) : { error: 'missing ui-check.json' }
  }
  report.steps.ui = ui

  const serverLog = await web.stop()
  web = null
  writeFileSync(join(ROOT, 'server.log'), redact(serverLog))
  report.steps.serverWarnings = redact(serverLog).split('\n').filter(line => /dsh-bots/i.test(line) && /warn|error/i.test(line) && !/worktree-native-fallback/.test(line))
  const matterLogText = redact(matterLog)
  writeFileSync(join(ROOT, 'matter.log'), matterLogText)
  await matter.stop()
  matter = null

  const p = probeOut
  for (const key of [
    'projectAndIssueCreated', 'assignViaBridge', 'dispatchWorkerSingleEntry', 'dispatchToolWorks', 'dispatchIdempotent',
    'workerSucceeded', 'workerRunsFields', 'workerIndependentTopLevel', 'nativeWorktreeUsed',
    'workerProjectionRegistered', 'timelineStepProjected', 'timelineStepProgress', 'timelineReportProjected',
    'reportLinksCarried', 'listWorkerRunsFields', 'budgetExceeded', 'cancelSettled', 'capacityQueuesSecond',
    'capacitySecondRuns', 'restartReconciled', 'fallbackAdapterUsed', 'runningWorkerVisible', 'noTranscriptKeys',
  ]) {
    report.checks[key] = p.checks[key] === true
  }
  report.checks.worktreesServiceAvailable = p.checks.worktreesServiceAvailable === true
  report.checks.uiCheckPassed = ui.skipped !== true && ui.ok === true
    && ui.issueDetailBlocks === true && ui.workersBlockReady === true && ui.runningWorkerShown === true
    && ui.timelineReportShown === true && ui.emptyStateOk === true && ui.lightTheme === true
    && ui.narrowNoOverflow === true && ui.englishCopy === true && ui.slotErrors === 0
    && Array.isArray(ui.consoleErrors) && ui.consoleErrors.length === 0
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
  console.error('R4 RUN FAILED:', JSON.stringify(failure, null, 2))
  console.error('Temporary root kept for inspection:', ROOT)
  process.exit(1)
}

const files = ['probe-out.json', 'ui-check.json', 'ui-check.txt', 'server.log', 'matter.log', 'overlay.yml', 'ui-context.json']
for (const name of files) {
  if (existsSync(join(ROOT, name))) cpSync(join(ROOT, name), join(EVID, name))
}

const lines = []
const push = line => lines.push(line)
push('# R4 isolated verification outputs')
push(`startedAt: ${report.startedAt}`)
push(`finishedAt: ${report.finishedAt}`)
push(`ok: ${report.ok}`)
push(`repo: ${REPO}`)
push(`tempRoot: ${ROOT} (cleaned after evidence copy)`)
push('')
push('## Checks')
for (const [name, pass] of Object.entries(report.checks)) push(`- ${pass ? 'PASS' : 'FAIL'} ${name}`)
push('')
push('## Probe (real Bots dispatch → top-level worker → native worktree → Timeline loop over isolated matter-server)')
push(JSON.stringify({
  issueId: report.steps.probe.issueId, issueTitle: report.steps.probe.issueTitle, projectId: report.steps.probe.projectId,
  checks: report.steps.probe.checks, steps: report.steps.probe.steps,
}, null, 2))
push('')
push('## UI check (isolated Web, official shell default, ISS detail workers block)')
push(JSON.stringify(report.steps.ui, null, 2))
push('')
push('## Server warnings mentioning dsh-bots (non-fallback)')
push(JSON.stringify(report.steps.serverWarnings, null, 2))
writeFileSync(join(EVID, 'outputs.txt'), lines.join('\n').trimEnd() + '\n')
writeFileSync(join(EVID, 'report.json'), JSON.stringify(report, null, 2) + '\n')

try { rmSync(ROOT, { recursive: true, force: true }) } catch (error) { console.error('cleanup warning:', String(error)) }

console.log(JSON.stringify({ phase: 'r4', ok: report.ok, checks: report.checks, evidenceDir: EVID }, null, 2))
if (!report.ok) process.exit(1)
