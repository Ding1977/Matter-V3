/**
 * R4 isolated Web UI check: headless Chrome against the disposable profile.
 *
 * Verifies the ISS detail `dsh-bots/workers` read-only block (Worker sub-rows:
 * running + settled with evidence links/PR link/worktree adapter), the
 * Timeline activity block carrying `bots/step` / `bots/report`, the empty
 * state, light theme, narrow 390 and English copy. Writes screenshots and a
 * JSON result; never touches real profiles or credentials.
 */
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')

async function main() {
  const playwrightPath = process.env.R4_PLAYWRIGHT || '/Users/dylan/.npm-global/lib/node_modules/playwright-core'
  const { chromium } = require(playwrightPath)
  const url = process.env.R4_URL
  const outFile = process.env.R4_UI_OUT
  const shots = process.env.R4_SHOTS
  const contextFile = process.env.R4_CONTEXT
  if (!url) throw new Error('missing R4_URL')
  const ctxInfo = contextFile ? JSON.parse(readFileSync(contextFile, 'utf8')) : {}
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.R4_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args: ['--no-sandbox'],
  })
  const result = { url: url.replace(/token=[^&]+/, 'token=<redacted>'), startedAt: new Date().toISOString(), screenshots: [] }
  const consoleErrors = []

  const context = {
    issueId: ctxInfo.issueId, issueTitle: ctxInfo.issueTitle, projectId: ctxInfo.projectId,
    botId: ctxInfo.botId, workerRunId: ctxInfo.workerRunId, runningWorkerRunId: ctxInfo.runningWorkerRunId,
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

  async function newPage(contextOptions) {
    const browserContext = await browser.newContext(contextOptions)
    await browserContext.addInitScript(([issues]) => {
      try {
        localStorage.setItem('matter.ui-matter.views.v1', JSON.stringify(issues))
      } catch {}
    }, [issueBoardView()])
    const page = await browserContext.newPage()
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(`${message.type()}: ${message.text().slice(0, 300)}`)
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
    const opener = page.locator('[data-sidebar-opener], [aria-label="打开侧边栏"], [aria-label="Open sidebar"]').first()
    if (await opener.count() > 0) {
      await opener.click().catch(() => {})
      await page.waitForTimeout(700)
      if (await tryClicks()) return true
      await opener.click().catch(() => {})
      await page.keyboard.press('Escape').catch(() => {})
      await page.waitForTimeout(700)
      if (await wanted.count() > 0) return true
    }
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

  const workersBlockFacts = page => page.evaluate(() => {
    const block = document.querySelector('[data-dsh-bots-workers-block]')
    const rows = [...document.querySelectorAll('[data-bots-worker-run]')]
    return {
      state: block?.getAttribute('data-state') ?? null,
      runs: rows.map(el => el.getAttribute('data-bots-worker-run')),
      statuses: rows.map(el => el.querySelector('[data-bots-workers-status]')?.getAttribute('data-bots-workers-status') ?? null),
      text: (block?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 900),
      prLinks: [...document.querySelectorAll('[data-bots-workers-evidence-link="pr"] a')].map(el => el.getAttribute('href')),
      linkLinks: [...document.querySelectorAll('[data-bots-workers-links] a')].map(el => el.getAttribute('href')),
      worktreeText: [...document.querySelectorAll('[data-bots-workers-worktree]')].map(el => (el.innerText || '').replace(/\s+/g, ' ')),
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
    }
  })

  // ── Dark wide zh-CN: ISS detail workers block + timeline activity ─────────
  const dark = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'zh-CN' })
  await dark.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await dark.page.waitForTimeout(5000)
  await dismissNotices(dark.page)
  await openPanel(dark.page, 'matter-issues', '工单')
  await dark.page.locator('[data-matter-page="issues"] [data-issue-id]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {})
  await dark.page.waitForTimeout(800)
  const openedDetail = await openIssueFromCurrent(dark.page, context.issueId, context.issueTitle || 'R4')
  if (openedDetail) {
    await dark.page.locator('[data-detail-block="activity"]').waitFor({ state: 'attached', timeout: 10000 }).catch(() => {})
    await dark.page.locator('[data-dsh-bots-workers-block]').waitFor({ state: 'attached', timeout: 10000 }).catch(() => {})
    await dark.page.waitForTimeout(1800)
  }
  // 01: workers block showing the running worker + settled runs
  const workersBlockEl = dark.page.locator('[data-dsh-bots-workers-block]').first()
  if (shots && await workersBlockEl.count() > 0) {
    await workersBlockEl.screenshot({ path: path.join(shots, '01-worker-running.png') }).catch(() => {})
    if (!result.screenshots.includes('01-worker-running.png')) result.screenshots.push('01-worker-running.png')
  }
  const blockFacts = await workersBlockFacts(dark.page)
  result.blockFacts = blockFacts
  const detailFacts = await dark.page.evaluate(() => ({
    detail: document.querySelector('[data-matter-detail]:not([data-matter-detail="issue"])')?.getAttribute('data-matter-detail') ?? null,
    blocks: [...document.querySelectorAll('[data-detail-block]')].map(el => el.getAttribute('data-detail-block')),
    activityEvents: [...document.querySelectorAll('[data-activity-event]')].map(el => el.getAttribute('data-activity-event')),
    stepCards: [...document.querySelectorAll('[data-activity-event="bots/step"]')].map(el => (el.innerText || '').replace(/\s+/g, ' ').slice(0, 160)),
    reportCards: [...document.querySelectorAll('[data-activity-event="bots/report"]')].map(el => (el.innerText || '').replace(/\s+/g, ' ').slice(0, 240)),
    activityText: (document.querySelector('[data-detail-block="activity"]')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 2000),
  }))
  result.detailFacts = detailFacts
  result.issueDetailBlocks = detailFacts.detail === context.issueId
    && detailFacts.blocks.includes('properties') && detailFacts.blocks.includes('activity') && detailFacts.blocks.includes('dsh-bots/workers')
  result.timelineReportShown = detailFacts.activityEvents.filter(t => t === 'bots/step').length >= 2
    && detailFacts.activityEvents.filter(t => t === 'bots/report').length >= 1
    && detailFacts.reportCards.some(text => text.includes('执行报告') && text.includes('成功') && text.includes('R4 fixture worker'))
  result.workersBlockReady = blockFacts.state === 'ready'
    && blockFacts.runs.includes(context.workerRunId)
    && blockFacts.runs.includes(context.runningWorkerRunId)
    && blockFacts.statuses.includes('running')
    && blockFacts.statuses.includes('succeeded')
  result.runningWorkerShown = blockFacts.statuses.includes('running')
  result.settledEvidenceShown = blockFacts.prLinks.includes('https://example.invalid/pr/42')
    && blockFacts.linkLinks.includes('https://example.invalid/pr/42')
    && blockFacts.worktreeText.some(text => text.includes('/.agents/worktrees/') && text.includes('dsh-worktrees'))
  // 02: full detail page with the settled evidence + timeline report
  await shot(dark.page, '02-worker-settled-evidence.png')
  const activityEl = dark.page.locator('[data-detail-block="activity"]').first()
  if (shots && await activityEl.count() > 0) {
    await activityEl.screenshot({ path: path.join(shots, '03-timeline-report.png') }).catch(() => {})
    if (!result.screenshots.includes('03-timeline-report.png')) result.screenshots.push('03-timeline-report.png')
  }

  // Empty state: an issue without WorkerRuns shows the empty workers block.
  let emptyState = null
  if (ctxInfo.emptyIssueId) {
    if (await dark.page.locator('[data-matter-detail-topbar]').count() > 0) {
      const back = dark.page.locator('[data-matter-detail-topbar] button').first()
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
      }))
    }
  }
  result.emptyWorkersState = emptyState
  result.emptyStateOk = emptyState !== null && emptyState.workersState === 'empty' && emptyState.role === 'status' && emptyState.text.includes('暂无 Worker 运行')
  await dark.browserContext.close()

  // ── Light wide zh-CN ───────────────────────────────────────────────────────
  const light = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', locale: 'zh-CN' })
  await light.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await light.page.waitForTimeout(5000)
  await openPanel(light.page, 'matter-issues', '工单')
  await light.page.locator('[data-matter-page="issues"] [data-issue-id]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {})
  await light.page.waitForTimeout(600)
  await openIssueFromCurrent(light.page, context.issueId, context.issueTitle || 'R4')
  await light.page.waitForTimeout(2000)
  const lightFacts = await light.page.evaluate(() => ({
    bodyBg: getComputedStyle(document.body).backgroundColor,
    bodyColor: getComputedStyle(document.body).color,
    page: document.querySelector('[data-matter-page]')?.getAttribute('data-matter-page') ?? null,
    slotErrors: document.querySelectorAll('[data-slot-error]').length,
    workersState: document.querySelector('[data-dsh-bots-workers-block]')?.getAttribute('data-state') ?? null,
  }))
  result.lightFacts = lightFacts
  result.lightTheme = lightFacts.page === 'issues'
    && lightFacts.bodyBg !== '' && lightFacts.bodyBg !== 'rgb(0, 0, 0)'
    && lightFacts.workersState === 'ready'
    && lightFacts.slotErrors === 0
  await shot(light.page, '05-light.png')
  await light.browserContext.close()

  // ── Narrow 390 zh-CN ───────────────────────────────────────────────────────
  const narrow = await newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', locale: 'zh-CN' })
  await narrow.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await narrow.page.waitForTimeout(5000)
  await dismissNotices(narrow.page)
  await openNarrowPanel(narrow.page, 'matter-issues', '工单')
  await narrow.page.locator('[data-matter-page="issues"] [data-issue-id]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {})
  await narrow.page.waitForTimeout(600)
  const narrowDetailOpened = await domClick(narrow.page, `[data-matter-page="issues"] [data-issue-id="${context.issueId}"]`)
  await narrow.page.locator('[data-matter-detail]:not([data-matter-detail="issue"])').first().waitFor({ state: 'attached', timeout: 8000 }).catch(() => {})
  await narrow.page.waitForTimeout(1500)
  const narrowFacts = await narrow.page.evaluate(() => ({
    detail: document.querySelector('[data-matter-detail]:not([data-matter-detail="issue"])')?.getAttribute('data-matter-detail') ?? null,
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    noHorizontalOverflow: document.documentElement.scrollWidth === window.innerWidth,
    workersBlock: document.querySelector('[data-dsh-bots-workers-block]')?.getAttribute('data-state') ?? null,
    slotErrors: document.querySelectorAll('[data-slot-error]').length,
  }))
  result.narrowFacts = narrowFacts
  result.narrowNoOverflow = narrowFacts.noHorizontalOverflow === true && narrowDetailOpened === true
    && narrowFacts.workersBlock === 'ready' && narrowFacts.slotErrors === 0
  await shot(narrow.page, '04-worker-narrow-390.png')
  await narrow.browserContext.close()

  // ── English wide ───────────────────────────────────────────────────────────
  const en = await newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', locale: 'en-US' })
  await en.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await en.page.waitForTimeout(5000)
  await openPanel(en.page, 'matter-issues', 'Work items')
  await en.page.waitForTimeout(1500)
  await en.page.locator('[data-matter-page="issues"] [data-issue-id]').first().waitFor({ state: 'attached', timeout: 15000 }).catch(() => {})
  await openIssueFromCurrent(en.page, context.issueId, context.issueTitle || 'R4')
  await en.page.waitForTimeout(2500)
  const enFacts = await en.page.evaluate(() => {
    const chromeRoots = [
      document.querySelector('[data-detail-block-head="dsh-bots/workers"]'),
      document.querySelector('[data-dsh-bots-workers-block]'),
    ].filter(Boolean)
    const chromeText = chromeRoots.map(el => el.innerText || '').join('\n')
    return {
      hasWorkerRuns: /Worker runs/.test(chromeText),
      hasOpenSessionOrAttempt: /attempt \d+/.test(chromeText),
      cjkInChrome: /[\u3400-\u9fff]/.test(chromeText),
      slotErrors: document.querySelectorAll('[data-slot-error]').length,
    }
  })
  result.enFacts = enFacts
  result.englishCopy = enFacts.hasWorkerRuns && enFacts.hasOpenSessionOrAttempt && enFacts.cjkInChrome === false && enFacts.slotErrors === 0
  await shot(en.page, '06-en.png')
  await en.browserContext.close()

  result.consoleErrors = consoleErrors
  result.slotErrors = Math.max(result.blockFacts?.slotErrors ?? 0, result.lightFacts?.slotErrors ?? 0, result.narrowFacts?.slotErrors ?? 0, result.enFacts?.slotErrors ?? 0)
  result.ok = result.consoleErrors.length === 0
    && result.slotErrors === 0
    && result.issueDetailBlocks === true
    && result.timelineReportShown === true
    && result.workersBlockReady === true
    && result.runningWorkerShown === true
    && result.settledEvidenceShown === true
    && result.emptyStateOk === true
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
