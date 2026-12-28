/**
 * Probe: Review dialog shows an assistant-requested pending send request with
 * an enabled owner confirm button (2026-12-25 P1 fix verification), and the
 * confirm path works from the UI. Data dir is seeded by seed-agent-request.mts
 * before DSH starts (the runner calls it via env UX_SEED_AGENT=1).
 */
export async function run(ctx) {
  const { base, token, page, root, log, check, shot, sleep, locale } = ctx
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
  const entry = page.locator('button').filter({ hasText: isEn ? /^Mail$/ : /^邮件$/ }).first()
  await entry.click({ force: true }).catch(() => {})
  await sleep(2200)
  const reviewBtn = page.locator(`[aria-label="${T('mail.action.review')}"]`).first()
  await reviewBtn.click({ force: true }).catch(() => {})
  await sleep(1800)
  const text = await page.locator('[role="dialog"]').first().innerText().catch(() => '')
  fs.writeFileSync(`${root}/review-agent-text.txt`, text)
  await snap('r1-assistant-request-review.png')
  const hasAssistantLabel = text.includes(T('review.list.agentRequest')) || text.includes('Assistant request')
  log('review-agent', { hasAssistantLabel, snippet: text.slice(0, 900) })
  check('review.assistantRequestLabelShown', hasAssistantLabel, { hasAssistantLabel })
  const confirm = page.locator('[role="dialog"] button').filter({ hasText: T('review.confirmButton') }).first()
  const enabled = (await confirm.count()) > 0 && await confirm.isEnabled()
  check('review.assistantRequestConfirmEnabled', enabled, { count: await confirm.count(), enabled })
  if (enabled) {
    await confirm.click({ force: true }).catch(() => {})
    await sleep(2200)
    const after = await page.locator('[role="dialog"]').first().innerText().catch(() => '')
    await snap('r2-assistant-request-confirmed.png')
    log('review-agent-confirmed', { snippet: after.match(/[^\n]*(?:已确认|排队|待投递|尚未发送)[^\n]*/g)?.slice(0, 4) })
    check('review.assistantRequestConfirmedByOwner', after.includes(T('state.queued')) || after.includes(T('review.confirmSuccess').slice(0, 10)), { ok: after.includes(T('state.queued')) })
  }
  return true
}
