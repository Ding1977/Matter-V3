/**
 * R1 isolated Web UI check (no UI code changes in R1; proves the existing
 * panel still loads on the converged preset/tool surface). Headless Chrome
 * against the disposable profile instance; no real profile or credential.
 */
const { chromium } = require('/Users/dylan/.npm-global/lib/node_modules/playwright-core')
const { writeFileSync } = require('node:fs')

async function main() {
  const url = process.env.R1_URL
  const outFile = process.env.R1_UI_OUT
  if (!url) throw new Error('missing R1_URL')
  const browser = await chromium.launch({
    headless: true,
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'zh-CN' })
  const page = await context.newPage()
  const consoleMessages = []
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') consoleMessages.push(`${message.type()}: ${message.text()}`)
  })
  page.on('pageerror', error => consoleMessages.push(`pageerror: ${error.message}`))
  const result = { url: url.replace(/token=[^&]+/, 'token=<redacted>'), startedAt: new Date().toISOString() }
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(3500)
  const bodyText = await page.locator('body').innerText().catch(() => '')
  result.slotErrors = await page.locator('[data-slot-error]').count()
  result.slotCrashText = /slot entry crashed/.test(bodyText)
  result.botsShellPresent = await page.locator('.dsh-bots-root').count() >= 1
  result.matterBotPresetListed = /Matter Bot|Matter 模式|Matter Bot 模式/.test(bodyText)
  result.consoleMessages = consoleMessages
  result.finishedAt = new Date().toISOString()
  if (outFile) writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n')
  await browser.close()
  if (consoleMessages.length > 0) process.exitCode = 2
}

main().catch(error => {
  console.log(JSON.stringify({ error: { name: error?.name, message: error?.message } }))
  process.exit(1)
})
