// Isolated acceptance for the read-state fixes (R1 badge refresh, R2 re-read after mark unread).
// Runs against the fresh sandbox created by bootstrap.mjs (temp DSH_HOME/HOME, mock IMAP/SMTP,
// rc.1 CLI, profile mailtwo, headless Chrome). Never touches the real ~/.dsh or mailboxes.
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('/Users/dylan/.npm-global/lib/node_modules/playwright-core')
const ROOT = process.env.MAIL_VERIFY_ROOT || '/tmp/mail-read-state-2026-12-31'
const EVID = path.join(__dirname, '..', 'evidence')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const webUrl = () => fs.readFileSync(`${ROOT}/web.url`, 'utf8').trim()
const mockInfo = () => JSON.parse(fs.readFileSync(`${ROOT}/mock-info.json`, 'utf8'))
const mockState = () => JSON.parse(fs.readFileSync(`${ROOT}/mock-state.json`, 'utf8'))
function dbFile() { return `${ROOT}/mail-data` }
function findDb() {
  const base = dbFile()
  if (!fs.existsSync(base)) return null
  for (const name of fs.readdirSync(base)) {
    const full = path.join(base, name)
    if (fs.statSync(full).isDirectory()) { const hit = findDb0(full); if (hit) return hit }
    else if (name.endsWith('.sqlite') || name.endsWith('.db')) return full
  }
  return null
}
function findDb0(dir) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    if (fs.statSync(full).isDirectory()) { const hit = findDb0(full); if (hit) return hit }
    else if (name.endsWith('.sqlite') || name.endsWith('.db')) return full
  }
  return null
}
async function shot(page, name) { fs.mkdirSync(EVID, { recursive: true }); await page.screenshot({ path: `${EVID}/${name}` }) }

async function addAccount(page) {
  const info = mockInfo()
  await page.locator('[data-two-column-rail] [data-rail-panel-button="dsh-mail"]').first().click()
  await page.waitForTimeout(1500)
  await page.locator('button[aria-label="设置"]').first().click().catch(() => {})
  await sleep(900)
  const dlg = page.locator('[role="dialog"]').last()
  await dlg.locator('button').filter({ hasText: '添加邮箱账户' }).first().click(); await sleep(600)
  const det = dlg.locator('details').first()
  if (await det.count() > 0 && !(await det.evaluate(el => el.open))) { await det.locator('summary').first().click(); await sleep(300) }
  const fill = async (label, value) => { const l = dlg.locator('label').filter({ hasText: label }).locator('input').first(); if (await l.count() > 0) { await l.fill(String(value)); return true } return false }
  await fill('邮箱地址', 'owner@example.test')
  await fill('显示名称', 'Owner Tester')
  await fill('IMAP 服务器', '127.0.0.1')
  await fill('IMAP 端口', info.imapPort)
  await fill('SMTP 服务器', '127.0.0.1')
  await fill('SMTP 端口', info.smtpPort)
  await fill('IMAP 用户名', 'owner@example.test')
  await fill('SMTP 用户名', 'owner@example.test')
  const pws = dlg.locator('input[type="password"]')
  for (let i = 0; i < await pws.count(); i++) await pws.nth(i).fill('fake-mock-pass')
  await dlg.locator('button').filter({ hasText: '保存账户' }).first().click()
  await sleep(2200)
  await page.keyboard.press('Escape'); await sleep(600)
}

async function state(page) {
  return page.evaluate(() => {
    const railInbox = document.querySelector('[data-mail-rail-list] [data-rail-role="inbox"]')
    const unreadSpan = railInbox?.querySelector('[class*="countUnread"]')
    return {
      railInboxText: (railInbox?.innerText || '').replace(/\s+/g, ' ').trim(),
      railInboxUnread: unreadSpan ? Number(unreadSpan.textContent) : 0,
      railInboxHasBadge: !!unreadSpan,
      unreadDots: document.querySelectorAll('[data-mail-workspace] [data-pane="list"] [class*="unreadDot"]').length,
      rowUnread: [...document.querySelectorAll('[data-mail-workspace] [data-pane="list"] li')].map(li => ({ text: (li.innerText || '').replace(/\s+/g, ' ').slice(0, 60), unread: !!li.querySelector('[class*="unreadDot"]') })),
      readingSubject: document.querySelector('[data-mail-workspace] [data-pane="reading"] h2')?.innerText?.trim() || null,
      emptyFallback: !!document.querySelector('[data-panel-list-empty]'),
    }
  })
}

async function main() {
  const out = { assertions: {}, checks: {} }
  const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--no-sandbox'] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', colorScheme: 'dark' })
  const page = await context.newPage()
  const errors = []
  const log = []
  const t0 = Date.now()
  const stamp = () => ((Date.now() - t0) / 1000).toFixed(1)
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)) })
  page.on('pageerror', e => errors.push('pageerror: ' + e.message.slice(0, 300)))
  page.on('response', async r => {
    const u = r.url()
    if (/\/api\/mail\/(messages\/update|messages\/get|folders\/list|accounts\/sync|messages\/trash|drafts\/(create|update)|send\/(request|confirm|list))/.test(u)) {
      const entry = { t: stamp(), st: r.status(), path: u.split('/api/mail/')[1].split('?')[0], req: (r.request().postData() || '').slice(0, 220) }
      if (/folders\/list/.test(u)) {
        try { const j = await r.json(); const arr = Array.isArray(j) ? j : (j.data || j); const ib = arr.find ? arr.find(f => f.path === 'INBOX') : null; entry.inboxUnseen = ib?.unseen } catch {}
      }
      log.push(entry)
    }
  })
  await page.goto(webUrl(), { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(7000)
  for (const name of ['继续', 'Continue', '开始使用', 'Get started', '关闭', 'Close']) {
    const b = page.getByRole('button', { name }).first()
    if (await b.count() > 0 && await b.isVisible().catch(() => false)) { await b.click({ timeout: 2000 }).catch(() => {}); await page.waitForTimeout(300) }
  }
  // Add mock account (fresh sandbox), wait for initial sync.
  await addAccount(page)
  await page.waitForTimeout(3500)
  await page.locator('[data-two-column-rail] [data-rail-panel-button="dsh-mail"]').first().click()
  await sleep(2200)
  // Scroll to inbox if the inbox is not the active folder after re-entering.
  const inboxBtn = page.locator('[data-mail-rail-list] [data-rail-role="inbox"]').first()
  if (await inboxBtn.count() && (await inboxBtn.getAttribute('aria-current')) !== 'true') { await inboxBtn.click(); await sleep(1600) }

  // ── Assertion a: add account shows "收件箱 1"; open unread → badge clears immediately without refresh
  out.assertions.a_before = await state(page)
  await shot(page, 'f-01-inbox-unread-badge.png')
  const unreadRow = page.locator('[data-mail-workspace] [data-pane="list"] li button').filter({ has: page.locator('[class*="unreadDot"]') }).first()
  out.checks.unreadRowCount = await unreadRow.count()
  await unreadRow.click()
  await sleep(3500)
  out.assertions.a_after_open = await state(page)
  out.assertions.a_mock_imapStores = mockState().imapStores
  await shot(page, 'f-02-after-open-badge-cleared.png')
  const db = findDb()
  out.dbPath = db
  out.assertions.a_db = db ? queryDb(db) : null

  // ── Assertion b: click "标记为未读" → rail badge back to 1, unread dot returns
  await page.locator('[data-mail-workspace] [data-pane="reading"] button[aria-label="标记为未读"]').first().click()
  await sleep(3000)
  out.assertions.b_after_mark_unread = await state(page)
  out.assertions.b_mock_imapStores = mockState().imapStores
  out.assertions.b_db = db ? queryDb(db) : null
  await shot(page, 'f-03-after-mark-unread.png')

  // ── Assertion c: open same message again → badge clears, dot gone, second +FLAGS (\Seen) on IMAP, DB seen=1
  const unreadRow2 = page.locator('[data-mail-workspace] [data-pane="list"] li button').filter({ has: page.locator('[class*="unreadDot"]') }).first()
  out.checks.unreadRowAfterUnread = await unreadRow2.count()
  await unreadRow2.click()
  await sleep(3500)
  out.assertions.c_after_reopen = await state(page)
  const stores = mockState().imapStores
  out.assertions.c_mock_imapStores = stores
  out.assertions.c_seen_add_stores = stores.filter(s => s.op.startsWith('+FLAGS') && s.flags.includes('\\Seen')).length
  out.assertions.c_db = db ? queryDb(db) : null
  await shot(page, 'f-04-after-reopen-second-seen.png')

  // ── Assertion d: click main "刷新" (accounts/sync) → no bounce back to unread, badge stays consistent
  await page.locator('[data-mail-workspace] button[aria-label="刷新"]').first().click()
  await sleep(5000)
  out.assertions.d_after_refresh = await state(page)
  out.assertions.d_imapStores_after_refresh = mockState().imapStores
  out.assertions.d_db = db ? queryDb(db) : null
  await shot(page, 'f-05-after-main-refresh.png')

  // Refresh folders/list responses captured
  out.checks.foldersListLog = log.filter(e => e.path === 'folders/list').map(e => ({ t: e.t, inboxUnseen: e.inboxUnseen }))
  out.checks.updateLog = log.filter(e => e.path === 'messages/update').map(e => ({ t: e.t, req: e.req }))

  // ── Regression smoke (#211): compose blank recipient, reply quote readonly, subject no duplicate, SMTP delivery
  await page.locator('[data-mail-workspace] button').filter({ hasText: /写邮件|撰写|新建邮件/ }).first().click()
  await sleep(1600)
  const composeShots = {}
  composeShots.open = await page.evaluate(() => {
    const ed = document.querySelector('[data-mail-block-editor]')
    const subj = document.querySelector('#mail-compose-subject')
    return { textareas: ed?.querySelectorAll('textarea').length ?? 0, hint: !!document.querySelector('[data-compose-recipient-hint]') }
  })
  const cta = page.locator('[data-mail-block-editor] [data-block-type="paragraph"] textarea').first()
  await cta.click(); await cta.pressSequentially('Smoke body after read-state fix.', { delay: 10 })
  await sleep(3200)
  composeShots.afterAutosave = await page.evaluate(() => ({
    hint: document.querySelector('[data-compose-recipient-hint]')?.innerText || null,
    textareas: document.querySelectorAll('[data-mail-block-editor] [data-block-type] textarea').length,
  }))
  await shot(page, 'f-06-compose-blank-recipient.png')
  const createCalls = log.filter(e => e.path === 'drafts/create')
  const updateCalls = log.filter(e => e.path === 'drafts/update')
  out.checks.composeBlank = {
    open: composeShots.open,
    afterAutosave: composeShots.afterAutosave,
    createStatuses: createCalls.map(e => e.st),
    updateStatuses: updateCalls.map(e => e.st),
    createReq: createCalls[0]?.req ?? null,
    updateReq: updateCalls[0]?.req ?? null,
  }
  await page.keyboard.press('Escape'); await sleep(400)
  // close compose if still open
  const closeBtn = page.locator('[data-mail-block-editor]').locator('xpath=ancestor::*[contains(@class,"window")]').locator('button[aria-label]').first()
  if (await closeBtn.count() && await closeBtn.isVisible().catch(() => false)) { await closeBtn.click().catch(() => {}); await sleep(600) }
  await page.keyboard.press('Escape'); await sleep(400)

  // Reply to the open message: subject no duplicate, quote readonly, submit review → confirm → deliver → SMTP
  const reading = page.locator('[data-mail-workspace] [data-pane="reading"]')
  const replyBtn = reading.locator('button[aria-label="回复"]').first()
  if (await replyBtn.count()) {
    await replyBtn.click(); await sleep(1800)
    out.checks.replyOpen = await page.evaluate(() => {
      const ed = document.querySelector('[data-mail-block-editor]')
      const subj = document.querySelector('#mail-compose-subject')
      return {
        subject: subj?.value ?? null,
        rows: ed ? [...ed.querySelectorAll('[data-block-type]')].map(r => ({ type: r.getAttribute('data-block-type'), readonly: r.getAttribute('data-block-readonly'), ro: r.querySelector('textarea')?.readOnly ?? null })) : [],
      }
    })
    const firstArea = page.locator('[data-mail-block-editor] [data-block-type="paragraph"] textarea').first()
    await firstArea.click(); await firstArea.pressSequentially('Smoke reply after read-state fix.', { delay: 10 })
    await sleep(2800)
    const before = await page.locator('[data-mail-block-editor] [data-block-type]').count()
    await page.locator('[data-mail-block-editor] button').filter({ hasText: '加段落' }).first().click(); await sleep(300)
    out.checks.replyAddParagraph = { before, after: await page.locator('[data-mail-block-editor] [data-block-type]').count() }
    await shot(page, 'f-07-reply-quote-readonly.png')
    await page.locator('footer button').filter({ hasText: '提交审核' }).first().click(); await sleep(2200)
    const confirmBtn = page.locator('[role="dialog"] button').filter({ hasText: /核对无误，确认入队/ }).first()
    if (await confirmBtn.count()) { await confirmBtn.click(); await sleep(1800) }
    const queueBtn = page.locator('[role="dialog"] button').filter({ hasText: /立即投递排队邮件/ }).first()
    if (await queueBtn.count()) { await queueBtn.click(); await sleep(900) }
    const dialogs = page.locator('[role="dialog"]')
    const top = dialogs.last()
    const confirmQueue = top.locator('button').filter({ hasText: /立即投递排队邮件/ }).last()
    if (await confirmQueue.count()) { await confirmQueue.click().catch(() => {}); await sleep(3200) }
    await sleep(2000)
    const st = mockState()
    out.checks.smtp = (st.smtpMessages || []).map(m => ({ to: m.rcpt, bytes: m.raw.length, hasReplyBody: m.raw.includes('Smoke reply after read-state fix'), hasQuote: m.raw.includes('On '), subject: (/Subject: (.*)\r?\n/.exec(m.raw) || [])[1] || '' }))
    await shot(page, 'f-08-after-delivery.png')
  }

  out.errors = errors
  out.finalState = await state(page)
  fs.writeFileSync(`${EVID}/verify-read-state.json`, JSON.stringify(out, null, 2))
  console.log(JSON.stringify(out, null, 2).slice(0, 8000))
  await context.close(); await browser.close()
}

function queryDb(file) {
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const inbox = db.prepare("SELECT id, unseen, total FROM folders WHERE path = 'INBOX'").get()
    const rows = inbox ? db.prepare('SELECT id, uid, seen, present FROM messages WHERE folder_id = ? ORDER BY uid').all(inbox.id) : []
    const idem = db.prepare("SELECT action, request_id, payload_hash FROM idempotency WHERE action LIKE 'message.change:%' ORDER BY created_at").all()
    return { inbox, messages: rows, messageChangeIdempotency: idem }
  } finally { db.close() }
}

main().catch(e => { console.error(e); process.exit(1) })
