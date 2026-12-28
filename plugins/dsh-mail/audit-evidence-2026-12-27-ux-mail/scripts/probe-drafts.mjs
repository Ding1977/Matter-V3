/** Probe: 草稿 folder list → open draft row → read-only preview (no edit/copy/delete/attachment UI). */
export async function run(ctx) {
  const { base, token, page, mock, log, check, shot, sleep, locale } = ctx
  const fs = await import('node:fs')
  const zh = JSON.parse(fs.readFileSync(new URL('../../src/client/catalog/zh.json', import.meta.url), 'utf8'))
  const T = k => zh[k] ?? k
  const isEn = locale === 'en-US'
  const snap = async n => shot(page, isEn ? `en-${n}` : `probe-${n}`)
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
  const d = await api('drafts/create', { accountId, kind: 'new', to: ['bob@example.net'], subject: 'Draft to inspect read-only view', body: 'Hello from a saved draft.\n\nSecond paragraph.', requestId: 'probe-draft-1' })
  log('seed-draft', { status: d.status, id: d.data?.id, revision: d.data?.revision })
  await page.locator('button').filter({ hasText: isEn ? /^Mail$/ : /^邮件$/ }).first().click({ force: true }).catch(() => {})
  await sleep(2200)
  await page.locator('[data-pane="folders"] button').filter({ hasText: T('mail.folder.drafts') }).first().click({ force: true })
  await sleep(1200)
  const listText = await page.locator('[data-pane="list"]').innerText()
  log('drafts-list', { text: listText.slice(0, 300) })
  await snap('d1-drafts-list-with-one.png')
  const row = page.locator('[data-pane="list"] li button').first()
  await row.click({ force: true })
  await sleep(1500)
  const readText = await page.locator('[data-pane="reading"]').innerText()
  const actions = await page.locator('[data-pane="reading"] button').evaluateAll(els => els.map(e => e.getAttribute('aria-label') || e.innerText.trim()).filter(Boolean))
  log('draft-read', { text: readText.slice(0, 500), actions })
  await snap('d2-draft-read-only.png')
  check('drafts.readOnlyNoEditCopyDelete', actions.every(a => /返回列表|关闭草稿|Back|Close/i.test(a)), { actions })
  // Is there a delete/copy/edit button anywhere in the drafts list or pane?
  const allButtons = await page.locator('[data-mail-workspace] button, main button').evaluateAll(els => els.map(e => (e.getAttribute('aria-label') || e.innerText || '').trim()).filter(Boolean))
  log('all-visible-buttons', { buttons: [...new Set(allButtons)].slice(0, 60) })
  return true
}
