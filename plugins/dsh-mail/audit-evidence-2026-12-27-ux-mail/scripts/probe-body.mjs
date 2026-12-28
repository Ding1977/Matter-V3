/**
 * Focused probe: can a human type a body in (a) 写邮件 (new) and (b) 回复
 * compose? Reproduces the "加段落 is a no-op on an empty editor" path and the
 * "typed text lands in the server-owned quote block and is replaced" path.
 * Evidence: screenshots + DB read of drafts/blocks after each step.
 */
export async function run(ctx) {
  const { base, token, page, mock, root, log, check, shot, sleep, locale } = ctx
  const fs = await import('node:fs')
  const zh = JSON.parse(fs.readFileSync(new URL('../../src/client/catalog/zh.json', import.meta.url), 'utf8'))
  const T = k => zh[k] ?? k
  const isEn = locale === 'en-US'
  const snap = async n => shot(page, isEn ? `en-${n}` : `probe-${n}`)
  const dbPath = `${root}/dsh-home/data/dsh-mail/mail.sqlite`

  await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(3000)
  for (let i = 0; i < 10; i++) {
    const cont = page.locator('button').filter({ hasText: /^(继续|Continue)$/ }).first()
    if (await cont.count()) { await cont.click({ force: true }).catch(() => {}); await sleep(700); continue }
    if (await page.locator('[class*="_mask"]').count() === 0) break
    await page.keyboard.press('Escape').catch(() => {}); await sleep(500)
  }
  const api = (path, body = {}) => page.evaluate(async ({ path, body }) => {
    const r = await fetch(`/api/mail/${path}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: r.status, ...(await r.json().catch(() => ({}))) }
  }, { path, body })
  const add = await api('accounts/add', { email: 'owner@example.test', displayName: 'Owner Tester', imapHost: '127.0.0.1', imapPort: mock.info.imapPort, imapSecure: true, smtpHost: '127.0.0.1', smtpPort: mock.info.smtpPort, smtpSecure: true, imapUsername: 'owner@example.test', imapPassword: 'fake-mock-pass', smtpUsername: 'owner@example.test', smtpPassword: 'fake-mock-pass' })
  const accountId = add.data.id
  const entry = page.locator('button').filter({ hasText: isEn ? /^Mail$/ : /^邮件$/ }).first()
  await entry.click({ force: true }).catch(() => {})
  await sleep(2500)
  await api('accounts/sync', { accountId })
  await sleep(500)

  // ── A. New message: 写邮件 → editor empty → click 加段落 → does a row stay? ──
  const composeBtn = page.locator('button').filter({ hasText: T('mail.action.compose') }).first()
  await composeBtn.click({ force: true })
  await sleep(800)
  page.on('response', async r => { if (/\/api\/mail\//.test(r.url()) && r.status() >= 400) { const t = await r.text().catch(() => ''); log('api-error', { url: new URL(r.url()).pathname, status: r.status(), body: t.slice(0, 400), reqPost: (r.request().postData() || '').slice(0, 500) }) } })
  const counts = async () => page.evaluate(() => {
    const ed = document.querySelector('[data-mail-block-editor]')
    return { rows: ed ? ed.querySelectorAll('[data-block-type]').length : -1, textareas: ed ? ed.querySelectorAll('textarea').length : -1, rowsTypes: ed ? [...ed.querySelectorAll('[data-block-type]')].map(e => e.getAttribute('data-block-type')) : [] }
  })
  const a0 = await counts()
  await snap('b1-new-mail-empty.png')
  const addPara = () => page.locator('[data-mail-block-editor] button').filter({ hasText: T('compose.addParagraph') }).first().click({ force: true })
  await addPara()
  await sleep(150)
  const a1 = await counts()
  await sleep(900)
  const a2 = await counts()
  log('new-mail', { before: a0, afterClick150ms: a1, after1s: a2 })
  await snap('b2-new-mail-after-add-paragraph.png')
  check('newMail.addParagraphSurvives', a2.rows >= 1, { before: a0.rows, after150: a1.rows, after1s: a2.rows })
  // Try typing when only paragraph add was attempted: is there any textarea?
  const hasTextarea = await page.locator('[data-mail-block-editor] textarea').count()
  log('new-mail-textareas', { hasTextarea })
  await snap('b3-new-mail-no-textarea.png')
  // Workaround: add heading, then body is typable; record whether a human could discover it
  const addHeading = page.locator('[data-mail-block-editor] button').filter({ hasText: T('compose.addHeading') }).first()
  await addHeading.click({ force: true })
  await sleep(400)
  const a3 = await counts()
  await snap('b4-new-mail-after-add-heading.png')
  check('newMail.addHeadingSurvives', a3.rows >= 1, a3)
  // Now addParagraph again (editor has a heading, so paragraph won't be normalized away)
  await addPara()
  await sleep(400)
  const a4 = await counts()
  log('new-mail-after-heading-add-paragraph', a4)
  await snap('b5-new-mail-heading-plus-paragraph.png')
  const headingTa = page.locator('[data-mail-block-editor] [data-block-type="heading"] textarea').first()
  if (await headingTa.count()) {
    await headingTa.fill('标题测试')
    await sleep(1600)
    const statusAfterHeadingType = await page.locator('section[aria-label]:has([data-mail-block-editor])').first().innerText()
    log('new-mail-typing-heading', { status: statusAfterHeadingType.match(/[^\n]*(?:保存|无效)[^\n]*/g)?.slice(-3) })
    await snap('b5b-new-mail-heading-typed.png')
  }
  // Add an image block (default url '') and try saving -> observe validation error shown to the human.
  const addImage = page.locator('[data-mail-block-editor] button').filter({ hasText: T('compose.addImage') }).first()
  await addImage.click({ force: true })
  await sleep(300)
  const afterImage = await counts()
  const imgUrlInput = page.locator('[data-mail-block-editor] input[placeholder="https://…"]').last()
  await imgUrlInput.fill('https://example.test/pic.png')
  await sleep(2000)
  const saveStateAfterImage = await page.locator('section[aria-label]:has([data-mail-block-editor])').first().innerText()
  log('new-mail-image-block', { afterImage, status: saveStateAfterImage.match(/[^\n]*(?:保存|无效|失败)[^\n]*/g)?.slice(-3) })
  await snap('b10-new-mail-image-block.png')
  // Close window without editing
  const closeC = page.locator('section[aria-label] button[aria-label="' + T('common.close') + '"]').first()
  await closeC.click({ force: true }).catch(() => {})
  await sleep(1200)

  // ── B. Reply: open reply, observe editor rows, click 加段落, wait, type into existing row (quote) ──
  await page.locator('[data-pane="list"] li button').filter({ hasText: 'Quarterly report' }).first().click({ force: true })
  await sleep(1800)
  const replyBtn = page.locator(`[data-pane="reading"] [aria-label="${T('mail.action.reply')}"]`).first()
  await replyBtn.click({ force: true })
  await sleep(800)
  const b0 = await counts()
  await snap('b6-reply-empty-editor.png')
  await addPara()
  await sleep(150)
  const b1 = await counts()
  await sleep(1200)
  const b2 = await counts()
  log('reply', { before: b0, after150ms: b1, after1200ms: b2 })
  await snap('b7-reply-after-add-paragraph.png')
  check('reply.addParagraphSurvives', b2.rows >= 1, { before: b0.rows, after150: b1.rows, after1200: b2.rows })
  // Wait for the server quote to appear as a row (after autosave kick)
  await sleep(1500)
  const b3 = await counts()
  const quoteText = await page.locator('[data-mail-block-editor] textarea').first().inputValue().catch(() => '')
  log('reply-after-quote', { counts: b3, quoteTextStart: quoteText.slice(0, 80) })
  await snap('b8-reply-quote-row.png')
  // Simulate a human typing their sentence at the top of the only textarea (the quote box) and saving
  const ta = page.locator('[data-mail-block-editor] textarea').first()
  if (await ta.count()) {
    const current = await ta.inputValue()
    await ta.fill('谢谢，我核对一下预算。\n' + current)
    await sleep(2200)
    const afterType = await page.locator('[data-mail-block-editor] textarea').first().inputValue().catch(() => '')
    log('reply-after-typing-in-quote', { startsWithUserText: afterType.startsWith('谢谢'), preview: afterType.slice(0, 120) })
    await snap('b9-reply-typed-in-quote.png')
    check('reply.userTextPreservedOnSave', afterType.startsWith('谢谢'), { preview: afterType.slice(0, 120) })
  }
  // Read the drafts table through the page (owner API) to see what was persisted
  const drafts = await api('drafts/list', { accountId, limit: 10 })
  const first = drafts.data?.items?.[0]
  const full = first ? await api('drafts/get', { draftId: first.id }) : null
  const blocks = full?.data?.blocks ?? []
  const body = full?.data?.body ?? ''
  log('reply-db', { revision: full?.data?.revision, bodyHead: body.slice(0, 200), blocks: blocks.map(b => ({ id: b.id, type: b.type, text: (b.inline ?? []).map(n => n.text ?? '').join('').slice(0, 60) })) })
  check('reply.userTextPersisted', body.includes('谢谢，我核对一下预算'), { bodyHead: body.slice(0, 120) })
  return true
}
