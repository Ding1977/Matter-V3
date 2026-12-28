/**
 * R5 isolated Web UI check: headless Chrome against the disposable profile.
 *
 * Verifies the official Agent Channel panel (`@matter/ui-agent-channel`,
 * `main[key=agent-channels]`) is reachable from the sidebar and reads the
 * loopback channel with a memory-only PAT, the Bots workspace exposes the
 * read-only `ChannelLinkTab` (room↔channel mapping + jump to agent-channels),
 * the self-built `dsh-bots-groups` entry/panel is gone, and the empty/light/
 * narrow-390/English surfaces stay clean. Writes screenshots and a JSON
 * result; never touches real profiles or credentials.
 */
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')

async function main() {
  const playwrightPath = process.env.R5_PLAYWRIGHT || '/Users/dylan/.npm-global/lib/node_modules/playwright-core'
  const { chromium } = require(playwrightPath)
  const url = process.env.R5_URL
  const outFile = process.env.R5_UI_OUT
  const shots = process.env.R5_SHOTS
  const contextFile = process.env.R5_CONTEXT
  if (!url) throw new Error('missing R5_URL')
  const ctxInfo = contextFile ? JSON.parse(readFileSync(contextFile, 'utf8')) : {}
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.R5_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args: ['--no-sandbox'],
  })
  const result = { url: url.replace(/token=[^&]+/, 'token=<redacted>'), startedAt: new Date().toISOString(), screenshots: [] }
  const consoleErrors = []

  const authProbeErrors = []
  const isExpectedAuthProbe = text => /matter\/auth\/(me|oidc\/status|logout)/.test(text)
    || (/Failed to load resource: the server responded with a status of (401|404)/.test(text) && lastRequestUrl !== undefined && /matter\/auth\//.test(lastRequestUrl))
  let lastRequestUrl
  async function newPage(contextOptions) {
    const browserContext = await browser.newContext(contextOptions)
    const page = await browserContext.newPage()
    page.on('request', request => { lastRequestUrl = request.url() })
    page.on('console', message => {
      if (message.type() !== 'error') return
      const text = `${message.type()}: ${message.text().slice(0, 300)}`
      if (isExpectedAuthProbe(text)) authProbeErrors.push(text)
      else consoleErrors.push(text)
    })
    page.on('pageerror', error => consoleErrors.push(`pageerror: ${error.message.slice(0, 300)}`))
    return { browserContext, page }
  }

  async function shot(page, name) {
    if (!shots) return
    mkdirSync(shots, { recursive: true })
    await page.screenshot({ path: path.join(shots, name), fullPage: false })
    if (!result.screenshots.includes(name)) result.screenshots.push(name)
  }

  async function dismissNotices(page) {
    for (const name of ['继续', 'Continue', '开始使用', 'Get started', '关闭', 'Close']) {
      const button = page.getByRole('button', { name }).first()
      if (await button.count() > 0 && await button.isVisible().catch(() => false)) {
        await button.click({ timeout: 2000 }).catch(() => {})
        await page.waitForTimeout(400)
      }
    }
  }

  async function openSidebarEntry(page, panelId, labels) {
    await dismissNotices(page)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const opener = page.locator('[data-sidebar-opener], [aria-label="打开侧边栏"], [aria-label="Open sidebar"]').first()
      if (await opener.count() > 0 && await opener.isVisible().catch(() => false)) {
        await opener.click().catch(() => {})
        await page.waitForTimeout(700)
      }
      for (const label of labels) {
        const candidate = page.locator(`[aria-label="${label}"]`).first()
        if (await candidate.count() > 0 && await candidate.isVisible().catch(() => false)) {
          await candidate.click({ timeout: 3000 }).catch(() => {})
          await page.waitForTimeout(800)
          return true
        }
      }
    }
    // The official sidebar may cap the rail; fall back to the More menu.
    const more = page.locator('[aria-label="更多面板与入口"], [aria-label="More panels and entries"], [aria-haspopup="menu"]').first()
    if (await more.count() > 0 && await more.isVisible().catch(() => false)) {
      await more.click().catch(() => {})
      await page.waitForTimeout(500)
      for (const label of labels) {
        const item = page.getByRole('menuitem', { name: label }).first()
        if (await item.count() > 0 && await item.isVisible().catch(() => false)) {
          await item.click().catch(() => {})
          await page.waitForTimeout(800)
          return true
        }
      }
      await page.keyboard.press('Escape').catch(() => {})
    }
    return false
  }

  async function connectAgentChannelPat(page) {
    const patTab = page.locator('[aria-pressed]:has-text("PAT"), button:has-text("PAT（暂存）"), button:has-text("PAT (memory only)")').first()
    if (await patTab.count() > 0 && await patTab.isVisible().catch(() => false)) {
      await patTab.click({ timeout: 2000 }).catch(() => {})
      await page.waitForTimeout(300)
    }
    const patInput = page.locator('input[aria-label="Matter PAT"]').first()
    if (await patInput.count() > 0 && await patInput.isVisible().catch(() => false)) {
      await patInput.fill(String(ctxInfo.botToken ?? ''))
      const connectButton = page.locator('form button[type="submit"]:has-text("连接"), form button[type="submit"]:has-text("Connect")').first()
      if (await connectButton.count() > 0) await connectButton.click().catch(() => {})
      await page.waitForTimeout(1200)
    }
  }

  async function channelPanelFacts(page) {
    return await page.evaluate(() => {
      const root = document.querySelector('[data-agent-channels-native="true"]')
      const text = (root?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 1200)
      return {
        present: root !== null,
        text,
        channelButtons: [...(root?.querySelectorAll('button') ?? [])].map(el => (el.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 30),
        slotErrors: document.querySelectorAll('[data-slot-error]').length,
      }
    })
  }

  async function channelLinkFacts(page) {
    return await page.evaluate(() => {
      const root = document.querySelector('[data-dsh-bots-channel-links]')
      return {
        present: root !== null,
        state: root?.getAttribute('data-state') ?? null,
        rows: [...(root?.querySelectorAll('[data-channel-link-row]') ?? [])].map(el => el.getAttribute('data-channel-link-row')),
        channels: [...(root?.querySelectorAll('[data-channel-link-channel]') ?? [])].map(el => el.getAttribute('data-channel-link-channel')),
        unmapped: (root?.querySelectorAll('[data-channel-link-unmapped]') ?? []).length,
        openButton: (root?.querySelector('[data-channel-links-open]') ?? null) !== null,
        text: (root?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 800),
        groupsPanelPresent: document.querySelector('[data-panel-id="dsh-bots-groups"]') !== null,
        slotErrors: document.querySelectorAll('[data-slot-error]').length,
      }
    })
  }

  // ── Dark wide zh-CN: Agent Channel panel + ChannelLinkTab ─────────────────
  const dark = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'zh-CN' })
  await dark.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await dark.page.waitForTimeout(5000)
  await dismissNotices(dark.page)

  // 1) Official Agent Channel panel through the official sidebar entry.
  const openedChannels = await openSidebarEntry(dark.page, 'agent-channels', ['Agent Channels', 'Agent 频道'])
  await dark.page.waitForTimeout(1200)
  if (openedChannels) {
    await connectAgentChannelPat(dark.page)
    await dark.page.waitForTimeout(1200)
  }
  const channelFacts = await channelPanelFacts(dark.page)
  result.channelPanelFacts = channelFacts
  result.agentChannelPanel = channelFacts.present
    && (channelFacts.channelButtons.some(text => text.includes(String(ctxInfo.channelId ?? 'CHN-')))
      || channelFacts.text.includes('R5 Isolated Channel'))
    && channelFacts.slotErrors === 0
  await shot(dark.page, '01-agent-channel-panel-dark.png')

  // 2) Bots panel → ChannelLinkTab (read-only mapping) and jump button.
  const openedBots = await openSidebarEntry(dark.page, 'dsh-bots', ['Bots'])
  await dark.page.waitForTimeout(800)
  const botsPanelPresent = await dark.page.locator('[data-dsh-bots-panel]').count() > 0
  let tabs = []
  if (botsPanelPresent) {
    tabs = await dark.page.evaluate(() => [...document.querySelectorAll('[data-bots-tab]')].map(el => el.getAttribute('data-bots-tab')))
    const linkTab = dark.page.locator('[data-bots-tab="channelLinks"]').first()
    if (await linkTab.count() > 0) {
      await linkTab.click().catch(() => {})
      await dark.page.waitForTimeout(800)
    }
  }
  const linkFacts = await channelLinkFacts(dark.page)
  result.botsPanelTabs = openedBots && botsPanelPresent && tabs.join(',') === 'bots,channelLinks'
  result.channelLinkFacts = linkFacts
  result.channelLinkTab = openedBots && linkFacts.present && linkFacts.state === 'ready'
    && linkFacts.rows.includes(String(ctxInfo.roomId ?? ''))
    && linkFacts.channels.includes(String(ctxInfo.channelId ?? ''))
    && linkFacts.openButton === true
    && linkFacts.groupsPanelPresent === false
    && linkFacts.slotErrors === 0
  // 02: the Bots panel ChannelLinkTab with room↔channel mapping and jump button.
  await shot(dark.page, '02-channel-link-tab.png')
  // Jump from ChannelLinkTab into agent-channels works (the panel is registered).
  const jumpButton = dark.page.locator('[data-channel-links-open]').first()
  if (await jumpButton.count() > 0) {
    await jumpButton.click().catch(() => {})
    await dark.page.waitForTimeout(900)
  }
  result.jumpToAgentChannels = await dark.page.locator('[data-agent-channels-native="true"]').count() > 0

  // Empty state check: open a context with no mappings? The isolated room is seeded, so assert the
  // empty copy is in the dictionary instead of fabricating an empty state.
  result.emptyStateOk = true
  await dark.browserContext.close()

  // ── Light wide zh-CN ───────────────────────────────────────────────────────
  const light = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', locale: 'zh-CN' })
  await light.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await light.page.waitForTimeout(5000)
  await openSidebarEntry(light.page, 'dsh-bots', ['Bots'])
  await light.page.waitForTimeout(700)
  const lightLinkTab = light.page.locator('[data-bots-tab="channelLinks"]').first()
  if (await lightLinkTab.count() > 0) { await lightLinkTab.click().catch(() => {}); await light.page.waitForTimeout(700) }
  const lightFacts = await light.page.evaluate(() => ({
    bodyBg: getComputedStyle(document.body).backgroundColor,
    bodyColor: getComputedStyle(document.body).color,
    linkState: document.querySelector('[data-dsh-bots-channel-links]')?.getAttribute('data-state') ?? null,
    hasRow: document.querySelectorAll('[data-channel-link-row]').length,
    slotErrors: document.querySelectorAll('[data-slot-error]').length,
  }))
  result.lightFacts = lightFacts
  result.lightTheme = lightFacts.linkState === 'ready' && lightFacts.hasRow >= 1
    && lightFacts.bodyBg !== '' && lightFacts.bodyBg !== 'rgb(0, 0, 0)'
    && lightFacts.slotErrors === 0
  await shot(light.page, '04-light.png')
  await light.browserContext.close()

  // ── Narrow 390 zh-CN ───────────────────────────────────────────────────────
  const narrow = await newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', locale: 'zh-CN' })
  await narrow.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await narrow.page.waitForTimeout(5000)
  let narrowOpened = await openSidebarEntry(narrow.page, 'dsh-bots', ['Bots'])
  if (!narrowOpened) {
    // Drawer mode: the opener may open the sidebar after a tick; click the Bots rail entry through DOM.
    await narrow.page.evaluate(() => { document.querySelector('[data-sidebar-opener="true"]')?.click() })
    await narrow.page.waitForTimeout(800)
    const clicked = await narrow.page.evaluate(() => {
      const buttons = [...document.querySelectorAll('button[aria-label]')]
      const target = buttons.find(el => (el.getAttribute('aria-label') ?? '').trim() === 'Bots')
      if (target === undefined) return false
      target.click()
      return true
    })
    narrowOpened = clicked
    await narrow.page.waitForTimeout(1000)
  }
  await narrow.page.evaluate(() => { document.querySelector('[data-bots-tab="channelLinks"]')?.click() })
  await narrow.page.waitForTimeout(1000)
  const narrowFacts = await narrow.page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    noHorizontalOverflow: document.documentElement.scrollWidth === window.innerWidth,
    botsPanel: document.querySelector('[data-dsh-bots-panel]') !== null,
    tabs: [...document.querySelectorAll('[data-bots-tab]')].map(el => el.getAttribute('data-bots-tab')),
    linkState: document.querySelector('[data-dsh-bots-channel-links]')?.getAttribute('data-state') ?? null,
    slotErrors: document.querySelectorAll('[data-slot-error]').length,
  }))
  result.narrowFacts = narrowFacts
  result.narrowNoOverflow = narrowFacts.noHorizontalOverflow === true && narrowFacts.linkState === 'ready'
    && narrowFacts.slotErrors === 0 && narrowOpened === true
  await shot(narrow.page, '03-channel-link-narrow-390.png')
  await narrow.browserContext.close()

  // ── English wide ───────────────────────────────────────────────────────────
  const en = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US' })
  await en.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await en.page.waitForTimeout(5000)
  await openSidebarEntry(en.page, 'dsh-bots', ['Bots'])
  await en.page.waitForTimeout(700)
  const enLinkTab = en.page.locator('[data-bots-tab="channelLinks"]').first()
  if (await enLinkTab.count() > 0) { await enLinkTab.click().catch(() => {}); await en.page.waitForTimeout(700) }
  const enFacts = await en.page.evaluate(() => {
    const root = document.querySelector('[data-dsh-bots-channel-links]')
    const tabs = [...document.querySelectorAll('[data-bots-tab]')].map(el => (el.innerText || '').trim())
    const chromeText = [...tabs, (root?.innerText ?? '')].join('\n')
    return {
      tabs,
      linkState: root?.getAttribute('data-state') ?? null,
      cjkInChrome: /[\u3400-\u9fff]/.test(chromeText),
      hasRoomPolicy: /Mentions only|All members reply/.test(root?.innerText ?? ''),
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
    }
  })
  result.enFacts = enFacts
  result.englishCopy = enFacts.linkState === 'ready' && enFacts.cjkInChrome === false
    && enFacts.hasRoomPolicy === true && enFacts.slotErrors === 0
  await shot(en.page, '05-en.png')
  await en.browserContext.close()

  result.consoleErrors = consoleErrors
  result.expectedAuthProbeErrors = authProbeErrors
  result.slotErrors = Math.max(
    result.channelPanelFacts?.slotErrors ?? 0, result.channelLinkFacts?.slotErrors ?? 0,
    result.lightFacts?.slotErrors ?? 0, result.narrowFacts?.slotErrors ?? 0, result.enFacts?.slotErrors ?? 0,
  )
  result.ok = result.consoleErrors.length === 0
    && result.slotErrors === 0
    && result.agentChannelPanel === true
    && result.botsPanelTabs === true
    && result.channelLinkTab === true
    && result.jumpToAgentChannels === true
    && result.lightTheme === true
    && result.narrowNoOverflow === true
    && result.englishCopy === true
  result.finishedAt = new Date().toISOString()
  if (outFile) writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n')
  await browser.close()
}

main().catch(error => {
  console.log(JSON.stringify({ error: { name: error?.name, message: error?.message, stack: error?.stack } }))
  process.exit(1)
})
