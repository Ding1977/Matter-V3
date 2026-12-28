/**
 * Probe: new-message compose when the user types before filling 收件人.
 * Checks the autosave failure, whether 提交审核 explains it, and whether the
 * compose window can be closed after the failure (save barrier).
 */
export async function run(ctx) {
  const { base, token, page, mock, log, check, shot, sleep, locale } = ctx
  const fs = await import('node:fs')
  const zh = JSON.parse(fs.readFileSync(new URL('../../src/client/catalog/zh.json', import.meta.url), 'utf8'))
  const T = k => zh[k] ?? k
  const isEn = locale === 'en-US'
  const snap = async n => shot(page, isEn ? `en-${n}` : `probe-${n}`)
  const errors = []
  page.on('response', async r => { if (/\/api\/mail\/drafts\/(create|update)/.test(r.url())) { const body = await r.text().catch(() => ''); errors.push({ path: new URL(r.url()).pathname, status: r.status(), body: body.slice(0, 300), post: (r.request().postData() || '').slice(0, 300) }) } })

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
  await api('accounts/add', { email: 'owner@example.test', displayName: 'Owner Tester', imapHost: '127.0.0.1', imapPort: mock.info.imapPort, imapSecure: true, smtpHost: '127.0.0.1', smtpPort: mock.info.smtpPort, smtpSecure: true, imapUsername: 'owner@example.test', imapPassword: 'fake-mock-pass', smtpUsername: 'owner@example.test', smtpPassword: 'fake-mock-pass' })
  await page.locator('button').filter({ hasText: isEn ? /^Mail$/ : /^邮件$/ }).first().click({ force: true }).catch(() => {})
  await sleep(2200)
  await page.locator('button').filter({ hasText: T('mail.action.compose') }).first().click({ force: true })
  await sleep(700)
  // Add a heading so an editable block row exists (paragraph add is a no-op on an empty editor).
  await page.locator('[data-mail-block-editor] button').filter({ hasText: T('compose.addHeading') }).first().click({ force: true })
  await sleep(200)
  await page.locator('[data-mail-block-editor] textarea').first().fill('季度汇报草稿')
  await sleep(1800)
  const compose = page.locator('section[aria-label]:has([data-mail-block-editor])').first()
  const afterType = await compose.innerText()
  const statusAfterType = afterType.match(/[^\n]*(?:保存|无效|失败)[^\n]*/g)?.slice(-4)
  log('new-mail-status', { statusAfterType, errors: errors.slice(0, 3) })
  await snap('t1-new-mail-save-failed.png')
  check('newMail.saveFailsBeforeRecipient', (statusAfterType || []).some(s => s.includes(T('compose.saveFailed'))), { statusAfterType })
  // Second edit: the first create succeeded with to: []; the next autosave sends an update with to: [].
  await page.locator('[data-mail-block-editor] textarea').first().fill('季度汇报草稿（第二版）')
  await sleep(1800)
  const afterSecond = await compose.innerText()
  const statusAfterSecond = afterSecond.match(/[^\n]*(?:保存中|已保存|保存失败|无效)[^\n]*/g)?.slice(-4)
  log('second-edit', { statusAfterSecond, errors: errors.slice(-3) })
  await snap('t1b-second-edit-update-failed.png')
  check('newMail.secondEditUpdateFails', errors.some(e => e.path.endsWith('/drafts/update') && e.status === 400), { errors: errors.slice(-3) })
  check('newMail.saveFailureShown', (statusAfterSecond || []).some(s => s.includes(T('compose.saveFailed'))), { statusAfterSecond })
  // Try closing the window via X: save barrier should keep it open and explain.
  const closeX = compose.locator('button[aria-label="' + T('common.close') + '"]').first()
  await closeX.click({ force: true }).catch(() => {})
  await sleep(1500)
  const stillOpen = await page.locator('[data-mail-block-editor]').count()
  log('close-after-failure', { stillOpen, text: (await compose.innerText().catch(() => '')).slice(-240) })
  await snap('t2-close-after-save-failed.png')
  check('newMail.closeBlockedAfterSaveFailure', stillOpen > 0, { stillOpen })
  // Submit review without recipient: should report 请填写收件人.
  const submit = compose.locator('button').filter({ hasText: T('compose.submitReview') }).first()
  await submit.click({ force: true }).catch(() => {})
  await sleep(1200)
  const afterSubmit = await compose.innerText().catch(() => '')
  log('submit-without-recipient', { tail: afterSubmit.slice(-240), errors: errors.slice(-2) })
  await snap('t3-submit-without-recipient.png')
  check('newMail.submitWithoutRecipientExplains', afterSubmit.includes(T('compose.requiredRecipient')), { has: afterSubmit.includes(T('compose.requiredRecipient')) })
  // Fill recipient, then try again: autosave should succeed and the error clear.
  await page.locator('#mail-compose-to').fill('bob@example.net')
  await sleep(2200)
  const afterRecipient = await compose.innerText().catch(() => '')
  const okStatus = afterRecipient.match(/[^\n]*(?:保存中|已保存|保存失败|无效)[^\n]*/g)?.slice(-3)
  log('after-recipient', { okStatus, errorsTail: errors.slice(-2) })
  check('newMail.saveSucceedsAfterRecipient', errors.at(-1)?.status === 200, { lastErrors: errors.slice(-2) })
  await snap('t4-after-recipient.png')
  return true
}
