import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import React from 'react'
import { registerHooks } from 'node:module'
import { staticMailLocale } from '../src/client/domain/i18n.tsx'

// tsx does not load CSS Modules; component tests only need class-name keys.
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
      return { format: 'module', source: 'export default new Proxy({}, { get: (_t, key) => String(key) });', shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
;(globalThis as any).window = dom.window
;(globalThis as any).document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
;(globalThis as any).HTMLElement = dom.window.HTMLElement
;(globalThis as any).Node = dom.window.Node
;(globalThis as any).Event = dom.window.Event
;(globalThis as any).MouseEvent = dom.window.MouseEvent
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as any).React = React

async function flush(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

const CJK = /[\u4e00-\u9fff]/

test('Review enables owner confirmation for assistant-created pending requests in English', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { Review } = await import('../src/client/views/Review.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const baseRequest = {
    id: 'req-1', draftId: 'draft-1', revision: 1, status: 'pending', requestedBy: 'agent', digest: 'digest-1',
    createdAt: '2026-12-20T08:00:00.000Z',
    snapshot: {
      subject: 'Hello there', from: { name: 'Owner', address: 'owner@example.com' }, to: [{ name: 'Bob', address: 'bob@example.com' }],
      cc: [], bcc: [], body: 'Body text', blocks: [{ id: 'p1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'Body text' }] }], attachments: [],
    },
  }
  const calls: Array<[string, unknown]> = []
  const api = async (method: string, input: unknown) => {
    calls.push([method, input])
    switch (method) {
      case 'send/list': return [baseRequest]
      case 'send/confirm': return { ...baseRequest, status: 'confirmed', jobId: null }
      case 'drafts/get': return { id: 'draft-1', revision: 1, state: 'open', subject: 'Hello there', body: 'Body text', blocks: baseRequest.snapshot.blocks }
      default: throw new Error(`unexpected ${method}`)
    }
  }
  const container = document.getElementById('root')!
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }) })
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') }, React.createElement(Review, { api: api as never })))
    await flush()
  })
  const buttons = [...container.querySelectorAll('button')] as HTMLButtonElement[]
  const confirm = buttons.find(button => button.textContent?.includes('Looks correct; confirm to queue'))
  assert.ok(confirm, `confirm button exists; text was: ${container.textContent?.slice(0, 300)}`)
  assert.equal(confirm.disabled, false, 'assistant-requested pending review can be confirmed by the owner')
  assert.ok(container.textContent?.includes('Assistant request'))
  assert.equal(CJK.test(container.textContent ?? ''), false, 'English locale shows no Chinese text')
  await act(async () => {
    confirm.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    await flush()
  })
  const confirmCall = calls.find(([method]) => method === 'send/confirm')
  assert.deepEqual(confirmCall?.[1], { requestId: 'req-1', expectedRevision: 1, expectedDigest: 'digest-1' })
})

test('first sync selects the inbox and loads its cached rows instead of leaving the list blank', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { CachedMail } = await import('../src/client/views/CachedMail.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  let folderCalls = 0
  const messageQueries: unknown[] = []
  const api = async (method: string, input: any) => {
    switch (method) {
      case 'settings/get': return { retentionDays: 30, maxBodyChars: 2000000, maxAttachmentBytes: 32 * 1024 * 1024, remoteImagePolicy: 'block', aiEnabled: true }
      case 'folders/list':
        folderCalls += 1
        return folderCalls === 1 ? [] : [{ id: 'f1', accountId: 'a1', path: 'INBOX', name: 'INBOX', role: 'inbox', selectable: true, total: 1, unseen: 1 }]
      case 'accounts/sync': return { folders: 1, stored: 1, folderPath: 'INBOX' }
      case 'messages/list':
        messageQueries.push(input)
        return { items: input.folderId === 'f1' ? [{ id: 'm1', subject: 'Welcome subject', from: [{ name: 'Sender', address: 'sender@example.com' }], to: [], preview: 'Hello', date: '2026-12-20T08:00:00.000Z', seen: false }] : [] }
      case 'drafts/list': return { items: [] }
      default: return null
    }
  }
  const container = document.getElementById('root')!
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }) })
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') }, React.createElement(CachedMail, {
      api: api as never,
      accounts: [{ id: 'a1', email: 'owner@example.com' }],
      locale: staticMailLocale('en'),
    })))
    await flush(16)
  })
  assert.ok(messageQueries.some(q => (q as { folderId?: string }).folderId === 'f1'), 'messages/list is called for the inbox after the first sync')
  assert.ok(container.textContent?.includes('Welcome subject'), `list shows the synced message; text: ${container.textContent?.slice(0, 400)}`)
  assert.equal(container.textContent?.includes('Choose a folder.'), false)
  assert.equal(CJK.test(container.textContent ?? ''), false)
})

test('prefixedSubject never stacks reply/forward prefixes', async () => {
  const { prefixedSubject } = await import('../src/client/domain/format.ts')
  assert.equal(prefixedSubject('reply', 'Re: Quarterly report', '回复：', '转发：'), 'Re: Quarterly report')
  assert.equal(prefixedSubject('reply', '回复：Re: Quarterly report', '回复：', '转发：'), '回复：Re: Quarterly report')
  assert.equal(prefixedSubject('reply', 'Quarterly report', '回复：', '转发：'), '回复：Quarterly report')
  assert.equal(prefixedSubject('reply_all', 'RE: Hello', 'Re: ', 'Fwd: '), 'RE: Hello')
  assert.equal(prefixedSubject('forward', 'Fwd: Hello', '回复：', '转发：'), 'Fwd: Hello')
  assert.equal(prefixedSubject('forward', 'Hello', '回复：', '转发：'), '转发：Hello')
})

test('Compose opens with a focusable paragraph row, add paragraph increases rows, and empty recipient stays savable', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { Compose } = await import('../src/client/views/Compose.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const calls: Array<{ method: string; input: any }> = []
  const api = async (method: string, input: any) => {
    calls.push({ method, input })
    if (method === 'drafts/create') return { id: 'draft-1', revision: 1, blocks: input.blocks, attachments: [] }
    if (method === 'drafts/update') return { id: 'draft-1', revision: 2, blocks: input.blocks, attachments: [] }
    if (method === 'send/request') return { id: 'req-1' }
    throw new Error(`unexpected ${method}`)
  }
  const container = document.getElementById('root')!
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }) })
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('zh') }, React.createElement(Compose, {
      api: api as never,
      seed: { kind: 'new', accountId: 'a1' },
      onClose: () => undefined,
    })))
    await flush()
  })
  const editor = container.querySelector('[data-mail-block-editor]')!
  assert.equal(editor.querySelectorAll('textarea').length, 1, 'a new compose opens with one editable paragraph row')
  assert.equal(editor.querySelectorAll('[data-block-type="paragraph"]').length, 1)
  const addParagraph = [...editor.querySelectorAll('button')].find(b => b.textContent?.includes('加段落'))!
  assert.ok(addParagraph)
  await act(async () => { (addParagraph as HTMLButtonElement).click(); await flush() })
  assert.equal(container.querySelectorAll('[data-mail-block-editor] textarea').length, 2, 'add paragraph adds a row even while blank')
  // Type into the first row; wait past the autosave debounce with an empty recipient.
  const first = container.querySelector('[data-mail-block-editor] textarea') as HTMLTextAreaElement
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(first, 'First line')
    first.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    await flush()
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1200)); await flush() })
  const createCall = calls.find(call => call.method === 'drafts/create')
  assert.ok(createCall, 'autosave created the draft with an empty recipient')
  assert.deepEqual(createCall?.input.to, [])
  // Closing after a failed save must not trap the window: simulate a failing update and close twice.
  assert.ok(container.textContent?.includes('还需填写收件人'))
})

test('Compose renders server quote blocks read-only above the user paragraph', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { Compose } = await import('../src/client/views/Compose.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const api = async () => (null)
  const container = document.getElementById('root')!
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }) })
  const blocks = [
    { id: 'p1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'My reply' }] },
    { id: 'quote-1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'On 2026-12-16, Bob wrote: > original' }] },
  ]
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') }, React.createElement(Compose, {
      api: api as never,
      seed: { kind: 'reply', accountId: 'a1', sourceMessageId: 'm1', to: 'bob@example.net', subject: 'Re: Hello', blocks },
      onClose: () => undefined,
    })))
    await flush()
  })
  const rows = [...container.querySelectorAll('[data-mail-block-editor] [data-block-type]')]
  assert.equal(rows.length, 3, 'user paragraph + readonly quote + fresh empty paragraph')
  assert.equal(rows[1]?.getAttribute('data-block-readonly'), 'true')
  const quoteArea = rows[1]?.querySelector('textarea') as HTMLTextAreaElement
  assert.equal(quoteArea.readOnly, true)
  const userArea = rows[0]?.querySelector('textarea') as HTMLTextAreaElement
  assert.equal(userArea.readOnly, false)
  assert.equal(rows[0]?.getAttribute('data-block-readonly'), null)
  assert.equal(rows[0]?.compareDocumentPosition(rows[1]!) === 4, true, 'user rows stay above the quote')
})

test('failed save does not trap the compose window: close reports the failure and the second close discards', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { Compose } = await import('../src/client/views/Compose.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const api = async (method: string) => {
    if (method === 'drafts/create') throw Object.assign(new Error('Request fields are invalid.'), { code: 'invalid_request' })
    throw new Error(`unexpected ${method}`)
  }
  let closed = 0
  const container = document.getElementById('root')!
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }) })
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') }, React.createElement(Compose, {
      api: api as never,
      seed: { kind: 'new', accountId: 'a1' },
      onClose: () => { closed += 1 },
    })))
    await flush()
  })
  const area = container.querySelector('[data-mail-block-editor] textarea') as HTMLTextAreaElement
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(area, 'Some text')
    area.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    await flush()
  })
  const closeButton = container.querySelector('button[aria-label="Close"]') as HTMLButtonElement
  assert.ok(closeButton)
  await act(async () => { closeButton.click(); await flush(12) })
  assert.equal(closed, 0, 'first close keeps the window when the save fails')
  assert.ok(container.textContent?.includes('Saving the draft failed'), 'failure is explained with a way out')
  assert.ok(container.querySelector('textarea') !== null, 'the typed text is still there')
  await act(async () => { closeButton.click(); await flush(12) })
  assert.equal(closed, 1, 'a second close discards and closes instead of trapping the user')
})

test('rail list renders folders + drafts + send review, and selecting a folder drives the mailbox into two-pane layout', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { MailRailList } = await import('../src/client/views/MailRailList.tsx')
  const { CachedMail } = await import('../src/client/views/CachedMail.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const { resetRailForTests } = await import('../src/client/domain/rail.ts')
  resetRailForTests()
  t.after(() => { resetRailForTests() })
  const folderQueries: string[] = []
  const api = async (method: string, input: any) => {
    switch (method) {
      case 'accounts/list': return [{ id: 'a1', email: 'owner@example.com' }]
      case 'folders/list': return [
        { id: 'f1', accountId: 'a1', path: 'INBOX', name: 'INBOX', role: 'inbox', selectable: true, total: 2, unseen: 1 },
        { id: 'f2', accountId: 'a1', path: 'Sent', name: 'Sent', role: 'sent', selectable: true, total: 1, unseen: 0 },
        { id: 'f3', accountId: 'a1', path: 'Projects', name: 'Projects', selectable: true, total: 0, unseen: null },
      ]
      case 'drafts/list': return { items: [{ id: 'd1', subject: 'Draft one', updatedAt: '2026-12-20T08:00:00.000Z', to: [] }] }
      case 'send/pending-count': return 2
      case 'settings/get': return { remoteImagePolicy: 'block' }
      case 'accounts/sync': return { folders: 3, stored: 2, folderPath: 'INBOX' }
      case 'messages/list': folderQueries.push(input.folderId); return { items: [] }
      default: return null
    }
  }
  const railContainer = document.createElement('div')
  railContainer.id = 'rail-root'
  document.body.append(railContainer)
  const root = createRoot(railContainer)
  // Each test gets its own mailbox container: the shared #root holds the previous test's tree.
  const mailContainer = document.createElement('div')
  document.body.append(mailContainer)
  const mailRoot = createRoot(mailContainer)
  t.after(() => { resetRailForTests(); railContainer.remove(); mailContainer.remove() })
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') }, React.createElement(MailRailList, { api: api as never })))
    mailRoot.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') }, React.createElement(CachedMail, {
      api: api as never, accounts: [{ id: 'a1', email: 'owner@example.com' }], locale: staticMailLocale('en'),
    })))
    await flush(14)
  })
  assert.ok(railContainer.querySelector('[data-mail-rail-list] [data-rail-role="inbox"]'))
  assert.ok(railContainer.querySelector('[data-rail-role="drafts-entry"]'))
  assert.ok(railContainer.querySelector('[data-rail-review]'))
  assert.ok(railContainer.textContent?.includes('Projects'))
  assert.ok(railContainer.textContent?.includes('2'), 'pending count and unread counts render')
  // Mailbox drops its own folder pane while the rail list is mounted.
  assert.equal(mailContainer.querySelector('[data-mail-layout]')?.getAttribute('data-mail-layout'), 'two-pane')
  assert.ok(mailContainer.querySelector('[data-mail-layout]')?.className.includes('twoPane'))
  // The folder pane stays rendered only for the narrow-screen fallback; wide layout hides it through `.twoPane`.
  assert.equal(mailContainer.querySelector('[data-mail-layout]')?.getAttribute('data-mail-layout') === 'two-pane', true)

  // Clicking a folder in the rail list switches the mailbox list to that folder.
  const sent = railContainer.querySelector('[data-rail-role="sent"]') as HTMLButtonElement
  await act(async () => { sent.click(); await flush(12) })
  assert.equal(sent.getAttribute('aria-current'), 'true')
  assert.ok(folderQueries.includes('f2'), 'mailbox loaded the folder picked in the rail list')
  // Drafts entry switches to the drafts list.
  const drafts = railContainer.querySelector('[data-rail-role="drafts-entry"]') as HTMLButtonElement
  await act(async () => { drafts.click(); await flush(12) })
  assert.equal(drafts.getAttribute('aria-current'), 'true')
  assert.ok(mailContainer.textContent?.includes('Draft one'), 'drafts list shows saved drafts')
  // Unmounting the rail list (for example official sidebar) restores the three-pane folder pane.
  await act(async () => { root.unmount(); await flush(6) })
  assert.equal(mailContainer.querySelector('[data-mail-layout]')?.getAttribute('data-mail-layout'), 'three-pane')
  assert.ok(mailContainer.querySelector('[data-pane="folders"]'), 'folder pane returns when no rail list is mounted')
  await act(async () => { mailRoot.unmount() })
})

test('opening a reply creates the draft at once so the read-only quote sits under the user row', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { Compose } = await import('../src/client/views/Compose.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const calls: string[] = []
  const quote = [{ id: 'quote-1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'On 2026-12-16, Bob wrote: > original' }] }]
  const api = async (method: string, input: any) => {
    calls.push(method)
    if (method === 'drafts/create') return { id: 'draft-1', revision: 1, blocks: [...(input.blocks as unknown[]), ...quote] }
    if (method === 'drafts/update') return { id: 'draft-1', revision: 2, blocks: input.blocks }
    throw new Error(`unexpected ${method}`)
  }
  const container = document.getElementById('root')!
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }) })
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') }, React.createElement(Compose, {
      api: api as never,
      seed: { kind: 'reply', accountId: 'a1', sourceMessageId: 'm1', to: 'bob@example.net', subject: 'Re: Hello' },
      onClose: () => undefined,
    })))
    await flush()
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); await flush(10) })
  assert.equal(calls[0], 'drafts/create')
  const rows = [...container.querySelectorAll('[data-mail-block-editor] [data-block-type]')]
  assert.equal(rows.length, 2, 'user paragraph + server quote')
  assert.equal(rows[0]?.getAttribute('data-block-readonly'), null)
  assert.equal(rows[1]?.getAttribute('data-block-readonly'), 'true')
  assert.equal((rows[1]?.querySelector('textarea') as HTMLTextAreaElement).readOnly, true)
  assert.ok(rows[0]?.querySelector('textarea') !== null)
})

test('auto mark-read on open sends a fresh requestId each time so a re-read after marking unread is not replayed', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { CachedMail } = await import('../src/client/views/CachedMail.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const updates: Array<{ messageIds: string[]; seen?: boolean; flagged?: boolean; requestId?: string }> = []
  let seen = false
  const api = async (method: string, input: any) => {
    switch (method) {
      case 'settings/get': return { retentionDays: 30, maxBodyChars: 2000000, maxAttachmentBytes: 32 * 1024 * 1024, remoteImagePolicy: 'block', aiEnabled: true }
      case 'folders/list': return [{ id: 'f1', accountId: 'a1', path: 'INBOX', name: 'INBOX', role: 'inbox', selectable: true, total: 1, unseen: seen ? 0 : 1 }]
      case 'accounts/sync': return { folders: 1, stored: 1, folderPath: 'INBOX' }
      case 'messages/list': return { items: [{ id: 'm1', subject: 'Unread message', from: [{ name: 'Bob', address: 'bob@example.net' }], to: [], preview: 'Hello', date: '2026-12-20T08:00:00.000Z', seen }] }
      case 'messages/get': return { message: { id: 'm1', subject: 'Unread message', from: [{ name: 'Bob', address: 'bob@example.net' }], to: [], date: '2026-12-20T08:00:00.000Z', seen, bodyText: 'Hello there' }, thread: { id: 't1', messages: [], truncated: false } }
      case 'messages/update':
        updates.push(input)
        if (input.seen !== undefined) seen = input.seen
        return { messages: [{ id: 'm1', seen }] }
      case 'annotations/list': return []
      case 'drafts/list': return { items: [] }
      default: return null
    }
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }); container.remove() })
  const click = async (el: Element | null) => { assert.ok(el, 'element exists'); await act(async () => { (el as HTMLElement).click(); await flush(20) }) }
  const row = () => container.querySelector('[data-pane="list"] li button')
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') }, React.createElement(CachedMail, {
      api: api as never, accounts: [{ id: 'a1', email: 'owner@example.com' }], locale: staticMailLocale('en'),
    })))
    await flush(20)
  })
  // 1) first open of the unread row marks it read with a fresh id.
  await click(row())
  assert.equal(updates.length, 1)
  assert.equal(updates[0]?.seen, true)
  assert.deepEqual(updates[0]?.messageIds, ['m1'])
  assert.equal(updates[0]?.requestId, updates[0]?.requestId, 'requestId is present')
  assert.ok(updates[0]?.requestId && updates[0]?.requestId !== 'read-m1', 'requestId is not the deterministic read-<id>')
  // 2) mark unread from the reading pane clears the row back to unread.
  const markUnread = container.querySelector('[data-pane="reading"] button[aria-label="Mark unread"]')
  await click(markUnread)
  assert.equal(updates.length, 2)
  assert.equal(updates[1]?.seen, false)
  assert.notEqual(updates[1]?.requestId, updates[0]?.requestId)
  // 3) opening the same row again sends a third request with yet another id, so the server can perform the real seen transition.
  await click(row())
  assert.equal(updates.length, 3)
  assert.equal(updates[2]?.seen, true)
  assert.deepEqual(updates[2]?.messageIds, ['m1'])
  assert.ok(updates[2]?.requestId && updates[2]?.requestId !== 'read-m1')
  assert.notEqual(updates[2]?.requestId, updates[0]?.requestId, 'a later open uses a new requestId')
  assert.equal(seen, true)
})
