// Extra acceptance: compose F2/F3/F-04/F-14, 390 narrow, EN, light, scrolled reading width.
const fs = require('node:fs')
const { launch, newPage, shot, EVID, ROOT } = require('./lib.cjs')
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  const out = {}
  const browser = await launch()
  const { context, page, errors } = await newPage(browser, { colorScheme: 'dark' })
  const apiLog = []
  page.on('response', res => { if (/\/api\/mail\/(drafts|messages|send)/.test(res.url())) apiLog.push(`${res.status()} ${res.url().split('/api/mail/')[1]} ${res.request().postData()?.slice(0, 140) ?? ''}`) })
  await page.locator('[data-two-column-rail] [data-rail-panel-button="dsh-mail"]').first().click()
  await sleep(2400)
  out.geom1440 = await page.evaluate(() => {
    const main = document.querySelector('[data-mail-workspace]')?.parentElement?.parentElement?.parentElement
    const panes = [...document.querySelectorAll('[data-mail-workspace] [data-pane]')].filter(p => getComputedStyle(p).display !== 'none').map(p => { const r = p.getBoundingClientRect(); return { pane: p.getAttribute('data-pane'), w: Math.round(r.width), h: Math.round(r.height) } })
    const listCol = document.querySelector('[data-two-column-list]')?.getBoundingClientRect()
    return { panes, listColW: listCol ? Math.round(listCol.width) : null, overflowX: document.documentElement.scrollWidth > window.innerWidth }
  })
  await shot(page, 'm-10-mail-two-pane-1440.png')
  // 4) Compose new: one paragraph row; add paragraph; no recipient autosave does not 400; actionable hint; closeable
  const composeBtn = page.locator('button').filter({ hasText: /^写邮件$/ }).first()
  await composeBtn.click(); await sleep(900)
  out.composeOpen = await page.evaluate(() => {
    const ed = document.querySelector('[data-mail-block-editor]')
    const win = [...document.querySelectorAll('section')].find(s => s.querySelector('[data-mail-block-editor]'))
    const r = win?.getBoundingClientRect()
    const inputs = [...document.querySelectorAll('[data-mail-workspace] input[id^="mail-compose-"]')].map(i => { const s = getComputedStyle(i); const b = i.getBoundingClientRect(); return { id: i.id, h: Math.round(b.height), radius: s.borderRadius } })
    return { box: r ? { w: Math.round(r.width), h: Math.round(r.height) } : null, textareas: ed?.querySelectorAll('textarea').length, rows: ed?.querySelectorAll('[data-block-type]').length, firstFocused: document.activeElement?.tagName, inputs, hint: document.querySelector('[data-compose-recipient-hint]')?.innerText?.trim() ?? null }
  })
  await shot(page, 'm-11-compose-new.png')
  const firstArea = page.locator('[data-mail-block-editor] textarea').first()
  await firstArea.click(); await firstArea.pressSequentially('Hello without recipient yet.', { delay: 12 })
  await sleep(1600)
  // edit again so the update path runs with empty to
  await firstArea.pressSequentially(' More.', { delay: 12 })
  await sleep(2200)
  out.composeNoRecipient = await page.evaluate(() => {
    const ed = document.querySelector('[data-mail-block-editor]')
    const t = document.body.innerText || ''
    return {
      status: [...document.querySelectorAll('[data-mail-workspace] [class*="status"]')].map(e => (e.innerText || '').trim()).filter(Boolean),
      alertText: [...document.querySelectorAll('[role="alert"]')].map(e => (e.innerText || '').replace(/\s+/g, ' ').trim()),
      hint: document.querySelector('[data-compose-recipient-hint]')?.innerText?.trim() ?? null,
      hasInvalid: /请求内容无效|Request fields are invalid|invalid_request/.test(t),
      rows: ed?.querySelectorAll('[data-block-type]').length,
      textareas: ed?.querySelectorAll('textarea').length,
      errorText: (document.querySelector('[class*="error"]')?.innerText || '').trim(),
    }
  })
  out.noRecipientApi = apiLog.filter(l => /drafts\/(create|update)/.test(l))
  await shot(page, 'm-12-compose-no-recipient.png')
  const addBtn = page.locator('[data-mail-block-editor] button').filter({ hasText: '加段落' }).first()
  const before = await page.locator('[data-mail-block-editor] [data-block-type]').count()
  await addBtn.click(); await sleep(300); await addBtn.click(); await sleep(300)
  out.addParagraph = { before, after: await page.locator('[data-mail-block-editor] [data-block-type]').count() }
  // close with save status intact (should succeed: to [] accepted)
  await page.locator('[data-mail-workspace] button[aria-label="关闭"]').first().click()
  await sleep(1600)
  out.closed = await page.evaluate(() => document.querySelectorAll('[data-mail-block-editor]').length === 0)
  out.afterCloseText = await page.evaluate(() => (document.querySelector('[data-mail-workspace]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 140))
  // draft exists in rail list drafts count
  out.railAfterDraft = await page.evaluate(() => (document.querySelector('[data-mail-rail-list]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 160))

  // 3b) F-04 attachment: reopen compose, add recipient + subject + body, attach a file, verify API + list
  await composeBtn.click(); await sleep(900)
  await page.locator('#mail-compose-to').fill('bob@example.net')
  await page.locator('#mail-compose-subject').fill('Attachment check')
  const area = page.locator('[data-mail-block-editor] textarea').first()
  await area.click(); await area.pressSequentially('Body with attachment.', { delay: 10 })
  await sleep(1500)
  fs.writeFileSync('/tmp/mail-attach-test.txt', 'mock attachment content 42\n')
  const fileInput = page.locator('#mail-compose-attachment')
  out.fileInputCount = await fileInput.count()
  await fileInput.setInputFiles('/tmp/mail-attach-test.txt')
  await sleep(1800)
  out.attachment = await page.evaluate(() => ({
    items: [...document.querySelectorAll('[data-compose-attachments] li')].map(li => (li.innerText || '').replace(/\s+/g, ' ').trim()),
    errors: [...document.querySelectorAll('[role="alert"]')].map(e => (e.innerText || '').trim()),
  }))
  out.attachApi = apiLog.filter(l => /attachment-add/.test(l))
  await shot(page, 'm-13-compose-attachment.png')
  // close via X (should save successfully and close)
  await page.locator('[data-mail-workspace] button[aria-label="关闭"]').first().click(); await sleep(1800)
  out.attachClosed = await page.evaluate(() => document.querySelectorAll('[data-mail-block-editor]').length === 0)
  // open drafts from rail list and check the draft list contains both drafts with previews
  await page.locator('[data-mail-rail-list] [data-rail-role="drafts-entry"]').first().click(); await sleep(1400)
  out.draftsList = await page.evaluate(() => ({
    heading: document.querySelector('[data-mail-workspace] [data-pane="list"] h2')?.innerText?.trim(),
    rows: [...document.querySelectorAll('[data-mail-workspace] [data-pane="list"] li')].map(li => (li.innerText || '').replace(/\s+/g, ' ').slice(0, 120)),
  }))
  await shot(page, 'm-14-drafts-list.png')
  // click the attachment draft, then "continue in compose" to check quote/attachment reopen
  const draftRow = page.locator('[data-mail-workspace] [data-pane="list"] li button').filter({ hasText: 'Attachment check' }).first()
  if (await draftRow.count() > 0) { await draftRow.click(); await sleep(1200) }
  out.draftOpen = await page.evaluate(() => ({ previewTitle: document.querySelector('[data-mail-workspace] [data-pane="reading"]')?.innerText?.replace(/\s+/g, ' ').slice(0, 120), iframe: !!document.querySelector('[data-mail-workspace] [data-pane="reading"] iframe') }))
  await shot(page, 'm-15-draft-open.png')

  // 5) 390 narrow
  await page.setViewportSize({ width: 390, height: 844 }); await sleep(900)
  out.narrow = await page.evaluate(() => ({
    innerW: window.innerWidth, scrollW: document.documentElement.scrollWidth,
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    panes: [...document.querySelectorAll('[data-mail-workspace] [data-pane]')].filter(p => getComputedStyle(p).display !== 'none').map(p => p.getAttribute('data-pane')),
    layout: document.querySelector('[data-mail-layout]')?.getAttribute('data-mail-layout'),
    mobilePane: document.querySelector('[data-mail-layout]')?.getAttribute('data-mobile-pane'),
  }))
  await shot(page, 'm-16-narrow390.png')
  out.errors = errors
  await context.close()

  // light 1440
  {
    const { context: c2, page: p2 } = await newPage(browser, { colorScheme: 'light' })
    await p2.locator('[data-two-column-rail] [data-rail-panel-button="dsh-mail"]').first().click(); await sleep(2000)
    out.light = await p2.evaluate(() => ({ bg: getComputedStyle(document.body).backgroundColor, layout: document.querySelector('[data-mail-layout]')?.getAttribute('data-mail-layout'), railList: !!document.querySelector('[data-mail-rail-list]') }))
    await shot(p2, 'm-17-light-1440.png')
    await c2.close()
  }
  // EN
  {
    const { context: c3, page: p3, errors: e3 } = await newPage(browser, { colorScheme: 'dark', locale: 'en-US' })
    await p3.locator('[data-two-column-rail] [data-rail-panel-button="dsh-mail"]').first().click(); await sleep(2000)
    out.en = await p3.evaluate(() => ({ text: (document.querySelector('[data-mail-workspace]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 200), rail: (document.querySelector('[data-mail-rail-list]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 160) }))
    out.enCjk = /[\u4e00-\u9fff]/.test((await p3.evaluate(() => document.querySelector('[data-mail-workspace]')?.innerText || '')) + (await p3.evaluate(() => document.querySelector('[data-mail-rail-list]')?.innerText || '')))
    const composeEn = p3.locator('button').filter({ hasText: /^Compose$/ }).first()
    if (await composeEn.count() > 0) {
      await composeEn.click(); await sleep(800)
      out.enCompose = await p3.evaluate(() => ({ text: (document.querySelector('section[aria-label]')?.innerText || '').replace(/\s+/g, ' ').slice(0, 200), hint: document.querySelector('[data-compose-recipient-hint]')?.innerText?.trim() ?? null }))
      out.enComposeCjk = /[\u4e00-\u9fff]/.test(await p3.evaluate(() => document.body.innerText))
      await shot(p3, 'm-18-en-compose.png')
    }
    out.enErrors = e3
    await c3.close()
  }
  fs.writeFileSync(`${EVID}/verify-extra.json`, JSON.stringify(out, null, 2))
  console.log(JSON.stringify(out, null, 1).slice(0, 5000))
  await browser.close()
}
main().catch(e => { console.error(e); process.exit(1) })
