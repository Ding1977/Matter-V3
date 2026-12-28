/**
 * Isolated DSH 0.4.0-rc.1 Web UI check for `@matter/dsh-bots` (R2 base).
 *
 * Verifies: official shell default (no `.dsh-bots-root`), Bots list entry,
 * real Bot creation through the dialog, inline Bot detail, opening the Home
 * native chat, collapsing the official rail, and (in the custom-shell fallback
 * run via RC1_CUSTOM_URL) the rc.1 WorkspaceBrowser with the `collapsed` owner
 * prop. Writes screenshots + JSON; never touches real profiles/credentials.
 */
const { writeFileSync } = require('node:fs')
const path = require('node:path')

async function main() {
  const playwrightPath = process.env.RC1_PLAYWRIGHT || '/Users/dylan/.npm-global/lib/node_modules/playwright-core'
  const { chromium } = require(playwrightPath)
  const url = process.env.RC1_URL
  const customUrl = process.env.RC1_CUSTOM_URL
  const outFile = process.env.RC1_UI_OUT
  const shots = process.env.RC1_SHOTS
  if (!url) throw new Error('missing RC1_URL')
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.RC1_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args: ['--no-sandbox'],
  })
  const result = { url: url.replace(/token=[^&]+/, 'token=<redacted>'), startedAt: new Date().toISOString(), screenshots: [] }
  const consoleMessages = []
  const pageErrors = []

  async function newPage(contextOptions) {
    const context = await browser.newContext(contextOptions)
    const page = await context.newPage()
    page.on('console', message => {
      if (message.type() === 'error' || message.type() === 'warning') consoleMessages.push(`${message.type()}: ${message.text()}`)
    })
    page.on('pageerror', error => pageErrors.push(`pageerror: ${error.message}`))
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
        for (let i = 0; i < 20; i += 1) {
          if (await cont.count() === 0) break
          await page.waitForTimeout(150)
        }
        await page.waitForTimeout(600)
      }
      // rc.1 exposes a dismissable Sign-in modal ("Get started") on first run in a fresh
      // profile; closing it completes onboarding without credentials or network.
      for (let i = 0; i < 10; i += 1) {
        const closeBtn = page.locator('[role="dialog"] button[aria-label="关闭"], [role="dialog"] button[aria-label="Close"]').first()
        if (await closeBtn.count() === 0) break
        await closeBtn.click({ timeout: 2000 }).catch(() => {})
        await page.waitForTimeout(400)
      }
    } catch {}
  }

  async function openBotsPanel(page) {
    await dismissNotice(page)
    const entry = page.locator('[aria-label="Bots"], button:has-text("Bots")').first()
    if (await entry.count() === 0) return false
    await entry.click({ timeout: 5000 }).catch(() => {})
    for (let i = 0; i < 20; i += 1) {
      if (await page.locator('[data-dsh-bots-panel]').count() > 0) return true
      await page.waitForTimeout(200)
    }
    return false
  }

  async function slotErrors(page) {
    return await page.evaluate(() => [...document.querySelectorAll('[data-slot-error]')].map(e => (e.textContent ?? '').slice(0, 200)))
  }

  // ── Official shell default (rc.1) ─────────────────────────────────────────
  const dark = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'zh-CN' })
  await dark.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await dark.page.waitForTimeout(6000)
  await dismissNotice(dark.page)
  result.initial = await dark.page.evaluate(() => ({
    customShellPresent: document.querySelector('.dsh-bots-root') !== null,
    sidebarCollapsed: document.querySelector('[data-sidebar-collapsed]') !== null,
    slotErrors: document.querySelectorAll('[data-slot-error]').length,
    bodyTextSample: (document.body?.innerText ?? '').slice(0, 800),
  }))
  await shot(dark.page, '01-rc1-official-shell-bots-empty.png')

  result.botsPanelOpened = await openBotsPanel(dark.page)
  result.botsPanelVisible = await dark.page.locator('[data-dsh-bots-panel]').count() > 0
  await dark.page.waitForTimeout(600)
  await shot(dark.page, '02-rc1-bots-panel.png')

  if (result.botsPanelVisible) {
    const create = dark.page.locator('[data-dsh-bots-create-button]').first()
    if (await create.count() > 0) {
      await create.click().catch(() => {})
      await dark.page.waitForTimeout(400)
      result.createDialogVisible = await dark.page.locator('#dsh-bots-create-name').count() > 0
      await shot(dark.page, '03-rc1-create-bot-dialog.png')
      if (result.createDialogVisible) {
        await dark.page.locator('#dsh-bots-create-name').fill('RC1 Probe Bot')
        const submit = dark.page.locator('.dsh-bots-create-form button[type="submit"]').first()
        await submit.click().catch(() => {})
        await dark.page.waitForTimeout(1500)
        result.createdBotVisible = await dark.page.locator('[data-dsh-bots-list-row]', { hasText: 'RC1 Probe Bot' }).count() > 0
        await shot(dark.page, '04-rc1-after-create.png')
      }
    }
    const row = dark.page.locator('[data-dsh-bots-list-row]').first()
    if (await row.count() > 0) {
      await row.click().catch(() => {})
      await dark.page.waitForTimeout(900)
      result.detailVisible = await dark.page.locator('[data-bot-detail]').count() > 0
      await shot(dark.page, '05-rc1-bot-detail.png')
      const openHome = dark.page.locator('[data-bot-open-home]').first()
      if (await openHome.count() > 0 && await openHome.isEnabled().catch(() => false)) {
        await openHome.click().catch(() => {})
        await dark.page.waitForTimeout(1500)
        // Opening the Home session navigates to the native chat: the Bots panel gives way to
        // a conversation surface (composer/textarea) with no slot error.
        result.homeSessionOpened = await dark.page.evaluate(() => {
          const panelGone = document.querySelector('[data-dsh-bots-panel]') === null
          const hasComposer = document.querySelectorAll('textarea, [contenteditable="true"], [class*="composer"]').length > 0
          return panelGone && hasComposer
        })
        await shot(dark.page, '06-rc1-home-opened.png')
      }
    }
  }

  // Collapse the official rail.
  const toggle = dark.page.locator('[data-sidebar-toggle]').first()
  await dismissNotice(dark.page)
  result.officialTogglePresent = await toggle.count() > 0
  if (result.officialTogglePresent) {
    await toggle.click({ timeout: 4000 }).catch(() => {})
    for (let i = 0; i < 15; i += 1) {
      const collapsed = await dark.page.evaluate(() => {
        const frame = document.querySelector('[data-sidebar-collapsed]')
        return frame !== null && frame.getAttribute('data-sidebar-collapsed') === 'true'
      })
      if (collapsed) { result.officialRailCollapsed = true; break }
      await dark.page.waitForTimeout(200)
    }
    if (result.officialRailCollapsed !== true) result.officialRailCollapsed = false
    await shot(dark.page, '07-rc1-official-rail-collapsed.png')
  }
  result.officialSlotErrors = await slotErrors(dark.page)
  await dark.context.close()

  // ── Custom shell fallback (DSH_BOTS_SIDEBAR_SHELL=dsh-bots) ───────────────
  if (customUrl) {
    const fallback = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'zh-CN' })
    await fallback.page.goto(customUrl, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await fallback.page.waitForTimeout(6000)
    await dismissNotice(fallback.page)
    result.custom = await fallback.page.evaluate(() => ({
      customShellPresent: document.querySelector('.dsh-bots-root') !== null,
      wide: document.querySelector('.dsh-bots-root')?.getAttribute('data-wide') ?? null,
      hasWorkspaceSlot: document.querySelector('.dsh-bots-root [data-sidebar-workspace]') !== null
        || document.querySelector('.dsh-bots-root')?.textContent?.includes('工作区') === true,
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
      bodyTextSample: (document.body?.innerText ?? '').slice(0, 500),
    }))
    await shot(fallback.page, '08-rc1-custom-shell-wide.png')
    await dismissNotice(fallback.page)
    const customToggle = fallback.page.locator('[data-dsh-bots-main] [data-sidebar-toggle]').first()
    if (await customToggle.count() > 0) {
      await customToggle.click({ timeout: 4000 }).catch(() => {})
      for (let i = 0; i < 15; i += 1) {
        const wide = await fallback.page.evaluate(() => document.querySelector('.dsh-bots-root')?.getAttribute('data-wide'))
        if (wide === 'false') break
        await fallback.page.waitForTimeout(200)
      }
    }
    result.customCollapsed = await fallback.page.evaluate(() => ({
      wide: document.querySelector('.dsh-bots-root')?.getAttribute('data-wide') ?? null,
      railWorkspace: document.querySelectorAll('[data-dsh-bots-rail-workspace]').length,
      header: document.querySelectorAll('[data-sidebar-workspace-header]').length,
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
      crashText: /slot entry crashed/.test(document.body?.innerText ?? ''),
    }))
    result.customShellCollapsedOwner = result.custom.customShellPresent === true
      && result.customCollapsed.wide === 'false'
      && result.customCollapsed.railWorkspace === 1
      && result.customCollapsed.header === 1
      && result.customCollapsed.slotErrors === 0
      && result.customCollapsed.crashText === false
    await shot(fallback.page, '09-rc1-custom-shell-collapsed.png')
    await fallback.context.close()
  }

  result.slotErrors = Math.max(
    result.initial?.slotErrors ?? 0,
    result.officialSlotErrors?.length ?? 0,
    result.custom?.slotErrors ?? 0,
    result.customCollapsed?.slotErrors ?? 0,
  )
  result.hasCustomShell = result.initial?.customShellPresent === true
  result.consoleMessages = consoleMessages
  result.pageErrors = pageErrors
  result.ok = result.consoleMessages.length === 0
    && result.pageErrors.length === 0
    && result.slotErrors === 0
    && result.hasCustomShell === false
    && result.botsPanelVisible === true
    && result.createDialogVisible === true
    && result.createdBotVisible === true
    && result.detailVisible === true
    && result.homeSessionOpened === true
    && result.officialTogglePresent === true
    && result.officialRailCollapsed === true
    && (customUrl ? result.customShellCollapsedOwner === true : true)
  result.finishedAt = new Date().toISOString()
  if (outFile) writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n')
  await browser.close()
}

main().catch(error => {
  console.log(JSON.stringify({ error: { name: error?.name, message: error?.message, stack: error?.stack } }))
  process.exit(1)
})
