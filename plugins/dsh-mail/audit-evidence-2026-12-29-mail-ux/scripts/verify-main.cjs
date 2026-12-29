// Two-column acceptance: rail entry, right-column folder list, compose/reply P0s,
// no-recipient autosave, read-on-open, preview, send review -> queue -> SMTP delivery.
const fs = require('node:fs')
const path = require('node:path')
const { launch, newPage, shot, openMail, EVID, ROOT } = require('./lib.cjs')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const info = () => JSON.parse(fs.readFileSync(`${ROOT}/mock-info.json`, 'utf8'))
const mockState = () => JSON.parse(fs.readFileSync(`${ROOT}/mock-state.json`, 'utf8'))

async function addAccount(page) {
  const mockInfo = info()
  await page.locator('[data-two-column-rail] [data-rail-panel-button="dsh-mail"]').first().click()
  await page.waitForTimeout(1200)
  await page.locator('button[aria-label="设置"]').first().click().catch(() => {})
  await sleep(800)
  const dlg = page.locator('[role="dialog"]').last()
  await dlg.locator('button').filter({ hasText: '添加邮箱账户' }).first().click(); await sleep(500)
  const det = dlg.locator('details').first()
  if (await det.count() > 0 && !(await det.evaluate(el => el.open))) { await det.locator('summary').first().click(); await sleep(300) }
  const fill = async (label, value) => { const l = dlg.locator('label').filter({ hasText: label }).locator('input').first(); if (await l.count() > 0) { await l.fill(String(value)); return true } return false }
  await fill('邮箱地址', 'owner@example.test')
  await fill('显示名称', 'Owner Tester')
  await fill('IMAP 服务器', '127.0.0.1')
  await fill('IMAP 端口', mockInfo.imapPort)
  await fill('SMTP 服务器', '127.0.0.1')
  await fill('SMTP 端口', mockInfo.smtpPort)
  await fill('IMAP 用户名', 'owner@example.test')
  await fill('SMTP 用户名', 'owner@example.test')
  const pws = dlg.locator('input[type="password"]')
  for (let i = 0; i < await pws.count(); i++) await pws.nth(i).fill('fake-mock-pass')
  const note = await dlg.locator('p').filter({ hasText: '后台同步' }).count()
  await shot(page, 'm-01-add-account.png')
  await dlg.locator('button').filter({ hasText: '保存账户' }).first().click()
  await sleep(1600)
  const noticeText = await dlg.locator('text=已添加').first().innerText().catch(() => '')
  await page.keyboard.press('Escape'); await sleep(400)
  return { noteMentionsBackgroundSync: note > 0, noticeText: noticeText.replace(/\s+/g, ' ').slice(0, 160) }
}

async function main() {
  const out = { steps: [] }
  const step = (name, value) => { out.steps.push(name); fs.writeFileSync(`${EVID}/verify-main.json`, JSON.stringify({ ...out, steps: [...out.steps] }, null, 2)); }
  const browser = await launch()
  const { context, page, errors } = await newPage(browser, { colorScheme: 'dark' })
  out.openLog = []
  page.on('response', res => { if (/\/api\/mail\/(drafts|messages|send)/.test(res.url())) out.openLog.push(`${res.status()} ${res.url().split('/api/mail/')[1]} ${res.request().postData()?.slice(0, 120) ?? ''}`) })
  // 1) mail is the 6th fixed rail entry (after conversation) and opens its own list column
  await page.waitForTimeout(1800)
  out.rail = await page.evaluate(() => ({
    ids: [...document.querySelectorAll('[data-two-column-rail] [data-rail-entry]')].map(e => e.getAttribute('data-rail-entry')),
    labels: [...document.querySelectorAll('[data-two-column-rail] [data-rail-panel-button]')].map(e => e.getAttribute('aria-label')),
    mailButton: !!document.querySelector('[data-two-column-rail] [data-rail-panel-button="dsh-mail"]'),
  }))
  await shot(page, 'm-00-rail.png')
  out.add = await addAccount(page)
  await sleep(3600)
  await page.locator('[data-two-column-rail] [data-rail-panel-button="dsh-mail"]').first().click()
  await sleep(2200)
  out.afterMail = await page.evaluate(() => ({
    railList: !!document.querySelector('[data-mail-rail-list]'),
    railState: document.querySelector('[data-mail-rail-list]')?.getAttribute('data-state'),
    railItems: [...document.querySelectorAll('[data-mail-rail-list] [data-rail-role]')].map(e => ({ role: e.getAttribute('data-rail-role'), current: e.getAttribute('aria-current'), text: (e.innerText || '').replace(/\s+/g, ' ').slice(0, 30) })),
    railText: (document.querySelector('[data-mail-rail-list]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 220),
    emptyFallback: !!document.querySelector('[data-panel-list-empty]'),
    listHeading: document.querySelector('[data-list-heading]')?.innerText?.trim(),
    layout: document.querySelector('[data-mail-layout]')?.getAttribute('data-mail-layout'),
    panes: [...document.querySelectorAll('[data-mail-workspace] [data-pane]')].map(p => { const r = p.getBoundingClientRect(); return { pane: p.getAttribute('data-pane'), x: Math.round(r.x), w: Math.round(r.width), visible: r.width > 0 && getComputedStyle(p).display !== 'none' } }),
    mainBox: (() => { const m = document.querySelector('[data-slot="main"], main'); const r = m?.getBoundingClientRect(); return r ? { x: Math.round(r.x), w: Math.round(r.width) } : null })(),
    listText: (document.querySelector('[data-mail-workspace] [data-pane="list"]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 300),
  }))
  await shot(page, 'm-02-mail-two-pane-rail-list.png')

  // 2) click a folder in the rail list switches the mailbox list
  const sentBtn = page.locator('[data-mail-rail-list] [data-rail-role="sent"]').first()
  out.sentExists = await sentBtn.count()
  if (out.sentExists) { await sentBtn.click(); await sleep(1500) }
  out.afterFolderSwitch = await page.evaluate(() => ({
    current: document.querySelector('[data-mail-rail-list] [aria-current="true"]')?.getAttribute('data-rail-role'),
    listTitle: document.querySelector('[data-mail-workspace] [data-pane="list"] h2')?.innerText?.trim(),
    listText: (document.querySelector('[data-mail-workspace] [data-pane="list"]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 160),
  }))
  await shot(page, 'm-03-folder-switched-sent.png')
  step('after-folder-switch', out.afterFolderSwitch)
  out.railAfterSwitch = await page.evaluate(() => ({ html: document.querySelector('[data-two-column-list]')?.innerText?.slice(0, 200), exists: !!document.querySelector('[data-mail-rail-list]') }))
  // back to inbox
  await page.locator('[data-mail-rail-list] [data-rail-role="inbox"]').first().click({ timeout: 8000 }).catch(e => { out.inboxClickError = e.message.slice(0, 200) }); await sleep(1600)

  // 3) list rows have preview text; open an unread message marks it read
  out.inbox = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('[data-mail-workspace] [data-pane="list"] li')].map(li => ({ text: (li.innerText || '').replace(/\s+/g, ' ').slice(0, 140), unread: !!li.querySelector('[class*="unreadDot"]') })),
    unreadBadge: [...document.querySelectorAll('[data-mail-rail-list] [data-rail-role="inbox"]')].map(e => (e.innerText || '').replace(/\s+/g, ' '))[0],
  }))
  const unreadRow = page.locator('[data-mail-workspace] [data-pane="list"] li button').filter({ has: page.locator('[class*="unreadDot"]') }).first()
  out.unreadRowCount = await unreadRow.count()
  if (out.unreadRowCount > 0) { await unreadRow.click() } else { await page.locator('[data-mail-workspace] [data-pane="list"] li button').first().click() }
  await sleep(2600)
  out.afterOpen = await page.evaluate(() => ({
    subject: document.querySelector('[data-mail-workspace] [data-pane="reading"] h2')?.innerText?.trim(),
    unreadDots: document.querySelectorAll('[data-mail-workspace] [data-pane="list"] [class*="unreadDot"]').length,
    rowUnread: [...document.querySelectorAll('[data-mail-workspace] [data-pane="list"] li')].map(li => !!(li.querySelector('[class*="unreadDot"]'))),
    railInbox: (document.querySelector('[data-mail-rail-list] [data-rail-role="inbox"]')?.innerText || '').replace(/\s+/g, ' '),
  }))
  out.markReadRequests = out.openLog.filter(line => line.includes('messages/update'))
  await shot(page, 'm-04-reading-marked-read.png')

  // 4) reply: subject prefix dedupe + user paragraph + readonly quote + real delivery
  await page.locator('[data-mail-workspace] [data-pane="reading"] button[aria-label="回复"]').first().click()
  await sleep(1400)
  out.replyOpen = await page.evaluate(() => {
    const win = document.querySelector('[data-mail-workspace] [class*="window"]') || [...document.querySelectorAll('section')].find(s => s.querySelector('[data-mail-block-editor]'))
    const ed = document.querySelector('[data-mail-block-editor]')
    const to = document.querySelector('#mail-compose-to')
    const subject = document.querySelector('#mail-compose-subject')
    return {
      windowBox: win ? (() => { const r = win.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) } })() : null,
      to: to?.value, subject: subject?.value,
      subjectInput: subject ? (() => { const s = getComputedStyle(subject); const r = subject.getBoundingClientRect(); return { h: Math.round(r.height), radius: s.borderRadius, font: s.fontSize } })() : null,
      rows: ed ? [...ed.querySelectorAll('[data-block-type]')].map(r => ({ type: r.getAttribute('data-block-type'), readonly: r.getAttribute('data-block-readonly'), textarea: !!r.querySelector('textarea'), ro: r.querySelector('textarea')?.readOnly ?? null, text: (r.querySelector('textarea')?.value || '').slice(0, 60) })) : [],
      textareas: ed ? ed.querySelectorAll('textarea').length : 0,
      quoteReadonly: ed ? ed.querySelectorAll('[data-block-readonly="true"] textarea').length : 0,
    }
  })
  await shot(page, 'm-05-reply-open.png')
  // type user reply in the first paragraph (above quote) and wait for autosave
  const firstArea = page.locator('[data-mail-block-editor] [data-block-type="paragraph"] textarea').first()
  await firstArea.click(); await firstArea.pressSequentially('Thanks Bob, numbers confirmed.', { delay: 12 })
  await sleep(2400)
  out.afterReplyType = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('[data-mail-block-editor] [data-block-type]')].map(r => ({ readonly: r.getAttribute('data-block-readonly'), ro: r.querySelector('textarea')?.readOnly ?? null, text: (r.querySelector('textarea')?.value || '').slice(0, 60) })),
  }))
  await shot(page, 'm-06-reply-typed.png')
  // click add paragraph increments rows
  const before = await page.locator('[data-mail-block-editor] [data-block-type]').count()
  await page.locator('[data-mail-block-editor] button').filter({ hasText: '加段落' }).first().click(); await sleep(300)
  out.addParagraph = { before, after: await page.locator('[data-mail-block-editor] [data-block-type]').count() }
  await page.locator('[data-mail-block-editor] button').filter({ hasText: '加段落' }).first().click(); await sleep(300)
  out.addParagraph.after2 = await page.locator('[data-mail-block-editor] [data-block-type]').count()
  // submit for review
  await page.locator('footer button').filter({ hasText: '提交审核' }).first().click()
  await sleep(2200)
  out.reviewOpen = await page.evaluate(() => ({
    dialog: !!document.querySelector('[role="dialog"]'),
    text: (document.querySelector('[role="dialog"]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 300),
    buttons: [...(document.querySelector('[role="dialog"]')?.querySelectorAll('button') || [])].map(b => (b.innerText || '').trim()).filter(Boolean).slice(0, 12),
  }))
  await shot(page, 'm-07-review-open.png')
  // confirm → queue → deliver
  const confirmBtn = page.locator('[role="dialog"] button').filter({ hasText: /核对无误，确认入队/ }).first()
  if (await confirmBtn.count() > 0) { await confirmBtn.click(); await sleep(1600) }
  await shot(page, 'm-08-review-confirmed.png')
  const queueBtn = page.locator('[role="dialog"] button').filter({ hasText: /立即投递排队邮件/ }).first()
  out.queueBtn = await queueBtn.count()
  if (await queueBtn.count() === 0) {
    // open the queue section: click the link/button with queue label
    const queueLink = page.locator('[role="dialog"] button').filter({ hasText: /排队投递|投递排队邮件/ }).first()
    if (await queueLink.count() > 0) { await queueLink.click(); await sleep(500) }
  }
  const qb = page.locator('[role="dialog"] button').filter({ hasText: /立即投递排队邮件/ }).first()
  if (await qb.count() > 0) { await qb.click(); await sleep(800) }
  // The queue confirm dialog's primary button also reads 立即投递排队邮件 (last dialog on top).
  const dialogs = page.locator('[role="dialog"]')
  out.dialogsAfterQueueClick = await dialogs.count()
  const top = dialogs.last()
  const confirmQueue = top.locator('button').filter({ hasText: /立即投递排队邮件/ }).last()
  if (await confirmQueue.count() > 0) { await confirmQueue.click().catch(() => {}); await sleep(3200) }
  await sleep(2500)
  out.afterQueue = await page.evaluate(() => ({ text: (document.querySelector('[role="dialog"]')?.innerText || document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400) }))
  await shot(page, 'm-09-after-queue.png')
  const state = mockState()
  out.smtpMessages = (state.smtpMessages || []).map(m => ({ to: m.rcpt, bytes: m.raw.length, hasReplyBody: m.raw.includes('Thanks Bob, numbers confirmed'), hasQuote: m.raw.includes('On '), subject: (/Subject: (.*)\r?\n/.exec(m.raw) || [])[1] || '' }))
  out.imapStores = state.imapStores
  out.errors = errors
  fs.writeFileSync(`${EVID}/verify-main.json`, JSON.stringify(out, null, 2))
  console.log(JSON.stringify(out, null, 1).slice(0, 6000))
  await context.close(); await browser.close()
}
main().catch(e => { console.error(e); process.exit(1) })
