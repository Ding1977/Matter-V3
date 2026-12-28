/**
 * V1 preset-selector UI check against an isolated DSH Web instance.
 *
 * Opens the login URL in headless Chrome, dismisses the welcome notice and,
 * when the isolated profile has no credentials, the login dialog; then opens
 * the preset selector and records the menu text plus a screenshot. No real
 * profile, credential, or Matter state is touched.
 */
const { chromium } = require('/Users/dylan/.npm-global/lib/node_modules/playwright-core')
const { writeFileSync } = require('node:fs')

async function main() {
  const url = process.env.V0_URL
  const outDir = process.env.V0_OUT_DIR
  const outFile = process.env.V0_UI_OUT
  if (!url || !outDir) throw new Error('missing V0_URL/V0_OUT_DIR')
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

  const result = {
    url: url.replace(/token=[^&]+/, 'token=<redacted>'),
    startedAt: new Date().toISOString(),
  }

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(3000)
  await page.screenshot({ path: `${outDir}/01-initial.png` })

  if (await page.getByRole('button', { name: '继续' }).count()) {
    await page.getByRole('button', { name: '继续' }).click()
    result.welcomeClicked = true
    await page.waitForTimeout(1200)
  } else {
    result.welcomeClicked = false
  }

  // The isolated profile carries no DeepSeek login. Dismiss the login dialog so the
  // preset selector remains reachable; record that the notice was present.
  result.loginDialogVisibleBeforeDismiss = await page.locator('text=登录 DeepSeek 账号').count()
  if (result.loginDialogVisibleBeforeDismiss > 0) {
    const closeButton = page.locator('[role=dialog] button[aria-label*="close" i], [role=dialog] button[aria-label*="关闭"], .UClBqW_root button').first()
    if (await closeButton.count()) {
      await closeButton.click({ force: true }).catch(() => {})
    } else {
      await page.keyboard.press('Escape')
    }
    await page.waitForTimeout(900)
  }
  result.loginDialogVisibleAfterDismiss = await page.locator('text=登录 DeepSeek 账号').count()
  await page.screenshot({ path: `${outDir}/02-after-continue.png` })
  result.afterDismissText = (await page.locator('body').innerText()).slice(0, 2500)

  const seat = page.locator('button[title="选择新任务使用的 Agent 预设"]').first()
  let clicked = false
  let clickedLocatorText = null
  for (const locator of [seat, page.getByRole('button', { name: '标准模式' }), page.getByRole('button', { name: 'Probe Bot' })]) {
    if (await locator.count()) {
      clickedLocatorText = (await locator.first().innerText().catch(() => '')).trim() || 'preset-seat'
      try {
        await locator.first().click({ timeout: 5000 })
        clicked = true
        break
      } catch (error) {
        result.presetClickError = String(error)
      }
    }
  }
  result.presetClicked = clicked
  result.presetButtonText = clickedLocatorText
  await page.waitForTimeout(1200)
  await page.screenshot({ path: `${outDir}/03-preset-menu.png` })

  const menuItems = await page.getByRole('menuitem').allTextContents()
  const options = await page.locator('[role=option]').allTextContents()
  const listbox = await page.locator('[role=listbox]').allTextContents()
  const bodyText = await page.locator('body').innerText()
  const buttonsAfter = await page.getByRole('button').allTextContents()

  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  await browser.close()

  result.menuItems = menuItems
  result.options = options
  result.listbox = listbox
  result.buttonsAfter = buttonsAfter
  result.bodyTail = bodyText.slice(-2500)
  result.probeBotVisibleInMenu = [...menuItems, ...options, ...listbox, ...buttonsAfter, bodyText.split('\n')].some(text => /Probe Bot/.test(text))
  result.consoleMessages = consoleMessages
  result.finishedAt = new Date().toISOString()

  if (outFile) writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n')
  console.log(JSON.stringify(result, null, 2))
}

main().catch(error => {
  console.log(JSON.stringify({ error: { name: error?.name, message: error?.message, stack: error?.stack } }, null, 2))
  process.exit(1)
})
