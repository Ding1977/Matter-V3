// Isolated real-web-profile verification: same web profile snapshot, temp DSH_HOME/HOME,
// real Chrome headless, captures console/pageerror/server log without writing secrets.
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { chromium } = require('playwright-core')

const APP = '/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
const BIN = '/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const EVIDENCE = '/Users/dylan/orca/workspaces/matter-v3/sunfish/plugins/dsh-bots/audit-evidence-2026-12-26-real-mount-web'
const SRC = path.join(os.homedir(), '.dsh', 'profiles', 'web')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'matter-v3-real-web-check-'))
const home = path.join(temp, 'home')
const dshHome = path.join(temp, 'dsh')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(path.join(dshHome, 'profiles', 'web'), { recursive: true })
fs.cpSync(SRC, path.join(dshHome, 'profiles', 'web'), { recursive: true, verbatimSymlinks: true })

function redact(text) {
  return String(text)
    .replace(/https?:\/\/[^\s"'<>]+/g, (m) => m.replace(/([?&]token=)[^\s&"'<>]+/g, '$1<redacted>'))
    .replace(/token=[^\s&"'<>]+/g, 'token=<redacted>')
}

let matterToken = ''
try {
  matterToken = execFileSync('/bin/launchctl', ['getenv', 'MATTER_TOKEN'], { encoding: 'utf8' }).trim()
} catch {}

const childEnv = {
  ...process.env,
  HOME: home,
  DSH_HOME: dshHome,
  ELECTRON_RUN_AS_NODE: '1'
}
if (matterToken) childEnv.MATTER_TOKEN = matterToken

const child = spawn(APP, [BIN, 'web', '--no-open', '--port', '0'], {
  env: childEnv,
  stdio: ['ignore', 'pipe', 'pipe']
})
let stdout = ''
let stderr = ''
let exited = false
child.stdout.on('data', (d) => { stdout += d.toString() })
child.stderr.on('data', (d) => { stderr += d.toString() })
child.on('exit', () => { exited = true })

function waitForUrl(timeoutMs) {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const timer = setInterval(() => {
      const m = /https?:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/.exec(stdout)
      if (m) {
        clearInterval(timer)
        resolve(m[0].replace(/[)\],.;]+$/, ''))
      } else if (exited) {
        clearInterval(timer)
        reject(new Error('DSH exited before URL: ' + redact(stdout + stderr).slice(-800)))
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer)
        reject(new Error('timeout waiting for DSH URL; log=' + redact(stdout + stderr).slice(-800)))
      }
    }, 100)
  })
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }

async function main() {
  const url = await waitForUrl(60000)
  const port = new URL(url).port
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })
  const page = await context.newPage()
  const consoleMsgs = []
  const pageErrors = []
  const failedRequests = []
  const badResponses = []
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) consoleMsgs.push({ type: m.type(), text: redact(m.text()).slice(0, 600) })
  })
  page.on('pageerror', (e) => pageErrors.push(redact(e.message).slice(0, 600)))
  page.on('requestfailed', (r) => failedRequests.push({ url: redact(r.url()).slice(0, 200), err: r.failure()?.errorText }))
  page.on('response', (r) => { if (r.status() >= 400) badResponses.push({ status: r.status(), url: redact(r.url()).slice(0, 200) }) })
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await page.waitForSelector('.dsh-bots-root', { timeout: 30000 }).catch(() => {})
  await sleep(2500)
  const continueBtn = page.locator('button', { hasText: '继续' }).first()
  if (await continueBtn.count() && await continueBtn.isVisible().catch(() => false)) {
    await continueBtn.click().catch(() => {})
    await sleep(800)
  }
  const state = await page.evaluate(() => ({
    title: document.title,
    url: location.href,
    slotErrors: document.querySelectorAll('[data-slot-error]').length,
    botsRoot: document.querySelectorAll('.dsh-bots-root').length,
    rail: [...document.querySelectorAll('.dsh-bots-rail-item')].map((e) => e.getAttribute('aria-label')),
    sidebarText: (document.querySelector('[data-slot="sidebar"]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 500),
    mainText: (document.querySelector('[data-slot="main"]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 250),
    headButtons: [...document.querySelectorAll('.dsh-bots-head-btn')].map((e) => e.getAttribute('aria-label'))
  }))
  const visible = await page.screenshot({ path: path.join(EVIDENCE, '09-isolated-real-profile-1440-dark.png') })

  // Navigate to Matter panels under the dsh-bots shell to check slot errors after load.
  const clickRail = async (label) => {
    const el = page.locator('.dsh-bots-rail-item', { has: page.locator(`[aria-label="${label}"]`) }).first()
    const fallback = page.locator(`.dsh-bots-rail-item[aria-label="${label}"]`).first()
    if (await fallback.count()) await fallback.click({ force: true }).catch(() => {})
    await sleep(1200)
    return page.evaluate(() => ({
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
      main: (document.querySelector('[data-slot="main"]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 180)
    })).catch(() => ({}))
  }
  const issues = await clickRail('工单')
  await page.screenshot({ path: path.join(EVIDENCE, '10-isolated-issues-1440-dark.png') })
  const board = await clickRail('Bots 看板')
  await page.screenshot({ path: path.join(EVIDENCE, '11-isolated-bots-board-1440-dark.png') })
  const groups = await clickRail('群聊')
  await page.screenshot({ path: path.join(EVIDENCE, '12-isolated-groups-1440-dark.png') })

  // Official fallback shell check: reload is not enough because env is read at DSH start.
  const officialInfo = { skipped: 'covered by separate DSH_BOTS_SIDEBAR_SHELL=official run if launched' }

  await browser.close()
  const summary = {
    port,
    profile: 'isolated copy of ~/.dsh/profiles/web (with @matter/dsh-bots)',
    state,
    clicks: { issues, board, groups },
    consoleErrorsWarnings: consoleMsgs,
    pageErrors,
    failedRequests,
    badResponses
  }
  fs.writeFileSync(path.join(EVIDENCE, 'isolated-playwright-check.json'), JSON.stringify(summary, null, 2) + '\n')
  const serverLog = redact(stdout) + (stderr ? '\n[stderr]\n' + redact(stderr) : '')
  fs.writeFileSync(path.join(EVIDENCE, 'isolated-server-log.txt'), serverLog)
  console.log(JSON.stringify(summary, null, 2))
  console.log('serverLogHasDshBotsWarnError:', /dsh-bots.*(warn|error)|(warn|error).*dsh-bots/i.test(serverLog))
  console.log('serverLogLines:', serverLog.split('\n').filter(Boolean).length)
}

main().catch((e) => {
  console.error('FAILED', redact(e && e.stack || e))
  process.exitCode = 1
}).finally(async () => {
  try { child.kill('SIGTERM') } catch {}
  await sleep(500)
  try { if (!exited) child.kill('SIGKILL') } catch {}
  try { fs.rmSync(temp, { recursive: true, force: true }) } catch {}
})
