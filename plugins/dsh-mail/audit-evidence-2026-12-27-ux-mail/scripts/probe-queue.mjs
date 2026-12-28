/**
 * Targeted probe: partial / failed / unknown delivery evidence + manual
 * reconciliation UI + account removal blocked by a queued/unknown job.
 * Uses the mock control file to make SMTP reject one recipient / drop after DATA.
 */
export async function run(ctx) {
  const { base, token, page, mock, root, log, check, shot, sleep, locale } = ctx
  const fs = await import('node:fs')
  const zh = JSON.parse(fs.readFileSync(new URL('../../src/client/catalog/zh.json', import.meta.url), 'utf8'))
  const T = k => zh[k] ?? k
  const isEn = locale === 'en-US'
  const snap = async n => shot(page, isEn ? `en-${n}` : `probe-${n}`)
  const control = obj => fs.writeFileSync(mock.controlFile, JSON.stringify(obj))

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
  log('account', { accountId, status: add.status })
  // Draft to two recipients for partial, and a second draft for unknown.
  const mkDraft = async (requestId, to, subject) => {
    const d = await api('drafts/create', { accountId, kind: 'new', to, subject, body: `Body of ${subject}`, requestId })
    return d.data
  }
  const d1 = await mkDraft('probe-draft-partial', ['bob@example.net', 'carol@example.net'], 'Partial delivery probe')
  const r1 = await api('send/request', { draftId: d1.id, expectedRevision: d1.revision, requestId: 'probe-req-partial' })
  const c1 = await api('send/confirm', { requestId: r1.data.id, expectedRevision: r1.data.revision, expectedDigest: r1.data.digest })
  log('partial-setup', { request: r1.status, confirm: c1.status, jobStatus: c1.data?.status, jobId: c1.data?.jobId })
  // Run the queue via the UI button so the UI result list is exercised.
  const entry = page.locator('button').filter({ hasText: isEn ? /^Mail$/ : /^邮件$/ }).first()
  await entry.click({ force: true }).catch(() => {})
  await sleep(2000)
  const reviewBtn = page.locator(`[aria-label="${T('mail.action.review')}"]`).first()
  await reviewBtn.click({ force: true }).catch(() => {})
  await sleep(1500)
  await control({ smtpRejectRcpt: ['carol@example.net'] })
  const queueBtn = page.locator('[role="dialog"] button').filter({ hasText: T('review.queue.label') }).first()
  await queueBtn.click({ force: true }).catch(() => {})
  await sleep(700)
  await snap('q1-partial-confirm-dialog.png')
  await page.locator('[role="dialog"]').last().locator('[data-modal-autofocus]').click().catch(() => {})
  await sleep(3200)
  const partialText = await page.locator('[role="dialog"]').first().innerText().catch(() => '')
  await snap('q2-partial-result.png')
  log('partial-ui', { snippet: partialText.match(/[^\n]*(?:部分|已接收|已拒绝|SMTP|失败|投递)[^\n]*/g)?.slice(0, 14) })
  check('partial.uiShowsPerRecipientEvidence', /bob@example\.net/.test(partialText) && /carol@example\.net/.test(partialText) && partialText.includes(T('review.recipient.rejected')), { perRecipient: partialText.includes(T('review.recipient.rejected')) })
  // Account with only a terminal 'partial' job must be removable (spec: partial is terminal with evidence).
  await control({ smtpRejectRcpt: ['carol@example.net'] })
  const add2 = await api('accounts/add', { email: 'owner2@example.test', displayName: 'Owner Two', imapHost: '127.0.0.1', imapPort: mock.info.imapPort, imapSecure: true, smtpHost: '127.0.0.1', smtpPort: mock.info.smtpPort, smtpSecure: true, imapUsername: 'owner2@example.test', imapPassword: 'fake-mock-pass', smtpUsername: 'owner2@example.test', smtpPassword: 'fake-mock-pass' })
  const acc2 = add2.data.id
  const dp = await api('drafts/create', { accountId: acc2, kind: 'new', to: ['bob@example.net', 'carol@example.net'], subject: 'Partial-only account job', body: 'x', requestId: 'probe-draft-partial2' })
  const rp = await api('send/request', { draftId: dp.data.id, expectedRevision: dp.data.revision, requestId: 'probe-req-partial2' })
  const cp = await api('send/confirm', { requestId: rp.data.id, expectedRevision: rp.data.revision, expectedDigest: rp.data.digest })
  const qr = await api('queue/run', { limit: 5 })
  const partialJobs = qr.data?.map?.(j => ({ id: j.id, status: j.status }))
  await control({})
  const rmPartial = await api('accounts/remove', { accountId: acc2, confirmed: true })
  log('partial-account-removal', { partialJobs, removeStatus: rmPartial.status, ok: rmPartial.ok, code: rmPartial.error?.code })
  check('account.partialTerminalAllowsRemoval', rmPartial.ok === true, { partialJobs, remove: rmPartial.status === 200 ? 'removed' : rmPartial.error })

  // Unknown: second draft, control drops connection after DATA; run queue via owner API call in page session.
  await page.keyboard.press('Escape').catch(() => {})
  await sleep(700)
  control({})
  const d2 = await mkDraft('probe-draft-unknown', ['dave@example.net'], 'Unknown delivery probe')
  const r2 = await api('send/request', { draftId: d2.id, expectedRevision: d2.revision, requestId: 'probe-req-unknown' })
  const c2 = await api('send/confirm', { requestId: r2.data.id, expectedRevision: r2.data.revision, expectedDigest: r2.data.digest })
  log('unknown-setup', { confirm: c2.status, jobStatus: c2.data?.status, jobId: c2.data?.jobId })
  await control({ smtpDropAfterData: true })
  const run = await api('queue/run', { limit: 5 })
  log('queue-run-unknown', { status: run.status, jobs: run.data?.map?.(j => ({ id: j.id, status: j.status, attempts: j.attempts, errorCode: j.errorCode, recipientResults: j.recipientResults?.length })) })
  await control({})
  // Open review dialog (fresh page text so no stale request list)
  const reviewBtn2 = page.locator(`[aria-label="${T('mail.action.review')}"]`).first()
  if (await page.locator('[role="dialog"]').count() === 0) { await reviewBtn2.click({ force: true }).catch(() => {}); await sleep(1500) }
  const pickReq2 = page.locator('[role="dialog"] button').filter({ hasText: 'Unknown delivery probe' }).first()
  log('pick-unknown', { count: await pickReq2.count() })
  if (await pickReq2.count()) { await pickReq2.click({ force: true }).catch(() => {}); await sleep(1000) }
  const dialogs = await page.locator('[role="dialog"]').allInnerTexts().catch(() => [])
  const unknownText = dialogs.join('\n---\n') || (await page.locator('body').innerText())
  fs.writeFileSync(new URL('../unknown-ui.txt', import.meta.url), unknownText)
  log('unknown-dialog-count', { n: dialogs.length, len: unknownText.length })
  await snap('q3-unknown-result.png')
  log('unknown-ui', { snippet: unknownText.match(/[^\n]*(?:结果不明|人工核对|查证|重发|unknown)[^\n]*/g)?.slice(0, 12) })
  check('unknown.uiShowsManualReconcile', unknownText.includes(T('review.unknown.title')) || (unknownText.includes(T('state.unknown')) && unknownText.includes(T('review.evidence.title'))), { hasPanel: unknownText.includes(T('review.unknown.title')) })
  const rmBlocked = await api('accounts/remove', { accountId, confirmed: true })
  log('remove-while-unknown', { status: rmBlocked.status, ok: rmBlocked.ok, code: rmBlocked.error?.code, message: rmBlocked.error?.message })
  check('account.unknownBlocksRemoval', rmBlocked.ok === false && rmBlocked.error?.code === 'needs_user_confirmation', { code: rmBlocked.error?.code, message: rmBlocked.error?.message })
  await snap('q3b-review-unknown.png').catch(() => {})
  const markSent = page.locator('[role="dialog"] button').filter({ hasText: T('review.unknown.markSent') }).first()
  log('mark-sent-count', { n: await markSent.count() })
  if (await markSent.count()) {
    await markSent.click({ force: true }).catch(() => {})
    await sleep(800)
    const recDialog = await page.locator('[role="dialog"]').last().innerText().catch(() => '')
    await snap('q4-reconcile-confirm-dialog.png')
    log('reconcile-dialog', { text: recDialog.slice(0, 300) })
    await page.locator('[role="dialog"]').last().locator('[data-modal-autofocus]').click().catch(() => {})
    await sleep(2200)
    const afterRec = await page.locator('[role="dialog"]').first().innerText().catch(() => '')
    await snap('q5-reconcile-recorded.png')
    check('unknown.manualRecordApplied', afterRec.includes(T('review.evidence.ownerNote')) || afterRec.includes(T('state.sent')), { snippet: afterRec.match(/[^\n]*(?:人工记录|记录为送达|已记录)[^\n]*/g)?.slice(0, 4) })
  }

  // Account removal with an unknown job present: create another unknown job, then try removing.
  await page.keyboard.press('Escape').catch(() => {})
  await sleep(600)
  await control({})
  // Open settings dialog from mail toolbar and attempt removal
  await page.locator(`[aria-label="${T('common.settings')}"]`).first().click({ force: true }).catch(() => {})
  await sleep(1000)
  const removeBtn = page.locator('[role="dialog"] button').filter({ hasText: T('accounts.remove.title') }).first()
  await removeBtn.click({ force: true }).catch(() => {})
  await sleep(700)
  await snap('q6-remove-account-confirm.png')
  await page.locator('[role="dialog"]').last().locator('[data-modal-autofocus]').click().catch(() => {})
  await sleep(1800)
  const afterRemove = await page.locator('[role="dialog"]').first().innerText().catch(() => '')
  await snap('q7-remove-account-after-jobs.png')
  log('remove-with-jobs', { snippet: afterRemove.match(/[^\n]*(?:需要你先核对|投递|队列|确认|移除)[^\n]*/g)?.slice(0, 10) })
  check('account.removeBlockedByPendingOrUnknown', afterRemove.includes(T('error.code.needs_user_confirmation')) || afterRemove.includes(T('accounts.remove.notice')), { blocked: afterRemove.includes(T('error.code.needs_user_confirmation')) })
  control({})
  return true
}
