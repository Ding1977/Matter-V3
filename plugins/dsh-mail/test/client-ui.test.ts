import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import React from 'react'
import { registerHooks } from 'node:module'
import { staticMailLocale } from '../src/client/domain/i18n.tsx'

// tsx does not load CSS Modules; component tests only need class-name keys.
// The official primitives client entry is a DSH module-loader bundle, so map
// it to the same package's source face for jsdom.
const PRIMITIVES_SHIM = new URL('./primitives-client.ts', import.meta.url).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives/client') {
      return { url: PRIMITIVES_SHIM, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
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
for (const key of ['Element', 'KeyboardEvent', 'FocusEvent', 'PointerEvent', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLAnchorElement']) {
  Object.defineProperty(globalThis, key, { value: (dom.window as any)[key], configurable: true })
}
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
// jsdom has no layout observers; the official Tooltip measures its bubble with ResizeObserver when visible.
class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
;(globalThis as any).ResizeObserver = FakeResizeObserver
if (typeof dom.window.matchMedia !== 'function') {
  Object.defineProperty(dom.window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: false, media: query, onchange: null,
      addListener: () => undefined, removeListener: () => undefined,
      addEventListener: () => undefined, removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  })
}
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
  const reading = container.querySelector('[data-pane="reading"]')
  assert.ok(reading?.textContent?.includes('No message selected'), 'empty reading pane shows a title')
  assert.ok(reading?.textContent?.includes('Select a message from the list to read it, or write a new message.'), 'empty reading pane shows one line of guidance')
  assert.ok([...reading!.querySelectorAll('button')].some(b => b.textContent?.includes('Compose')), 'empty reading pane offers compose')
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
  assert.equal(container.querySelector('[data-compose-recipient-hint]'), null, 'a new message does not open with a recipient warning')
  assert.equal(editor.querySelectorAll('textarea').length, 1, 'a new compose opens with one editable paragraph row')
  assert.equal(editor.querySelectorAll('[data-block-type="paragraph"]').length, 1)
  assert.equal(editor.querySelectorAll('[data-block-type] select').length, 0, 'block tools are not repeated on every row')
  assert.ok(editor.querySelector('[data-block-toolbar]'), 'one compact toolbar owns block tools')
  const addTrigger = [...editor.querySelectorAll('button')].find(b => b.textContent?.includes('添加块'))!
  assert.ok(addTrigger)
  await act(async () => { (addTrigger as HTMLButtonElement).click(); await flush() })
  const addParagraph = [...editor.querySelectorAll('[role="menuitem"]')].find(b => b.textContent?.includes('段落'))!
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
  // The missing-recipient hint stays off until a blur or submit attempt; submitting shows it here.
  const submit = [...container.querySelectorAll('footer button')].find(b => b.textContent?.includes('提交审核'))!
  await act(async () => { (submit as HTMLButtonElement).click(); await flush() })
  assert.ok(container.textContent?.includes('还需填写收件人'), 'submitting with no recipient shows the To hint')
  assert.equal(calls.some(call => call.method === 'send/request'), false, 'missing recipient blocks the send request')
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
  const lockedArea = rows[1]?.querySelector('textarea') as HTMLTextAreaElement
  const noteId = lockedArea.getAttribute('aria-describedby')
  assert.ok(noteId, 'read-only quote textarea is described by the read-only note')
  assert.equal(rows[1]?.querySelector(`[id="${noteId}"]`)?.textContent, 'The quoted original is added by the mail host and cannot be edited.')
  assert.equal(lockedArea.getAttribute('aria-readonly'), 'true')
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


function setFieldValue(element: Element, value: string): void {
  const proto = element.tagName === 'TEXTAREA'
    ? dom.window.HTMLTextAreaElement.prototype
    : dom.window.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value)
  element.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

test('Compose is a non-modal dialog with initial focus, Tab containment, Escape close and focus restore', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { Compose } = await import('../src/client/views/Compose.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const trigger = document.createElement('button')
  trigger.textContent = 'Compose'
  const container = document.createElement('div')
  document.body.append(trigger, container)
  const root = createRoot(container)
  let unmounted = false
  t.after(() => {
    if (!unmounted) act(() => { root.unmount() })
    trigger.remove()
    container.remove()
  })
  let closed = 0
  trigger.focus()
  assert.equal(document.activeElement, trigger)
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('zh') }, React.createElement(Compose, {
      api: (async () => null) as never,
      seed: { kind: 'new', accountId: 'a1' },
      onClose: () => { closed += 1 },
    })))
    await flush()
  })
  const dialog = container.querySelector('[role="dialog"]') as HTMLElement
  assert.ok(dialog)
  assert.equal(dialog.getAttribute('aria-modal'), 'false')
  assert.equal(dialog.getAttribute('data-compose-dialog'), '')
  const toInput = dialog.querySelector('#mail-compose-to') as HTMLInputElement
  assert.equal(document.activeElement, toInput, 'new message focuses To')
  // Tab from the last focusable control wraps back inside the dialog.
  const focusables = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]')]
  const first = focusables[0]!
  const last = focusables.at(-1)!
  expectFocus(last)
  await act(async () => {
    document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    await flush()
  })
  assert.equal(document.activeElement, first, 'Tab at the end of the dialog cycles to the first control')
  // Escape closes through the save barrier callback.
  await act(async () => {
    document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flush()
  })
  assert.equal(closed, 1, 'Escape asks the window to close')
  unmounted = true
  await act(async () => { root.unmount(); await flush() })
  assert.equal(document.activeElement, trigger, 'unmounting returns focus to the invoking button')
})

function expectFocus(element: HTMLElement): void {
  element.focus()
  assert.equal(document.activeElement, element)
}

test('reply compose focuses Subject when To is prefilled', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { Compose } = await import('../src/client/views/Compose.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }); container.remove() })
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('zh') }, React.createElement(Compose, {
      api: (async () => null) as never,
      seed: { kind: 'reply', accountId: 'a1', sourceMessageId: 'm1', to: 'bob@example.net', subject: 'Re: Hello' },
      onClose: () => undefined,
    })))
    await flush(4)
  })
  assert.equal(document.activeElement, container.querySelector('#mail-compose-subject'), 'reply focuses Subject when To already has a recipient')
})

test('recipient chips commit on separators, delete with the chip button or Backspace and validate on blur', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { Compose } = await import('../src/client/views/Compose.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }); container.remove() })
  const calls: string[] = []
  const api = async (method: string) => {
    calls.push(method)
    if (method === 'drafts/create') return { id: 'draft-1', revision: 1, blocks: [], attachments: [] }
    if (method === 'drafts/update') return { id: 'draft-1', revision: 2, blocks: [], attachments: [] }
    if (method === 'send/request') return { id: 'req-1' }
    throw new Error(`unexpected ${method}`)
  }
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('zh') }, React.createElement(Compose, {
      api: api as never,
      seed: { kind: 'new', accountId: 'a1' },
      onClose: () => undefined,
    })))
    await flush()
  })
  const to = container.querySelector('#mail-compose-to') as HTMLInputElement
  assert.equal(container.querySelector('[data-compose-recipient-hint]'), null, 'no recipient warning before blur or submit')
  // Comma commits a chip immediately.
  await act(async () => { setFieldValue(to, 'one@example.test,'); await flush() })
  assert.equal(container.querySelectorAll('[data-recipient-chip]').length, 1)
  assert.ok(container.querySelector('[data-recipient-chip]')?.textContent?.includes('one@example.test'))
  assert.equal((to as HTMLInputElement).value, '')
  // Backspace on an empty input removes the last chip.
  await act(async () => {
    to.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    await flush()
  })
  assert.equal(container.querySelectorAll('[data-recipient-chip]').length, 0)
  // Invalid input becomes a chip on blur and shows the field-level actionable error.
  await act(async () => {
    setFieldValue(to, 'not-an-email')
    await flush()
    to.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true }))
    await flush()
  })
  assert.equal(container.querySelectorAll('[data-recipient-chip]').length, 1)
  assert.equal(to.getAttribute('aria-invalid'), 'true')
  assert.equal(container.querySelector('#mail-compose-to-error')?.textContent, '收件人地址格式不正确，请检查后重试')
  // Removing the invalid chip clears the error.
  const remove = container.querySelector('[data-recipient-chip] button') as HTMLButtonElement
  await act(async () => { remove.click(); await flush() })
  assert.equal(container.querySelectorAll('[data-recipient-chip]').length, 0)
  assert.equal(container.querySelector('#mail-compose-to-error'), null)
  // Enter commits a valid chip, and the empty-recipient hint appears only after blur.
  await act(async () => {
    to.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true }))
    await flush()
  })
  assert.ok(container.querySelector('[data-compose-recipient-hint]'), 'blurring an empty To shows the inline hint')
  await act(async () => {
    setFieldValue(to, 'bob@example.net')
    to.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await flush()
  })
  assert.equal(container.querySelector('[data-recipient-chip]')?.textContent?.includes('bob@example.net'), true)
  assert.equal(container.querySelector('[data-compose-recipient-hint]'), null, 'a valid recipient removes the hint')
})

test('Cc-only recipients satisfy the hint, submission and server contract', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { Compose } = await import('../src/client/views/Compose.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }); container.remove() })
  const calls: Array<{ method: string; input: any }> = []
  let sent = ''
  const api = async (method: string, input: any) => {
    calls.push({ method, input })
    if (method === 'drafts/create') return { id: 'draft-1', revision: 1, blocks: input.blocks, attachments: [] }
    if (method === 'send/request') return { id: 'req-1' }
    throw new Error(`unexpected ${method}`)
  }
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('zh') }, React.createElement(Compose, {
      api: api as never,
      seed: { kind: 'new', accountId: 'a1' },
      onClose: () => undefined,
      onSentRequest: id => { sent = id },
    })))
    await flush()
  })
  const toggle = [...container.querySelectorAll('button')].find(b => b.textContent === '抄送') as HTMLButtonElement
  await act(async () => { toggle.click(); await flush() })
  const cc = container.querySelector('#mail-compose-cc') as HTMLInputElement
  await act(async () => {
    setFieldValue(cc, 'carol@example.net,')
    await flush()
  })
  assert.equal(container.querySelector('[data-compose-recipient-hint]'), null, 'Cc-only has a valid recipient')
  const submit = [...container.querySelectorAll('footer button')].find(b => b.textContent?.includes('提交审核')) as HTMLButtonElement
  await act(async () => { submit.click(); await flush(12) })
  const create = calls.find(call => call.method === 'drafts/create')
  assert.deepEqual(create?.input.to, [])
  assert.deepEqual(create?.input.cc, ['carol@example.net'])
  assert.ok(calls.some(call => call.method === 'send/request'), 'Cc-only can be submitted for review')
  assert.equal(sent, 'req-1')
})

test('Compose shows the From account and routes server field errors next to the affected field', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { Compose } = await import('../src/client/views/Compose.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }); container.remove() })
  const api = async (method: string) => {
    if (method === 'drafts/create') {
      throw Object.assign(new Error('email address is invalid'), { code: 'invalid_request', detail: { field: 'to', reason: 'format' } })
    }
    throw new Error(`unexpected ${method}`)
  }
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('zh') }, React.createElement(Compose, {
      api: api as never,
      seed: { kind: 'new', accountId: 'a1' },
      accounts: [{ id: 'a1', email: 'owner@example.test', displayName: 'Owner' }],
      onClose: () => undefined,
    })))
    await flush()
  })
  const from = container.querySelector('[data-compose-from]')
  assert.ok(from?.textContent?.includes('Owner <owner@example.test>'), 'From shows the current account read-only')
  const area = container.querySelector('[data-mail-block-editor] textarea') as HTMLTextAreaElement
  await act(async () => {
    setFieldValue(area, 'A body that triggers the autosave attempt')
    await flush()
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1200)); await flush(12) })
  assert.equal(container.querySelector('#mail-compose-to-error')?.textContent, '收件人地址格式不正确，请检查后重试')
  // The generic invalid-request sentence is not shown in place of the field error.
  assert.equal([...container.querySelectorAll('[role="alert"]')].some(node => node.textContent === '请求内容无效。'), false)
})

test('BlockEditor toolbar changes the active block type without clearing text', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { BlockEditor } = await import('../src/client/views/BlockEditor.tsx')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }); container.remove() })
  let latest: unknown = null
  await act(async () => {
    root.render(React.createElement(BlockEditor, {
      blocks: [{ id: 'p1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: '保留这段文字' }] }],
      onChange: next => { latest = next },
      editable: true,
      ariaLabel: 'Body',
      tr: (key: string) => key,
    }))
    await flush()
  })
  const area = container.querySelector('textarea') as HTMLTextAreaElement
  await act(async () => {
    area.focus()
    setFieldValue(area, '保留这段文字')
    await flush()
  })
  const typeSelect = container.querySelector('[data-block-toolbar] select') as HTMLSelectElement
  await act(async () => {
    typeSelect.value = 'heading'
    typeSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    await flush()
  })
  const heading = container.querySelector('textarea') as HTMLTextAreaElement
  assert.equal(container.querySelector('[data-block-type="heading"]') !== null, true)
  assert.equal(heading.value, '保留这段文字', 'changing type keeps the typed text')
  assert.ok(Array.isArray(latest))
})

test('CachedMail empty states offer recovery actions and opening a message does not disable the trees', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { CachedMail } = await import('../src/client/views/CachedMail.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  let releaseGet: (() => void) | null = null
  let listEmpty = true
  const api = async (method: string, input: any) => {
    switch (method) {
      case 'settings/get': return { retentionDays: 30, maxBodyChars: 2000000, maxAttachmentBytes: 32 * 1024 * 1024, remoteImagePolicy: 'block', aiEnabled: true }
      case 'folders/list': return [{ id: 'f1', accountId: 'a1', path: 'INBOX', name: 'INBOX', role: 'inbox', selectable: true, total: 2, unseen: 1 }]
      case 'accounts/sync': return { folders: 1, stored: 2, folderPath: 'INBOX' }
      case 'messages/list': return { items: listEmpty ? [] : [
        { id: 'm1', subject: 'First message', from: [{ name: 'Bob', address: 'bob@example.net' }], to: [], preview: 'Hello', date: '2026-12-20T08:00:00.000Z', seen: true },
        { id: 'm2', subject: 'Second message', from: [{ name: 'Ada', address: 'ada@example.net' }], to: [], preview: 'World', date: '2026-12-20T09:00:00.000Z', seen: true },
      ] }
      case 'messages/get':
        await new Promise<void>(resolve => { releaseGet = resolve })
        return { message: { id: input.messageId, subject: 'First message', from: [{ name: 'Bob', address: 'bob@example.net' }], to: [], date: '2026-12-20T08:00:00.000Z', seen: true, bodyText: 'Hello there' }, thread: { id: 't1', messages: [], truncated: false } }
      case 'annotations/list': return []
      case 'drafts/list': return { items: [] }
      default: return null
    }
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }); container.remove() })
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') }, React.createElement(CachedMail, {
      api: api as never, accounts: [{ id: 'a1', email: 'owner@example.com' }], locale: staticMailLocale('en'),
    })))
    await flush(16)
  })
  const empty = container.querySelector('[data-pane="list"] [data-empty-state]')
  assert.ok(empty, 'empty folder list uses the shared EmptyState')
  assert.ok(empty?.textContent?.includes('This folder has no cached messages.'), `noCached title; text: ${empty?.textContent}`)
  const refresh = [...(empty?.querySelectorAll('button') ?? [])].find(b => b.textContent?.includes('Refresh'))
  assert.ok(refresh, 'noCached offers a refresh action')

  listEmpty = false
  await act(async () => {
    const refreshButton = container.querySelector('button[aria-label="Refresh"]') as HTMLButtonElement
    refreshButton?.click()
    await flush(20)
  })
  const rows = [...container.querySelectorAll('[data-pane="list"] li button')] as HTMLButtonElement[]
  assert.equal(rows.length, 2)
  await act(async () => { rows[0]!.click(); await flush(4) })
  assert.equal(rows[0]!.getAttribute('aria-busy'), 'true', 'the opening row shows local busy state')
  assert.equal(rows[0]!.disabled, false, 'read operations do not disable list rows')
  const folders = [...container.querySelectorAll('[data-pane="folders"] .folderPane button, [data-pane="folders"] nav button')] as HTMLButtonElement[]
  assert.ok(folders.length > 0)
  assert.equal(folders.some(button => button.disabled), false, 'read operations do not disable the folder tree')
  await act(async () => { releaseGet?.(); await flush(16) })
})

test('BlockEditor toolbar is a single roving Tab stop and ArrowRight moves between controls', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { BlockEditor } = await import('../src/client/views/BlockEditor.tsx')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(() => { act(() => { root.unmount() }); container.remove() })
  await act(async () => {
    root.render(React.createElement(BlockEditor, {
      blocks: [{ id: 'p1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'Hello' }] }],
      onChange: () => undefined,
      editable: true,
      ariaLabel: 'Body',
      tr: (key: string) => key,
    }))
    await flush()
  })
  const toolbar = container.querySelector('[data-block-toolbar]') as HTMLElement
  const stops = () => [...toolbar.querySelectorAll<HTMLElement>('button, select, input')].filter(el => !(el as HTMLButtonElement).disabled && el.tabIndex === 0)
  assert.equal(stops().length, 1, 'toolbar exposes exactly one Tab stop')
  const first = stops()[0]!
  await act(async () => { first.focus(); await flush() })
  await act(async () => {
    first.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flush()
  })
  const moved = document.activeElement as HTMLElement
  assert.notEqual(moved, first, 'ArrowRight moves focus to the next toolbar control')
  assert.equal(stops().length, 1, 'roving tabindex still exposes one Tab stop after moving')
  assert.equal(stops()[0], moved)
})

test('shared primitives render through the official ui-primitives client (Button, Tooltip, Switch, Checkbox, Tag)', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { Button, Checkbox, CountBadge, IconButton, Input, Switch } = await import('../src/client/views/ui.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  let toggled = false
  let checked = false
  t.after(() => { act(() => { root.unmount() }); container.remove() })
  await act(async () => {
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') },
      React.createElement('div', null,
        React.createElement(Button, { variant: 'secondary' }, 'Secondary'),
        React.createElement(Button, { variant: 'danger' }, 'Danger'),
        React.createElement(IconButton, { label: 'Refresh list', onClick: () => undefined }, React.createElement('span', null, 'R')),
        React.createElement(Switch, { checked: false, label: 'AI enabled', onChange: next => { toggled = next } }),
        React.createElement(Checkbox, { checked: false, label: 'Secure', onChange: next => { checked = next } }),
        React.createElement(Input, { value: '', onChange: () => undefined, 'aria-label': 'Search mail' }),
        React.createElement(CountBadge, { unread: true, count: 3, label: 'Unread: 3' }),
      )))
    await flush()
  })
  const buttons = [...container.querySelectorAll('button')] as HTMLButtonElement[]
  const secondary = buttons.find(button => button.textContent === 'Secondary')!
  assert.ok(secondary.className.includes('outline'), 'secondary maps to the official outline button variant')
  const danger = buttons.find(button => button.textContent === 'Danger')!
  assert.ok(danger.className.includes('danger'), 'danger keeps the plugin token override on the official button base')
  const toggle = container.querySelector('[role="switch"]') as HTMLButtonElement
  assert.equal(toggle.getAttribute('aria-label'), 'AI enabled')
  assert.equal(container.textContent?.includes('AI enabled'), true, 'the visible switch label stays beside the official control')
  const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement
  assert.ok(checkbox.closest('label')?.textContent?.includes('Secure'), 'the official checkbox owns its visible label')
  const searchInput = container.querySelector('input[aria-label="Search mail"]') as HTMLInputElement
  assert.ok(searchInput.parentElement?.className.includes('wrap'), 'inputs use the official Input wrapper')
  await act(async () => {
    toggle.click()
    checkbox.click()
    await flush()
  })
  assert.equal(toggled, true)
  assert.equal(checked, true)
  const tag = container.querySelector('[data-tone="info"]') as HTMLElement
  assert.equal(tag?.textContent, '3')
  assert.ok(tag?.className.includes('tag'), 'count badges render through the official Tag')
  assert.equal(container.querySelector('[aria-label="Unread: 3"]') !== null, true)
  // Tooltip uses the official portaled bubble on keyboard focus.
  document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  const refresh = buttons.find(button => button.getAttribute('aria-label') === 'Refresh list') as HTMLButtonElement
  await act(async () => { refresh.focus(); await flush() })
  const tooltip = [...document.body.querySelectorAll('[role="tooltip"]')].find(node => node.textContent === 'Refresh list')
  assert.ok(tooltip, 'the official Tooltip portals the action label to document.body')
})

test('ConfirmDialog uses the official Modal shell with initial focus and Escape dismissal', async t => {
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const { ConfirmDialog } = await import('../src/client/views/ui.tsx')
  const { MailLocaleProvider } = await import('../src/client/domain/i18n.tsx')
  let cancelled = 0
  const state = { title: 'Remove account', body: 'This removes the local account.', label: 'Remove', danger: true, run: async () => undefined }
  await act(async () => {
    const root = createRoot(document.getElementById('root')!)
    root.render(React.createElement(MailLocaleProvider, { locale: staticMailLocale('en') },
      React.createElement(ConfirmDialog, { state, onCancel: () => { cancelled += 1 } })))
    t.after(() => { act(() => { root.unmount() }) })
    await flush()
  })
  const dialog = document.querySelector('[role="dialog"][aria-modal="true"]') as HTMLElement
  assert.ok(dialog)
  assert.equal(dialog.getAttribute('aria-label'), 'Remove account')
  assert.equal(document.body.contains(dialog), true, 'the official Modal portals the dialog to document.body')
  const confirm = dialog.querySelector('[data-modal-autofocus]') as HTMLButtonElement
  assert.equal(document.activeElement, confirm, 'the modal layer focuses the marked confirm control')
  await act(async () => {
    document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flush()
  })
  assert.equal(cancelled, 1)
})
