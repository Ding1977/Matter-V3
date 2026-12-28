/**
 * Full UX scenario for the dsh-mail plugin (human + agent perspectives), run
 * against an isolated DSH Web instance and the loopback mock IMAP/SMTP.
 * Selectors are driven by visible copy from the plugin's own locale catalog
 * (zh-CN by default, set UX_LOCALE=en for the English pass).
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CJK = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/

function makeT(dict) {
  return key => dict[key] ?? key
}

async function loadDict() {
  const { createRequire } = await import('node:module')
  const req = createRequire(import.meta.url)
  return JSON.parse((await import('node:fs')).readFileSync(req.resolve('../../src/client/catalog/zh.json'), 'utf8'))
}

export async function full(ctx) {
  const { base, token, page, mock, root, log, check, shot, sleep, locale } = ctx
  const zh = await loadDict()
  const tr = makeT(zh)
  // English pass uses a lookup by key name from the en catalog; visible text differs.
  const isEn = locale === 'en-US'
  const en = isEn ? JSON.parse((await import('node:fs')).readFileSync((await import('node:module')).createRequire(import.meta.url).resolve('../../src/client/catalog/en.json'), 'utf8')) : null
  const T = isEn ? makeT(en) : tr
  const textOf = async () => (await page.locator('body').innerText()).replace(/\r/g, '')
  const hasText = async (s, timeout = 4000) => {
    try { await page.getByText(s, { exact: false }).first().waitFor({ timeout }); return true } catch { return false }
  }
  const clickButton = async (name, opts = {}) => {
    const loc = opts.role === 'button'
      ? page.getByRole('button', { name })
      : page.locator(`button:has-text("${name}"), [role="button"]:has-text("${name}")`).filter({ hasNot: page.locator('[role="tooltip"]') })
    const first = loc.first()
    await first.waitFor({ timeout: opts.timeout ?? 5000 })
    await first.click()
    await sleep(opts.wait ?? 350)
  }
  const clickAria = async (label, opts = {}) => {
    const loc = page.locator(`[aria-label="${label}"]`).first()
    await loc.waitFor({ timeout: opts.timeout ?? 5000 })
    await loc.click()
    await sleep(opts.wait ?? 350)
  }
  const fill = async (labelOrSelector, value, opts = {}) => {
    const loc = opts.selector ? page.locator(labelOrSelector).first() : page.getByLabel(labelOrSelector, { exact: opts.exact ?? false }).first()
    await loc.waitFor({ timeout: 5000 })
    await loc.fill(value)
    await sleep(120)
  }
  const sendToken = async () => {
    // Exchange the URL token for the session cookie inside the browser context first.
    await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await sleep(3000)
  }
  const dismissNotice = async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const mask = await page.locator('[class*="_mask"]').count()
      if (mask === 0) return
      const cont = page.locator('button').filter({ hasText: isEn ? /^(Continue|继续)$/ : /^(继续|Continue)$/ }).first()
      if (await cont.count() > 0) { await cont.click({ force: true }).catch(() => {}); await sleep(700); continue }
      await page.keyboard.press('Escape'); await sleep(500)
    }
    const remaining = await page.locator('[class*="_mask"]').count()
    log('dismiss-notice-remaining-mask', { remaining })
  }
  const openMail = async () => {
    const entry = page.locator('button').filter({ hasText: isEn ? /^Mail$/ : /^邮件$/ }).first()
    await entry.waitFor({ timeout: 10000 })
    await entry.click()
    await sleep(1200)
  }
  const shotName = name => isEn ? name.replace(/^(\d+)/, 'en-$1') : (process.env.UX_SHOT_PREFIX ? `${process.env.UX_SHOT_PREFIX}${name}` : name)
  const snap = async name => { await shot(page, shotName(name)) }
  const apiCall = async (path, body = {}) => {
    return await page.evaluate(async ({ path, body }) => {
      const res = await fetch(`/api/mail/${path}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const j = await res.json().catch(() => null)
      return { status: res.status, ...j }
    }, { path, body })
  }

  // ── 1. Landing in the DSH shell + locating Mail ──────────────────────────
  await sendToken()
  await dismissNotice()
  await snap('00-shell-landing.png')
  const shellText = await textOf()
  const mailEntryVisible = await page.locator('button').filter({ hasText: isEn ? /^Mail$/ : /^邮件$/ }).count()
  check('shell.mailEntry', mailEntryVisible > 0, { mailEntryVisible })
  log('landing', { title: await page.title(), firstLines: shellText.split('\n').slice(0, 12) })
  await openMail()
  await sleep(1500)
  const emptyText = await textOf()
  check('mail.emptyStateText', emptyText.includes(T('mail.empty.noAccounts').slice(0, 8)), { snippet: emptyText.slice(0, 500) })
  // Compose button must be disabled without an account.
  const composeDisabled = await page.locator('button').filter({ hasText: T('mail.action.compose') }).first().isDisabled().catch(() => null)
  check('mail.composeDisabledWithoutAccount', composeDisabled === true, { composeDisabled })
  await snap('01-mail-empty.png')
  log('mail-empty', { text: emptyText.split('\n').slice(0, 20) })

  // ── 2. Locate settings: where can a human add an account? ───────────────
  // Empty state mentions 插件管理 → 邮件 in text; is it a link/button?
  const emptyLinkClickable = await page.locator('a, button').filter({ hasText: isEn ? 'Plugin management' : '插件管理' }).count()
  check('mail.emptyStateHasActionableLink', emptyLinkClickable > 0, { emptyLinkClickable })
  // Open settings via toolbar icon inside mail page.
  await clickAria(T('common.settings'), { wait: 800 })
  const settingsOpen = await page.locator('[role="dialog"]').count() > 0
  check('settings.dialogOpenedFromMailToolbar', settingsOpen)
  await snap('02-settings-dialog.png')
  const settingsText = await textOf()
  log('settings-initial', { snippet: settingsText.slice(0, 1200) })

  // ── 3. Add account form: defaults, required errors, port error ───────────
  await clickButton(T('accounts.addButton'), { wait: 500 })
  const formVisible = await page.locator('#mail-add-account-title').count() > 0
  check('addForm.visible', formVisible)
  const formDefaults = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]')
    const inputs = [...dialog.querySelectorAll('input')].map(i => ({ type: i.type, value: i.value, placeholder: i.placeholder, id: i.id }))
    return { inputs, text: dialog.innerText.slice(0, 1500) }
  })
  log('add-form-defaults', formDefaults)
  await snap('03-add-account-empty.png')
  // Trigger required-field validation by submitting empty (noValidate -> custom error)
  await clickButton(T('accounts.saveAccount'), { wait: 500 })
  const emptySubmitText = await textOf()
  check('addForm.emptySubmitShowsError', emptySubmitText.includes(T('accounts.error.fillAll').slice(0, 6)), { hasFillAll: emptySubmitText.includes(T('accounts.error.fillAll')) })
  // Fill junk port and minimal fields to see port validation message.
  const emailInput = page.locator('#mail-add-account-title').locator('..').locator('input').nth(0)
  await fill(T('accounts.field.email'), 'owner@example.test')
  await fill(T('accounts.field.displayName'), 'Owner Tester')
  // The shared password field is the only password visible before advanced settings:
  const pwdInputs = await page.locator('[role="dialog"] input[type="password"]').count()
  log('add-form-password-fields-before-advanced', { count: pwdInputs })
  await page.locator('[role="dialog"] input[type="password"]').first().fill('fake-mock-pass')
  // Show advanced: host/ports
  const advOpen = await page.locator('[role="dialog"] details').first().evaluate(el => el.open).catch(() => null)
  log('advanced-default-open', { open: advOpen })
  if (advOpen === false) { await page.locator('[role="dialog"] details summary').first().click(); await sleep(300) }
  const allFields = await page.evaluate(() => {
    const d = document.querySelector('[role="dialog"]')
    return [...d.querySelectorAll('input')].map(i => ({ type: i.type, value: i.value, placeholder: i.placeholder, aria: i.getAttribute('aria-label'), id: i.id }))
  })
  log('advanced-inputs', allFields)
  // Enter a bad port: find IMAP port input by label? Fields are wrapped in <label>.
  const labels = await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] label')].map(l => ({ text: l.innerText.split('\n')[0], n: l.querySelectorAll('input').length })))
  log('dialog-labels', labels)
  // locate input inside label containing IMAP 端口
  const imapPortLoc = page.locator('[role="dialog"] label').filter({ hasText: T('accounts.field.imapPort') }).locator('input').first()
  await imapPortLoc.fill('99999')
  const smtpPortLoc = page.locator('[role="dialog"] label').filter({ hasText: T('accounts.field.smtpPort') }).locator('input').first()
  await smtpPortLoc.fill('465')
  const imapHostLoc = page.locator('[role="dialog"] label').filter({ hasText: T('accounts.field.imapHost') }).locator('input').first()
  await imapHostLoc.fill('127.0.0.1')
  const smtpHostLoc = page.locator('[role="dialog"] label').filter({ hasText: T('accounts.field.smtpHost') }).locator('input').first()
  await smtpHostLoc.fill('127.0.0.1')
  await snap('04-add-account-filled-bad-port.png')
  await clickButton(T('accounts.saveAccount'), { wait: 500 })
  const badPortText = await textOf()
  check('addForm.badPortMessage', badPortText.includes(T('accounts.error.port')), { hasPortError: badPortText.includes(T('accounts.error.port')) })
  await snap('05-add-account-port-error.png')

  // ── 4. Add account with real mock ports (add itself does not connect) ────
  // read mock state before add
  const mockStateBefore = JSON.parse((await import('node:fs')).readFileSync(mock.stateFile, 'utf8'))
  await imapPortLoc.fill(String(mock.info.imapPort))
  await smtpPortLoc.fill(String(mock.info.smtpPort))
  // Ensure both passwords still set: shared field writes both; advanced has separate fields; fill them if empty.
  const ipass = page.locator('[role="dialog"] label').filter({ hasText: T('accounts.field.imapPassword') }).locator('input').first()
  if (await ipass.count() > 0) await ipass.fill('fake-mock-pass')
  const spass = page.locator('[role="dialog"] label').filter({ hasText: T('accounts.field.smtpPassword') }).locator('input').first()
  if (await spass.count() > 0) await spass.fill('fake-mock-pass')
  await snap('06-add-account-filled-good.png')
  await clickButton(T('accounts.saveAccount'), { wait: 1000 })
  const afterAddText = await textOf()
  const mockStateAfterAdd = JSON.parse((await import('node:fs')).readFileSync(mock.stateFile, 'utf8'))
  check('add.formDoesNotConnect', mockStateAfterAdd.smtpConnections === mockStateBefore.smtpConnections && mockStateAfterAdd.imapConnections === mockStateBefore.imapConnections, { before: { imap: mockStateBefore.imapConnections, smtp: mockStateBefore.smtpConnections }, after: { imap: mockStateAfterAdd.imapConnections, smtp: mockStateAfterAdd.smtpConnections }, note: 'imap increase comes from the mail page background sync triggered by accounts/list refresh' })
  check('add.accountAddedNotice', afterAddText.includes('owner@example.test'), { snippet: afterAddText.slice(0, 300) })
  await snap('07-account-added.png')

  // ── 5. Test live connection: success and failure ─────────────────────────
  // First: make SMTP reject auth via control file, test failure.
  const control = async obj => (await import('node:fs')).writeFileSync(mock.controlFile, JSON.stringify(obj))
  await control({ smtpRejectAuth: true })
  await clickButton(T('accounts.test.label'), { wait: 400 })
  const confirmOpen = await page.locator('[role="dialog"]').count()
  const confirmText = await textOf()
  log('test-confirm-dialog', { dialogs: confirmOpen, snippet: confirmText.slice(0, 300) })
  // Confirm in the second dialog (the '继续' or label button). The confirm dialog's primary action label is account test label.
  await page.locator('[role="dialog"]').last().getByRole('button', { name: T('accounts.test.label') }).click().catch(async () => {
    await page.locator('[role="dialog"] button.danger, [role="dialog"] button.primary, [role="dialog"] [data-modal-autofocus]').last().click().catch(() => {})
  })
  await sleep(1500)
  const testFailText = await textOf()
  check('test.failureMessageReadable', testFailText.includes(T('error.code.unavailable')) || testFailText.includes('SMTP') || testFailText.includes('credentials'), { snippet: testFailText.match(/[^\n]*(?:不可用|失败|未通过|credentials)[^\n]*/g)?.slice(0, 4) })
  await snap('08-test-connection-failure.png')
  await control({})
  await sleep(300)
  await clickButton(T('accounts.test.label'), { wait: 400 })
  await page.locator('[role="dialog"]').last().getByRole('button', { name: T('accounts.test.label') }).click().catch(() => {})
  await sleep(2500)
  const testOkText = await textOf()
  check('test.successMessage', testOkText.includes(T('accounts.test.notice', undefined, { imap: T('common.success'), smtp: T('common.success') })) || (testOkText.includes(T('common.success')) && testOkText.includes('IMAP')), { snippet: testOkText.match(/[^\n]*真实连接[^\n]*/g)?.slice(0, 3) })
  await snap('09-test-connection-success.png')
  const mockAfterTest = JSON.parse((await import('node:fs')).readFileSync(mock.stateFile, 'utf8'))
  check('test.realLoopbackConnections', mockAfterTest.imapConnections > mockStateAfterAdd.imapConnections && mockAfterTest.smtpConnections > mockStateAfterAdd.smtpConnections, { before: { imap: mockStateAfterAdd.imapConnections, smtp: mockStateAfterAdd.smtpConnections }, after: { imap: mockAfterTest.imapConnections, smtp: mockAfterTest.smtpConnections } })

  // ── 6. Grants: defaults + save ────────────────────────────────────────────
  const grantDetails = page.locator('[role="dialog"] details').filter({ hasText: T('accounts.grants.title') }).first()
  if (await grantDetails.count() > 0 && !(await grantDetails.evaluate(el => el.open))) { await grantDetails.locator('summary').click(); await sleep(400) }
  const grantsBefore = await page.evaluate(() => {
    const details = [...document.querySelectorAll('[role="dialog"] details')].find(d => d.textContent.includes('助手权限') || d.textContent.includes('Assistant permissions'))
    return [...(details ? details.querySelectorAll('[role="switch"]') : [])].map(el => ({ label: el.getAttribute('aria-label'), checked: el.getAttribute('aria-checked') }))
  })
  log('grants-defaults', grantsBefore)
  check('grants.defaultAllOff', grantsBefore.length >= 4 && grantsBefore.every(g => g.checked === 'false'), grantsBefore)
  await snap('10-account-grants-expanded.png')
  // Turn on read, try organize without read first? Read switch: click read on, then organize on.
  const sw = label => page.locator(`[role="dialog"] [role="switch"][aria-label="${label}"]`).first()
  await sw(T('accounts.grant.read')).click()
  await sleep(150)
  await sw(T('accounts.grant.organize')).click()
  await sleep(150)
  const beforeSaveText = await textOf()
  // Save grants
  const grantSaveBtn = page.locator('[role="dialog"]').getByRole('button', { name: T('accounts.grants.save') }).first()
  await grantSaveBtn.click()
  await sleep(900)
  const afterGrantSave = await textOf()
  check('grants.savedNotice', afterGrantSave.includes(T('accounts.notice.grantSaved')), { snippet: afterGrantSave.match(/[^\n]*权限[^\n]*/g)?.slice(0, 3) })
  await snap('11-grants-saved.png')

  // ── 7. Settings: remote image, AI switch, retention, attachment limit ───
  await page.locator('[role="dialog"] button').filter({ hasText: T('accounts.collapseForm') }).click().catch(() => {})
  await sleep(300)
  const settingsLabels = await page.evaluate(() => {
    const d = document.querySelector('[role="dialog"]')
    return { selects: [...d.querySelectorAll('select')].map(s => ({ value: s.value, options: [...s.options].map(o => o.textContent) })), switches: [...d.querySelectorAll('[role="switch"]')].map(s => ({ label: s.getAttribute('aria-label'), checked: s.getAttribute('aria-checked') })), text: d.innerText.slice(0, 2200) }
  })
  log('settings-controls', settingsLabels)
  check('settings.remoteAiRetentionPresent', settingsLabels.selects.length >= 1 && settingsLabels.switches.length >= 1, { selects: settingsLabels.selects.length, switches: settingsLabels.switches.length })
  // Scroll to local settings and expand operation log
  const opsExpand = page.locator('[role="dialog"] button').filter({ hasText: T('common.expand') }).first()
  await opsExpand.scrollIntoViewIfNeeded().catch(() => {})
  await snap('12-settings-local.png')
  await opsExpand.click().catch(() => {})
  await sleep(900)
  const opsText = await textOf()
  check('settings.operationsExpanded', opsText.includes('account.add') || opsText.includes('accounts.add') || /#\d+/.test(opsText), { snippet: opsText.match(/[^\n]*account[^\n]*/g)?.slice(0, 3) })
  await snap('13-operations-expanded.png')
  // Close settings dialog with Escape
  await page.keyboard.press('Escape')
  await sleep(700)
  const dialogAfterEsc = await page.locator('[role="dialog"]').count()
  check('settings.escapeClosesDialog', dialogAfterEsc === 0, { dialogAfterEsc })

  // ── 8. First sync: auto-select inbox, 3-pane, list/reading ───────────────
  await sleep(2200)
  const mailText = await textOf()
  log('after-settings-close', { snippet: mailText.slice(0, 900) })
  const autoSelectedInbox = await page.locator('[data-pane="list"]').innerText()
  check('sync.autoSelectedInbox', autoSelectedInbox.includes('Re: Quarterly report and invoice') || autoSelectedInbox.includes(T('mail.folder.inbox')), { listHead: autoSelectedInbox.slice(0, 200) })
  await snap('14-three-pane-inbox.png')
  const panes = await page.evaluate(() => [...document.querySelectorAll('[data-pane]')].map(p => ({ pane: p.getAttribute('data-pane'), rect: (() => { const r = p.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) } })() })))
  log('three-pane-geometry', panes)
  const listRows = await page.locator('[data-pane="list"] li button').evaluateAll(els => els.map(el => ({ text: el.innerText.slice(0, 200), ariaCurrent: el.getAttribute('aria-current'), cls: el.className })))
  log('list-rows', listRows)
  check('list.rowsRendered', listRows.length >= 2, { count: listRows.length })
  const unreadRow = listRows.find(r => /Quarterly/.test(r.text))
  check('list.unreadVisual', !!unreadRow && /unread/.test(unreadRow.cls), { unreadRow: unreadRow?.cls })

  // Open the rich message (second row)
  await page.locator('[data-pane="list"] li button').filter({ hasText: 'Quarterly report' }).first().click()
  await sleep(1800)
  const readingText = await page.locator('[data-pane="reading"]').innerText()
  log('reading-pane', { snippet: readingText.slice(0, 1200) })
  await snap('15-reading-message.png')
  const htmlInfo = await page.evaluate(() => {
    const root = document.querySelector('[data-pane="reading"]')
    const body = root?.querySelector('[class*="htmlBody"]') ?? null
    return {
      hasInline: !!root?.querySelector('img[data-dsh-mail-inline="true"]'),
      blockedRemote: root?.querySelectorAll('img[data-dsh-mail-blocked="image"]').length ?? 0,
      notice: root?.querySelector('[role="note"]')?.innerText ?? '',
      attachments: [...(root?.querySelectorAll('[id="mail-cached-attachments-title"] ~ ul li') ?? [])].map(li => li.innerText.slice(0, 120)),
    }
  })
  log('reading-html', htmlInfo)
  check('reading.inlineCidResolved', htmlInfo.hasInline === true, htmlInfo)
  check('reading.remoteImageBlockedWithNotice', htmlInfo.blockedRemote >= 1 && htmlInfo.notice.length > 0, htmlInfo)
  await snap('16-reading-inline-and-remote.png')

  // Attachment preview + download
  const attachButtons = await page.locator('[data-pane="reading"] button').evaluateAll(els => els.map(e => e.innerText.trim()).filter(Boolean))
  log('attachment-buttons', attachButtons)
  await page.locator('[data-pane="reading"] button').filter({ hasText: T('mail.attachment.preview') }).first().click()
  await sleep(700)
  const previewText = await page.locator('[data-pane="reading"]').innerText()
  check('attachment.textPreview', previewText.includes('Attached notes: budget is 42.'), { hasBudget: previewText.includes('budget is 42') })
  await snap('17-attachment-text-preview.png')
  const imgPreviewBtn = page.locator('[data-pane="reading"] button').filter({ hasText: T('mail.attachment.image') }).first()
  if (await imgPreviewBtn.count() > 0) { await imgPreviewBtn.click(); await sleep(700); await snap('18-attachment-image-preview.png') }
  // download
  const dlPromise = page.waitForEvent('download', { timeout: 6000 }).catch(() => null)
  await page.locator('[data-pane="reading"] button').filter({ hasText: T('mail.attachment.download') }).first().click()
  const dl = await dlPromise
  const downloaded = dl ? { name: dl.suggestedFilename() } : null
  if (dl) { const p = join(root, 'downloaded-' + dl.suggestedFilename()); await dl.saveAs(p); downloaded.bytes = (await import('node:fs')).statSync(p).size }
  check('attachment.downloadWorks', !!dl, downloaded)
  log('download', downloaded)

  // ── 9. Annotations: add, resolve, reopen ────────────────────────────────
  const noteBox = page.locator('[data-pane="reading"] textarea').last()
  await noteBox.fill('季度报告已核对（UI 测试批注）')
  await page.locator('[data-pane="reading"] button').filter({ hasText: T('mail.annotations.add') }).click()
  await sleep(900)
  const notesText = await page.locator('[data-pane="reading"] aside, [data-pane="reading"] [aria-labelledby="mail-annotations-title"]').first().innerText().catch(() => page.locator('[data-pane="reading"]').innerText())
  check('annotation.added', notesText.includes('季度报告已核对'), { snippet: notesText.slice(0, 300) })
  await page.locator('[data-pane="reading"] button').filter({ hasText: T('mail.annotation.resolve') }).first().click()
  await sleep(900)
  const resolvedVisible = await page.locator('[data-pane="reading"]').innerText()
  check('annotation.resolveVisible', resolvedVisible.includes(T('mail.annotation.resolved')), { hasResolved: resolvedVisible.includes(T('mail.annotation.resolved')) })
  await snap('19-annotations.png')
  await page.locator('[data-pane="reading"] button').filter({ hasText: T('mail.annotation.reopen') }).first().click()
  await sleep(1200)
  const reopenedText = await page.locator('[data-pane="reading"]').innerText()
  await snap('19b-annotations-reopened.png')
  check('annotation.reopenVisible', reopenedText.includes(T('mail.annotation.resolve')), { snippet: reopenedText.slice(-400) })

  // ── 10. Remote image policy: settings dialog entry from notice ───────────
  const noticeSettings = page.locator('[data-pane="reading"] [role="note"] button').filter({ hasText: T('common.settings') })
  const noticeSettingsCount = await noticeSettings.count()
  log('remote-notice-settings-button', { count: noticeSettingsCount })
  if (noticeSettingsCount > 0) {
    await noticeSettings.first().click()
    await sleep(800)
    const polDialog = await page.locator('[role="dialog"]').count()
    check('remote.noticeOpensSettings', polDialog > 0, { dialogs: polDialog })
    await snap('20-remote-settings-from-notice.png')
    // Select "allow" option and save
    const remoteSelect = page.locator('[role="dialog"] select').first()
    const vals = await remoteSelect.locator('option').evaluateAll(os => os.map(o => ({ v: o.value, t: o.textContent })))
    log('remote-policy-options', vals)
    await remoteSelect.selectOption('allow')
    await page.locator('[role="dialog"] button[type="submit"]').first().click()
    await sleep(1000)
    await snap('21-remote-policy-allow-saved.png')
    await page.keyboard.press('Escape')
    await sleep(900)
    const afterAllowText = await page.locator('[data-pane="reading"]').innerText()
    log('after-allow-reading', { snippet: afterAllowText.slice(0, 500) })
    await snap('22-remote-allow-result.png')
    // revert to block via toolbar settings
    await clickAria(T('common.settings'), { wait: 700 })
    const sel2 = page.locator('[role="dialog"] select').first()
    await sel2.selectOption('block')
    await page.locator('[role="dialog"] button[type="submit"]').first().click()
    await sleep(900)
    await page.keyboard.press('Escape')
    await sleep(700)
  }

  // ── 11. AI panel state (no model call) ───────────────────────────────────
  const aiBtn = page.locator('[data-pane="reading"] button').filter({ hasText: 'AI' }).first()
  if (await aiBtn.count() > 0) {
    await aiBtn.click()
    await sleep(1400)
    const aiText = await textOf()
    const aiInfo = aiText.match(/[^\n]*(?:当前模型|AI 辅助|没有可用|处于关闭)[^\n]*/g)
    log('ai-panel', { lines: aiInfo })
    check('ai.panelStatusShown', (aiInfo?.length ?? 0) > 0, { lines: aiInfo })
    await snap('23-ai-panel.png')
    // close AI panel
    await page.locator('aside button[aria-label]').filter({ hasText: '' }).last().click().catch(() => {})
    const closeAi = page.locator('[aria-label="' + T('ai.panel.close') + '"]')
    if (await closeAi.count() > 0) await closeAi.first().click()
    await sleep(300)
  }

  // ── 12. Compose reply: block editor, autosave, submit review ─────────────
  await clickAria(T('mail.action.reply'), { wait: 900 })
  const composeVisible = await page.locator('[data-mail-block-editor]').count() > 0
  check('compose.openedWithBlockEditor', composeVisible, { composeVisible })
  const composeText = await textOf()
  log('compose-initial', { snippet: composeText.slice(-1500) })
  await snap('24-compose-reply.png')
  const toValue = await page.locator('#mail-compose-to').inputValue()
  const subjectValue = await page.locator('#mail-compose-subject').inputValue()
  log('compose-prefill', { toValue, subjectValue })
  const composeSection = page.locator('section[aria-label]:has([data-mail-block-editor])').first()
  const initialComposeFacts = await page.evaluate(() => {
    const editor = document.querySelector('[data-mail-block-editor]')
    return {
      textareas: editor ? editor.querySelectorAll('textarea').length : -1,
      blockRows: editor ? editor.querySelectorAll('[data-block-type]').length : -1,
      addButtons: editor ? [...editor.querySelectorAll('button')].map(b => b.innerText.trim()).filter(Boolean) : [],
      hint: editor ? editor.querySelector('p')?.innerText ?? '' : '',
      bodyHasQuote: /wrote:|写道|Original message/.test(editor?.innerText ?? ''),
    }
  })
  log('compose-initial-editor', initialComposeFacts)
  check('compose.hasEditableBodyOnOpen', initialComposeFacts.textareas > 0, { ...initialComposeFacts, note: 'reply compose opens with zero editable blocks for an empty seed (quote arrives after first save)' })
  // Add a paragraph block explicitly (the editor starts without one for an empty seed).
  const addPara = page.locator('[data-mail-block-editor] button').filter({ hasText: T('compose.addParagraph') }).first()
  await addPara.click()
  await sleep(500)
  const blockTypes = await page.locator('[data-mail-block-editor] select').first().locator('option').evaluateAll(os => os.map(o => o.textContent)).catch(() => [])
  log('compose-block-types', blockTypes)
  check('compose.blockTypesNine', blockTypes.length === 9, { types: blockTypes, note: 'add-paragraph produced no row on an empty editor; block type select appears only after adding a non-paragraph block' })
  // Type into the first paragraph textarea
  const firstText = page.locator('[data-mail-block-editor] [data-block-type] textarea').first()
  await firstText.fill('收到，季度报告我这边核对一下。**重点**是预算部分。')
  await sleep(600)
  const savingStatus = await composeSection.innerText()
  log('compose-status-saving', { saveStatus: savingStatus.match(/[^\n]*(?:保存中|已保存|保存失败)[^\n]*/g)?.slice(-2) })
  await sleep(2300)
  const saveStatus = await composeSection.evaluate(el => [...el.querySelectorAll('footer span, footer, span')].map(e => e.innerText).filter(t => /保存/.test(t)))
  log('autosave-status', { saveStatus })
  check('compose.autosaveShowsSaved', (saveStatus || []).some(s => s.includes(T('compose.saved')) || s.includes(T('compose.saving'))), { saveStatus })
  // Quote block should now be merged from server after draft creation
  const afterAutosaveText = await composeSection.innerText()
  const blockRowsAfter = await page.locator('[data-mail-block-editor] [data-block-type]').evaluateAll(els => els.map(e => ({ type: e.getAttribute('data-block-type'), text: e.querySelector('textarea')?.value?.slice(0, 80) })))
  log('compose-after-autosave-rows', { blockRowsAfter, hasQuote: /wrote:|On .* wrote/.test(afterAutosaveText) })
  check('compose.replyQuoteMergedAfterSave', /wrote:/.test(JSON.stringify(blockRowsAfter)), { blockRowsAfter })
  await snap('25-compose-typed-autosaved.png')
  // Check for attachment entry in compose
  const composeAttach = await page.locator('section[aria-label]:has([data-mail-block-editor]) input[type="file"]').count()
  const composeAttachBtn = await page.locator('section[aria-label]:has([data-mail-block-editor]) button').filter({ hasText: /附件|Attach|File/i }).count()
  check('compose.attachmentEntry', composeAttach > 0 || composeAttachBtn > 0, { composeAttach, composeAttachBtn })
  // AI check button
  const aiCheckBtn = composeSection.locator('button').filter({ hasText: T('compose.aiCheck') }).first()
  if (await aiCheckBtn.count() > 0) {
    await aiCheckBtn.click()
    await sleep(1800)
    const aiCheckText = await textOf()
    log('compose-ai-check', { snippet: aiCheckText.match(/[^\n]*(?:AI|检查|不可用|关闭)[^\n]*/g)?.slice(-6) })
    await snap('26-compose-ai-check.png')
  }
  // Submit review
  const submitBtn = composeSection.locator('button').filter({ hasText: T('compose.submitReview') }).first()
  await submitBtn.click()
  await sleep(2000)
  const reviewDialog = await page.locator('[role="dialog"]').count()
  const reviewText = await textOf()
  check('review.autoOpenedAfterSubmit', reviewDialog > 0 && reviewText.includes(T('review.title')), { reviewDialog })
  await snap('27-review-dialog-auto-opened.png')
  log('review-dialog', { snippet: reviewText.slice(0, 1600) })
  const dialogText = await page.locator('[role="dialog"]').first().innerText().catch(() => '')
  const snapFieldsVisible = ['发件人', '收件人', '抄送', '密送', '主题', '正文（HTML 预览）', '附件'].every(s => dialogText.includes(s))
  check('review.snapshotFieldsVisible', snapFieldsVisible, { dialogHead: dialogText.slice(0, 400) })
  // Confirm button enabled
  const confirmBtn = page.locator('[role="dialog"] button').filter({ hasText: T('review.confirmButton') }).first()
  const confirmEnabled = await confirmBtn.isEnabled().catch(() => false)
  check('review.confirmButtonEnabled', confirmEnabled === true)
  // click confirm
  await confirmBtn.click()
  await sleep(1800)
  const confirmedText = await textOf()
  check('review.confirmNotice', confirmedText.includes(T('review.confirmSuccess').slice(0, 12)) || confirmedText.includes(T('state.queued')), { snippet: confirmedText.match(/[^\n]*(?:已确认|排队)[^\n]*/g)?.slice(0, 4) })
  await snap('28-review-confirmed-queued.png')
  const mockAfterConfirm = JSON.parse((await import('node:fs')).readFileSync(mock.stateFile, 'utf8'))
  check('review.confirmDoesNotConnectSmtp', mockAfterConfirm.smtpConnections === mockAfterTest.smtpConnections, { before: mockAfterTest.smtpConnections, after: mockAfterConfirm.smtpConnections })
  // Deliver queue: button + confirm dialog
  const deliverBtn = page.locator('[role="dialog"] button').filter({ hasText: T('review.queue.label') }).first()
  await deliverBtn.click()
  await sleep(600)
  const qDialog = await page.locator('[role="dialog"]').last().innerText()
  check('review.queueHasSecondConfirm', qDialog.includes(T('review.queue.title')), { qDialog: qDialog.slice(0, 200) })
  await page.locator('[role="dialog"]').last().locator('button').filter({ hasText: T('review.queue.label') }).click().catch(async () => {
    await page.locator('[role="dialog"]').last().locator('[data-modal-autofocus]').click().catch(() => {})
  })
  await sleep(3000)
  const deliveredText = await textOf()
  await snap('29-review-delivered.png')
  const mockAfterDeliver = JSON.parse((await import('node:fs')).readFileSync(mock.stateFile, 'utf8'))
  log('delivery-evidence', { snippet: deliveredText.match(/[^\n]*(?:SMTP|投递|已接收|任务)[^\n]*/g)?.slice(0, 8), smtpMessages: mockAfterDeliver.smtpMessages.length })
  check('delivery.smtpReceivedMessage', mockAfterDeliver.smtpMessages.length === 1, { count: mockAfterDeliver.smtpMessages.length })
  const lastMsg = mockAfterDeliver.smtpMessages[0]
  if (lastMsg) {
    writeFileSync(join(root, 'delivered-message.eml'), lastMsg.raw)
    log('delivered-message', { from: lastMsg.from, rcpt: lastMsg.rcpt, hasMultipartAlt: /multipart\/alternative/i.test(lastMsg.raw), bytes: lastMsg.raw.length })
  }
  await page.keyboard.press('Escape')
  await sleep(800)

  // ── 13. Assistant request in Review (need agent draft) ───────────────────
  // Use the service directly via HTTP? Tools are agent-only, so use the DSH tools through a probe later.
  // Here we just verify the Review list shows the user's request and source labels.
  await clickAria(T('mail.action.review'), { wait: 800 })
  const reviewAgainText = await textOf()
  check('review.userRequestSourceLabel', reviewAgainText.includes(T('review.list.yourRequest')), { snippet: reviewAgainText.match(/[^\n]*你的请求[^\n]*/g)?.slice(0, 2) })
  await snap('30-review-list.png')
  await page.keyboard.press('Escape')
  await sleep(600)

  // ── 14. Drafts folder / list / open draft ────────────────────────────────
  await page.locator('[data-pane="folders"] button').filter({ hasText: T('mail.folder.drafts') }).first().click()
  await sleep(1200)
  const draftsPaneText = await page.locator('[data-pane="list"]').innerText()
  log('drafts-list', { snippet: draftsPaneText.slice(0, 400) })
  await snap('31-drafts-list.png')
  // click first draft and verify read-only draft preview
  const draftRow = page.locator('[data-pane="list"] li button').first()
  if (await draftRow.count() > 0) {
    await draftRow.click()
    await sleep(1000)
    const draftReadText = await page.locator('[data-pane="reading"]').innerText()
    log('draft-read', { snippet: draftReadText.slice(0, 500) })
    await snap('32-draft-read-preview.png')
    // Is there an edit button / delete / copy / attach in the reading pane?
    const draftActions = await page.locator('[data-pane="reading"] button').evaluateAll(els => els.map(e => e.getAttribute('aria-label') || e.innerText.trim()).filter(Boolean))
    check('drafts.noIndependentEditUi', draftActions.length <= 2, { draftActions })
  }

  // ── 15. Mark unread / flag / trash on inbox message ──────────────────────
  await page.locator('[data-pane="folders"] button').filter({ hasText: T('mail.folder.inbox') }).first().click()
  await sleep(1200)
  await page.locator('[data-pane="list"] li button').filter({ hasText: 'Welcome' }).first().click()
  await sleep(1500)
  const flagBtn = page.locator(`[data-pane="reading"] [aria-label="${T('mail.action.flag')}"]`)
  if (await flagBtn.count() > 0) { await flagBtn.first().click({ force: true }); await sleep(1800) }
  const flagNow = await page.locator(`[data-pane="reading"] [aria-label="${T('mail.action.unflag')}"]`).count()
  check('message.flagToggle', flagNow > 0, { flagNow })
  const trashBtn = page.locator(`[data-pane="reading"] [aria-label="${T('mail.action.delete')}"]`)
  if (await trashBtn.count() > 0) {
    await trashBtn.first().click({ force: true })
    await sleep(2000)
    const trashList = await page.locator('[data-pane="list"]').innerText()
    check('message.trashRemovesFromList', !trashList.includes('Welcome to the mock mailbox'), { listSnippet: trashList.slice(0, 200) })
    const st = JSON.parse((await import('node:fs')).readFileSync(mock.stateFile, 'utf8'))
    log('mock-after-ops', { stores: st.imapStores, moves: st.imapMoves })
  }
  await snap('33-after-flag-trash.png')

  // ── 16. Account removal blocked with queued task: create queued job then remove ──
  // Current state: one delivered job (sent); queued count 0 -> removal should succeed. Instead test message-first:
  // Create a second account? Simpler: inspect remove dialog text first (confirm text) then cancel.
  await clickAria(T('common.settings'), { wait: 800 })
  await page.locator('[role="dialog"] button').filter({ hasText: T('accounts.remove.title') }).first().click()
  await sleep(600)
  const removeDialog = await page.locator('[role="dialog"]').last().innerText()
  log('remove-dialog', { text: removeDialog.slice(0, 300) })
  check('account.removeHasConfirmDialog', removeDialog.includes('owner@example.test') || removeDialog.includes(T('accounts.remove.title')), { removeDialog: removeDialog.slice(0, 200) })
  await snap('34-remove-account-confirm.png')
  await page.locator('[role="dialog"]').last().getByRole('button', { name: T('common.cancel') }).click().catch(() => {})
  await sleep(400)
  // Account card actions list
  const accountActions = await page.locator('[role="dialog"] article button').evaluateAll(els => els.map(e => e.innerText.trim()).filter(Boolean))
  log('account-card-actions', accountActions)
  await page.keyboard.press('Escape')
  await sleep(600)

  // ── 17. Narrow 390px ─────────────────────────────────────────────────────
  await page.setViewportSize({ width: 390, height: 844 })
  await sleep(1200)
  const narrow = await page.evaluate(() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, visiblePanes: [...document.querySelectorAll('[data-pane]')].map(p => ({ pane: p.getAttribute('data-pane'), display: getComputedStyle(p).display, w: Math.round(p.getBoundingClientRect().width) })) }))
  log('narrow-390', narrow)
  check('narrow.noHorizontalOverflow', narrow.scrollW <= narrow.innerW + 1, narrow)
  await snap('35-mobile-390-list.png')
  const toggle = page.locator(`[aria-label="${T('mail.folders.toggle')}"]`).first()
  if (await toggle.count() > 0) { await toggle.click(); await sleep(700); await snap('36-mobile-390-folders.png') }
  await page.setViewportSize({ width: 1440, height: 900 })
  await sleep(600)

  // ── 18. Plugin management page (plugins.bundle.config slot) ──────────────
  // Navigate to Plugins via sidebar and find Mail detail in the "已安装" group.
  const pluginEntry = page.locator('button').filter({ hasText: isEn ? /^Plugins$/ : /^插件$/ }).first()
  if (await pluginEntry.count() > 0) {
    await pluginEntry.click({ force: true }).catch(() => {})
    await sleep(2200)
    const pluginsText = await textOf()
    log('plugins-page', { snippet: pluginsText.slice(0, 1500) })
    await snap('37-plugins-page.png')
    // The installed plugins group lists entries like 邮件 / 内置. Click the entry whose label is Mail in the installed list.
    const pluginNav = await page.locator('button, a').evaluateAll(els => els.map(e => ({ t: (e.innerText || '').trim().slice(0, 30), a: e.getAttribute('aria-label'), d: [...e.attributes].filter(x => x.name.startsWith('data-')).map(x => x.name + '=' + x.value).join(' ') })).filter(x => x.t || x.a))
    log('plugins-buttons', { buttons: pluginNav.slice(0, 60) })
    // Find the installed 'Mail' entry: a button/link exactly 邮件 (inside main panel, not the sidebar rail).
    const candidates = page.locator('main button, main a, [role="main"] button, [role="main"] a').filter({ hasText: isEn ? /^Mail$/ : /^邮件$/ })
    const candCount = await candidates.count()
    log('plugins-mail-candidates', { candCount })
    if (candCount > 0) {
      await candidates.first().click({ force: true }).catch(() => {})
      await sleep(1800)
      await snap('38-plugin-mail-detail.png')
      const detailText = await textOf()
      log('plugin-mail-detail', { snippet: detailText.slice(0, 1400) })
      check('pluginManager.mailConfigSlotRendered', detailText.includes(T('settings.accounts')) || detailText.includes(T('accounts.addButton')), { hasSettings: detailText.includes(T('settings.accounts')) })
    } else {
      // Fallback: dump main text after clicking any 邮件 item in the Installed list.
      const anyMail = page.locator('button, a').filter({ hasText: isEn ? /^Mail$/ : /^邮件$/ })
      const n = await anyMail.count()
      log('plugins-mail-any', { n })
      for (let i = 0; i < n; i++) {
        const info = await anyMail.nth(i).evaluate(el => ({ tag: el.tagName, cls: el.className.slice(0, 80), parentCls: el.parentElement?.className?.slice?.(0, 80) ?? '' })).catch(() => null)
        log('plugins-mail-item', { i, info })
      }
      await anyMail.nth(Math.max(0, n - 1)).click({ force: true }).catch(() => {})
      await sleep(1800)
      await snap('38-plugin-mail-detail.png')
      const detailText = await textOf()
      log('plugin-mail-detail', { snippet: detailText.slice(0, 1400) })
      check('pluginManager.mailConfigSlotRendered', detailText.includes(T('settings.accounts')) || detailText.includes(T('accounts.addButton')), { hasSettings: detailText.includes(T('settings.accounts')) })
    }
  }
  return true
}
