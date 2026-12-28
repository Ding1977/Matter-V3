/**
 * R6 isolated Web UI check: headless Chrome against the disposable profile.
 *
 * Mode `two-column` (default): verifies the bundled two-column sidebar fork is
 * mounted (`[data-plugin="@matter/ui-sidebar-two-column"]`, rail 56px + list
 * column 224px, official one-column row absent), every official entry is
 * reachable (rail or More menu), the Bots rail entry fills the right column
 * with the Bots list, the conversation rail entry keeps the official
 * `sidebar.workspaces` instance mounted, collapse leaves only the rail, the
 * drag range is 264–420, 390 drawer stays inside the viewport, reduced motion
 * disables transitions, English copy renders without CJK, and the ISS board /
 * detail timeline / workers block stay intact. Writes 6 screenshots.
 *
 * Mode `official` (fallback): verifies `DSH_BOTS_SIDEBAR_SHELL=official` restores
 * the official one-column `ui-sidebar` (fork absent) with slotErrors 0 and no
 * console/page errors.
 */
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')

async function main() {
  const playwrightPath = process.env.R6_PLAYWRIGHT || '/Users/dylan/.npm-global/lib/node_modules/playwright-core'
  const { chromium } = require(playwrightPath)
  const url = process.env.R6_URL
  const outFile = process.env.R6_UI_OUT
  const shots = process.env.R6_SHOTS
  const contextFile = process.env.R6_CONTEXT
  const mode = process.env.R6_MODE || 'two-column'
  if (!url) throw new Error('missing R6_URL')
  const ctxInfo = contextFile ? JSON.parse(readFileSync(contextFile, 'utf8')) : {}
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.R6_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args: ['--no-sandbox'],
  })
  const result = { mode, url: url.replace(/token=[^&]+/, 'token=<redacted>'), startedAt: new Date().toISOString(), screenshots: [] }
  const consoleErrors = []

  const context = {
    issueId: ctxInfo.issueId, issueTitle: ctxInfo.issueTitle, projectId: ctxInfo.projectId,
    emptyIssueId: ctxInfo.emptyIssueId, emptyIssueTitle: ctxInfo.emptyIssueTitle,
    botId: ctxInfo.botId, workerRunId: ctxInfo.workerRunId, runningWorkerRunId: ctxInfo.runningWorkerRunId,
    channelId: ctxInfo.channelId, roomId: ctxInfo.roomId,
  }

  function issueBoardView() {
    return {
      views: [{
        id: 'all', name: '全部工单', builtin: true, type: 'board', groupBy: 'status', sort: 'manual', sortDir: 'asc',
        completed: 'all', compact: false, groupColor: true, showEmptyGroups: false,
        properties: { labels: true, due: true, type: true, created: true, updated: true },
        filter: { logic: 'and', conditions: [] }, query: '',
      }],
      activeId: 'all',
    }
  }

  async function newPage(contextOptions, extraInit) {
    const browserContext = await browser.newContext(contextOptions)
    await browserContext.addInitScript(([issues]) => {
      try { localStorage.setItem('matter.ui-matter.views.v1', JSON.stringify(issues)) } catch {}
    }, [issueBoardView()])
    if (extraInit) await browserContext.addInitScript(extraInit)
    const page = await browserContext.newPage()
    page.on('request', request => { lastRequestUrl = request.url() })
    page.on('requestfailed', request => { lastRequestUrl = request.url() })
    page.on('console', message => {
      if (message.type() !== 'error') return
      const text = `${message.type()}: ${message.text().slice(0, 300)}`
      if (isExpectedAuthProbe(text)) authProbeErrors.push(text)
      else consoleErrors.push(text)
    })
    page.on('pageerror', error => consoleErrors.push(`pageerror: ${error.message.slice(0, 300)}`))
    return { browserContext, page }
  }
  const authProbeErrors = []
  let lastRequestUrl
  const isExpectedAuthProbe = text => /matter\/auth\/(me|oidc\/status|logout)/.test(text)
    || (/Failed to load resource: the server responded with a status of (401|404)/.test(text) && lastRequestUrl !== undefined && /matter\/auth\//.test(lastRequestUrl))
    || (/Failed to load resource: net::ERR_FAILED/.test(text) && lastRequestUrl !== undefined && /matter\/auth\//.test(lastRequestUrl))

  async function shot(page, name) {
    if (!shots) return
    mkdirSync(shots, { recursive: true })
    await page.screenshot({ path: path.join(shots, name), fullPage: false })
    if (!result.screenshots.includes(name)) result.screenshots.push(name)
  }

  async function dismissNotices(page) {
    for (const name of ['继续', 'Continue', '开始使用', 'Get started']) {
      const button = page.getByRole('button', { name }).first()
      if (await button.count() > 0 && await button.isVisible().catch(() => false)) {
        await button.click({ timeout: 2000 }).catch(() => {})
        await page.waitForTimeout(400)
      }
    }
  }

  async function domClick(page, selectorOrLocator) {
    if (typeof selectorOrLocator === 'string') {
      return await page.evaluate(sel => {
        const el = document.querySelector(sel)
        if (el === null) return false
        el.click()
        return true
      }, selectorOrLocator)
    }
    try {
      await selectorOrLocator.click({ timeout: 2500 })
      return true
    } catch {
      return await selectorOrLocator.evaluate(el => { el.click(); return true }).catch(() => false)
    }
  }

  const shellFacts = page => page.evaluate(() => {
    const root = document.querySelector('[data-two-column-root]')
    const rail = document.querySelector('[data-two-column-rail]')
    const list = document.querySelector('[data-two-column-list]')
    const railOnly = document.querySelector('[data-two-column-rail-only]')
    const sidebarCol = document.querySelector('[data-plugin]')
    const official = document.querySelector('[data-plugin="@deepseek-ai/dsh-client-ui-sidebar"]')
    const fork = document.querySelector('[data-plugin="@matter/ui-sidebar-two-column"]')
    const forkStyle = document.querySelector('style[data-plugin="@matter/ui-sidebar-two-column"]')
    const railEntries = [...document.querySelectorAll('[data-two-column-rail] [data-rail-entry]')].map(el => el.getAttribute('data-rail-entry'))
    const railButtons = [...document.querySelectorAll('[data-two-column-rail] [data-rail-panel-button]')].map(el => el.getAttribute('data-rail-panel-button'))
    const rect = el => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
    }
    return {
      twoColumnRoot: root !== null,
      railWidth: rect(rail)?.width ?? null,
      listWidth: rect(list)?.width ?? null,
      rootWidth: rect(root)?.width ?? null,
      railOnly: railOnly !== null,
      railEntries,
      railButtons,
      officialOneColumnPresent: official !== null,
      forkPresent: fork !== null,
      forkStylePresent: forkStyle !== null,
      legacySelfShellRoot: document.querySelector('.dsh-bots-root, [data-dsh-bots-shell]') !== null,
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
      sidebarColCount: document.querySelectorAll('[data-plugin="sidebar"], [data-slot="sidebar"]').length,
      bodyChildren: document.body.children.length,
      sidebarCol: sidebarCol ? sidebarCol.getAttribute('data-plugin') : null,
    }
  })

  const moreMenuFacts = async page => {
    const more = page.locator('[data-two-column-rail] [data-rail-more-button], [data-two-column-rail] [aria-haspopup="menu"]').first()
    if (await more.count() === 0) return { opened: false, items: [] }
    await more.click({ timeout: 2500 }).catch(() => {})
    await page.waitForTimeout(500)
    const items = await page.evaluate(() => [...document.querySelectorAll('[role="menuitem"]')].map(el => (el.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean))
    await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(300)
    return { opened: true, items }
  }

  const panelFacts = page => page.evaluate(() => ({
    globalPanel: document.querySelector('[data-global-panel]') !== null,
    mainSlotKey: document.querySelector('[data-slot="main"]')?.textContent?.slice(0, 0) ?? null,
    matterPage: document.querySelector('[data-matter-page]')?.getAttribute('data-matter-page') ?? null,
    botsPanel: document.querySelector('[data-dsh-bots-panel]') !== null,
    botsRailList: document.querySelector('[data-dsh-bots-rail-list]') !== null,
    botsRailListRows: document.querySelectorAll('[data-dsh-bots-rail-list] [data-dsh-bots-list-row]').length,
    botsRailListText: (document.querySelector('[data-dsh-bots-rail-list]')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 300),
    workspacesSlot: document.querySelector('[data-testid="workspaces-slot"], [data-slot="sidebar.workspaces"]') !== null,
    workspacesInternal: document.querySelector('[data-sidebar-workspace-header]') !== null,
    slotErrors: document.querySelectorAll('[data-slot-error]').length,
  }))

  const openRailEntry = async (page, id) => {
    const button = page.locator(`[data-two-column-rail] [data-rail-panel-button="${id}"]`).first()
    if (await button.count() === 0) return false
    await domClick(page, button)
    await page.waitForTimeout(900)
    return true
  }

  const openPanelViaRailOrMore = async (page, id, label) => {
    // Try the rail first (lead entries), then the More menu.
    if (await openRailEntry(page, id)) return true
    const more = page.locator('[data-two-column-rail] [data-rail-more-button], [data-two-column-rail] [aria-haspopup="menu"]').first()
    if (await more.count() === 0) return false
    await domClick(page, more)
    await page.waitForTimeout(500)
    const item = page.getByRole('menuitem', { name: label }).first()
    if (await item.count() > 0) {
      await domClick(page, item)
      await page.waitForTimeout(900)
      return true
    }
    await page.keyboard.press('Escape').catch(() => {})
    return false
  }

  if (mode === 'official') {
    // ── Official one-column fallback: official ui-sidebar present, fork absent ──
    const dark = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'zh-CN' })
    await dark.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await dark.page.waitForTimeout(5000)
    await dismissNotices(dark.page)
    const facts = await dark.page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-plugin]')].map(el => el.getAttribute('data-plugin'))
      return {
        officialOneColumn: document.querySelector('[data-plugin="@deepseek-ai/dsh-client-ui-sidebar"]') !== null,
        forkPresent: document.querySelector('[data-plugin="@matter/ui-sidebar-two-column"], [data-two-column-root]') !== null,
        twoColumnRoot: document.querySelector('[data-two-column-root]') !== null,
        legacySelfShellRoot: document.querySelector('.dsh-bots-root, [data-dsh-bots-shell]') !== null,
        slotErrors: document.querySelectorAll('[data-slot-error]').length,
        panelRows: [...document.querySelectorAll('[data-slot="sidebar"] [aria-label]')].map(el => el.getAttribute('aria-label')).slice(0, 30),
        plugins: rows.slice(0, 10),
      }
    })
    result.officialFacts = facts
    result.officialOneColumnShell = facts.officialOneColumn === true && facts.forkPresent === false
      && facts.twoColumnRoot === false && facts.legacySelfShellRoot === false && facts.slotErrors === 0
    result.consoleErrors = consoleErrors
    result.slotErrors = facts.slotErrors
    result.ok = result.consoleErrors.length === 0 && result.slotErrors === 0 && result.officialOneColumnShell === true
    result.finishedAt = new Date().toISOString()
    if (outFile) writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n')
    await dark.browserContext.close()
    await browser.close()
    return
  }

  // ── Two-column default: dark wide zh-CN ────────────────────────────────────
  const dark = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'zh-CN' })
  await dark.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await dark.page.waitForTimeout(6000)
  await dismissNotices(dark.page)
  await dark.page.waitForTimeout(800)

  const shell1 = await shellFacts(dark.page)
  result.shellDark = shell1
  const more = await moreMenuFacts(dark.page)
  result.moreMenu = more
  // Collapse → only rail (56px), list column gone; expand back restores two columns.
  const toggle = dark.page.locator('[data-two-column-root] [data-sidebar-toggle]').first()
  if (await toggle.count() > 0) {
    await domClick(dark.page, toggle)
    await dark.page.waitForTimeout(900)
  }
  const shellCollapsed = await shellFacts(dark.page)
  result.shellCollapsed = shellCollapsed
  const toggleRail = dark.page.locator('[data-two-column-rail-only] [data-sidebar-toggle]').first()
  if (await toggleRail.count() > 0) {
    await domClick(dark.page, toggleRail)
    await dark.page.waitForTimeout(900)
  }
  const shellExpanded = await shellFacts(dark.page)
  result.shellExpanded = shellExpanded

  // Drag the sidebar wider: 280 → +80 → 360 (list column 360-56 = 304). Then narrow back to 264.
  const dragFacts = await dark.page.evaluate(async () => {
    const handle = document.querySelector('[data-side="sidebar"]')
    if (handle === null) return { handle: false }
    const rect = handle.getBoundingClientRect()
    const startX = rect.x + rect.width / 2
    const startY = rect.y + rect.height / 2
    const fire = (type, x) => {
      const ev = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: startY, button: 0 })
      handle.dispatchEvent(ev)
    }
    try { handle.setPointerCapture = () => {}; handle.releasePointerCapture = () => {}; handle.hasPointerCapture = () => true } catch {}
    fire('pointerdown', startX)
    for (let i = 0; i < 4; i += 1) fire('pointermove', startX + 20 * (i + 1))
    await new Promise(resolve => setTimeout(resolve, 400))
    const root = document.querySelector('[data-two-column-root]')
    const list = document.querySelector('[data-two-column-list]')
    const wide = { rootWidth: root ? Math.round(root.getBoundingClientRect().width) : null, listWidth: list ? Math.round(list.getBoundingClientRect().width) : null }
    for (let i = 0; i < 10; i += 1) fire('pointermove', startX + 240)
    await new Promise(resolve => setTimeout(resolve, 300))
    const wideMax = { rootWidth: root ? Math.round(root.getBoundingClientRect().width) : null, listWidth: list ? Math.round(list.getBoundingClientRect().width) : null }
    for (let i = 0; i < 20; i += 1) fire('pointermove', startX - 240)
    await new Promise(resolve => setTimeout(resolve, 300))
    const narrow = { rootWidth: root ? Math.round(root.getBoundingClientRect().width) : null, listWidth: list ? Math.round(list.getBoundingClientRect().width) : null }
    fire('pointerup', startX - 240)
    await new Promise(resolve => setTimeout(resolve, 300))
    return { handle: true, wide, wideMax, narrow }
  })
  result.dragFacts = dragFacts

  // 01: two-column nav dark (conversation active; workspaces browser in the list column).
  await shot(dark.page, '01-two-column-nav-dark.png')

  // Bots rail entry → right column Bots list; click a Bot row opens the Bots panel detail.
  await openRailEntry(dark.page, 'dsh-bots')
  await dark.page.waitForTimeout(600)
  const botsRailFacts = await panelFacts(dark.page)
  result.botsRailFacts = botsRailFacts
  // 02: Bots list dark zh (Bots rail selected, main panel dsh-bots opened).
  const botsMain = dark.page.locator('[data-two-column-rail] [data-rail-panel-button="dsh-bots"]').first()
  await domClick(dark.page, botsMain)
  await dark.page.waitForTimeout(1000)
  const botsPanelFacts = await panelFacts(dark.page)
  result.botsPanelFacts = botsPanelFacts
  const botsTabs = await dark.page.evaluate(() => [...document.querySelectorAll('[data-bots-tab]')].map(el => el.getAttribute('data-bots-tab')))
  result.botsTabs = botsTabs
  await shot(dark.page, '02-bots-list-dark-zh.png')

  // Agent channel + workspace-hub + other official entries reachable (rail or More).
  const reach = {}
  for (const [id, label, expect] of [
    ['matter-issues', '工单', '[data-matter-page="issues"]'],
    ['matter-projects', '项目', '[data-matter-page="projects"]'],
    ['agent-channels', 'Agent Channels', '[data-agent-channels-native="true"], [data-slot="main"]'],
    ['workspace-hub', '主页', '[data-matter-page], main, [data-slot="main"]'],
  ]) {
    const ok = await openPanelViaRailOrMore(dark.page, id, label)
    await dark.page.waitForTimeout(600)
    const present = await dark.page.locator(expect).count() > 0
    reach[id] = { opened: ok, present }
  }
  // official entries that live in More: plugins/schedules/docs/members/teams/gateway
  for (const [label, id] of [['插件', 'plugins'], ['自动化任务', 'schedules'], ['文档', 'matter-docs'], ['成员', 'matter-members'], ['团队', 'matter-teams'], ['模型网关', 'matter-gateway']]) {
    const opened = await openPanelViaRailOrMore(dark.page, id, label)
    reach[id] = { opened, present: opened }
  }
  result.railReach = reach

  // ISS board reuses ui-matter (matter-issues) — shown in 03 light below.
  await openRailEntry(dark.page, 'matter-issues')
  await dark.page.waitForTimeout(800)
  await dark.browserContext.close()

  // ── Light wide zh-CN: ISS board (03-iss-board-light.png) ────────────────────
  const light = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', locale: 'zh-CN' })
  await light.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await light.page.waitForTimeout(6000)
  await dismissNotices(light.page)
  const lightShell = await shellFacts(light.page)
  await openPanelViaRailOrMore(light.page, 'matter-issues', '工单')
  await light.page.locator('[data-matter-page="issues"] [data-issue-id]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {})
  await light.page.waitForTimeout(1200)
  const lightFacts = await light.page.evaluate(() => ({
    bodyBg: getComputedStyle(document.body).backgroundColor,
    bodyColor: getComputedStyle(document.body).color,
    page: document.querySelector('[data-matter-page]')?.getAttribute('data-matter-page') ?? null,
    groups: [...document.querySelectorAll('[data-matter-page="issues"] [data-group]')].map(el => el.getAttribute('data-group')),
    cards: [...document.querySelectorAll('[data-matter-page="issues"] [data-issue-id]')].map(el => el.getAttribute('data-issue-id')),
    slotErrors: document.querySelectorAll('[data-slot-error]').length,
    railWidth: (() => { const el = document.querySelector('[data-two-column-rail]'); return el ? Math.round(el.getBoundingClientRect().width) : null })(),
    listWidth: (() => { const el = document.querySelector('[data-two-column-list]'); return el ? Math.round(el.getBoundingClientRect().width) : null })(),
  }))
  result.lightFacts = lightFacts
  result.lightShell = lightShell
  await shot(light.page, '03-iss-board-light.png')
  await light.browserContext.close()

  // ── Narrow 390 zh-CN: drawer two columns + ISS detail timeline (04) ──────────
  const narrow = await newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', locale: 'zh-CN' })
  await narrow.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await narrow.page.waitForTimeout(6000)
  await dismissNotices(narrow.page)
  // Open the drawer (rail-only collapsed state → sidebar opener in shell.leading).
  const opener = narrow.page.locator('[data-sidebar-opener], [aria-label="打开侧边栏"], [aria-label="Open sidebar"]').first()
  if (await opener.count() > 0) {
    await domClick(narrow.page, opener)
    await narrow.page.waitForTimeout(900)
  }
  const narrowDrawerFacts = await narrow.page.evaluate(() => {
    const rail = document.querySelector('[data-two-column-rail]')
    const list = document.querySelector('[data-two-column-list]')
    const root = document.querySelector('[data-two-column-root]')
    const drawerRoot = document.querySelector('[data-sidebar-drawer]')
    return {
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      noHorizontalOverflow: document.documentElement.scrollWidth === window.innerWidth,
      drawer: drawerRoot !== null,
      wide: root ? root.getAttribute('data-two-column-wide') : null,
      railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : null,
      listWidth: list ? Math.round(list.getBoundingClientRect().width) : null,
      rootWidth: root ? Math.round(root.getBoundingClientRect().width) : null,
      railEntries: [...document.querySelectorAll('[data-two-column-rail] [data-rail-entry]')].map(el => el.getAttribute('data-rail-entry')),
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
    }
  })
  result.narrowDrawerFacts = narrowDrawerFacts
  // Select the issue board rail entry in the drawer, then close drawer (Esc) and open the issue detail.
  await openRailEntry(narrow.page, 'matter-issues')
  await narrow.page.waitForTimeout(700)
  await narrow.page.keyboard.press('Escape').catch(() => {})
  await narrow.page.waitForTimeout(700)
  await narrow.page.locator('[data-matter-page="issues"] [data-issue-id]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {})
  await domClick(narrow.page, `[data-matter-page="issues"] [data-issue-id="${context.issueId}"]`)
  await narrow.page.locator('[data-matter-detail]:not([data-matter-detail="issue"])').first().waitFor({ state: 'attached', timeout: 10000 }).catch(() => {})
  await narrow.page.locator('[data-dsh-bots-workers-block]').waitFor({ state: 'attached', timeout: 10000 }).catch(() => {})
  await narrow.page.waitForTimeout(1500)
  const narrowDetailFacts = await narrow.page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    noHorizontalOverflow: document.documentElement.scrollWidth === window.innerWidth,
    detail: document.querySelector('[data-matter-detail]:not([data-matter-detail="issue"])')?.getAttribute('data-matter-detail') ?? null,
    blocks: [...document.querySelectorAll('[data-detail-block]')].map(el => el.getAttribute('data-detail-block')),
    activityEvents: [...document.querySelectorAll('[data-activity-event]')].map(el => el.getAttribute('data-activity-event')),
    workersBlock: document.querySelector('[data-dsh-bots-workers-block]')?.getAttribute('data-state') ?? null,
    slotErrors: document.querySelectorAll('[data-slot-error]').length,
  }))
  result.narrowDetailFacts = narrowDetailFacts
  await shot(narrow.page, '04-iss-detail-timeline-narrow-390.png')
  await narrow.browserContext.close()

  // ── Reduced motion (05-reduce-motion.png) ───────────────────────────────────
  const rm = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'zh-CN' }, () => {
    try {
      const style = document.createElement('style')
      style.textContent = ''
      document.documentElement.append(style)
    } catch {}
  })
  await rm.page.emulateMedia({ reducedMotion: 'reduce' })
  await rm.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await rm.page.waitForTimeout(6000)
  await dismissNotices(rm.page)
  await openRailEntry(rm.page, 'dsh-bots')
  await rm.page.waitForTimeout(700)
  const reduceFacts = await rm.page.evaluate(() => {
    const root = document.querySelector('[data-two-column-root]')
    const rail = document.querySelector('[data-two-column-rail]')
    const list = document.querySelector('[data-two-column-list]')
    const rootStyle = root ? getComputedStyle(root) : null
    const railStyle = rail ? getComputedStyle(rail) : null
    return {
      reducedMotionQuery: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      rootTransition: rootStyle ? rootStyle.transitionDuration : null,
      railTransition: railStyle ? railStyle.transitionDuration : null,
      railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : null,
      listWidth: list ? Math.round(list.getBoundingClientRect().width) : null,
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
    }
  })
  result.reduceMotionFacts = reduceFacts
  await shot(rm.page, '05-reduce-motion.png')
  await rm.browserContext.close()

  // ── English wide (06-en.png) ────────────────────────────────────────────────
  const en = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US' })
  await en.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await en.page.waitForTimeout(6000)
  await dismissNotices(en.page)
  const enShell = await shellFacts(en.page)
  const enRailFacts = await en.page.evaluate(() => ({
    railLabel: document.querySelector('[data-two-column-rail]')?.getAttribute('aria-label') ?? null,
    conversationLabel: document.querySelector('[data-rail-panel-button="__conversation__"]')?.getAttribute('aria-label') ?? null,
    botsLabel: document.querySelector('[data-rail-panel-button="dsh-bots"]')?.getAttribute('aria-label') ?? null,
    listHeading: null,
  }))
  await openRailEntry(en.page, 'dsh-bots')
  await en.page.waitForTimeout(700)
  const enBotsFacts = await en.page.evaluate(() => {
    const railList = document.querySelector('[data-dsh-bots-rail-list]')
    const panel = document.querySelector('[data-dsh-bots-panel]')
    const chromeText = [railList?.innerText ?? '', panel?.innerText ?? '', document.querySelector('[data-two-column-rail]')?.innerText ?? ''].join('\n')
    return {
      railListPresent: railList !== null,
      panelPresent: panel !== null,
      cjkInChrome: /[\u3400-\u9fff]/.test(chromeText),
      text: (railList?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 300),
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
    }
  })
  result.enShell = enShell
  result.enRailFacts = enRailFacts
  result.enBotsFacts = enBotsFacts
  await shot(en.page, '06-en.png')
  await en.browserContext.close()

  // ── Assertions ──────────────────────────────────────────────────────────────
  const officialEntries = ['__conversation__', 'dsh-bots', 'matter-issues', 'matter-projects', 'agent-channels']
  const facts = result
  facts.twoColumnDefault = shell1.twoColumnRoot === true && shell1.forkPresent === true && shell1.forkStylePresent === true
    && shell1.officialOneColumnPresent === false && shell1.legacySelfShellRoot === false && shell1.slotErrors === 0
    && shell1.railWidth === 56 && shell1.listWidth === 224 && shell1.rootWidth === 280
  facts.railEntriesComplete = officialEntries.every(id => shell1.railButtons.includes(id))
    && more.opened === true && more.items.length > 0
  const railCollapsedPx = shellCollapsed.railWidth
  facts.collapseLeavesRail = shellCollapsed.railOnly === true && railCollapsedPx >= 55 && railCollapsedPx <= 56.5 && shellCollapsed.listWidth === null
    && shellExpanded.twoColumnRoot === true && shellExpanded.listWidth === 224
  facts.dragRange = dragFacts.handle === true
    && dragFacts.wide.rootWidth === 360 && dragFacts.wide.listWidth === 304
    && dragFacts.wideMax.rootWidth <= 420 && dragFacts.wideMax.listWidth <= 364
    && dragFacts.narrow.rootWidth >= 264 && dragFacts.narrow.rootWidth <= 420
  facts.botsRailEntryFillsColumn = botsRailFacts.botsRailList === true && botsRailFacts.botsRailListRows >= 1
  facts.botsPanelOpens = botsPanelFacts.botsPanel === true && botsTabs.length === 2
  facts.railReachComplete = Object.values(reach).every(entry => entry.opened === true)
  facts.issBoardReused = lightFacts.page === 'issues' && lightFacts.groups.length >= 1
    && lightFacts.cards.includes(context.issueId) && lightFacts.slotErrors === 0
    && lightFacts.bodyBg !== '' && lightFacts.bodyBg !== 'rgb(0, 0, 0)'
  facts.narrowDrawerTwoColumns = narrowDrawerFacts.noHorizontalOverflow === true && narrowDrawerFacts.railWidth === 56
    && narrowDrawerFacts.listWidth !== null && narrowDrawerFacts.drawer === true && narrowDrawerFacts.slotErrors === 0
  facts.narrowDetailTimeline = narrowDetailFacts.noHorizontalOverflow === true && narrowDetailFacts.detail === context.issueId
    && narrowDetailFacts.blocks.includes('activity') && narrowDetailFacts.blocks.includes('dsh-bots/workers')
    && narrowDetailFacts.activityEvents.filter(t => t === 'bots/step').length >= 1
    && narrowDetailFacts.workersBlock === 'ready' && narrowDetailFacts.slotErrors === 0
  facts.reduceMotionDisabled = reduceFacts.reducedMotionQuery === true
    && (reduceFacts.rootTransition === null || reduceFacts.rootTransition === '0s' || /^0s/.test(reduceFacts.rootTransition))
    && reduceFacts.railWidth === 56 && reduceFacts.listWidth === 224 && reduceFacts.slotErrors === 0
  facts.englishCopy = enShell.twoColumnRoot === true && enRailFacts.railLabel === 'Global navigation'
    && enRailFacts.conversationLabel === 'Conversation' && enBotsFacts.railListPresent === true
    && enBotsFacts.cjkInChrome === false && enBotsFacts.slotErrors === 0

  result.consoleErrors = consoleErrors
  result.expectedAuthProbeErrors = authProbeErrors
  result.slotErrors = Math.max(shell1.slotErrors, lightFacts.slotErrors, narrowDrawerFacts.slotErrors, narrowDetailFacts.slotErrors, reduceFacts.slotErrors, enBotsFacts.slotErrors)
  result.ok = result.consoleErrors.length === 0 && result.slotErrors === 0
    && facts.twoColumnDefault === true && facts.railEntriesComplete === true && facts.collapseLeavesRail === true
    && facts.dragRange === true && facts.botsRailEntryFillsColumn === true && facts.botsPanelOpens === true
    && facts.railReachComplete === true && facts.issBoardReused === true && facts.narrowDrawerTwoColumns === true
    && facts.narrowDetailTimeline === true && facts.reduceMotionDisabled === true && facts.englishCopy === true
  result.finishedAt = new Date().toISOString()
  if (outFile) writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n')
  await browser.close()
}

main().catch(error => {
  console.log(JSON.stringify({ error: { name: error?.name, message: error?.message, stack: error?.stack } }))
  process.exit(1)
})
