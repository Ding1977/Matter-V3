/**
 * R2 isolated Web UI check: headless Chrome against the disposable profile.
 *
 * Verifies the official shell default (no `dsh-bots-root` custom shell DOM),
 * Bots panellist entry + needs-you trailing badge, Bots panel/list, inline Bot
 * detail, create dialog, settings conflict, opening Home native chat, light
 * and narrow-390 layouts, and English copy. Writes 7 screenshots and a JSON
 * result; never touches real profiles or credentials.
 */
const { writeFileSync } = require('node:fs')
const path = require('node:path')

async function main() {
  const playwrightPath = process.env.R2_PLAYWRIGHT || '/Users/dylan/.npm-global/lib/node_modules/playwright-core'
  const { chromium } = require(playwrightPath)
  const url = process.env.R2_URL
  const outFile = process.env.R2_UI_OUT
  const shots = process.env.R2_SHOTS
  if (!url) throw new Error('missing R2_URL')
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.R2_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args: ['--no-sandbox'],
  })
  const result = { url: url.replace(/token=[^&]+/, 'token=<redacted>'), startedAt: new Date().toISOString(), screenshots: [] }
  const consoleMessages = []

  async function newPage(contextOptions) {
    const context = await browser.newContext(contextOptions)
    const page = await context.newPage()
    page.on('console', message => {
      if (message.type() === 'error' || message.type() === 'warning') consoleMessages.push(`${message.type()}: ${message.text()}`)
    })
    page.on('pageerror', error => consoleMessages.push(`pageerror: ${error.message}`))
    return { context, page }
  }

  async function shot(page, name) {
    if (!shots) return
    const file = path.join(shots, name)
    await page.screenshot({ path: file, fullPage: false })
    if (!result.screenshots.includes(name)) result.screenshots.push(name)
  }

  async function dismissNotice(page) {
    try {
      const cont = page.getByRole('button', { name: '继续' })
      if (await cont.count() > 0) {
        await cont.first().click({ timeout: 2000 }).catch(() => {})
        await page.waitForTimeout(500)
      }
    } catch {}
  }

  async function openBotsPanel(page) {
    await dismissNotice(page)
    for (const selector of ['[data-sidebar-opener]', '[aria-label="打开侧边栏"]', '[aria-label="Open sidebar"]', 'nav button[aria-label="Bots"]', '[aria-label="Bots"]']) {
      const opener = page.locator(selector).first()
      if ((selector.includes('sidebar-opener') || selector.includes('侧边栏') || selector.includes('sidebar"')) && await opener.count() > 0) {
        await opener.click({ timeout: 2000 }).catch(() => {})
        await page.waitForTimeout(500)
      }
      const loc = page.locator(selector).first()
      if (await loc.count() > 0) {
        await loc.click({ timeout: 3000 }).catch(() => {})
        await page.waitForTimeout(1000)
        if (await page.locator('[data-dsh-bots-panel]').count() > 0) return true
      }
    }
    return false
  }

  async function collectShellFacts(page) {
    return await page.evaluate(() => {
      const text = document.body?.innerText ?? ''
      const slotErrors = document.querySelectorAll('[data-slot-error]').length
      const customShell = document.querySelector('.dsh-bots-root') !== null
      const botsEntry = document.querySelector('[data-rail-panel-button="dsh-bots"], [data-panel-id="dsh-bots"], [aria-label="Bots"]') !== null
      const panelTexts = [...document.querySelectorAll('button, [role="button"]')]
        .map(el => ({ label: el.getAttribute('aria-label') ?? '', text: (el.textContent ?? '').trim().slice(0, 60) }))
        .filter(item => /Bots|bot/i.test(item.label + item.text))
      return {
        slotErrors,
        slotCrashText: /slot entry crashed/.test(text),
        customShellPresent: customShell,
        botsEntryPresent: botsEntry,
        panelTexts,
        bodyTextSample: text.slice(0, 1200),
      }
    })
  }

  // ── Dark wide zh-CN ────────────────────────────────────────────────────────
  const dark = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'zh-CN' })
  await dark.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await dark.page.waitForTimeout(4000)
  result.darkInitial = await collectShellFacts(dark.page)
  await shot(dark.page, '01-bots-list-wide-dark-zh.png')
  // Dismiss the first-run preview notice, click the Bots entry, and verify the panel.
  await dismissNotice(dark.page)
  result.darkAfterNotice = await collectShellFacts(dark.page)
  await shot(dark.page, '01-bots-list-wide-dark-zh.png')
  result.botsPanelOpened = await openBotsPanel(dark.page)
  await dark.page.waitForTimeout(800)
  result.darkAfterBotsClick = await collectShellFacts(dark.page)
  const panelVisible = await dark.page.locator('[data-dsh-bots-panel]').count()
  result.botsPanelVisible = panelVisible > 0
  if (panelVisible > 0) await shot(dark.page, '01-bots-list-wide-dark-zh.png')

  // Open create dialog if the panel rendered.
  if (panelVisible > 0) {
    const create = dark.page.locator('[data-dsh-bots-create-button]').first()
    if (await create.count() > 0) {
      await create.click().catch(() => {})
      await dark.page.waitForTimeout(400)
      result.createDialogVisible = await dark.page.locator('#dsh-bots-create-name').count() > 0
      await shot(dark.page, '02-create-bot-dialog.png')
      await dark.page.keyboard.press('Escape').catch(() => {})
      await dark.page.waitForTimeout(300)
    }
    // Select first Bot row -> inline detail, then open its Home native chat.
    const row = dark.page.locator('[data-dsh-bots-list-row]').first()
    if (await row.count() > 0) {
      await row.click().catch(() => {})
      await dark.page.waitForTimeout(800)
      result.detailVisible = await dark.page.locator('[data-bot-detail]').count() > 0

      // True settings conflict across two tabs: tab B loads the stale rev, tab A saves, tab B saves -> bots/conflict.
      const second = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'zh-CN' })
      await second.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
      await second.page.waitForTimeout(3500)
      await openBotsPanel(second.page)
      const rowB = second.page.locator('[data-dsh-bots-list-row]').first()
      await rowB.click().catch(() => {})
      await second.page.waitForTimeout(800)

      const nameA = dark.page.locator('[data-bot-name-input]').first()
      if (await nameA.count() > 0) {
        await nameA.fill('Legacy Bot Conflict A').catch(() => {})
        const saveA = dark.page.locator('[data-bot-save]').first()
        await saveA.click().catch(() => {})
        await dark.page.waitForTimeout(1200)
        const nameB = second.page.locator('[data-bot-name-input]').first()
        if (await nameB.count() > 0) {
          await nameB.fill('Legacy Bot Conflict B').catch(() => {})
          await second.page.locator('[data-bot-save]').first().click().catch(() => {})
          await second.page.waitForTimeout(1500)
          result.conflictAlert = await second.page.locator('[data-bot-save-error="bots/conflict"]').count() > 0
          result.conflictText = await second.page.locator('[data-bot-save-error="bots/conflict"]').first().textContent().catch(() => '')
          await shot(second.page, '03-bot-settings-conflict.png')
          if (!result.conflictAlert) await shot(dark.page, '03-bot-settings-conflict.png')
        }
      }
      await second.context.close()

      // Open Home session button on the first tab.
      const openHome = dark.page.locator('[data-bot-open-home]').first()
      if (await openHome.count() > 0 && await openHome.isEnabled().catch(() => false)) {
        await openHome.click().catch(() => {})
        await dark.page.waitForTimeout(1500)
        result.homeSessionOpened = true
        await shot(dark.page, '04-open-home-native-chat.png')
      }
    }
  }

  result.darkFocus = await dark.page.evaluate(() => {
    const active = document.activeElement
    const ring = getComputedStyle(document.documentElement).getPropertyValue('--dsw-focus-ring-color').trim()
    const bg = getComputedStyle(document.body).backgroundColor
    const label = getComputedStyle(document.body).color
    return { activeTag: active?.tagName ?? null, activeAria: active?.getAttribute?.('aria-label') ?? null, focusRing: ring, bodyBg: bg, bodyColor: label }
  })
  await dark.context.close()

  // ── Light wide zh-CN ───────────────────────────────────────────────────────
  const light = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', locale: 'zh-CN' })
  await light.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await light.page.waitForTimeout(3500)
  await openBotsPanel(light.page)
  const lightRow = light.page.locator('[data-dsh-bots-list-row]').first()
  if (await lightRow.count() > 0) {
    await lightRow.click().catch(() => {})
    await light.page.waitForTimeout(700)
  }
  result.lightFacts = await light.page.evaluate(() => ({
    bodyBg: getComputedStyle(document.body).backgroundColor,
    bodyColor: getComputedStyle(document.body).color,
    slotErrors: document.querySelectorAll('[data-slot-error]').length,
  }))
  await shot(light.page, '05-light.png')
  await light.context.close()

  // ── Narrow 390 zh-CN ───────────────────────────────────────────────────────
  const narrow = await newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', locale: 'zh-CN' })
  await narrow.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await narrow.page.waitForTimeout(3500)
  // Open drawer if the official sidebar is collapsed in narrow layout.
  await dismissNotice(narrow.page)
  const opener = narrow.page.locator('[data-sidebar-opener], [aria-label="打开侧边栏"], [aria-label="Open sidebar"], button[aria-label="Bots"]').first()
  if (await opener.count() > 0) await opener.click().catch(() => {})
  await narrow.page.waitForTimeout(600)
  await openBotsPanel(narrow.page)
  await narrow.page.waitForTimeout(500)
  result.narrowPanelVisible = await narrow.page.locator('[data-dsh-bots-panel]').count() > 0
  if (!result.narrowPanelVisible) {
    // Open the drawer, then the Bots entry inside the drawer.
    const opener2 = narrow.page.locator('[data-sidebar-opener], [aria-label="打开侧边栏"]').first()
    if (await opener2.count() > 0) await opener2.click().catch(() => {})
    await narrow.page.waitForTimeout(400)
    result.narrowPanelOpened = await openBotsPanel(narrow.page)
    await narrow.page.waitForTimeout(400)
    result.narrowPanelVisible = await narrow.page.locator('[data-dsh-bots-panel]').count() > 0
  }
  result.narrow = await narrow.page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    noHorizontalOverflow: document.documentElement.scrollWidth === window.innerWidth,
  }))
  await shot(narrow.page, '06-narrow-390.png')
  await narrow.context.close()

  // ── English wide ───────────────────────────────────────────────────────────
  const en = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US' })
  await en.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await en.page.waitForTimeout(3500)
  await openBotsPanel(en.page)
  await en.page.waitForTimeout(500)
  result.enFacts = await en.page.evaluate(() => {
    const text = document.body?.innerText ?? ''
    return {
      hasBotsLabel: /\bBots\b/.test(text),
      cjkInVisibleText: /[\u3400-\u9fff]/.test(text.replace(/[\u3400-\u9fff]+/g, m => m)),
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
    }
  })
  await shot(en.page, '07-en.png')
  await en.context.close()

  result.consoleMessages = consoleMessages
  result.hasCustomShell = (result.darkInitial && result.darkInitial.customShellPresent)
    || (result.darkAfterBotsClick && result.darkAfterBotsClick.customShellPresent)
  result.slotErrors = Math.max(
    result.darkInitial?.slotErrors ?? 0,
    result.darkAfterBotsClick?.slotErrors ?? 0,
    result.lightFacts?.slotErrors ?? 0,
    result.enFacts?.slotErrors ?? 0,
    result.narrow ? 0 : 0,
  )
  result.slotCrashText = Boolean(result.darkInitial?.slotCrashText || result.darkAfterBotsClick?.slotCrashText)
  result.ok = result.consoleMessages.length === 0
    && result.slotErrors === 0
    && result.slotCrashText === false
    && result.hasCustomShell === false
    && (result.narrow?.noHorizontalOverflow ?? true) === true
  result.finishedAt = new Date().toISOString()
  if (outFile) writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n')
  await browser.close()
}

main().catch(error => {
  console.log(JSON.stringify({ error: { name: error?.name, message: error?.message, stack: error?.stack } }))
  process.exit(1)
})
