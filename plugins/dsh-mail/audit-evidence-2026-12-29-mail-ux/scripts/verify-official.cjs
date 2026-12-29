// Official one-column sidebar fallback: no rail.list slot, mail keeps three panes and its legacy sidebar entry.
const fs = require('node:fs')
const { launch, newPage, shot, EVID, ROOT } = require('./lib.cjs')
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function main() {
  const out = {}
  const browser = await launch()
  const { context, page, errors } = await newPage(browser, { colorScheme: 'dark' })
  await sleep(1500)
  out.shell = await page.evaluate(() => ({ twoColumn: !!document.querySelector('[data-two-column-root]'), sidebarButtons: [...document.querySelectorAll('nav button, aside button')].map(b => (b.getAttribute('aria-label') || b.innerText || '').trim().replace(/\s+/g, ' ')).filter(Boolean).slice(0, 30) }))
  // legacy one-column entry: button labelled 邮件 in sidebar
  const legacy = page.locator('button[aria-label="邮件"], [aria-label="邮件"]').first()
  out.legacyEntry = await legacy.count()
  if (out.legacyEntry > 0) { await legacy.click() } else {
    // may be under More/plugins; try any text button 邮件
    const textBtn = page.locator('button').filter({ hasText: /^邮件$/ }).first()
    if (await textBtn.count() > 0) await textBtn.click()
  }
  await sleep(2200)
  out.afterOpen = await page.evaluate(() => ({
    workspace: !!document.querySelector('[data-mail-workspace]'),
    layout: document.querySelector('[data-mail-layout]')?.getAttribute('data-mail-layout') ?? null,
    panes: [...document.querySelectorAll('[data-mail-workspace] [data-pane]')].map(p => { const r = p.getBoundingClientRect(); return { pane: p.getAttribute('data-pane'), visible: getComputedStyle(p).display !== 'none', w: Math.round(r.width) } }),
    railList: !!document.querySelector('[data-mail-rail-list]'),
    text: (document.querySelector('[data-mail-workspace]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 260),
    slotErrors: document.querySelectorAll('[data-slot-error]').length,
    alerts: [...document.querySelectorAll('[role="alert"]')].map(e => (e.innerText || '').slice(0, 100)),
  }))
  // add an account through the settings dialog so the mailbox renders its three panes
  const mockInfo = JSON.parse(fs.readFileSync(`${ROOT}/mock-info.json`, 'utf8'))
  await page.locator('button[aria-label="设置"]').first().click().catch(() => {}); await sleep(800)
  const dlg = page.locator('[role="dialog"]').last()
  await dlg.locator('button').filter({ hasText: '添加邮箱账户' }).first().click().catch(() => {}); await sleep(500)
  const det = dlg.locator('details').first()
  if (await det.count() > 0 && !(await det.evaluate(el => el.open))) { await det.locator('summary').first().click(); await sleep(300) }
  const fill = async (label, value) => { const l = dlg.locator('label').filter({ hasText: label }).locator('input').first(); if (await l.count() > 0) { await l.fill(String(value)); return true } return false }
  await fill('邮箱地址', 'owner@example.test'); await fill('显示名称', 'Owner Tester')
  await fill('IMAP 服务器', '127.0.0.1'); await fill('IMAP 端口', mockInfo.imapPort)
  await fill('SMTP 服务器', '127.0.0.1'); await fill('SMTP 端口', mockInfo.smtpPort)
  await fill('IMAP 用户名', 'owner@example.test'); await fill('SMTP 用户名', 'owner@example.test')
  const pws = dlg.locator('input[type="password"]'); for (let i = 0; i < await pws.count(); i++) await pws.nth(i).fill('fake-mock-pass')
  await dlg.locator('button').filter({ hasText: '保存账户' }).first().click().catch(() => {}); await sleep(1800)
  await page.keyboard.press('Escape'); await sleep(4500)
  out.afterAccount = await page.evaluate(() => ({
    layout: document.querySelector('[data-mail-layout]')?.getAttribute('data-mail-layout') ?? null,
    panes: [...document.querySelectorAll('[data-mail-workspace] [data-pane]')].map(p => { const r = p.getBoundingClientRect(); return { pane: p.getAttribute('data-pane'), visible: getComputedStyle(p).display !== 'none', w: Math.round(r.width) } }),
    railList: !!document.querySelector('[data-mail-rail-list]'),
    folderItems: [...document.querySelectorAll('[data-mail-workspace] [data-pane="folders"] button')].map(b => (b.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 10),
    rows: [...document.querySelectorAll('[data-mail-workspace] [data-pane="list"] li')].length,
  }))
  await shot(page, 'm-20-official-one-column.png')
  // compose still opens and works in official fallback
  const composeBtn = page.locator('button').filter({ hasText: /^写邮件$/ }).first()
  out.composeDisabled = await composeBtn.count() > 0 ? await composeBtn.isDisabled() : null
  if (await composeBtn.count() > 0 && !(await composeBtn.isDisabled())) {
    await composeBtn.click(); await sleep(900)
    out.compose = await page.evaluate(() => ({ textareas: document.querySelectorAll('[data-mail-block-editor] textarea').length, rows: document.querySelectorAll('[data-mail-block-editor] [data-block-type]').length }))
    await page.locator('[data-mail-workspace] button[aria-label="关闭"]').first().click(); await sleep(1200)
  }
  out.errors = errors
  fs.writeFileSync(`${EVID}/verify-official.json`, JSON.stringify(out, null, 2))
  console.log(JSON.stringify(out, null, 1).slice(0, 2500))
  await context.close(); await browser.close()
}
main().catch(e => { console.error(e); process.exit(1) })
