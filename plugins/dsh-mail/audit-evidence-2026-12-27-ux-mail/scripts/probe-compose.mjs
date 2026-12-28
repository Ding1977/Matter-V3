/** Targeted probe: new-message compose empty editor + "加段落" + typing; flag/unread STORE path. */
export async function run(ctx) {
  const { base, token, page, mock, root, log, check, shot, sleep, locale } = ctx
  const fs = await import('node:fs')
  const zh = JSON.parse(fs.readFileSync(new URL('../../src/client/catalog/zh.json', import.meta.url), 'utf8'))
  const T = k => zh[k] ?? k
  const isEn = locale === 'en-US'
  const shotName = n => isEn ? n.replace(/^(\d+)/, 'en-$1') : `probe-${n}`
  const snap = async n => shot(page, shotName(n))

  await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(3000)
  for (let i = 0; i < 10; i++) {
    const cont = page.locator('button').filter({ hasText: /^(继续|Continue)$/ }).first()
    if (await cont.count()) { await cont.click({ force: true }).catch(() => {}); await sleep(700); continue }
    const mask = await page.locator('[class*="_mask"]').count()
    if (!mask) break
    await page.keyboard.press('Escape').catch(() => {}); await sleep(500)
  }
  await sleep(500)
  // Seed an account through the HTTP API (owner session) so UI steps focus on compose.
  const add = await page.evaluate(async ({ imapPort, smtpPort }) => {
    const r = await fetch('/api/mail/accounts/add', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.test', displayName: 'Owner Tester', imapHost: '127.0.0.1', imapPort, imapSecure: true, smtpHost: '127.0.0.1', smtpPort, smtpSecure: true, imapUsername: 'owner@example.test', imapPassword: 'fake-mock-pass', smtpUsername: 'owner@example.test', smtpPassword: 'fake-mock-pass' }) })
    return { status: r.status, body: await r.text() }
  }, { imapPort: mock.info.imapPort, smtpPort: mock.info.smtpPort })
  log('seed-account', { status: add.status })
  const entry = page.locator('button').filter({ hasText: isEn ? /^Mail$/ : /^邮件$/ }).first()
  await entry.click({ force: true }).catch(() => {})
  await sleep(500)
  // If a preview mask intercepted, dismiss and retry via DOM click.
  if (await page.locator('button').filter({ hasText: T('mail.action.compose') }).count() === 0) {
    for (let i = 0; i < 6; i++) { const cont = page.locator('button').filter({ hasText: /^(继续|Continue)$/ }).first(); if (await cont.count()) { await cont.click({ force: true }).catch(() => {}); await sleep(600) } else break }
    await entry.evaluate(el => el.click()).catch(() => {})
    await sleep(2500)
  }

  // 1) New message compose: what is in the editor on open?
  const composeBtn = page.locator('button').filter({ hasText: T('mail.action.compose') }).first()
  await composeBtn.click({ force: true }).catch(() => {})
  await sleep(900)
  const facts0 = await page.evaluate(() => {
    const ed = document.querySelector('[data-mail-block-editor]')
    return {
      editorPresent: !!ed,
      rows: ed ? ed.querySelectorAll('[data-block-type]').length : -1,
      textareas: ed ? ed.querySelectorAll('textarea').length : -1,
      contentEditable: document.querySelectorAll('[contenteditable="true"]').length,
      inputs: [...document.querySelectorAll('section[aria-label] input')].map(i => ({ id: i.id, type: i.type, value: i.value })).slice(0, 8),
      text: document.querySelector('section[aria-label]')?.innerText?.slice(0, 800),
    }
  })
  log('compose-new-open', facts0)
  await snap('c1-new-mail-open.png')
  check('compose.new.openHasEditableSurface', facts0.rows > 0 || facts0.contentEditable > 0, facts0)

  // 2) Click 加段落 and see if a block appears.
  await page.locator('[data-mail-block-editor] button').filter({ hasText: T('compose.addParagraph') }).first().click()
  await sleep(600)
  const facts1 = await page.evaluate(() => {
    const ed = document.querySelector('[data-mail-block-editor]')
    return { rows: ed ? ed.querySelectorAll('[data-block-type]').length : -1, textareas: ed ? ed.querySelectorAll('textarea').length : -1 }
  })
  log('compose-after-add-paragraph', facts1)
  check('compose.new.addParagraphCreatesBlock', facts1.rows >= 1, facts1)
  await snap('c2-after-add-paragraph.png')

  // 3) Click 加标题 (non-blank? heading blank text too) and other block types to see which appear.
  for (const key of ['compose.addHeading', 'compose.addBulletList', 'compose.addQuote', 'compose.addCode', 'compose.addImage']) {
    await page.locator('[data-mail-block-editor] button').filter({ hasText: T(key) }).first().click().catch(() => {})
    await sleep(300)
    const n = await page.locator('[data-mail-block-editor] [data-block-type]').count()
    log('compose-add', { key, rowsAfter: n })
  }
  await snap('c3-after-add-many.png')

  // 4) Try to type a body: add a paragraph again then type.
  await page.locator('[data-mail-block-editor] button').filter({ hasText: T('compose.addParagraph') }).first().click().catch(() => {})
  await sleep(300)
  let typed = false
  const ta = page.locator('[data-mail-block-editor] [data-block-type] textarea').first()
  if (await ta.count() > 0) {
    await ta.fill('测试正文')
    typed = true
  }
  const facts2 = await page.evaluate(() => {
    const ed = document.querySelector('[data-mail-block-editor]')
    return { rows: ed ? ed.querySelectorAll('[data-block-type]').length : -1, rowTexts: ed ? [...ed.querySelectorAll('textarea')].map(t => t.value.slice(0, 40)) : [] }
  })
  log('compose-typing', { typed, facts2 })
  check('compose.new.canTypeBody', typed && facts2.rowTexts.some(t => t.includes('测试正文')), facts2)
  await sleep(1800)
  await snap('c4-typed.png')

  // AI check click: capture the full compose panel text afterwards, plus API responses.
  const aiCheckBtn = page.locator('section[aria-label]:has([data-mail-block-editor]) button').filter({ hasText: T('compose.aiCheck') }).first()
  let aiCheckFacts = null
  if (await aiCheckBtn.count()) {
    await aiCheckBtn.click({ force: true }).catch(() => {})
    await sleep(2200)
    const panelText = await page.locator('section[aria-label]:has([data-mail-block-editor])').first().innerText().catch(() => '')
    const aiStatus = await page.evaluate(async () => { const r = await fetch('/api/mail/ai/status', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }); return { status: r.status, body: await r.text() } })
    const aiAction = await page.evaluate(async () => {
      const drafts = await (await fetch('/api/mail/drafts/list', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{"limit":5}' })).json()
      const id = drafts?.data?.items?.[0]?.id
      const r = await fetch('/api/mail/ai/action', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'review_send', draftId: id }) })
      return { draftId: id, status: r.status, body: (await r.text()).slice(0, 500) }
    })
    aiCheckFacts = { panelTail: panelText.slice(-400), aiStatus, aiAction }
    log('ai-check-detail', aiCheckFacts)
    await snap('c6-ai-check-result.png')
  }
  // Reply compose: open and inspect initial editor, then type into quote row and submit to see what is sent.
  // Close compose
  const closeBtn = page.locator('section[aria-label] button[aria-label="' + T('common.close') + '"]').first()
  await closeBtn.click().catch(() => {})
  await sleep(1400)

  // 5) Flag toggle via UI on inbox message (needs IMAP STORE).
  await page.locator('[data-pane="folders"] button').filter({ hasText: T('mail.folder.inbox') }).first().click()
  await sleep(1000)
  const firstRow = page.locator('[data-pane="list"] li button').first()
  await firstRow.click()
  await sleep(1500)
  const flag = page.locator(`[data-pane="reading"] [aria-label="${T('mail.action.flag')}"]`).first()
  await flag.click().catch(() => {})
  await sleep(1600)
  const after = await page.locator('[data-pane="reading"]').innerText()
  log('flag-after', { snippet: after.match(/[^\n]*(?:旗标|不可用|失败)[^\n]*/g)?.slice(0, 4) })
  await snap('c5-flag.png')
  let st = {}
  try { st = JSON.parse(fs.readFileSync(mock.stateFile, 'utf8')) } catch {}
  log('mock-state', { stores: st.imapStores, moves: st.imapMoves })
  check('flag.storeWorked', (st.imapStores?.length ?? 0) > 0, { stores: st.imapStores, moves: st.imapMoves })
  return true
}
