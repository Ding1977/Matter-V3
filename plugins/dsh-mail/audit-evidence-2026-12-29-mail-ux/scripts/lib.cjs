const { readFileSync, mkdirSync } = require('node:fs')
const { chromium } = require('/Users/dylan/.npm-global/lib/node_modules/playwright-core')
const ROOT = process.env.MAIL_VERIFY_ROOT || '/tmp/mail-verify-2026-12-29'
const EVID = __dirname + '/../evidence'
const webUrl = () => readFileSync(`${ROOT}/web.url`, 'utf8').trim()
async function launch() { return chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--no-sandbox'] }) }
async function newPage(browser, opts = {}) {
  const context = await browser.newContext({ viewport: opts.viewport ?? { width: 1440, height: 900 }, locale: opts.locale ?? 'zh-CN', colorScheme: opts.colorScheme ?? 'dark' })
  const page = await context.newPage()
  const errors = []
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)) })
  page.on('pageerror', e => errors.push('pageerror: ' + e.message.slice(0, 300)))
  await page.goto(webUrl(), { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(6000)
  await dismissNotices(page)
  return { context, page, errors }
}
async function dismissNotices(page) {
  for (const name of ['继续', 'Continue', '开始使用', 'Get started', '关闭', 'Close']) {
    const b = page.getByRole('button', { name }).first()
    if (await b.count() > 0 && await b.isVisible().catch(() => false)) { await b.click({ timeout: 2000 }).catch(() => {}); await page.waitForTimeout(400) }
  }
}
async function shot(page, name) { mkdirSync(EVID, { recursive: true }); await page.screenshot({ path: `${EVID}/${name}`, fullPage: false }) }
async function openMail(page) {
  // 两列侧栏下 邮件 可能不在 rail（在 More 菜单）——先在 rail 找，再开 More 找
  const rail = page.locator('[data-two-column-rail] [data-rail-panel-button="dsh-mail"]').first()
  if (await rail.count() > 0) { await rail.click(); await page.waitForTimeout(1200); return 'rail' }
  const more = page.locator('[data-two-column-rail] [data-rail-more-button], [data-two-column-rail] [aria-haspopup="menu"]').first()
  if (await more.count() > 0) {
    if (await page.locator('[role="menu"]').count() === 0) { await more.click().catch(() => {}); await page.waitForTimeout(500) }
    const item = page.getByRole('menuitem', { name: /邮件|Mail/ }).first()
    if (await item.count() > 0) { await item.click().catch(() => {}); await page.waitForTimeout(1500); return 'more' }
    await page.keyboard.press('Escape')
  }
  // 旧一列（official）回退：sidebar 里 aria-label 邮件
  const legacy = page.locator('[aria-label="邮件"], [aria-label="Mail"]').first()
  if (await legacy.count() > 0) { await legacy.click(); await page.waitForTimeout(1200); return 'sidebar' }
  return null
}
module.exports = { ROOT, EVID, webUrl, launch, newPage, dismissNotices, shot, openMail }
