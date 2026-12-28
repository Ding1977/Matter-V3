/**
 * Isolated DSH Web UX run for plugins/dsh-mail (audit 2026-12-27).
 *
 * Creates a disposable HOME / DSH_HOME / profile (dsh-base + dsh-web-app +
 * @local/dsh-mail linked to this worktree), starts the loopback mock IMAP+SMTP
 * (mock-servers.mjs), boots DSH Web (0.4.0-rc.1 by default; set UX_DSH_MODE=alpha
 * for the installed 0.4.0-alpha.1 app), and drives headless Chrome via
 * playwright-core. Never touches the real ~/.dsh, real credentials, real
 * mailbox or real model.
 *
 * Usage: node run-ux.mjs   (env: UX_DSH_MODE=rc1|alpha, UX_KEEP=1 to keep tmp dir)
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, copyFileSync, rmSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const EVID = resolve(SCRIPTS, '..')
const MAIL_DIR = resolve(EVID, '..')
const MODE = process.env.UX_DSH_MODE || 'rc1'
const DSH = MODE === 'alpha'
  ? (process.env.UX_DSH_BIN ?? '/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh')
  : (process.env.UX_DSH_BIN ?? '/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh')
const CHROME = process.env.UX_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PLAYWRIGHT = process.env.UX_PLAYWRIGHT ?? '/Users/dylan/.npm-global/lib/node_modules/playwright-core'
const SHOTS = process.env.UX_SHOTS ?? join(EVID, 'shots')
const LOCALE = process.env.UX_LOCALE ?? 'zh-CN'
const THEME = process.env.UX_THEME ?? 'light'
const RUN_TAG = process.env.UX_TAG ?? MODE

const ROOT = process.env.UX_ROOT && existsSync(process.env.UX_ROOT)
  ? realpathSync(process.env.UX_ROOT)
  : realpathSync(mkdtempSync(join(tmpdir(), `mailux-${RUN_TAG}-`)))
const HOME = join(ROOT, 'home')
const DSH_HOME = join(ROOT, 'dsh-home')
const PROFILE_NAME = 'mailux'
const PROFILE = join(DSH_HOME, 'profiles', PROFILE_NAME)
for (const dir of [HOME, DSH_HOME, join(PROFILE, 'node_modules', '@local'), SHOTS]) mkdirSync(dir, { recursive: true })

const sleep = ms => new Promise(r => setTimeout(r, ms))
const redact = t => String(t).replace(/token=[^\s&'"`]+/g, 'token=<redacted>')
const envFor = extra => ({ PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/local/bin', HOME, DSH_HOME, ...extra })
const report = { mode: MODE, tag: RUN_TAG, locale: LOCALE, theme: THEME, root: ROOT, startedAt: new Date().toISOString(), steps: [], checks: {}, screenshots: [] }
const log = (step, detail) => { report.steps.push({ step, detail }); console.log(JSON.stringify({ step, detail })) }
const check = (name, ok, detail) => { report.checks[name] = { ok: !!ok, ...(detail === undefined ? {} : { detail }) }; console.log(JSON.stringify({ check: name, ok: !!ok, detail })) }
const out = process.env.UX_OUT || join(EVID, `run-${RUN_TAG}-report.json`)
const flushReport = () => writeFileSync(out, JSON.stringify(report, null, 1))

let mock = null, web = null, chain = Promise.resolve()

async function startMock() {
  const stateFile = join(ROOT, 'mock-state.json')
  const logFile = join(ROOT, 'mock.log')
  const controlFile = join(ROOT, 'mock-control.json')
  writeFileSync(controlFile, '{}\n')
  const child = spawn('node', [join(SCRIPTS, 'mock-servers.mjs')], {
    env: envFor({ MOCK_STATE: stateFile, MOCK_LOG: logFile, MOCK_CONTROL: controlFile, MOCK_USER: 'owner@example.test', MOCK_PASS: 'fake-mock-pass' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = '', stderr = ''
  const errFile = join(ROOT, 'mock.err.log')
  writeFileSync(errFile, '')
  child.stdout.on('data', c => { stdout += c.toString() })
  child.stderr.on('data', c => { stderr += c.toString(); appendFileSync(errFile, c.toString()) })
  for (let i = 0; i < 100 && !stdout.includes('"ready":true'); i++) await sleep(100)
  if (!stdout.trim()) throw new Error(`mock not ready: ${stderr.slice(-1000)}`)
  const info = JSON.parse(stdout.trim().split('\n')[0])
  const caPath = join(ROOT, 'mock-ca.pem')
  writeFileSync(caPath, Buffer.from(info.caPemBase64, 'base64'))
  mock = { child, info, stateFile, logFile, controlFile, caPath, stop: () => { try { child.kill('SIGTERM') } catch {} } }
  log('mock', { imapPort: info.imapPort, smtpPort: info.smtpPort, uidValidity: info.uidValidity })
  return mock
}

async function seedProfile() {
  writeFileSync(join(PROFILE, 'package.json'), JSON.stringify({
    name: `dsh-profile-${PROFILE_NAME}`, private: true, dependencies: { '@local/dsh-mail': `link:${MAIL_DIR}` },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-mail'] } },
  }, null, 2) + '\n')
  writeFileSync(join(PROFILE, 'cordis.yml'), '[]\n')
  writeFileSync(join(PROFILE, 'cordis.patch.yml'), '[]\n')
  const linkPath = join(PROFILE, 'node_modules', '@local', 'dsh-mail')
  try { rmSync(linkPath, { recursive: true, force: true }) } catch {}
  const { symlinkSync } = await import('node:fs')
  symlinkSync(MAIL_DIR, linkPath, 'dir')
}

async function seedAgentRequestIfAsked() {
  if (process.env.UX_SEED_AGENT !== '1') return
  const dataDir = join(DSH_HOME, 'data', 'dsh-mail')
  mkdirSync(dataDir, { recursive: true })
  const seedOut = join(ROOT, 'agent-seed.json')
  const r = spawnSync(process.execPath, ['--import', 'tsx', join(SCRIPTS, 'seed-agent-request.mts')], {
    env: envFor({ SEED_DATA_DIR: dataDir, SEED_OUT: seedOut }), encoding: 'utf8', timeout: 60000,
  })
  writeFileSync(join(ROOT, 'agent-seed.log'), (r.stdout ?? '') + (r.stderr ?? ''))
  report.agentSeed = r.status === 0 && existsSync(seedOut) ? JSON.parse(readFileSync(seedOut, 'utf8')) : { failed: true, status: r.status, stderr: (r.stderr ?? '').slice(-800) }
  log('agent-seed', report.agentSeed)
}

async function startWeb() {
  const version = spawnSync(DSH, ['--version'], { env: envFor({}), encoding: 'utf8', timeout: 30000 })
  report.dshVersion = (version.stdout || '').trim()
  log('dsh-version', { bin: DSH, version: report.dshVersion, mode: MODE })
  const child = spawn(DSH, ['--profile', PROFILE_NAME, '--no-open', '--port', '0'], {
    env: envFor({ NODE_EXTRA_CA_CERTS: mock.caPath }), stdio: ['ignore', 'pipe', 'pipe'],
  })
  let buffer = ''
  child.stdout.on('data', c => { buffer += c.toString() })
  child.stderr.on('data', c => { buffer += c.toString() })
  let url = null
  for (let i = 0; i < 900 && !url; i++) {
    const m = /http:\/\/127\.0\.0\.1:(\d+)\/\?token=([^\s]+)/.exec(buffer)
    if (m) url = m[0]
    else await sleep(100)
  }
  if (!url) throw new Error(`dsh web did not start: ${redact(buffer).slice(-2000)}`)
  const parsed = new URL(url)
  const base = `http://127.0.0.1:${parsed.port}`
  const token = parsed.searchParams.get('token')
  web = { child, base, token, log: () => buffer, stop: async () => { try { child.kill('SIGTERM') } catch {} ; await sleep(800); try { child.kill('SIGKILL') } catch {} } }
  writeFileSync(join(ROOT, 'dsh-web.log'), redact(buffer))
  log('web-started', { base, pid: child.pid })
  return web
}

// ── Browser helpers ─────────────────────────────────────────────────────────
async function openBrowser() {
  const { createRequire } = await import('node:module')
  const { chromium } = createRequire(import.meta.url)(PLAYWRIGHT)
  const browser = await chromium.launch({ headless: true, executablePath: CHROME, args: ['--no-sandbox'] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: THEME, locale: LOCALE, acceptDownloads: true })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const consoleMsgs = []
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') consoleMsgs.push(`${m.type()}: ${m.text().slice(0, 400)}`) })
  page.on('pageerror', e => consoleMsgs.push(`pageerror: ${e.message.slice(0, 400)}`))
  const nets = []
  page.on('requestfailed', r => nets.push(`requestfailed ${r.method()} ${r.url().replace(/token=[^&]+/, 'token=<redacted>')} ${r.failure()?.errorText}`))
  page.on('response', r => { if (r.status() >= 400) nets.push(`http ${r.status()} ${new URL(r.url()).pathname}`) })
  return { browser, context, page, consoleMsgs, nets }
}

async function shot(page, name, opts = {}) {
  const file = join(SHOTS, name)
  await page.screenshot({ path: file, fullPage: !!opts.fullPage })
  report.screenshots.push(name)
  return name
}

export { report as _report }

// The scenario itself lives in scenario.mjs so variants can reuse the harness.
const scenario = await import('./scenario.mjs')
try {
  await startMock()
  await seedProfile()
  await seedAgentRequestIfAsked()
  await startWeb()
  if (process.env.UX_NO_UI !== '1') {
    const b = await openBrowser()
    try {
      await scenario.run({ ...b, base: web.base, token: web.token, mock, root: ROOT, report, log, check, shot, sleep, mode: MODE, locale: LOCALE })
    } finally {
      report.console = b.consoleMsgs
      report.netFailures = b.nets
      flushReport()
      await b.browser.close().catch(() => {})
    }
  }
  report.finishedAt = new Date().toISOString()
  flushReport()
  if (process.env.UX_KEEP !== '1') { await web.stop(); mock.stop() }
} catch (e) {
  report.error = { message: String(e?.message ?? e), stack: String(e?.stack ?? '').slice(0, 3000) }
  flushReport()
  console.error('RUN ERROR:', report.error.message)
  try { await web?.stop() } catch {}
  try { mock?.stop() } catch {}
  process.exitCode = 1
}
