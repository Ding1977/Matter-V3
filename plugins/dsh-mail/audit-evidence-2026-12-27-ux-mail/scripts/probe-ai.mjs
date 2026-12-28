/** Probe: compose AI check with a saved new draft; captures the error text + HTTP response. */
export async function run(ctx) {
  const { base, token, page, mock, log, check, shot, sleep, locale } = ctx
  const fs = await import('node:fs')
  const zh = JSON.parse(fs.readFileSync(new URL('../../src/client/catalog/zh.json', import.meta.url), 'utf8'))
  const T = k => zh[k] ?? k
  const isEn = locale === 'en-US'
  const snap = async n => shot(page, isEn ? `en-${n}` : `probe-${n}`)
  const ai = []
  page.on('response', async r => { if (/\/api\/mail\/ai\//.test(r.url())) { const t = await r.text().catch(() => ''); ai.push({ status: r.status(), url: new URL(r.url()).pathname, body: t.slice(0, 300) }) } })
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
  await page.locator('#mail-compose-to').fill('bob@example.net')
  await sleep(150)
  await page.locator('[data-mail-block-editor] button').filter({ hasText: T('compose.addHeading') }).first().click({ force: true })
  await sleep(200)
  await page.locator('[data-mail-block-editor] textarea').first().fill('季度汇报')
  await sleep(2200)
  const compose = page.locator('section[aria-label]:has([data-mail-block-editor])').first()
  const before = await compose.innerText()
  log('compose-before-ai', { status: before.match(/[^\n]*(?:保存中|已保存|保存失败)[^\n]*/g)?.slice(-2) })
  // Also probe AI status through the page.
  const status = await page.evaluate(async () => { const r = await fetch('/api/mail/ai/status', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }); return { status: r.status, body: (await r.text()).slice(0, 300) } })
  log('ai-status', status)
  const btn = compose.locator('button').filter({ hasText: T('compose.aiCheck') }).first()
  await btn.click({ force: true }).catch(() => {})
  await sleep(2500)
  const after = await compose.innerText()
  await snap('ai1-compose-check-result.png')
  const aiSection = after.slice(after.lastIndexOf(T('compose.aiCheck')))
  log('ai-check-after', { tail: after.slice(-500), aiResponses: ai })
  // Summarise which message showed
  const errLines = after.split('\n').filter(l => /无效|不可用|关闭|失败|无法|支持/.test(l))
  log('ai-check-error-lines', { errLines })
  check('aiCheck.showsUnderstoodError', ai.length > 0 && errLines.length > 0, { ai, errLines })
  // Close compose and check the reading-pane AI panel status + disabled-AI path.
  await compose.locator('button[aria-label="' + T('common.close') + '"]').first().click({ force: true }).catch(() => {})
  await sleep(1200)
  const setDis = await api('settings/set', { aiEnabled: false })
  log('settings-ai-disabled', { status: setDis.status, data: setDis.data && { aiEnabled: setDis.data.aiEnabled } })
  const status2 = await page.evaluate(async () => { const r = await fetch('/api/mail/ai/status', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }); return { status: r.status, body: await r.text() } })
  log('ai-status-disabled', { status: status2.status, body: status2.body.slice(0, 200) })
  // Open the first inbox message and the AI panel.
  const inboxRow = page.locator('[data-pane="list"] li button').first()
  if (await inboxRow.count()) {
    await inboxRow.click({ force: true }).catch(() => {})
    await sleep(1500)
    const aiBtn = page.locator('[data-pane="reading"] button').filter({ hasText: 'AI' }).first()
    await aiBtn.click({ force: true }).catch(() => {})
    await sleep(1400)
    const aiPanText = await page.locator('aside, [aria-label="' + T('ai.panel.aria') + '"]').last().innerText().catch(() => '')
    log('ai-panel-disabled', { text: aiPanText.slice(0, 500) })
    await snap('ai2-panel-disabled.png')
    check('aiPanel.disabledStateShown', aiPanText.includes(T('ai.status.disabled')) || aiPanText.includes('关闭'), { text: aiPanText.slice(0, 200) })
    await page.keyboard.press('Escape').catch(() => {})
  }
  await api('settings/set', { aiEnabled: true })
  return true
}
