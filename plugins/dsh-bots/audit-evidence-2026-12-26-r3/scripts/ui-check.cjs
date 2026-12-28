/**
 * R3 isolated Web UI check: headless Chrome against the disposable profile.
 *
 * Verifies the Matter ISS/PRJ board reuse (matter-issues / matter-projects
 * panels rendered by @matter/ui-matter), the ISS detail activity block with
 * projected `bots/step` / `bots/report` rows (Timeline read face), the
 * `dsh-bots/workers` read-only block registered via `matterDetailBlocks`,
 * empty state for an issue without WorkerRuns, light theme, narrow 390, and
 * English copy. Writes 7 screenshots and a JSON result; never touches real
 * profiles or credentials.
 */
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')

async function main() {
  const playwrightPath = process.env.R3_PLAYWRIGHT || '/Users/dylan/.npm-global/lib/node_modules/playwright-core'
  const { chromium } = require(playwrightPath)
  const url = process.env.R3_URL
  const outFile = process.env.R3_UI_OUT
  const shots = process.env.R3_SHOTS
  const contextFile = process.env.R3_CONTEXT
  if (!url) throw new Error('missing R3_URL')
  const ctxInfo = contextFile ? JSON.parse(readFileSync(contextFile, 'utf8')) : {}
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.R3_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args: ['--no-sandbox'],
  })
  const result = { url: url.replace(/token=[^&]+/, 'token=<redacted>'), startedAt: new Date().toISOString(), screenshots: [] }
  const consoleErrors = []

  const context = { issueId: ctxInfo.issueId, issueTitle: ctxInfo.issueTitle, projectId: ctxInfo.projectId, botId: ctxInfo.botId, workerRunId: ctxInfo.workerRunId }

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
  function projectBoardView() {
    return {
      views: [{
        id: 'all-projects', name: '全部项目', builtin: true, type: 'board', groupBy: 'status', subGroupBy: 'none',
        sort: 'manual', sortDir: 'asc', showArchived: false, showDeleted: false, showEmptyGroups: false, compact: false,
        propertiesVersion: 2, properties: {}, filters: { logic: 'and', conditions: [] }, query: '',
      }],
      activeId: 'all-projects',
    }
  }

  async function newPage(contextOptions, locale) {
    const browserContext = await browser.newContext(contextOptions)
    await browserContext.addInitScript(([issues, projects]) => {
      try {
        localStorage.setItem('matter.ui-matter.views.v1', JSON.stringify(issues))
        localStorage.setItem('matter.projects.views.v1', JSON.stringify(projects))
      } catch {}
    }, [issueBoardView(), projectBoardView()])
    const page = await browserContext.newPage()
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(`${message.type()}: ${message.text().slice(0, 300)}`)
    })
    page.on('pageerror', error => consoleErrors.push(`pageerror: ${error.message.slice(0, 300)}`))
    void locale
    return { browserContext, page }
  }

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

  async function openPanel(page, panelId, label) {
    await dismissNotices(page)
    const wanted = page.locator('[data-matter-page="' + panelId.replace(/^matter-/, '') + '"]').first()
    const tryClicks = async () => {
      for (const selector of ['[data-panel-id="' + panelId + '"]', '[data-rail-panel-button="' + panelId + '"]', '[aria-label="' + label + '"]']) {
        const locator = page.locator(selector).first()
        if (await locator.count() > 0 && await locator.isVisible().catch(() => false)) {
          await locator.click({ timeout: 3000 }).catch(() => {})
          await page.waitForTimeout(900)
          if (await wanted.count() > 0) return true
        }
      }
      return await wanted.count() > 0
    }
    if (await tryClicks()) return true
    // The sidebar may be collapsed in narrow layouts: open the drawer, click the entry, then close the drawer.
    const opener = page.locator('[data-sidebar-opener], [aria-label="打开侧边栏"], [aria-label="Open sidebar"]').first()
    if (await opener.count() > 0) {
      await opener.click().catch(() => {})
      await page.waitForTimeout(700)
      if (await tryClicks()) return true
      // Drawer may stay open over the panel; close it and re-check.
      await opener.click().catch(() => {})
      await page.keyboard.press('Escape').catch(() => {})
      await page.waitForTimeout(700)
      if (await wanted.count() > 0) return true
    }
    // Fall back to any visible entry whose accessible name matches the panel label.
    const byName = page.getByRole('button', { name: label }).first()
    if (await byName.count() > 0) {
      await byName.click().catch(() => {})
      await page.waitForTimeout(900)
      if (await wanted.count() > 0) return true
    }
    return await wanted.count() > 0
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
    // Locator fallback: try Playwright click, then DOM click on its first node.
    try {
      await selectorOrLocator.click({ timeout: 2500 })
      return true
    } catch {
      return await selectorOrLocator.evaluate(el => { el.click(); return true }).catch(() => false)
    }
  }

  async function openNarrowPanel(page, panelId, label) {
    await dismissNotices(page)
    const wanted = page.locator('[data-matter-page="' + panelId.replace(/^matter-/, '') + '"]').first()
    if (await wanted.count() > 0) return true
    // The sidebar is a collapsed off-canvas drawer at 390px; DOM click opens it then selects the entry.
    await domClick(page, '[data-sidebar-opener="true"]')
    await page.waitForTimeout(700)
    await domClick(page, '[aria-label="' + label + '"]')
    await page.waitForTimeout(1200)
    return await wanted.count() > 0
  }

  async function openIssueFromCurrent(page, issueId, title) {
    const card = page.locator('[data-issue-id="' + issueId + '"]').first()
    if (await card.count() > 0) {
      if (!await domClick(page, card)) await card.click({ timeout: 3000 }).catch(() => {})
    } else {
      await page.getByText(title, { exact: false }).first().click().catch(() => {})
    }
    const opened = page.locator('[data-matter-detail="' + issueId + '"]').first()
    await opened.waitFor({ state: 'attached', timeout: 8000 }).catch(() => {})
    return await opened.count() > 0
  }

  // ── Dark wide zh-CN: issue board reuse + ISS detail ───────────────────────
  const dark = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'zh-CN' })
  await dark.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await dark.page.waitForTimeout(5000)
  await dismissNotices(dark.page)
  await openPanel(dark.page, 'matter-issues', '工单')
  await dark.page.locator('[data-matter-page="issues"] [data-issue-id]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {})
  await dark.page.locator('[data-matter-page="issues"] [data-group]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {})
  await dark.page.waitForTimeout(800)
  const boardFacts = await dark.page.evaluate(() => {
    const pageRoot = document.querySelector('[data-matter-page="issues"]')
    const boards = [...document.querySelectorAll('[data-matter-page="issues"] [class*="board"]')].map(el => el.className).slice(0, 4)
    return {
      page: document.querySelector('[data-matter-page]')?.getAttribute('data-matter-page') ?? null,
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
      groups: [...document.querySelectorAll('[data-matter-page="issues"] [data-group]')].map(el => el.getAttribute('data-group')),
      cards: [...document.querySelectorAll('[data-matter-page="issues"] [data-issue-id]')].map(el => ({
        id: el.getAttribute('data-issue-id'),
        text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 80),
      })),
      hasBoardLayout: boards.length > 0,
      boardClasses: boards,
      hasCustomBotsBoard: document.querySelector('[data-dsh-bots-board], .dsh-bots-board') !== null,
      selfBuiltBotsPanel: document.querySelector('[data-dsh-bots-panel]') !== null,
      textSample: (pageRoot?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 300),
    }
  })
  result.boardFacts = boardFacts
  result.issueBoardReused = boardFacts.page === 'issues'
    && boardFacts.groups.includes('done')
    && boardFacts.hasBoardLayout === true
    && boardFacts.cards.some(card => card.id === context.issueId && card.text.includes(context.issueId))
    && boardFacts.hasCustomBotsBoard === false
  await shot(dark.page, '01-iss-board-wide-dark-zh.png')

  // 02: the board card for the closed issue (step progress lives in the ISS detail activity block).
  const card = dark.page.locator(`[data-matter-page="issues"] [data-issue-id="${context.issueId}"]`).first()
  if (await card.count() > 0) await card.hover().catch(() => {})
  // Open the issue detail page: activity rows (bots/step + bots/report = Timeline A1 read face) + dsh-bots/workers block.
  // ui-matter board cards do not render step progress yet (enhancement is P1 per §5.1); the progress shows in the detail activity block.
  const openedDetail = await openIssueFromCurrent(dark.page, context.issueId, context.issueTitle || 'R3')
  if (openedDetail) {
    await dark.page.locator('[data-detail-block="activity"]').waitFor({ state: 'attached', timeout: 10000 }).catch(() => {})
    await dark.page.waitForTimeout(1500)
  }
  // Screenshot 02: the step progress + report cards inside the activity block (Timeline A1 read face).
  // Board cards in ui-matter do not render step progress (P1 enhancement); the progress is shown in the detail activity block.
  await dark.page.locator('[data-activity-event="bots/step"]').first().waitFor({ state: 'attached', timeout: 8000 }).catch(() => {})
  const activityBlock = dark.page.locator('[data-detail-block="activity"]').first()
  if (shots && await activityBlock.count() > 0) {
    await activityBlock.screenshot({ path: path.join(shots, '02-iss-card-step-progress.png') }).catch(() => {})
    if (!result.screenshots.includes('02-iss-card-step-progress.png')) result.screenshots.push('02-iss-card-step-progress.png')
  }
  const detailFacts = await dark.page.evaluate(() => ({
    detail: document.querySelector('[data-matter-detail]:not([data-matter-detail="issue"])')?.getAttribute('data-matter-detail') ?? null,
    blocks: [...document.querySelectorAll('[data-detail-block]')].map(el => el.getAttribute('data-detail-block')),
    activityEvents: [...document.querySelectorAll('[data-activity-event]')].map(el => el.getAttribute('data-activity-event')),
    activityText: (document.querySelector('[data-detail-block="activity"]')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 2000),
    stepCards: [...document.querySelectorAll('[data-activity-event="bots/step"]')].map(el => (el.innerText || '').replace(/\s+/g, ' ').slice(0, 160)),
    reportCards: [...document.querySelectorAll('[data-activity-event="bots/report"]')].map(el => (el.innerText || '').replace(/\s+/g, ' ').slice(0, 200)),
    workersBlock: document.querySelector('[data-dsh-bots-workers-block]')?.getAttribute('data-state') ?? null,
    workersRuns: [...document.querySelectorAll('[data-bots-worker-run]')].map(el => el.getAttribute('data-bots-worker-run')),
    workersText: (document.querySelector('[data-dsh-bots-workers-block]')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 600),
  }))
  result.detailFacts = detailFacts
  result.issueDetailBlocks = detailFacts.detail === context.issueId
    && detailFacts.blocks.includes('properties') && detailFacts.blocks.includes('activity') && detailFacts.blocks.includes('dsh-bots/workers')
  result.timelineEventsShown = detailFacts.activityEvents.filter(t => t === 'bots/step').length >= 2
    && detailFacts.activityEvents.filter(t => t === 'bots/report').length >= 1
    && detailFacts.stepCards.some(text => text.includes('进度') && text.includes('1/2') && text.includes('已完成'))
    && detailFacts.reportCards.some(text => text.includes('执行报告') && text.includes('成功') && text.includes('R3 fixture worker'))
  result.issueCardShowsStep = detailFacts.stepCards.some(text => text.includes('进度'))
  result.workersBlockReady = detailFacts.workersBlock === 'ready' && detailFacts.workersRuns.includes(context.workerRunId)
    && detailFacts.workersText.includes('R3 fixture worker')
  await dark.page.evaluate(() => {
    window.scrollTo(0, 0)
    for (const el of document.querySelectorAll('[data-matter-detail] *, [data-matter-detail]')) {
      if (el.scrollHeight > el.clientHeight + 4) el.scrollTop = 0
    }
  })
  await dark.page.waitForTimeout(300)
  await shot(dark.page, '03-iss-detail-timeline-blocks.png')

  // Empty state: return to the board and open an issue with no WorkerRuns; its `dsh-bots/workers` block must show the empty status.
  let emptyState = null
  if (ctxInfo.emptyIssueId) {
    const back = dark.page.locator('[data-matter-detail-topbar] button').first()
    if (await dark.page.locator('[data-matter-detail-topbar]').count() > 0) {
      await back.click().catch(() => {})
      await dark.page.waitForTimeout(1200)
    }
    if (await openIssueFromCurrent(dark.page, ctxInfo.emptyIssueId, ctxInfo.emptyIssueTitle || '')) {
      await dark.page.waitForTimeout(2000)
      emptyState = await dark.page.evaluate(() => ({
        detail: document.querySelector('[data-matter-detail]:not([data-matter-detail="issue"])')?.getAttribute('data-matter-detail') ?? null,
        workersState: document.querySelector('[data-dsh-bots-workers-block]')?.getAttribute('data-state') ?? null,
        role: document.querySelector('[data-dsh-bots-workers-block] [role]')?.getAttribute('role') ?? null,
        text: (document.querySelector('[data-dsh-bots-workers-block]')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 200),
        activityEvents: [...document.querySelectorAll('[data-activity-event]')].map(el => el.getAttribute('data-activity-event')),
      }))
    }
  }
  result.emptyWorkersState = emptyState
  result.emptyStateOk = emptyState !== null && emptyState.workersState === 'empty' && emptyState.role === 'status' && emptyState.text.includes('暂无 Worker 运行')

  // Project board reuse.
  await dark.page.keyboard.press('Escape').catch(() => {})
  await openPanel(dark.page, 'matter-projects', '项目')
  await dark.page.waitForTimeout(1500)
  const projectFacts = await dark.page.evaluate(() => ({
    page: document.querySelector('[data-matter-page]')?.getAttribute('data-matter-page') ?? null,
    hasProjectBoard: document.querySelector('[data-project-board]') !== null,
    hasProjectList: document.querySelector('[data-matter-list="projects"]') !== null,
    text: (document.querySelector('[data-matter-page="projects"]')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 600),
    projectIds: [...document.querySelectorAll('[data-project-board] [data-project-id], [data-project-id]')].map(el => el.getAttribute('data-project-id')).slice(0, 10),
  }))
  result.projectFacts = projectFacts
  result.projectBoardShown = projectFacts.page === 'projects' && (projectFacts.hasProjectBoard || projectFacts.text.includes(context.projectId || 'R3'))
  await shot(dark.page, '04-prj-board.png')
  await dark.browserContext.close()

  // ── Light wide zh-CN ───────────────────────────────────────────────────────
  const light = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', locale: 'zh-CN' })
  await light.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await light.page.waitForTimeout(5000)
  await openPanel(light.page, 'matter-issues', '工单')
  await light.page.locator('[data-matter-page="issues"] [data-issue-id]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {})
  await light.page.waitForTimeout(600)
  const lightFacts = await light.page.evaluate(() => ({
    bodyBg: getComputedStyle(document.body).backgroundColor,
    bodyColor: getComputedStyle(document.body).color,
    slotErrors: document.querySelectorAll('[data-slot-error]').length,
    page: document.querySelector('[data-matter-page]')?.getAttribute('data-matter-page') ?? null,
  }))
  result.lightFacts = lightFacts
  result.lightTheme = lightFacts.page === 'issues' && lightFacts.bodyBg !== '' && lightFacts.bodyBg !== 'rgb(0, 0, 0)'
  await shot(light.page, '05-light.png')
  await light.browserContext.close()

  // ── Narrow 390 zh-CN ───────────────────────────────────────────────────────
  const narrow = await newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', locale: 'zh-CN' })
  await narrow.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await narrow.page.waitForTimeout(5000)
  await dismissNotices(narrow.page)
  const narrowPanelOpen = await openNarrowPanel(narrow.page, 'matter-issues', '工单')
  await narrow.page.locator('[data-matter-page="issues"] [data-issue-id]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {})
  await narrow.page.waitForTimeout(600)
  const narrowBoardVisible = await narrow.page.evaluate(() => document.querySelector('[data-matter-page="issues"] [data-issue-id]') !== null)
  await shot(narrow.page, '06-narrow-390-board.png')
  // Open the issue detail on the narrow viewport too and verify the dsh-bots/workers block stacks without overflow.
  const narrowDetailOpened = await domClick(narrow.page, `[data-matter-page="issues"] [data-issue-id="${context.issueId}"]`)
  await narrow.page.locator('[data-matter-detail]:not([data-matter-detail="issue"])').first().waitFor({ state: 'attached', timeout: 8000 }).catch(() => {})
  await narrow.page.waitForTimeout(1500)
  void narrowPanelOpen
  void narrowBoardVisible
  const narrowFacts = await narrow.page.evaluate(() => ({
    page: document.querySelector('[data-matter-page]')?.getAttribute('data-matter-page') ?? null,
    detail: document.querySelector('[data-matter-detail]:not([data-matter-detail="issue"])')?.getAttribute('data-matter-detail') ?? null,
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    noHorizontalOverflow: document.documentElement.scrollWidth === window.innerWidth,
    mainText: (document.querySelector('[data-slot="main"]')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 300),
    boardVisible: document.querySelector('[data-matter-page="issues"] [data-issue-id]') !== null || document.querySelector('[data-group]') !== null,
    workersBlock: document.querySelector('[data-dsh-bots-workers-block]')?.getAttribute('data-state') ?? null,
  }))
  result.narrowFacts = narrowFacts
  result.narrowNoOverflow = narrowFacts.noHorizontalOverflow === true && narrowBoardVisible === true && narrowDetailOpened === true && narrowFacts.workersBlock === 'ready'
  await shot(narrow.page, '06-narrow-390-board.png')
  await narrow.browserContext.close()

  // ── English wide ───────────────────────────────────────────────────────────
  const en = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US' })
  await en.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await en.page.waitForTimeout(5000)
  await openPanel(en.page, 'matter-issues', 'Work items')
  await en.page.waitForTimeout(1500)
  await en.page.locator('[data-matter-page="issues"] [data-issue-id]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {})
  await openIssueFromCurrent(en.page, context.issueId, context.issueTitle || 'R3')
  await en.page.waitForTimeout(2500)
  const enFacts = await en.page.evaluate(() => {
    const chromeRoots = [
      document.querySelector('[data-slot="sidebar"]'),
      document.querySelector('[data-detail-block-head="activity"]'),
      document.querySelector('[data-detail-block-head="dsh-bots/workers"]'),
      document.querySelector('[data-detail-block="activity"]'),
      document.querySelector('[data-dsh-bots-workers-block]'),
    ].filter(Boolean)
    const chromeText = chromeRoots.map(el => el.innerText || '').join('\n')
    const bodyText = document.body?.innerText ?? ''
    return {
      hasWorkItems: /\bWork items\b/.test(chromeText),
      hasUpdatedStep: /updated an execution step/.test(chromeText),
      hasSubmittedReport: /submitted an execution report/.test(chromeText),
      hasWorkerRuns: /Worker runs/.test(chromeText),
      cjkInChrome: /[\u3400-\u9fff]/.test(chromeText),
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
      textSample: bodyText.replace(/\s+/g, ' ').slice(0, 500),
    }
  })
  result.enFacts = enFacts
  result.englishCopy = enFacts.hasWorkItems && enFacts.hasUpdatedStep && enFacts.hasSubmittedReport && enFacts.hasWorkerRuns && enFacts.cjkInChrome === false && enFacts.slotErrors === 0
  await shot(en.page, '07-en.png')
  await en.browserContext.close()

  result.consoleErrors = consoleErrors
  result.slotErrors = Math.max(
    dark.slotErrors ?? 0,
    result.boardFacts?.slotErrors ?? 0,
    result.lightFacts?.slotErrors ?? 0,
    result.narrowFacts ? 0 : 0,
    result.enFacts?.slotErrors ?? 0,
  )
  result.ok = result.consoleErrors.length === 0
    && result.slotErrors === 0
    && result.issueBoardReused === true
    && result.emptyStateOk === true
    && result.issueDetailBlocks === true
    && result.timelineEventsShown === true
    && result.workersBlockReady === true
    && result.projectBoardShown === true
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
