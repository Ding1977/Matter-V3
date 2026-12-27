import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { act } from './client-dom.ts'
import { createHarness, createLeadingHarness, flush } from './client-harness.tsx'
import type { BotsStoreState } from '../src/client/bots-store.ts'
import type { BotSummaryDto } from '../src/shared/remote-types.ts'

const handles: Array<{ unmount(): Promise<void> }> = []
async function track<T extends { unmount(): Promise<void> }>(handle: T): Promise<T> {
  handles.push(handle)
  return handle
}
afterEach(async () => {
  for (const handle of handles.splice(0).reverse()) await handle.unmount()
})

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    if (setter !== undefined) setter.call(input, value)
    else input.value = value
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

function readyBots(bots: readonly BotSummaryDto[]): BotsStoreState {
  return {
    status: 'ready',
    snapshot: { revision: 1, generatedAt: 0, bots },
    workerRuns: [],
    refreshing: false,
  }
}

test('wide shell renders Orca top strip, search row, rail, Bots section, and all child slots', async () => {
  const h = await track(await createHarness())
  const root = h.q('.dsh-bots-root')!
  assert.equal(root.getAttribute('data-wide'), 'true')
  assert.equal(root.getAttribute('data-dsh-bots-shell'), 'matter')
  assert.equal(root.hasAttribute('role'), false)

  // Top row: traffic lights, brand slots, toggle, disabled history controls.
  assert.equal(h.qa('.dsh-bots-traffic-dot').length, 3)
  const brandMark = h.lastSlot('sidebar.brand.mark')
  assert.deepEqual(brandMark?.owner, { size: 20 })
  assert.ok(brandMark?.opts?.fallback !== undefined)
  assert.ok(h.lastSlot('sidebar.brand.name')?.opts?.fallback !== undefined)
  const brand = h.q('button.dsh-bots-brand')!
  assert.equal(brand.getAttribute('aria-label'), '新建会话')
  assert.equal(brand.getAttribute('aria-keyshortcuts'), 'Meta+N')
  await h.click(brand)
  assert.deepEqual(h.calls.startSession, [undefined])
  assert.deepEqual(h.calls.trackEntryClick, [{ menu_name: 'new_session', position: 'sidebar' }])

  const toggle = h.q('[data-sidebar-toggle]')!
  assert.equal(toggle.getAttribute('aria-label'), '收起侧边栏')
  assert.equal(toggle.getAttribute('aria-keyshortcuts'), 'Meta+B')
  await h.click(toggle)
  assert.equal(h.calls.toggleSidebar, 1)

  const history = h.qa('.dsh-bots-history-btn') as HTMLButtonElement[]
  assert.equal(history.length, 2)
  assert.ok(history.every(button => button.disabled))
  assert.equal(history[0]?.getAttribute('aria-label'), '后退（当前宿主未提供历史导航）')
  assert.equal(history[1]?.getAttribute('aria-label'), '前进（当前宿主未提供历史导航）')

  // Search row and New Session affordance through the session.action HOC.
  const search = h.q<HTMLInputElement>('[data-dsh-bots-search]')!
  assert.equal(search.placeholder, '搜索')
  assert.equal(search.getAttribute('aria-label'), '搜索 Bot 与入口')
  assert.ok(search.closest('.dsh-bots-search-box')?.getAttribute('role') === 'search')
  const hoc = h.lastSlot('sidebar.session.action')
  assert.equal(hoc?.owner.wide, true)
  assert.ok(hoc?.opts?.children !== undefined)
  const newSession = h.q('.dsh-bots-search-row .dsh-bots-new-session')!
  assert.equal(newSession.getAttribute('aria-label'), '新建会话')
  assert.equal(newSession.getAttribute('aria-keyshortcuts'), 'Meta+N')
  await h.click(newSession)
  assert.deepEqual(h.calls.startSession, [undefined, undefined])
  assert.equal(h.calls.trackEntryClick.length, 2)

  // Icon rail: home selected, pinned panel entries + factory icons/trailing, More, avatar.
  const home = h.q('[data-dsh-bots-rail-home]')!
  assert.equal(home.getAttribute('aria-current'), 'page')
  assert.equal(home.getAttribute('aria-label'), '对话')
  const railPanels = h.qa('[data-rail-panel-button]')
  assert.deepEqual(railPanels.map(button => button.getAttribute('data-rail-panel-button')), ['plugins', 'dsh-calendar', 'dsh-mail', 'matter'])
  assert.ok(h.factoryCalls.some(call => call.name === 'sidebar.panel.icon' && call.owner.id === 'dsh-calendar'))
  assert.ok(h.factoryCalls.some(call => call.name === 'sidebar.panel.trailing' && call.owner.id === 'dsh-calendar'))
  assert.equal(h.q('[data-testid="panel-trailing-dsh-calendar"]')?.textContent, '3')
  assert.equal(h.q('[data-testid="panel-trailing-dsh-mail"]'), null)
  const more = h.q('[data-dsh-bots-more]')!
  assert.equal(more.getAttribute('aria-haspopup'), 'menu')
  assert.equal(more.getAttribute('aria-expanded'), 'false')
  assert.equal(h.q('[data-user-initial]')?.textContent, 'D')
  assert.equal(h.q('[data-user-initial]')?.getAttribute('role'), 'img')

  // Bots section empty state is explicit (no fabricated rows).
  const botsSection = h.q('[data-bots-group]')!
  assert.equal(botsSection.getAttribute('data-bots-status'), 'ready')
  assert.equal(botsSection.querySelector('.dsh-bots-section-title')?.textContent, 'Bots')
  assert.match(botsSection.querySelector('[data-bots-state="empty"]')?.textContent ?? '', /暂无 Bot/)
  assert.equal(h.qa('.dsh-bots-bot').length, 0)

  // Workspace, settings, and footer seats.
  const workspaces = h.lastSlot('sidebar.workspaces')
  assert.equal(workspaces?.owner.wide, true)
  assert.equal(workspaces?.owner.collapsed, false)
  assert.equal(typeof (workspaces?.owner.expandSidebar as () => void), 'function')
  const hookContext = workspaces?.opts?.hookContext as { useSectionScroller: () => { bindScrollerRef: unknown } } | undefined
  assert.equal(typeof hookContext?.useSectionScroller, 'function')
  assert.equal(typeof hookContext?.useSectionScroller().bindScrollerRef, 'function')
  assert.equal(h.q('[data-testid="workspaces-slot"]')?.getAttribute('data-wide'), 'true')
  assert.ok((botsSection.compareDocumentPosition(h.q('[data-testid="workspaces-slot"]')!) & 4) !== 0)
  assert.equal(h.q('[data-testid="settings-slot"]')?.getAttribute('data-wide'), 'true')
  assert.equal(h.q('[data-testid="footer-action"]')?.getAttribute('data-wide'), 'true')

  // Animating and collapsed state are reported on the root.
  await h.render({ animating: true, width: 320 })
  assert.equal(h.q('.dsh-bots-root')?.hasAttribute('data-sidebar-animating'), true)
  assert.equal(h.q('.dsh-bots-root')?.getAttribute('style'), 'width: 320px;')
  await h.render({ animating: false })
  assert.equal(h.q('.dsh-bots-root')?.hasAttribute('data-sidebar-animating'), false)
})

test('rail selects panels, tracks analytics, unpins, and drives the More menu slot', async () => {
  const h = await track(await createHarness())
  await h.click(h.q('[data-rail-panel-button="plugins"]')!)
  assert.deepEqual(h.calls.selectPanel, ['plugins'])
  assert.deepEqual(h.calls.trackEntryClick, [{ menu_name: 'plugin', position: 'sidebar' }])
  await h.click(h.q('[data-rail-panel-button="dsh-calendar"]')!)
  assert.deepEqual(h.calls.selectPanel, ['plugins', 'dsh-calendar'])
  assert.deepEqual(h.calls.trackEntryClick, [{ menu_name: 'plugin', position: 'sidebar' }])

  await h.setPanelInfo({ activePanelId: 'dsh-calendar' })
  assert.equal(h.q('[data-rail-panel-button="dsh-calendar"]')?.getAttribute('aria-current'), 'page')
  assert.equal(h.q('[data-dsh-bots-rail-home]')?.getAttribute('aria-current'), null)
  assert.equal(h.q('[data-rail-panel="dsh-calendar"]')?.classList.contains('is-selected'), true)
  await h.setPanelInfo({ activePanelId: null })
  assert.equal(h.q('[data-dsh-bots-rail-home]')?.getAttribute('aria-current'), 'page')
  await h.click(h.q('[data-dsh-bots-rail-home]')!)
  assert.deepEqual(h.calls.selectPanel.at(-1), null)

  // Unpin action exists for custom panels, never for the fixed plugins panel.
  assert.equal(h.q('[data-rail-panel="plugins"] .dsh-bots-unpin'), null)
  const unpin = h.q('[data-rail-panel="dsh-calendar"] .dsh-bots-unpin')!
  assert.equal(unpin.getAttribute('aria-label'), '从侧边栏取消固定日历')
  await h.click(unpin)
  assert.deepEqual(h.calls.setPinned, [['dsh-calendar', false]])
  assert.equal(document.activeElement, h.q('[data-dsh-bots-more]'))

  // More menu renders the sidebar.panellist.actions slot with official entry metadata.
  const more = h.q('[data-dsh-bots-more]')!
  await h.click(more)
  assert.equal(more.getAttribute('aria-expanded'), 'true')
  const actions = h.lastSlot('sidebar.panellist.actions')
  assert.deepEqual(actions?.owner.entries, [
    { id: 'dsh-calendar', label: '日历', pinned: true, active: false },
    { id: 'dsh-mail', label: '邮件', pinned: true, active: false },
    { id: 'matter', label: 'Matter', pinned: true, active: false },
  ])
  const menu = h.q('[role="menu"][data-dsh-bots-menu-surface]')
  assert.ok(menu !== null)
  assert.equal(document.activeElement?.getAttribute('data-testid'), 'more-open-first')
  await h.click(h.q('[data-testid="more-open-first"]')!)
  assert.deepEqual(h.calls.selectPanel.at(-1), 'dsh-calendar')
  assert.equal(h.q('[data-dsh-bots-more]')?.getAttribute('aria-expanded'), 'false')
  assert.equal(h.q('[data-dsh-bots-menu-surface]'), null)

  // Escape closes the menu; outside pointer pressure closes too.
  await h.click(h.q('[data-dsh-bots-more]')!)
  assert.ok(h.q('[data-dsh-bots-menu-surface]') !== null)
  await h.key(document, 'Escape')
  assert.equal(h.q('[data-dsh-bots-menu-surface]'), null)
  await h.click(h.q('[data-dsh-bots-more]')!)
  await h.key(document, 'ArrowDown')
  assert.equal(document.activeElement?.getAttribute('data-testid'), 'more-dismiss')
  await h.key(document, 'ArrowDown')
  assert.equal(document.activeElement?.getAttribute('data-testid'), 'more-open-first')
  await h.key(document, 'Home')
  assert.equal(document.activeElement?.getAttribute('data-testid'), 'more-open-first')
  await h.click(h.q('[data-dsh-bots-more]')!)
  await act(async () => {
    document.body.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }))
  })
  assert.equal(h.q('[data-dsh-bots-menu-surface]'), null)

  // Pinned state hides rows; without actions registrations all rows show again and no More appears.
  await h.setPins(['dsh-mail'])
  assert.equal(h.q('[data-rail-panel-button="dsh-mail"]'), null)
  assert.ok(h.q('[data-rail-panel-button="dsh-calendar"]') !== null)
  await h.click(h.q('[data-dsh-bots-more]')!)
  const entriesAfterUnpin = h.lastSlot('sidebar.panellist.actions')?.owner.entries as Array<{ id: string; pinned: boolean }>
  assert.equal(entriesAfterUnpin.find(entry => entry.id === 'dsh-mail')?.pinned, false)
  await h.key(document, 'Escape')
  await h.setEntryActions(false)
  assert.ok(h.q('[data-rail-panel-button="dsh-mail"]') !== null)
  assert.equal(h.q('[data-dsh-bots-more]'), null)
  assert.equal(h.q('.dsh-bots-unpin'), null)
  await h.setEntryActions(true)
  await h.setPins([])
  assert.ok(h.q('[data-dsh-bots-more]') !== null)

  // Panel metadata source updates are reflected live.
  await h.setPanels([{ id: 'dsh-calendar', order: 1, label: '日历' }, { id: 'custom', order: 2, label: '自定义' }])
  assert.deepEqual(h.qa('[data-rail-panel-button]').map(button => button.getAttribute('data-rail-panel-button')), ['dsh-calendar', 'custom'])
})

test('search filters Bots and rail entries; magnifier, Escape, and clear control the input', async () => {
  const h = await track(await createHarness({
    bots: readyBots([
      { id: 'b1', name: 'alpha', lastMessagePreview: 'building parser', lastMessageAt: Date.now() - 4 * 60_000 },
      { id: 'b2', name: 'vela', lastMessagePreview: 'finished report', lastMessageAt: Date.now() - 2 * 3_600_000 },
    ]),
  }))
  const search = h.q<HTMLInputElement>('[data-dsh-bots-search]')!
  assert.deepEqual(h.qa('.dsh-bots-bot-name').map(el => el.textContent), ['alpha', 'vela'])
  assert.deepEqual(h.qa('[data-rail-panel-button]').map(button => button.getAttribute('data-rail-panel-button')), ['plugins', 'dsh-calendar', 'dsh-mail', 'matter'])

  await typeInto(search, 'alpha')
  assert.deepEqual(h.qa('.dsh-bots-bot-name').map(el => el.textContent), ['alpha'])
  assert.deepEqual(h.qa('[data-rail-panel-button]').map(button => button.getAttribute('data-rail-panel-button')), [])
  assert.ok(h.q('[data-dsh-bots-rail-home]') !== null)
  assert.ok(h.q('.dsh-bots-search-clear') !== null)

  await typeInto(search, '日历')
  assert.deepEqual(h.qa('.dsh-bots-bot-name'), [])
  assert.ok(h.q('[data-bots-state="no-results"]') !== null)
  assert.match(h.q('[data-bots-state="no-results"]')?.textContent ?? '', /没有匹配的 Bot/)
  assert.deepEqual(h.qa('[data-rail-panel-button]').map(button => button.getAttribute('data-rail-panel-button')), ['dsh-calendar'])

  await typeInto(search, 'nothing-here')
  await h.click(h.q('.dsh-bots-search-clear')!)
  assert.equal(search.value, '')
  assert.equal(document.activeElement, search)
  assert.equal(h.qa('.dsh-bots-bot-name').length, 2)
  assert.equal(h.qa('[data-rail-panel-button]').length, 4)

  await typeInto(search, 'vela')
  await h.key(search, 'Escape')
  assert.equal(search.value, '')
  assert.equal(h.qa('.dsh-bots-bot-name').length, 2)
  h.q<HTMLInputElement>('[data-dsh-bots-search]')!.focus()
  await h.key(search, 'Escape')
  assert.notEqual(document.activeElement, search)

  await h.click(document.querySelector('[data-dsh-bots-search-button]')!)
  assert.equal(document.activeElement, h.q('[data-dsh-bots-search]'))

  // Search narrows the More menu entries passed to the slot.
  await typeInto(h.q('[data-dsh-bots-search]')!, '邮件')
  await h.click(h.q('[data-dsh-bots-more]')!)
  const entries = h.lastSlot('sidebar.panellist.actions')?.owner.entries as Array<{ id: string }>
  assert.deepEqual(entries.map(entry => entry.id), ['dsh-mail'])
})

test('create Bot dialog validates, calls dshBots create entry, shows feedback, and closes with Escape', async () => {
  const h = await track(await createHarness())
  await h.click(h.q('[data-dsh-bots-create-button]')!)
  const dialog = h.q('[role="dialog"][aria-modal="true"].dsh-bots-dialog')!
  assert.ok(dialog !== null)
  assert.equal(h.q('#dsh-bots-create-title')?.textContent, '新建 Bot')
  const input = h.q<HTMLInputElement>('#dsh-bots-create-name')!
  assert.equal(input.hasAttribute('data-modal-autofocus'), true)
  assert.equal(document.activeElement, input)
  assert.equal(input.placeholder, '给 Bot 起个名字')

  // Empty name is refused locally.
  let createdNames: string[] = []
  h.handlers.createBot = async (name) => { createdNames.push(name); return { ok: true } }
  await h.click(h.q('.dsh-bots-dialog button[type="submit"]')!)
  assert.match(h.q('.dsh-bots-dialog-error')?.textContent ?? '', /请输入 Bot 名称/)
  assert.deepEqual(createdNames, [])
  assert.equal(document.activeElement, input)

  await typeInto(input, '  研究员  ')
  await h.click(h.q('.dsh-bots-dialog button[type="submit"]')!)
  await flush(0)
  assert.deepEqual(createdNames, ['研究员'])
  assert.equal(h.q('.dsh-bots-dialog'), null)
  assert.match(h.q('.dsh-bots-toast')?.textContent ?? '', /已创建 Bot「研究员」/)

  // Failure feedback keeps the dialog open and maps Remote unavailable copy.
  h.handlers.createBot = async () => ({ ok: false, code: 'bots/conflict' })
  await h.click(h.q('[data-dsh-bots-create-button]')!)
  await typeInto(h.q<HTMLInputElement>('#dsh-bots-create-name')!, 'dup')
  await h.click(h.q('.dsh-bots-dialog button[type="submit"]')!)
  await flush(0)
  assert.match(h.q('.dsh-bots-dialog-error')?.textContent ?? '', /创建 Bot 失败：bots\/conflict/)
  h.handlers.createBot = async () => ({ ok: false, code: 'remote-unavailable' })
  await h.click(h.q('.dsh-bots-dialog button[type="submit"]')!)
  await flush(0)
  assert.match(h.q('.dsh-bots-dialog-error')?.textContent ?? '', /Bots 服务尚未就绪/)

  // Escape closes; cancel closes; submitting shows progress and disables controls.
  await h.key(document, 'Escape')
  assert.equal(h.q('.dsh-bots-dialog'), null)
  await h.click(h.q('[data-dsh-bots-create-button]')!)
  await h.click(h.q('.dsh-bots-dialog-actions .dsh-bots-button')!)
  assert.equal(h.q('.dsh-bots-dialog'), null)

  let resolveCreate: ((value: { ok: true }) => void) | undefined
  h.handlers.createBot = () => new Promise(resolve => { resolveCreate = resolve })
  await h.click(h.q('[data-dsh-bots-create-button]')!)
  await typeInto(h.q<HTMLInputElement>('#dsh-bots-create-name')!, 'slow')
  await h.click(h.q('.dsh-bots-dialog button[type="submit"]')!)
  assert.equal(h.q('.dsh-bots-dialog button[type="submit"]')?.textContent, '正在创建…')
  assert.equal((h.q('.dsh-bots-dialog button[type="submit"]') as HTMLButtonElement).disabled, true)
  await act(async () => { resolveCreate?.({ ok: true }); await Promise.resolve() })
  await flush(0)
  assert.equal(h.q('.dsh-bots-dialog'), null)
})

test('drawer mode is a modal layer with initial focus, Tab trap, Escape close, and focus restoration', async () => {
  const h = await track(await createHarness({ drawer: true, collapsed: false }))
  const root = h.q('.dsh-bots-root')!
  assert.equal(root.getAttribute('role'), 'dialog')
  assert.equal(root.getAttribute('aria-modal'), 'true')
  assert.equal(root.getAttribute('aria-label'), '导航')
  assert.equal(root.getAttribute('data-shortcut-modal'), 'sidebar')
  assert.equal(root.tabIndex, -1)
  const toggle = h.q('[data-sidebar-toggle]')!
  assert.equal(toggle.hasAttribute('data-modal-autofocus'), true)
  assert.equal(document.activeElement, toggle)

  const items = h.qa<HTMLElement>('.dsh-bots-root button:not(:disabled), .dsh-bots-root input:not(:disabled), .dsh-bots-root [tabindex="0"]')
  const first = items[0]!
  const last = items.at(-1)!
  last.focus()
  await h.key(last, 'Tab')
  assert.equal(document.activeElement, first)
  await h.key(first, 'Tab', { shiftKey: true })
  assert.equal(document.activeElement, last)

  await h.key(document.activeElement!, 'Escape')
  assert.equal(h.calls.toggleSidebar, 1)

  // Closing the drawer restores focus to the control that invoked it.
  const invoker = document.createElement('button')
  invoker.type = 'button'
  document.body.append(invoker)
  await h.render({ drawer: false })
  invoker.focus()
  await h.render({ drawer: true })
  assert.equal(document.activeElement, h.q('[data-sidebar-toggle]'))
  await h.render({ drawer: false })
  assert.equal(document.activeElement, invoker)
  assert.equal(h.q('.dsh-bots-root')?.hasAttribute('role'), false)
})

test('collapse keeps wide content during the 150ms fade, then renders the rail and transfers focus', async () => {
  const h = await track(await createHarness({ width: 280 }))
  const calendarButton = h.q('[data-rail-panel-button="dsh-calendar"]')!
  await act(async () => { calendarButton.focus() })
  assert.equal(document.activeElement, calendarButton)

  await h.render({ collapsed: true, animating: true })
  const fading = h.q('.dsh-bots-root')!
  assert.equal(fading.getAttribute('data-wide'), 'true')
  assert.equal(fading.classList.contains('is-fading'), true)
  assert.ok(h.q('[data-dsh-bots-main], .dsh-bots-main') !== null)
  // Focus transfers to the collapsed-mode toggle while the wide content is still mounted.
  assert.equal(document.activeElement, h.q('[data-sidebar-toggle]'))
  assert.equal(h.q('[data-sidebar-toggle]')?.classList.contains('dsh-bots-toggle'), true)

  await flush(170)
  const settled = h.q('.dsh-bots-root')!
  assert.equal(settled.getAttribute('data-wide'), 'false')
  assert.equal(settled.classList.contains('is-collapsed'), true)
  assert.equal(settled.classList.contains('is-fading'), false)
  assert.equal(settled.style.width, '')
  assert.equal(h.q('.dsh-bots-main'), null)
  assert.ok(h.q('[data-dsh-bots-rail]') !== null)

  // Collapsed rail: toggle with fish mark + badge, new-session HOC, workspace seat, settings seat.
  const railToggle = h.q('[data-dsh-bots-rail] [data-sidebar-toggle]')!
  assert.equal(railToggle.classList.contains('dsh-bots-rail-toggle'), true)
  assert.ok(railToggle.querySelector('.dsh-bots-rail-mark') !== null)
  assert.equal(h.lastSlot('sidebar.toggle.badge') !== undefined, true)
  assert.equal(h.q('[data-testid="toggle-badge"]')?.textContent, '!')
  assert.equal(h.lastSlot('sidebar.session.action')?.owner.wide, false)
  const collapsedNewSession = h.q('[data-dsh-bots-rail] .dsh-bots-new-session')!
  assert.ok(collapsedNewSession !== null)
  await h.click(collapsedNewSession)
  assert.equal(h.calls.trackEntryClick.at(-1)?.menu_name, 'new_session')
  await h.click(railToggle)
  assert.equal(h.calls.toggleSidebar, 1)
  assert.equal(h.lastSlot('sidebar.workspaces')?.owner.wide, false)
  assert.equal(h.q('[data-testid="workspaces-slot"]')?.getAttribute('data-wide'), 'false')
  assert.equal(h.q('[data-testid="settings-slot"]')?.getAttribute('data-wide'), 'false')
  assert.equal(h.q('[data-testid="footer-action"]')?.getAttribute('data-wide'), 'false')

  // Expanding restores the wide layout immediately.
  await h.render({ collapsed: false, animating: false })
  assert.equal(h.q('.dsh-bots-root')?.getAttribute('data-wide'), 'true')
  assert.ok(h.q('.dsh-bots-main') !== null)
  assert.equal(h.q('[data-testid="settings-slot"]')?.getAttribute('data-wide'), 'true')
  await flush(170)
  assert.equal(h.q('.dsh-bots-root')?.getAttribute('data-wide'), 'true')

  // A cold collapsed render shows the rail without any fade or rail animation.
  const cold = await track(await createHarness({ collapsed: true }))
  assert.equal(cold.q('.dsh-bots-root')?.getAttribute('data-wide'), 'false')
  assert.equal(cold.q('.dsh-bots-root')?.classList.contains('is-fading'), false)
  assert.equal(cold.q('.dsh-bots-root')?.classList.contains('rail-in'), false)
  assert.ok(cold.q('.dsh-bots-rail-toggle') !== null)
})

test('quiet scrollbar bars follow pointer geometry over the root box', async () => {
  const h = await track(await createHarness())
  const root = h.q('.dsh-bots-root')!
  assert.equal(root.classList.contains('quiet-bars'), true)
  root.getBoundingClientRect = () => ({
    x: 0, y: 0, left: 0, top: 0, right: 280, bottom: 600, width: 280, height: 600, toJSON: () => ({}),
  }) as DOMRect
  await h.pointer(root, 'pointermove', 20, 20)
  assert.equal(root.classList.contains('quiet-bars'), false)
  await h.pointer(root, 'pointermove', 300, 20)
  assert.equal(root.classList.contains('quiet-bars'), true)
  await h.pointer(root, 'pointermove', 20, 20)
  assert.equal(root.classList.contains('quiet-bars'), false)
  await act(async () => {
    root.dispatchEvent(new window.PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body, clientX: 300, clientY: 20 }))
  })
  assert.equal(root.classList.contains('quiet-bars'), true)
})

test('macOS hiddenInset chrome uses drag top strip without fake lights; Windows caption hosts controls', async () => {
  const darwin = await track(await createHarness({ platform: { darwin: true } }))
  assert.equal(darwin.q('.dsh-bots-traffic'), null)
  assert.equal(darwin.q('.dsh-bots-top')?.hasAttribute('data-window-drag'), true)
  const darwinBrand = darwin.q('.dsh-bots-brand')!
  assert.equal(darwinBrand.tagName, 'SPAN')
  assert.equal(darwinBrand.hasAttribute('aria-label'), false)
  assert.equal(darwin.q('[data-sidebar-toggle]')?.getAttribute('aria-label'), '收起侧边栏')
  await darwin.click(darwinBrand)
  assert.deepEqual(darwin.calls.startSession, [])

  // Fullscreen keeps the same structure (CSS shifts the toggle left via data-fullscreen).
  const fullscreen = await track(await createHarness({ platform: { darwin: true, fullscreen: true } }))
  assert.equal(fullscreen.q('.dsh-bots-traffic'), null)

  // Windows collapsed: caption controls only, no rail entries/avatar; head has toggle + new session.
  const windowsCollapsed = await track(await createHarness({ platform: { windowsTitlebar: true }, collapsed: true }))
  const winRoot = windowsCollapsed.q('.dsh-bots-root')!
  assert.equal(winRoot.classList.contains('is-collapsed'), true)
  assert.equal(windowsCollapsed.q('.dsh-bots-main'), null)
  assert.ok(windowsCollapsed.q('[data-dsh-bots-rail] [data-sidebar-toggle]') !== null)
  assert.ok(windowsCollapsed.q('[data-dsh-bots-rail] .dsh-bots-new-session') !== null)
  assert.equal(windowsCollapsed.q('[data-dsh-bots-rail-home]'), null)
  assert.equal(windowsCollapsed.q('[data-dsh-bots-rail] .dsh-bots-rail-user'), null)
  assert.equal(windowsCollapsed.q('[data-testid="settings-slot"]')?.getAttribute('data-wide'), 'false')

  // Windows expanded keeps the Orca top row/search/rail plus caption toggle.
  const windowsWide = await track(await createHarness({ platform: { windowsTitlebar: true } }))
  assert.equal(windowsWide.q('.dsh-bots-traffic') !== null, true)
  assert.ok(windowsWide.q('.dsh-bots-main [data-sidebar-toggle]') !== null)
  assert.ok(windowsWide.q('[data-dsh-bots-rail]') !== null)
})

test('shell.leading renders web opener and desktop New Session with shortcut metadata and access gating', async () => {
  const web = await track(await createLeadingHarness())
  const opener = web.q('[data-sidebar-opener]') as HTMLButtonElement
  assert.ok(opener !== null)
  assert.equal(opener.getAttribute('aria-label'), '打开侧边栏')
  assert.equal(opener.getAttribute('aria-keyshortcuts'), 'Meta+B')
  await web.click(opener)
  assert.equal(web.calls.toggle, 1)
  assert.equal(web.q('.dsh-bots-new-session'), null)
  await act(async () => { opener.focus() })
  await flush(520)
  const tooltip = document.querySelector('[role="tooltip"]')
  assert.ok(tooltip !== null)
  assert.match(tooltip.textContent ?? '', /打开侧边栏/)
  assert.match(tooltip.textContent ?? '', /⌘/)
  assert.match(tooltip.textContent ?? '', /B/)

  const desktop = await track(await createLeadingHarness({ platform: { desktop: true }, locale: 'en' }))
  const buttons = desktop.qa('.dsh-bots-leading-button')
  assert.equal(buttons.length, 2)
  const newButton = buttons[1]!
  assert.equal(newButton.getAttribute('aria-label'), 'New session')
  assert.equal(newButton.getAttribute('aria-keyshortcuts'), 'Meta+N')
  await desktop.click(newButton)
  assert.equal(desktop.calls.start, 1)
  assert.deepEqual(desktop.calls.track, [{ menu_name: 'new_session', position: 'titlebar' }])

  const denied = await track(await createLeadingHarness({ platform: { desktop: true }, canStartSession: false }))
  assert.equal(denied.qa('.dsh-bots-leading-button').length, 1)
})

test('shortcut catalog updates refresh aria-keyshortcuts and tooltip keycaps', async () => {
  const h = await track(await createHarness())
  await h.setShortcuts([
    { id: 'sidebar.left.toggle', keys: ['⌥', 'X'], aria: 'Alt+X' },
    { id: 'session.new', keys: ['⇧', 'N'], aria: 'Shift+N' },
  ])
  assert.equal(h.q('[data-sidebar-toggle]')?.getAttribute('aria-keyshortcuts'), 'Alt+X')
  assert.equal(h.q('button.dsh-bots-brand')?.getAttribute('aria-keyshortcuts'), 'Shift+N')
  assert.equal(h.q('.dsh-bots-search-row .dsh-bots-new-session')?.getAttribute('aria-keyshortcuts'), 'Shift+N')
  await act(async () => { h.q<HTMLElement>('[data-sidebar-toggle]')!.focus() })
  await flush(520)
  const tooltip = document.querySelector('[role="tooltip"]')
  assert.ok(tooltip !== null)
  assert.match(tooltip.textContent ?? '', /收起侧边栏/)
  const keycaps = [...tooltip.querySelectorAll('kbd')].map(key => key.textContent)
  assert.deepEqual(keycaps, ['⌥', 'X'])
})

test('local build version badge follows version/commit/dirty metadata and copies on click', async () => {
  const { localBuildVersion } = await import('../src/client/shell/SidebarRoot.tsx')
  assert.equal(localBuildVersion(key => key === 'DSH_CLIENT_VERSION' ? '1.2.3' : undefined), '1.2.3')
  assert.equal(localBuildVersion(key => key === 'DSH_CLIENT_VERSION' ? '1.2.3' : key === 'DSH_CLIENT_COMMIT_HASH' ? 'abcdef123456' : key === 'DSH_CLIENT_GIT_DIRTY' ? 'true' : undefined), '1.2.3-abcdef1-dirty')
  const bootWindow = window as unknown as { __DSH_BOOT__?: unknown }
  const previousBoot = bootWindow.__DSH_BOOT__
  bootWindow.__DSH_BOOT__ = { release: { version: '0.4.0-alpha.1', commit: '1234567890' } }
  assert.equal(localBuildVersion(() => undefined), '0.4.0-alpha.1-1234567')
  delete bootWindow.__DSH_BOOT__
  assert.equal(localBuildVersion(() => undefined), undefined)

  let copied: string | undefined
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (value: string) => { copied = value } },
  })
  bootWindow.__DSH_BOOT__ = { release: { version: '0.4.0-alpha.1' } }
  try {
    const h = await track(await createHarness())
    const badge = h.q('.dsh-bots-build-badge')
    assert.equal(badge?.textContent, '0.4.0-alpha.1')
    assert.equal(h.q('.dsh-bots-local-title')?.textContent, '本地构建')
    const brand = h.q('button.dsh-bots-brand')!
    await h.click(badge!)
    await flush(0)
    assert.equal(copied, '0.4.0-alpha.1')
    assert.equal(h.calls.startSession.length, 0, 'copying the version must not start a session')
    assert.equal(h.q('.dsh-bots-toast')?.textContent, '版本号复制成功')
    // Clicking the rest of the brand still starts a new session.
    await h.click(brand)
    assert.equal(h.calls.startSession.length, 1)
  } finally {
    if (previousBoot === undefined) delete bootWindow.__DSH_BOOT__
    else bootWindow.__DSH_BOOT__ = previousBoot
  }
})

test('English locale drives visible copy through the locale service', async () => {
  const h = await track(await createHarness({ locale: 'en', bots: { status: 'loading', workerRuns: [], refreshing: true } }))
  assert.equal(h.q('.dsh-bots-section-title')?.textContent, 'Bots')
  assert.match(h.q('.dsh-bots-bots-state')?.textContent ?? '', /Loading Bots…/)
  assert.equal(h.q('[data-dsh-bots-rail-home]')?.getAttribute('aria-label'), 'Conversation')
  assert.equal(h.q('[data-testid="settings-slot"]')?.getAttribute('data-wide'), 'true')
  assert.equal(h.q('.dsh-bots-search-input')?.getAttribute('placeholder'), 'Search')
})
